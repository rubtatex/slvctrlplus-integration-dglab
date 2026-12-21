/**
 * Byte encoders and decoders for the DG-LAB Bluetooth protocols.
 * Source: https://github.com/dungeonlab-open/dglab-bluetooth-protocol
 *
 * Pure functions only, so they can be checked against the examples of the documentation
 * without any hardware (see test/protocol.test.js).
 */

export const STRENGTH_MAX = 200;
export const PULSE_MAX = 100;
export const PERIOD_MIN = 10;
export const PERIOD_MAX = 1000;

/** Bluetooth names the devices advertise. */
export const KINDS = {
    coyote3: { names: ['47L121000'], label: 'DG-LAB Coyote 3.0' },
    coyote2: { names: ['D-LAB ESTIM01'], label: 'DG-LAB Coyote 2.0' },
    pawprint: { names: ['47L120300', '47L120100'], label: 'DG-LAB Pawprint' },
    civet: { names: ['47L124000'], label: 'DG-LAB Civet' },
    opossum: { names: ['47L127000'], label: 'DG-LAB Opossum' },
};

export const kindOfName = name => {
    if ('string' !== typeof name) {
        return undefined;
    }

    const trimmed = name.trim();

    return Object.keys(KINDS).find(kind => KINDS[kind].names.includes(trimmed));
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, Math.round(value)));

/** Pulses per second (1-100) to the 10-1000 "frequency" value of the documentation (a period in ms). */
export const hzToPeriod = hz => clamp(1000 / Math.max(1, hz), PERIOD_MIN, PERIOD_MAX);

/* ---------------------------------------------------------------- Coyote 3.0 */

/** The 10-1000 input value to the 10-240 byte the Coyote 3.0 expects. */
export const v3Frequency = period => {
    if (period >= 10 && period <= 100) {
        return Math.trunc(period);
    }
    if (period >= 101 && period <= 600) {
        return Math.trunc((period - 100) / 5 + 100);
    }
    if (period >= 601 && period <= 1000) {
        return Math.trunc((period - 600) / 10 + 200);
    }
    return 10;
};

export const V3_UNCHANGED = 0b00;
export const V3_INCREASE = 0b01;
export const V3_DECREASE = 0b10;
export const V3_ABSOLUTE = 0b11;

// What the documentation sends for a channel that must stay silent: an out-of-range pulse
// intensity makes the device discard the four pairs of that channel
const V3_SILENT = { frequencies: [0, 0, 0, 0], intensities: [0, 0, 0, 101] };

/**
 * B0, 20 bytes, every 100 ms.
 * @param {{sequence?: number, modeA?: number, modeB?: number, strengthA?: number, strengthB?: number,
 *   a?: {frequencies: number[], intensities: number[]} | null,
 *   b?: {frequencies: number[], intensities: number[]} | null}} frame a / b: four raw frequency
 *   bytes (10-240) and four pulse intensities (0-100); null or missing keeps the channel silent
 */
export const v3B0 = ({ sequence = 0, modeA = V3_UNCHANGED, modeB = V3_UNCHANGED, strengthA = 0, strengthB = 0, a = null, b = null }) => {
    const channelA = a ?? V3_SILENT;
    const channelB = b ?? V3_SILENT;

    return Buffer.from([
        0xB0,
        ((sequence & 0x0F) << 4) | ((modeA & 0b11) << 2) | (modeB & 0b11),
        strengthA & 0xFF,
        strengthB & 0xFF,
        ...channelA.frequencies,
        ...channelA.intensities,
        ...channelB.frequencies,
        ...channelB.intensities,
    ]);
};

/** Four identical 25 ms slots: a steady pulse at one frequency and one intensity. */
export const v3Steady = (period, pulse) => ({
    frequencies: new Array(4).fill(v3Frequency(period)),
    intensities: new Array(4).fill(clamp(pulse, 0, PULSE_MAX)),
});

/** BF, 7 bytes: soft limits, frequency balance, intensity balance. To send after every connection. */
export const v3BF = ({ limitA, limitB, frequencyBalanceA, frequencyBalanceB, intensityBalanceA, intensityBalanceB }) => Buffer.from([
    0xBF,
    clamp(limitA, 0, STRENGTH_MAX),
    clamp(limitB, 0, STRENGTH_MAX),
    clamp(frequencyBalanceA, 0, 255),
    clamp(frequencyBalanceB, 0, 255),
    clamp(intensityBalanceA, 0, 255),
    clamp(intensityBalanceB, 0, 255),
]);

/** B1: the intensities the device really applies. */
export const v3ParseB1 = data => (data.length >= 4 && 0xB1 === data[0]
    ? { sequence: data[1], strengthA: data[2], strengthB: data[3] }
    : undefined);

/* ---------------------------------------------------------------- Coyote 2.0 */

// The device value is seven times the number shown in the official app
export const V2_STRENGTH_STEP = 7;
export const V2_STRENGTH_RAW_MAX = 2047;
// Wider pulses than 100 µs (Z > 20) sting, says the documentation
export const V2_WIDTH_MAX = 20;

const uint24le = value => Buffer.from([value & 0xFF, (value >> 8) & 0xFF, (value >> 16) & 0xFF]);

/** PWM_AB2: bits 21-11 channel A, bits 10-0 channel B (raw 0-2047), sent low byte first. */
export const v2Strength = (rawA, rawB) => uint24le(
    (clamp(rawA, 0, V2_STRENGTH_RAW_MAX) << 11) | clamp(rawB, 0, V2_STRENGTH_RAW_MAX),
);

export const v2ParseStrength = data => {
    if (data.length < 3) {
        return undefined;
    }

    const value = data[0] | (data[1] << 8) | (data[2] << 16);

    return { rawA: (value >> 11) & 0x7FF, rawB: value & 0x7FF };
};

/** PWM_A34 / PWM_B34: bits 19-15 Z (width), 14-5 Y (pause, ms), 4-0 X (pulses), low byte first. */
export const v2Wave = (x, y, z) => uint24le(
    (clamp(z, 0, 31) << 15) | (clamp(y, 0, 1023) << 5) | clamp(x, 0, 31),
);

/** X and Y for a 10-1000 frequency value, with the ratio the documentation recommends. */
export const v2XY = period => {
    const frequency = clamp(period, PERIOD_MIN, PERIOD_MAX);
    const x = Math.min(31, Math.max(1, Math.floor(Math.sqrt(frequency / 1000) * 15)));

    return { x, y: Math.min(1023, frequency - x) };
};

/** A 0-100 pulse intensity to a pulse width: Z * 5 µs is roughly the Coyote 3.0 intensity. */
export const v2Width = pulse => clamp(clamp(pulse, 0, PULSE_MAX) / 5, 0, V2_WIDTH_MAX);

/* ---------------------------------------------------------------- Shared by the accessories */

export const COLORS = ['Off', 'Yellow', 'Red', 'Purple', 'Blue', 'Cyan', 'Green', 'White'];

const padded = (bytes, length) => Buffer.concat([Buffer.from(bytes), Buffer.alloc(length)], length);

/* ---------------------------------------------------------------- Civet (edging sensor) */

/** 50, 17 bytes: indicator colour, start (D0) or stop (00) pressure reports. */
export const civetReporting = (enabled, color = 1) => padded([0x50, color, enabled ? 0xD0 : 0x00], 17);

/** 66, 13 bytes: sets the current pressure as zero. */
export const civetResetPressure = () => Buffer.from('66000000000000000000000002', 'hex');

/** 66, 13 bytes: display orientation, 1 or 3. */
export const civetOrientation = orientation => Buffer.from([0x66, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3 === orientation ? 3 : 1, 0, 0]);

/** D0: pressure in kPa, a signed 16-bit value in hundredths at bytes 8-9, low byte first. */
export const civetParsePressure = data => (data.length >= 10 && 0xD0 === data[0]
    ? data.readInt16LE(8) / 100
    : undefined);

// Upper end offered for the pressure range, in kPa
export const CIVET_RANGE_MAX = 50;

/** Where a pressure sits in a range, 0-100. */
export const civetPercent = (pressure, min, max) => (max > min ? clamp(((pressure - min) / (max - min)) * 100, 0, 100) : 0);

// Arousal is not something the sensor reports: it is worked out here, the way edging sensors
// usually do it. The pressure is compared with its own recent average; what rises above it
// (a contraction) adds up, and the total fades with time.
const AROUSAL_BASELINE_SECONDS = 10;
const AROUSAL_HALF_LIFE_SECONDS = 10;
// Longest gap between two readings that still counts as continuous
const AROUSAL_MAX_STEP_SECONDS = 1;

export const civetArousalStart = () => ({ baseline: null, level: 0, at: null });

/**
 * @param {{baseline: number | null, level: number, at: number | null}} state
 * @param {number} pressure kPa
 * @param {number} now ms
 * @param {number} span width of the pressure range, kPa: a rise of the whole range held for one
 *   second is worth 100 %
 */
export const civetArousalStep = (state, pressure, now, span) => {
    if (null === state.baseline || null === state.at) {
        return { baseline: pressure, level: 0, at: now };
    }

    const seconds = Math.min(AROUSAL_MAX_STEP_SECONDS, Math.max(0, (now - state.at) / 1000));
    const rise = Math.max(0, pressure - state.baseline);
    const faded = state.level * 0.5 ** (seconds / AROUSAL_HALF_LIFE_SECONDS);
    const follow = 1 - Math.exp(-seconds / AROUSAL_BASELINE_SECONDS);

    return {
        baseline: state.baseline + (pressure - state.baseline) * follow,
        level: Math.min(100, faded + (span > 0 ? (rise / span) * 100 * seconds : 0)),
        at: now,
    };
};

/* ---------------------------------------------------------------- Opossum (vibration controller) */

/** 50, 3 bytes: indicator colour, button reports on or off. */
export const opossumReporting = (enabled, color = 1) => Buffer.from([0x50, color, enabled ? 1 : 0]);

/** B0, 20 bytes, every 100 ms: four 25 ms vibration levels (0-100) per channel. */
export const opossumB0 = (a, b) => Buffer.from([
    0xB0, 0, 0, 0, 0, 0, 0, 0,
    ...new Array(4).fill(clamp(a, 0, PULSE_MAX)),
    0, 0, 0, 0,
    ...new Array(4).fill(clamp(b, 0, PULSE_MAX)),
]);

/** B3, 3 bytes: channel intensities 0-200; null leaves a channel as it is (FF). */
export const opossumB3 = (a, b) => Buffer.from([
    0xB3,
    null === a ? 0xFF : clamp(a, 0, STRENGTH_MAX),
    null === b ? 0xFF : clamp(b, 0, STRENGTH_MAX),
]);

/** B2: what the display of the controller shows, to send after every B3 message. */
export const opossumB2 = (a, b) => Buffer.concat([
    Buffer.from('B2FFFF00FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF0809', 'hex'),
    Buffer.from([clamp(a, 0, STRENGTH_MAX), clamp(b, 0, STRENGTH_MAX)]),
]);

export const opossumParseB3 = data => (data.length >= 3 && 0xB3 === data[0]
    ? { strengthA: data[1], strengthB: data[2] }
    : undefined);

const OPOSSUM_BUTTONS = [
    [0, 'SEL_1'], [1, 'SEL_2'], [2, 'HOME'], [8, 'Up'], [9, 'Down'], [10, 'Left'], [11, 'Right'],
    [12, 'B'], [13, 'A'], [14, 'G'], [15, 'D'],
];

/**
 * D0: names of the buttons held down. The documentation gives bit offsets but not the byte
 * order of the two-byte mask; it is read low byte first here.
 */
export const opossumParseButtons = data => {
    if (data.length < 4 || 0xD0 !== data[0]) {
        return undefined;
    }

    const mask = data.readUInt16LE(2);

    return OPOSSUM_BUTTONS.filter(([bit]) => 0 !== (mask & (1 << bit))).map(([, name]) => name);
};

/* ---------------------------------------------------------------- Pawprint (button sensor) */

/** 50, 17 bytes, raw mode: the sensor reports its readings every 100 ms. */
export const pawprintRawMode = (color = 1) => padded([0x50, color, 0xD0, 0x01], 17);

/** 50, 17 bytes, no trigger: nothing is reported. */
export const pawprintNoTrigger = (color = 1) => padded([0x50, color, 0x00], 17);

/** 70: steady shoulder-light colour (0 = off … 7 = white). */
export const pawprintLight = color => Buffer.from([0x70, clamp(color, 0, 7)]);

/** External voltage byte to volts, as the documentation converts it. */
export const pawprintVoltage = input => (input <= 232 ? Math.round(Math.round(input / 8) * 0.07 * 100) / 100 : 2.1);

export const pawprintParse = data => {
    if (data.length >= 4 && 0x51 === data[0]) {
        return { type: 'status', color: data[1], deviceType: data[2], battery: data[3] };
    }

    if (data.length >= 9 && 0xD0 === data[0]) {
        return {
            type: 'readings',
            color: data[1],
            pressed: 0 !== data[3],
            acceleration: data[4],
            angleX: data.readInt8(5),
            angleY: data.readInt8(6),
            angleZ: data.readInt8(7),
            voltage: pawprintVoltage(data[8]),
        };
    }

    return undefined;
};
