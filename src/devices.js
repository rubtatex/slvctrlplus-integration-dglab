/**
 * The DG-LAB devices, as SlvCtrl+ devices. The classes extend the ones the server hands over,
 * so they are built once the integration is loaded (see index.js).
 */
import * as p from './protocol.js';
import { PATTERNS, patternStep } from './patterns.js';

const TICK_MS = 100;
// How long a requested intensity may stay unconfirmed by the device before it is sent again
const ACK_TIMEOUT_MS = 1000;
const SEQUENCE_MAX = 15;

const WRITE = '180c/150a';
const NOTIFY = '180c/150b';
const BATTERY = '180a/1500';
const V2_STRENGTH = '180b/1504';
// The characteristic called PWM_A34 carries channel B and PWM_B34 channel A, says the documentation
const V2_WAVE_B = '180b/1505';
const V2_WAVE_A = '180b/1506';

export const DEVICE_TYPES = {
    coyote3: 'dgLabCoyote3',
    coyote2: 'dgLabCoyote2',
    pawprint: 'dgLabPawprint',
    civet: 'dgLabCivet',
    opossum: 'dgLabOpossum',
};

const integerSetting = (value, fallback, min, max) => {
    const number = Number(value);

    return null !== value && Number.isInteger(number) && number >= min && number <= max ? number : fallback;
};

const messageOf = e => (e instanceof Error ? e.message : String(e));

export const createDeviceClasses = api => {
    const { BleDevice, IntRangeDeviceAttribute, IntDeviceAttribute, FloatDeviceAttribute, BoolDeviceAttribute,
        StrDeviceAttribute, ListDeviceAttribute } = api.classes;
    const { readOnly, readWrite, writeOnly } = api.DeviceAttributeModifier;
    const int = value => api.Int.from(value);

    const range = (name, label, uom, min, max, initial) =>
        IntRangeDeviceAttribute.createInitialized(name, label, readWrite, uom, int(min), int(max), int(1), int(initial));
    const battery = () => IntDeviceAttribute.create('battery', 'Battery', readOnly, '%');

    const stimulatorAttributes = settings => {
        const limit = integerSetting(settings.softLimit, 100, 0, p.STRENGTH_MAX);

        return {
            strengthA: range('strengthA', 'Channel A intensity', undefined, 0, p.STRENGTH_MAX, 0),
            frequencyA: range('frequencyA', 'Channel A frequency', 'Hz', 1, 100, 100),
            pulseA: range('pulseA', 'Channel A pulse', '%', 0, p.PULSE_MAX, 100),
            limitA: range('limitA', 'Channel A limit', undefined, 0, p.STRENGTH_MAX, limit),
            strengthB: range('strengthB', 'Channel B intensity', undefined, 0, p.STRENGTH_MAX, 0),
            frequencyB: range('frequencyB', 'Channel B frequency', 'Hz', 1, 100, 100),
            pulseB: range('pulseB', 'Channel B pulse', '%', 0, p.PULSE_MAX, 100),
            limitB: range('limitB', 'Channel B limit', undefined, 0, p.STRENGTH_MAX, limit),
            ...Object.fromEntries(['A', 'B'].flatMap(channel => [
                [`pattern${channel}`, ListDeviceAttribute.createInitialized(
                    `pattern${channel}`,
                    `Channel ${channel} pattern`,
                    readWrite,
                    PATTERNS.map((pattern, index) => ({ key: int(index), value: pattern.name })),
                    int(0),
                )],
                // Shock: the channel stays silent and gives a short burst each time one is asked for
                [`mode${channel}`, ListDeviceAttribute.createInitialized(
                    `mode${channel}`,
                    `Channel ${channel} mode`,
                    readWrite,
                    [{ key: int(0), value: 'Standard' }, { key: int(1), value: 'Shock' }],
                    int(0),
                )],
                [`shock${channel}`, BoolDeviceAttribute.create(`shock${channel}`, `Channel ${channel} shock`, writeOnly)],
            ])),
            // Output off on both channels, intensities kept for when it is resumed
            paused: BoolDeviceAttribute.createInitialized('paused', 'Paused', readWrite, false),
            battery: battery(),
        };
    };

    // Resuming does not jump back to full output: the pulse comes back over this many 100 ms turns
    const RESUME_STEPS = 20;
    const SHOCK_MODE = 1;
    // How long one shock lasts
    const SHOCK_MS = 500;
    const CHANNELS = ['A', 'B'];

    /** For automations: both intensities to zero, on the devices that have two channels. */
    const stopOutput = device => ({
        id: 'stopOutput',
        label: 'Set both channels to zero',
        icon: 'mdi-stop',
        run: async () => {
            for (const channel of CHANNELS) {
                await device.setAttribute(`strength${channel}`, 0);
            }
        },
    });

    /** What the two stimulators share: pausing and resuming gradually, patterns, shock mode. */
    const stimulator = Base => class extends Base {
        /** The actions automations get besides changing each attribute. */
        getAutomation() {
            return {
                actions: [
                    {
                        id: 'shock',
                        label: 'Give a shock',
                        description: 'Half a second at the intensity of the channel, which is put in shock mode: '
                            + 'it stays silent between shocks.',
                        icon: 'mdi-flash',
                        params: [{
                            id: 'channel',
                            label: 'Channel',
                            type: 'choice',
                            options: [{ value: 'A', label: 'A' }, { value: 'B', label: 'B' }, { value: 'AB', label: 'A and B' }],
                        }],
                        replaces: ['shockA', 'shockB'],
                        run: async ({ channel }) => {
                            for (const name of CHANNELS.filter(candidate => channel.includes(candidate))) {
                                if (SHOCK_MODE !== this.attributes[`mode${name}`].value) {
                                    await this.setAttribute(`mode${name}`, SHOCK_MODE);
                                }
                                await this.setAttribute(`shock${name}`, true);
                            }
                        },
                    },
                    stopOutput(this),
                ],
            };
        }

        /**
         * What to play on a channel right now: { period, pulse } with pulse 1-100, or null for nothing.
         */
        output(channel, now = Date.now()) {
            if (true === this.attributes.paused.value || !(this.attributes[`strength${channel}`].value > 0)) {
                return null;
            }

            const steady = p.hzToPeriod(this.attributes[`frequency${channel}`].value);
            const setting = this.attributes[`pulse${channel}`].value;

            // Shock mode: silent, except for a short steady burst each time a shock is asked for
            if (SHOCK_MODE === this.attributes[`mode${channel}`].value) {
                return now < (this.dg.shockUntil?.[channel] ?? 0) && setting > 0 ? { period: steady, pulse: setting } : null;
            }

            const step = patternStep(this.attributes[`pattern${channel}`].value, this.dg.position?.[channel] ?? 0);
            const pulse = Math.round(setting * ((step?.level ?? 100) / 100) * (this.dg.gain ?? 1));

            return pulse > 0 ? { period: step?.period ?? steady, pulse } : null;
        }

        /** To call once per 100 ms turn. */
        advance() {
            if (true === this.attributes.paused.value) {
                return;
            }

            if ((this.dg.gain ?? 1) < 1) {
                this.dg.gain = Math.min(1, this.dg.gain + 1 / RESUME_STEPS);
            }

            this.dg.position ??= { A: 0, B: 0 };
            for (const channel of CHANNELS) {
                this.dg.position[channel] += 1;
            }
        }

        /** Handles the settings both stimulators share. @returns whether the name was one of them */
        applyShared(name, value, now = Date.now()) {
            const channel = name.slice(-1);

            if ('paused' === name) {
                if (!value && true === this.attributes.paused.value) {
                    this.dg.gain = 0;
                }
                this.attributes.paused.value = value;
                return true;
            }

            if (name.startsWith('pattern')) {
                this.attributes[name].value = int(value);
                // A pattern starts from its beginning
                this.dg.position = { A: 0, B: 0, ...this.dg.position, [channel]: 0 };
                return true;
            }

            if (name.startsWith('mode')) {
                // Back from shock mode the output does not jump to full: it comes back gradually
                if (SHOCK_MODE !== value && SHOCK_MODE === this.attributes[name].value) {
                    this.dg.gain = 0;
                }
                this.attributes[name].value = int(value);
                this.dg.shockUntil = { ...this.dg.shockUntil, [channel]: 0 };
                return true;
            }

            if (name.startsWith('shock')) {
                // Only means something in shock mode, and never gets through a pause
                if (true === value && SHOCK_MODE === this.attributes[`mode${channel}`].value
                    && true !== this.attributes.paused.value) {
                    this.dg.shockUntil = { ...this.dg.shockUntil, [channel]: now + SHOCK_MS };
                }
                return true;
            }

            return false;
        }
    };

    /** What every DG-LAB device shares: the link, the 100 ms loop, the battery, a safe shutdown. */
    class DgLabDevice extends BleDevice {
        constructor(deviceInfo, peripheral, attributes, link, eventEmitter, logger) {
            super(deviceInfo, peripheral, attributes, {}, eventEmitter, logger);

            // Not enumerable: none of this is to be sent to clients along with the device
            Object.defineProperties(this, {
                link: { value: link },
                dg: { value: { timer: null, busy: false, closed: false } },
                // A lost link is not picked up where it was left: the device is dropped, found
                // again by the scan and set up from scratch, with its outputs at zero
                onLinkLost: {
                    value: () => {
                        if (!this.dg.closed) {
                            this.logger.info('Connection lost, closing the device');
                            this.close().catch(e => this.logger.warn(`Error while closing: ${messageOf(e)}`));
                        }
                    },
                },
            });

            peripheral.on('disconnect', this.onLinkLost);
        }

        /** Called once by the provider, right after the device is created. */
        async init() {
            await this.setUp();

            if (this.link.has(BATTERY) && undefined !== this.attributes.battery) {
                const onBattery = data => {
                    if (data.length >= 1 && data[0] <= 100) {
                        this.changed('battery', int(data[0]));
                    }
                };

                try {
                    onBattery(await this.link.read(BATTERY));
                    await this.link.subscribe(BATTERY, onBattery);
                } catch (e) {
                    this.logger.debug(`Battery level not available: ${messageOf(e)}`);
                }
            }
        }

        async setAttribute(name, value) {
            const attribute = this.attributes[name];

            if (undefined === attribute) {
                throw new Error(`Unknown attribute '${name}'`);
            }
            if (readOnly === attribute.modifier) {
                throw new Error(`Attribute '${name}' cannot be changed`);
            }

            let parsed = value;

            if ('string' === typeof value) {
                parsed = 'bool' === attribute.getType() ? ('1' === value || 'true' === value) : Number(value);
            }

            if ('number' === typeof parsed) {
                const min = attribute.min ?? Number.NEGATIVE_INFINITY;
                const max = attribute.max ?? Number.POSITIVE_INFINITY;

                if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
                    throw new Error(`'${value}' is not a valid value for '${name}'`);
                }
            } else if ('boolean' !== typeof parsed) {
                throw new Error(`'${value}' is not a valid value for '${name}'`);
            }

            if ('bool' === attribute.getType() !== ('boolean' === typeof parsed)) {
                throw new Error(`'${value}' is not a valid value for '${name}'`);
            }

            if ('list' === attribute.getType() && !attribute.isValidValue(parsed)) {
                throw new Error(`'${value}' is not a valid value for '${name}'`);
            }

            await this.apply(name, parsed);
            this.updateLastRefresh();

            return this.attributes[name].value ?? parsed;
        }

        /** Stores a value reported by the device and tells clients when it differs. */
        changed(name, value) {
            this.report({ [name]: value });
        }

        /** Same for several values at once: clients are told once. */
        report(values) {
            let different = false;

            for (const [name, value] of Object.entries(values)) {
                const attribute = this.attributes[name];

                if (undefined !== attribute && attribute.value !== value) {
                    attribute.value = value;
                    different = true;
                }
            }

            if (different) {
                this.updateLastRefresh();
            }
        }

        startLoop() {
            this.dg.timer = setInterval(() => {
                // A write still under way: this turn is skipped instead of queueing frames
                if (this.dg.busy || this.dg.closed) {
                    return;
                }

                this.dg.busy = true;
                this.tick()
                    .catch(e => this.logger.debug(`Write failed: ${messageOf(e)}`))
                    .finally(() => { this.dg.busy = false; });
            }, TICK_MS);
        }

        async doClose() {
            this.dg.closed = true;
            clearInterval(this.dg.timer);
            this.getPeripheral().off('disconnect', this.onLinkLost);

            if ('connected' === this.getPeripheral().state) {
                try {
                    await this.shutDown();
                } catch (e) {
                    this.logger.warn(`Could not switch the outputs off before disconnecting: ${messageOf(e)}`);
                }
            }

            this.link.close();
            await super.doClose();
        }

        /* To override ------------------------------------------------- */

        /** First commands after connecting. */
        async setUp() { /* nothing by default */ }

        /** What is sent every 100 ms, for the devices that start the loop. */
        async tick() { /* nothing by default */ }

        /** Applies a checked value to a writable attribute. */
        async apply(name, value) {
            this.attributes[name].value = value;
        }

        /** Outputs off, before the connection is given up. */
        async shutDown() { /* nothing by default */ }
    }

    /* ------------------------------------------------------------ Coyote 3.0 */

    class DgLabCoyote3Device extends stimulator(DgLabDevice) {
        static attributes(settings) {
            return stimulatorAttributes(settings);
        }

        constructor(deviceInfo, peripheral, attributes, link, eventEmitter, logger, settings) {
            super(deviceInfo, peripheral, attributes, link, eventEmitter, logger);

            Object.defineProperty(this, 'coyote', {
                value: {
                    frequencyBalance: integerSetting(settings.frequencyBalance, 160, 0, 255),
                    intensityBalance: integerSetting(settings.intensityBalance, 0, 0, 255),
                    // Intensities asked for and not confirmed by the device yet; both are forced
                    // to zero when connecting, whatever the device was left at
                    pending: { A: 0, B: 0 },
                    awaiting: null,
                    sequence: 0,
                },
            });
        }

        async setUp() {
            await this.link.subscribe(NOTIFY, data => this.onNotify(data));
            await this.sendLimits();
            this.startLoop();
        }

        async sendLimits() {
            await this.link.write(WRITE, p.v3BF({
                limitA: this.attributes.limitA.value,
                limitB: this.attributes.limitB.value,
                frequencyBalanceA: this.coyote.frequencyBalance,
                frequencyBalanceB: this.coyote.frequencyBalance,
                intensityBalanceA: this.coyote.intensityBalance,
                intensityBalanceB: this.coyote.intensityBalance,
            }));
        }

        /** The next B0 frame; kept apart from the write so it can be checked on its own. */
        nextFrame(now = Date.now()) {
            const state = this.coyote;
            const frame = {};

            if (null !== state.awaiting && now - state.awaiting.at > ACK_TIMEOUT_MS) {
                state.awaiting = null;
            }

            // One intensity change at a time: the next waits for the device to confirm this one
            if (null === state.awaiting && (null !== state.pending.A || null !== state.pending.B)) {
                state.sequence = state.sequence >= SEQUENCE_MAX ? 1 : state.sequence + 1;
                state.awaiting = { sequence: state.sequence, at: now, A: state.pending.A, B: state.pending.B };
                frame.sequence = state.sequence;

                if (null !== state.pending.A) {
                    frame.modeA = p.V3_ABSOLUTE;
                    frame.strengthA = state.pending.A;
                }
                if (null !== state.pending.B) {
                    frame.modeB = p.V3_ABSOLUTE;
                    frame.strengthB = state.pending.B;
                }
            }

            frame.a = this.wave('A', now);
            frame.b = this.wave('B', now);

            return p.v3B0(frame);
        }

        wave(channel, now) {
            const output = this.output(channel, now);

            // Nothing to output: the channel gets no pulse data at all
            return null === output ? null : p.v3Steady(output.period, output.pulse);
        }

        async tick() {
            await this.link.write(WRITE, this.nextFrame());
            this.advance();
        }

        onNotify(data) {
            const message = p.v3ParseB1(data);

            if (undefined === message) {
                return;
            }

            const state = this.coyote;
            const { awaiting } = state;

            if (null !== awaiting && 0 !== message.sequence && message.sequence === awaiting.sequence) {
                // Confirmed, unless another value was asked for in the meantime
                for (const channel of ['A', 'B']) {
                    if (state.pending[channel] === awaiting[channel]) {
                        state.pending[channel] = null;
                    }
                }
                state.awaiting = null;
            }

            // What the device really applies (its limit and its wheels have the last word)
            for (const channel of ['A', 'B']) {
                if (null === state.pending[channel]) {
                    this.changed(`strength${channel}`, int(message[`strength${channel}`]));
                }
            }
        }

        async apply(name, value) {
            if (this.applyShared(name, value)) {
                return;
            }

            const channel = name.slice(-1);

            if (name.startsWith('strength')) {
                const allowed = Math.min(value, this.attributes[`limit${channel}`].value);

                this.attributes[name].value = int(allowed);
                this.coyote.pending[channel] = allowed;
                return;
            }

            this.attributes[name].value = int(value);

            if (name.startsWith('limit')) {
                if (this.attributes[`strength${channel}`].value > value) {
                    this.attributes[`strength${channel}`].value = int(value);
                    this.coyote.pending[channel] = value;
                }
                await this.sendLimits();
            }
        }

        async shutDown() {
            await this.link.write(WRITE, p.v3B0({ sequence: 1, modeA: p.V3_ABSOLUTE, modeB: p.V3_ABSOLUTE }));
        }
    }

    /* ------------------------------------------------------------ Coyote 2.0 */

    class DgLabCoyote2Device extends stimulator(DgLabDevice) {
        static attributes(settings) {
            return stimulatorAttributes(settings);
        }

        async setUp() {
            // Whatever the device was left at, it starts from zero
            await this.sendStrength();
            await this.link.subscribe(V2_STRENGTH, data => this.onStrength(data));
            this.startLoop();
        }

        async sendStrength() {
            await this.link.write(V2_STRENGTH, p.v2Strength(
                this.attributes.strengthA.value * p.V2_STRENGTH_STEP,
                this.attributes.strengthB.value * p.V2_STRENGTH_STEP,
            ));
        }

        // The wheels of the device change the intensity too
        onStrength(data) {
            const message = p.v2ParseStrength(data);

            if (undefined === message) {
                return;
            }

            let overLimit = false;

            for (const [channel, raw] of [['A', message.rawA], ['B', message.rawB]]) {
                const strength = Math.min(p.STRENGTH_MAX, Math.round(raw / p.V2_STRENGTH_STEP));
                const limit = this.attributes[`limit${channel}`].value;

                overLimit = overLimit || strength > limit;
                this.changed(`strength${channel}`, int(Math.min(strength, limit)));
            }

            if (overLimit) {
                // The 2.0 has no limit of its own: it is enforced from here
                this.sendStrength().catch(e => this.logger.warn(`Could not bring the intensity back under the limit: ${messageOf(e)}`));
            }
        }

        waveBytes(channel) {
            const output = this.output(channel);

            if (null === output) {
                return null;
            }

            const { x, y } = p.v2XY(output.period);

            return p.v2Wave(x, y, p.v2Width(output.pulse));
        }

        // Each set of pulse data is played for 0.1 s, then the device stops by itself
        async tick() {
            const a = this.waveBytes('A');
            const b = this.waveBytes('B');

            if (null !== a) {
                await this.link.write(V2_WAVE_A, a);
            }
            if (null !== b) {
                await this.link.write(V2_WAVE_B, b);
            }
            this.advance();
        }

        async apply(name, value) {
            if (this.applyShared(name, value)) {
                return;
            }

            const channel = name.slice(-1);

            if (name.startsWith('strength')) {
                this.attributes[name].value = int(Math.min(value, this.attributes[`limit${channel}`].value));
                await this.sendStrength();
                return;
            }

            this.attributes[name].value = int(value);

            if (name.startsWith('limit') && this.attributes[`strength${channel}`].value > value) {
                this.attributes[`strength${channel}`].value = int(value);
                await this.sendStrength();
            }
        }

        async shutDown() {
            await this.link.write(V2_STRENGTH, p.v2Strength(0, 0));
        }
    }

    /* ------------------------------------------------------------ Opossum */

    class DgLabOpossumDevice extends DgLabDevice {
        getAutomation() {
            return { actions: [stopOutput(this)] };
        }

        static attributes() {
            return {
                strengthA: range('strengthA', 'Channel A intensity', undefined, 0, p.STRENGTH_MAX, 0),
                vibrationA: range('vibrationA', 'Channel A vibration', '%', 0, p.PULSE_MAX, 100),
                strengthB: range('strengthB', 'Channel B intensity', undefined, 0, p.STRENGTH_MAX, 0),
                vibrationB: range('vibrationB', 'Channel B vibration', '%', 0, p.PULSE_MAX, 100),
                // Vibration off on both channels, intensities kept
                paused: BoolDeviceAttribute.createInitialized('paused', 'Paused', readWrite, false),
                buttons: StrDeviceAttribute.createInitialized('buttons', 'Buttons held', readOnly, ''),
                battery: battery(),
            };
        }

        async setUp() {
            await this.link.subscribe(NOTIFY, data => this.onNotify(data));
            await this.link.write(WRITE, p.opossumReporting(true));
            await this.link.write(WRITE, p.opossumB3(0, 0));
            this.startLoop();
        }

        onNotify(data) {
            const strengths = p.opossumParseB3(data);

            if (undefined !== strengths) {
                this.report({
                    strengthA: int(Math.min(p.STRENGTH_MAX, strengths.strengthA)),
                    strengthB: int(Math.min(p.STRENGTH_MAX, strengths.strengthB)),
                });
                // The display of the controller only follows when told to
                this.link.write(WRITE, p.opossumB2(this.attributes.strengthA.value, this.attributes.strengthB.value))
                    .catch(e => this.logger.debug(`Could not update the display: ${messageOf(e)}`));
                return;
            }

            const buttons = p.opossumParseButtons(data);

            if (undefined !== buttons) {
                this.changed('buttons', buttons.join(', '));
            }
        }

        async tick() {
            const playing = true !== this.attributes.paused.value;

            await this.link.write(WRITE, p.opossumB0(
                playing && this.attributes.strengthA.value > 0 ? this.attributes.vibrationA.value : 0,
                playing && this.attributes.strengthB.value > 0 ? this.attributes.vibrationB.value : 0,
            ));
        }

        async apply(name, value) {
            if ('paused' === name) {
                this.attributes.paused.value = value;
                return;
            }

            this.attributes[name].value = int(value);

            if (name.startsWith('strength')) {
                await this.link.write(WRITE, 'strengthA' === name ? p.opossumB3(value, null) : p.opossumB3(null, value));
            }
        }

        async shutDown() {
            await this.link.write(WRITE, p.opossumB3(0, 0));
        }
    }

    /* ------------------------------------------------------------ Civet */

    class DgLabCivetDevice extends DgLabDevice {
        static attributes() {
            return {
                pressure: FloatDeviceAttribute.create('pressure', 'Pressure', readOnly, 'kPa'),
                // The pressures that count as 0 % and 100 %
                rangeMin: range('rangeMin', 'Pressure range, low', 'kPa', 0, p.CIVET_RANGE_MAX, 0),
                rangeMax: range('rangeMax', 'Pressure range, high', 'kPa', 0, p.CIVET_RANGE_MAX, 20),
                pressurePercent: IntDeviceAttribute.createInitialized('pressurePercent', 'Pressure level', readOnly, '%', int(0)),
                arousal: IntDeviceAttribute.createInitialized('arousal', 'Arousal', readOnly, '%', int(0)),
                resetPressure: BoolDeviceAttribute.create('resetPressure', 'Set pressure to zero', writeOnly),
                flipDisplay: BoolDeviceAttribute.createInitialized('flipDisplay', 'Flip display', readWrite, false),
                battery: battery(),
            };
        }

        async setUp() {
            Object.defineProperty(this, 'arousalState', { value: p.civetArousalStart(), writable: true });

            await this.link.subscribe(NOTIFY, data => {
                const pressure = p.civetParsePressure(data);

                if (undefined !== pressure) {
                    this.onPressure(pressure);
                }
            });
            await this.link.write(WRITE, p.civetReporting(true));
        }

        onPressure(pressure, now = Date.now()) {
            const min = this.attributes.rangeMin.value;
            const max = this.attributes.rangeMax.value;

            this.arousalState = p.civetArousalStep(this.arousalState, pressure, now, max - min);
            this.report({
                pressure: api.Float.from(pressure),
                pressurePercent: int(p.civetPercent(pressure, min, max)),
                arousal: int(Math.round(this.arousalState.level)),
            });
        }

        async apply(name, value) {
            // The two ends of the range never cross
            if ('rangeMin' === name) {
                this.attributes.rangeMin.value = int(Math.min(value, this.attributes.rangeMax.value - 1));
                return;
            }
            if ('rangeMax' === name) {
                this.attributes.rangeMax.value = int(Math.max(value, this.attributes.rangeMin.value + 1));
                return;
            }

            if ('resetPressure' === name) {
                if (true === value) {
                    await this.link.write(WRITE, p.civetResetPressure());
                }
                return;
            }

            if ('flipDisplay' === name) {
                await this.link.write(WRITE, p.civetOrientation(true === value ? 3 : 1));
                this.attributes.flipDisplay.value = true === value;
            }
        }

        async shutDown() {
            await this.link.write(WRITE, p.civetReporting(false));
        }
    }

    /* ------------------------------------------------------------ Pawprint */

    class DgLabPawprintDevice extends DgLabDevice {
        static attributes() {
            return {
                pressed: BoolDeviceAttribute.createInitialized('pressed', 'Button pressed', readOnly, false),
                acceleration: IntDeviceAttribute.create('acceleration', 'Acceleration', readOnly, undefined),
                angleX: IntDeviceAttribute.create('angleX', 'Angle X', readOnly, '°'),
                angleY: IntDeviceAttribute.create('angleY', 'Angle Y', readOnly, '°'),
                angleZ: IntDeviceAttribute.create('angleZ', 'Angle Z', readOnly, '°'),
                voltage: FloatDeviceAttribute.create('voltage', 'External voltage', readOnly, 'V'),
                light: ListDeviceAttribute.createInitialized(
                    'light',
                    'Shoulder lights',
                    readWrite,
                    p.COLORS.map((name, index) => ({ key: int(index), value: name })),
                    int(0),
                ),
                battery: battery(),
            };
        }

        async setUp() {
            await this.link.subscribe(NOTIFY, data => this.onNotify(data));
            // Without this command right after connecting the sensor disconnects
            await this.link.write(WRITE, p.pawprintRawMode());
        }

        onNotify(data) {
            const message = p.pawprintParse(data);

            if (undefined === message) {
                return;
            }

            if ('status' === message.type) {
                if (message.battery <= 100) {
                    this.changed('battery', int(message.battery));
                }
                return;
            }

            this.report({
                pressed: message.pressed,
                acceleration: int(message.acceleration),
                angleX: int(message.angleX),
                angleY: int(message.angleY),
                angleZ: int(message.angleZ),
                voltage: api.Float.from(message.voltage),
            });
        }

        async apply(name, value) {
            if ('light' === name) {
                await this.link.write(WRITE, p.pawprintLight(value));
                this.attributes.light.value = int(value);
            }
        }

        async shutDown() {
            await this.link.write(WRITE, p.pawprintNoTrigger());
        }
    }

    return {
        coyote3: DgLabCoyote3Device,
        coyote2: DgLabCoyote2Device,
        opossum: DgLabOpossumDevice,
        civet: DgLabCivetDevice,
        pawprint: DgLabPawprintDevice,
    };
};
