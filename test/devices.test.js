// Run with: node --test
//
// Drives the device classes against a simulated Bluetooth peripheral, on top of the real classes
// of a built SlvCtrl+ server. Looked for next to this folder, or where SLVCTRLPLUS_SERVER points;
// skipped when there is none.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import setup from '../index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = process.env.SLVCTRLPLUS_SERVER ?? path.resolve(here, '../../slvctrlplus-server-main');
const apiFile = path.join(serverRoot, 'dist/integration/integrationApi.js');
const skip = existsSync(apiFile) ? false : `no built SlvCtrl+ server at ${serverRoot}`;

const hex = buffer => buffer.toString('hex').toUpperCase();
const sleep = async ms => new Promise(resolve => { setTimeout(resolve, ms); });

class FakeCharacteristic extends EventEmitter {
    constructor(uuid, properties, readValue) {
        super();
        this.uuid = uuid;
        this.properties = properties;
        this.readValue = readValue;
        this.written = [];
        this.subscribed = false;
    }

    async writeAsync(buffer) { this.written.push(hex(buffer)); }

    async readAsync() { return this.readValue; }

    async subscribeAsync() { this.subscribed = true; }
}

class FakePeripheral extends EventEmitter {
    constructor(localName, services) {
        super();
        this.id = 'aabbccddeeff';
        this.rssi = -50;
        this.state = 'disconnected';
        this.advertisement = { localName, serviceUuids: [] };
        this.services = services;
    }

    async connectAsync() { this.state = 'connected'; }

    async disconnectAsync() { this.state = 'disconnected'; }

    async updateRssiAsync() { return this.rssi; }

    cancelConnect() { this.state = 'disconnected'; }

    async discoverAllServicesAndCharacteristicsAsync() {
        return { services: this.services, characteristics: this.services.flatMap(service => service.characteristics) };
    }
}

// Long UUIDs on purpose: this is how some Bluetooth stacks report 16-bit ones
const long = short => `0000${short}00001000800000805f9b34fb`;

const v3Peripheral = name => {
    const write = new FakeCharacteristic(long('150a'), ['write']);
    const notify = new FakeCharacteristic('150b', ['notify']);
    const battery = new FakeCharacteristic('1500', ['read', 'notify'], Buffer.from([87]));

    return {
        write,
        notify,
        peripheral: new FakePeripheral(name, [
            { uuid: long('180c'), characteristics: [write, notify] },
            { uuid: '180a', characteristics: [battery] },
        ]),
    };
};

const createProvider = async settings => {
    const { integrationApiBase, createDeviceTypeRegistrar } = await import(pathToFileURL(apiFile).href);
    const { default: ObjectDiscriminator } = await import(pathToFileURL(path.join(serverRoot, 'dist/serialization/discriminator/objectDiscriminator.js')).href);
    const discriminator = new ObjectDiscriminator([]);
    const register = createDeviceTypeRegistrar(discriminator);
    const logger = { info() {}, warn() {}, debug() {}, trace() {}, error() {}, child() { return logger; } };
    const types = new Map();
    const persisted = [];

    const registration = setup({
        ...integrationApiBase,
        logger,
        deviceManager: {},
        bleObserver: {},
        knownDeviceRegistry: {
            resolve: (id, type, provider, name) => ({ id, type, provider, name }),
            persist: device => persisted.push(device),
        },
        dateFactory: { now: () => new Date() },
        eventEmitterFactory: { create: () => new EventEmitter() },
        registerDeviceType: (name, deviceClass) => {
            types.set(name, deviceClass);
            register(name, deviceClass);
        },
    });

    return { provider: registration.createProvider(settings), types, persisted, discriminator };
};

test('the integration registers one type per device', { skip }, async () => {
    const { types } = await createProvider({});

    assert.deepEqual([...types.keys()].sort(), ['dgLabCivet', 'dgLabCoyote2', 'dgLabCoyote3', 'dgLabOpossum', 'dgLabPawprint']);
});

test('it only wants DG-LAB peripherals', { skip }, async () => {
    const { provider } = await createProvider({});
    const interest = provider.createScanInterest();

    assert.equal(interest.serviceUuids, null);
    assert.equal(interest.matches({ advertisement: { localName: '47L121000' } }), true);
    assert.equal(interest.matches({ advertisement: { localName: 'LVS-Hush' } }), false);
    // Announces nothing about itself: it may be one whose name did not come through
    assert.equal(interest.matches({ id: 'x', advertisement: {} }), true);
    assert.equal(interest.matches({ id: 'y', advertisement: { manufacturerData: Buffer.from('4c00', 'hex') } }), false);
});

test('Coyote 3.0: connects at zero, changes intensity one confirmed step at a time, ends at zero', { skip }, async () => {
    const { provider, persisted } = await createProvider({});
    const { peripheral, write, notify } = v3Peripheral('47L121000');
    const device = await provider.connectBleDevice({ type: 'ble', detectionId: 'ble-1', peripheral });

    try {
        assert.equal(persisted.length, 1);
        assert.equal(device.getDeviceName, 'DG-LAB Coyote 3.0');
        assert.equal(notify.subscribed, true);
        assert.equal((await device.getAttribute('battery')).value, 87);

        // Limits (100 by default) and balance are sent first
        assert.equal(write.written[0], 'BF6464A0A00000');

        // Then the loop starts: the first frame forces both channels to zero, with nothing to play
        await sleep(250);
        assert.equal(write.written[1], 'B01F000000000000000000650000000000000065');
        // Not confirmed yet: no second request, the frames in between change nothing
        assert.equal(write.written[2], 'B000000000000000000000650000000000000065');

        // The device confirms
        notify.emit('data', Buffer.from('B1010000', 'hex'));
        assert.equal(device.nextFrame().toString('hex').toUpperCase(), 'B000000000000000000000650000000000000065');

        // Channel A to 30: one absolute request, and a steady 100 Hz pulse at 100 % on A only
        assert.equal(await device.setAttribute('strengthA', 30), 30);
        const now = Date.now();
        assert.equal(hex(device.nextFrame(now)), 'B02C1E000A0A0A0A646464640000000000000065');
        assert.equal(hex(device.nextFrame(now + 100)), 'B00000000A0A0A0A646464640000000000000065');

        // A wheel report arriving before the confirmation does not override what was asked
        notify.emit('data', Buffer.from('B1000500', 'hex'));
        assert.equal((await device.getAttribute('strengthA')).value, 30);

        // No confirmation within a second: asked again, with a new sequence number
        assert.equal(hex(device.nextFrame(now + 1200)), 'B03C1E000A0A0A0A646464640000000000000065');
        notify.emit('data', Buffer.from('B1031E00', 'hex'));
        assert.equal(hex(device.nextFrame(now + 1300)), 'B00000000A0A0A0A646464640000000000000065');

        // The wheels of the device are followed once nothing is pending
        notify.emit('data', Buffer.from('B1002000', 'hex'));
        assert.equal((await device.getAttribute('strengthA')).value, 32);

        // 10 Hz at 40 %: period 100 -> frequency byte 100 (0x64), intensity 0x28
        await device.setAttribute('frequencyA', '10');
        await device.setAttribute('pulseA', 40);
        assert.equal(hex(device.nextFrame(now + 1400)).slice(8, 24), '6464646428282828');

        // Paused: nothing is played, the intensity is kept; resuming brings the pulse back gradually
        await device.setAttribute('paused', true);
        assert.equal(hex(device.nextFrame(now + 1500)).slice(8, 24), '0000000000000065');
        assert.equal((await device.getAttribute('strengthA')).value, 32);
        await device.setAttribute('paused', false);
        assert.equal(hex(device.nextFrame(now + 1600)).slice(8, 24), '0000000000000065');
        device.dg.gain = 0.5;
        assert.equal(hex(device.nextFrame(now + 1700)).slice(8, 24), '6464646414141414');
        device.dg.gain = 1;

        // Breathing, as documented: 0, 20, 40... of the channel's pulse (40 % here), at the pattern's own frequency
        await device.setAttribute('frequencyA', 50);
        await device.setAttribute('patternA', 1);
        assert.equal(hex(device.nextFrame(now + 1800)).slice(8, 24), '0000000000000065');
        device.advance();
        assert.equal(hex(device.nextFrame(now + 1900)).slice(8, 24), '0A0A0A0A08080808');
        device.advance();
        assert.equal(hex(device.nextFrame(now + 2000)).slice(8, 24), '0A0A0A0A10101010');
        // "Pulse" keeps the channel's frequency (50 Hz, a value of 20)
        await device.setAttribute('patternA', 3);
        assert.equal(hex(device.nextFrame(now + 2100)).slice(8, 24), '1414141428282828');
        await device.setAttribute('patternA', 0);
        await device.setAttribute('frequencyA', 100);

        // Shock mode: silent, a shock is half a second of steady pulse, and a pause blocks it
        await device.setAttribute('modeA', 1);
        assert.equal(hex(device.nextFrame(now + 2200)).slice(8, 24), '0000000000000065');
        device.applyShared('shockA', true, now + 2300);
        assert.equal(hex(device.nextFrame(now + 2300)).slice(8, 24), '0A0A0A0A28282828');
        assert.equal(hex(device.nextFrame(now + 2700)).slice(8, 24), '0A0A0A0A28282828');
        assert.equal(hex(device.nextFrame(now + 2800)).slice(8, 24), '0000000000000065');
        await device.setAttribute('paused', true);
        device.applyShared('shockA', true, now + 2900);
        assert.equal(hex(device.nextFrame(now + 2900)).slice(8, 24), '0000000000000065');
        await device.setAttribute('paused', false);
        await device.setAttribute('modeA', 0);
        assert.equal(device.dg.gain, 0, 'leaving shock mode brings the output back gradually');
        device.dg.gain = 1;

        // Never above the limit
        assert.equal(await device.setAttribute('strengthB', 150), 100);
        await assert.rejects(device.setAttribute('strengthB', 201));
        await assert.rejects(device.setAttribute('battery', 50));
        await assert.rejects(device.setAttribute('nope', 1));

        // Lowering the limit below the current intensity pulls the intensity down and tells the device
        await device.setAttribute('limitB', 20);
        assert.equal((await device.getAttribute('strengthB')).value, 20);
        assert.equal(write.written.at(-1), 'BF6414A0A00000');
    } finally {
        await device.close();
    }

    // Outputs off before disconnecting
    assert.equal(write.written.at(-1), 'B01F000000000000000000650000000000000065');
    assert.equal(peripheral.state, 'disconnected');

    const count = write.written.length;
    await sleep(250);
    assert.equal(write.written.length, count, 'nothing is sent once closed');
});

test('Coyote 3.0: what clients receive', { skip }, async () => {
    const { default: Serializer } = await import(pathToFileURL(path.join(serverRoot, 'dist/serialization/classToPlainSerializer.js')).href);
    const { provider, discriminator } = await createProvider({ softLimit: 60 });
    const { peripheral } = v3Peripheral('47L121000');
    const device = await provider.connectBleDevice({ type: 'ble', detectionId: 'ble-1', peripheral });

    try {
        const plain = new Serializer().transform(device, discriminator.createClassTransformerTypeDiscriminator('type'));

        assert.equal(plain.type, 'dgLabCoyote3');
        assert.equal(typeof plain.rssi, 'number');
        assert.equal(plain.provider, 'dgLab');
        assert.equal(plain.deviceName, 'DG-LAB Coyote 3.0');
        assert.equal(plain.attributes.limitA.value, 60);
        assert.deepEqual(
            { type: plain.attributes.strengthA.type, min: plain.attributes.strengthA.min, max: plain.attributes.strengthA.max, value: plain.attributes.strengthA.value },
            { type: 'range', min: 0, max: 200, value: 0 },
        );
        assert.equal(plain.attributes.battery.modifier, 'ro');
        // Nothing internal leaks
        for (const key of ['link', 'dg', 'coyote', 'onLinkLost', 'peripheral', 'logger']) {
            assert.equal(key in plain, false, key);
        }
        JSON.stringify(plain);
    } finally {
        await device.close();
    }
});

test('Coyote 3.0: what automations can do with it', { skip }, async () => {
    const { provider } = await createProvider({});
    const { peripheral } = v3Peripheral('47L121000');
    const device = await provider.connectBleDevice({ type: 'ble', detectionId: 'ble-auto', peripheral });

    try {
        const run = async (id, params) => device.getAutomation().actions.find(action => id === action.id).run(params);

        await device.setAttribute('strengthA', 20);
        await device.setAttribute('strengthB', 30);
        await run('shock', { channel: 'A' });
        assert.equal((await device.getAttribute('modeA')).value, 1, 'the channel is put in shock mode');
        assert.equal((await device.getAttribute('modeB')).value, 0, 'the other one is left alone');
        assert.notEqual(device.output('A'), null);

        await run('shock', { channel: 'AB' });
        assert.equal((await device.getAttribute('modeB')).value, 1);

        await run('stopOutput', {});
        assert.equal((await device.getAttribute('strengthA')).value, 0);
        assert.equal((await device.getAttribute('strengthB')).value, 0);
    } finally {
        await device.close();
    }
});

test('a lost connection closes the device', { skip }, async () => {
    const { provider } = await createProvider({});
    const { peripheral } = v3Peripheral('47L121000');
    const device = await provider.connectBleDevice({ type: 'ble', detectionId: 'ble-1', peripheral });
    let disconnected = false;

    device.on('deviceDisconnected', () => { disconnected = true; });
    peripheral.state = 'disconnected';
    peripheral.emit('disconnect');
    await sleep(50);

    assert.equal(disconnected, true);
});

test('Coyote 2.0: intensity times seven, pulse data on the crossed characteristics', { skip }, async () => {
    const { provider } = await createProvider({});
    const base = short => `955a${short}0fe2f5aaa09484b8d4f3e8ad`;
    const strength = new FakeCharacteristic(base('1504'), ['read', 'write', 'notify']);
    const waveB = new FakeCharacteristic(base('1505'), ['read', 'write']);
    const waveA = new FakeCharacteristic(base('1506'), ['read', 'write']);
    const peripheral = new FakePeripheral('D-LAB ESTIM01', [{ uuid: base('180b'), characteristics: [strength, waveB, waveA] }]);
    const device = await provider.connectBleDevice({ type: 'ble', detectionId: 'ble-2', peripheral });

    try {
        assert.equal(strength.written[0], '000000');
        await sleep(250);
        assert.equal(waveA.written.length + waveB.written.length, 0, 'nothing is played at intensity zero');

        // A = 10 -> raw 70 in bits 21-11: 70 << 11 = 0x023000, low byte first
        await device.setAttribute('strengthA', 10);
        assert.equal(strength.written.at(-1), '003002');
        await sleep(250);
        // 100 Hz at 100 %: [1, 9, 20]
        assert.equal(waveA.written.at(-1), '21010A');
        assert.equal(waveB.written.length, 0);

        // A wheel pushing above the limit is brought back
        await device.setAttribute('limitA', 20);
        strength.emit('data', Buffer.from([0x00, 0x50, 0x07])); // raw A = 234 (about 33)
        await sleep(20);
        assert.equal((await device.getAttribute('strengthA')).value, 20);
        assert.equal(strength.written.at(-1), '006004'); // 140 << 11
    } finally {
        await device.close();
    }

    assert.equal(strength.written.at(-1), '000000');
});

test('Pawprint, Civet and Opossum: first commands and readings', { skip }, async () => {
    const { provider } = await createProvider({});

    const paw = v3Peripheral('47L120300');
    const pawprint = await provider.connectBleDevice({ type: 'ble', detectionId: 'ble-3', peripheral: paw.peripheral });
    assert.equal(paw.write.written[0], '5001D00100000000000000000000000000');
    paw.notify.emit('data', Buffer.from('D00107010AF6140098', 'hex'));
    assert.equal((await pawprint.getAttribute('pressed')).value, true);
    assert.equal((await pawprint.getAttribute('angleX')).value, -10);
    paw.notify.emit('data', Buffer.from('51010342', 'hex'));
    assert.equal((await pawprint.getAttribute('battery')).value, 66);
    await pawprint.setAttribute('light', 6);
    assert.equal(paw.write.written.at(-1), '7006');
    await assert.rejects(pawprint.setAttribute('light', 9));
    await pawprint.close();

    const cat = v3Peripheral('47L124000');
    const civet = await provider.connectBleDevice({ type: 'ble', detectionId: 'ble-4', peripheral: cat.peripheral });
    assert.equal(cat.write.written[0], '5001D00000000000000000000000000000');
    cat.notify.emit('data', Buffer.from('D001000000000000A80600000000000000', 'hex'));
    assert.equal((await civet.getAttribute('pressure')).value, 17.04);
    assert.equal((await civet.getAttribute('pressurePercent')).value, 85);
    await civet.setAttribute('rangeMin', 30);
    assert.equal((await civet.getAttribute('rangeMin')).value, 19, 'the low end stays under the high end');
    await civet.setAttribute('resetPressure', true);
    assert.equal(cat.write.written.at(-1), '66000000000000000000000002');
    await civet.close();
    assert.equal(cat.write.written.at(-1), '5001000000000000000000000000000000');

    const opo = v3Peripheral('47L127000');
    const opossum = await provider.connectBleDevice({ type: 'ble', detectionId: 'ble-5', peripheral: opo.peripheral });
    assert.deepEqual(opo.write.written.slice(0, 2), ['500101', 'B30000']);
    await opossum.setAttribute('strengthA', 160);
    assert.equal(opo.write.written.at(-1), 'B3A0FF');
    opo.notify.emit('data', Buffer.from('B3A000', 'hex'));
    await sleep(20);
    assert.equal(opo.write.written.at(-1), 'B2FFFF00FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF0809A000');
    await sleep(150);
    assert.equal(opo.write.written.at(-1), 'B000000000000000646464640000000000000000');
    await opossum.setAttribute('paused', true);
    await sleep(150);
    assert.equal(opo.write.written.at(-1), 'B000000000000000000000000000000000000000');
    await opossum.close();
    assert.equal(opo.write.written.at(-1), 'B30000');
});

test('an unnamed device that does not answer is asked again, a few times only', { skip }, async () => {
    const { provider } = await createProvider({});
    const interest = provider.createScanInterest();
    const silent = {
        id: 'silent',
        advertisement: {},
        state: 'disconnected',
        connectAsync: async () => { throw new Error('Disconnected'); },
        disconnectAsync: async () => undefined,
    };

    for (let attempt = 1; attempt <= 3; attempt += 1) {
        await assert.rejects(provider.connectBleDevice({ detectionId: 'silent', peripheral: silent }), /could not be asked its name/);
        assert.equal(interest.matches(silent), true, `still wanted after try ${attempt}`);
    }

    await assert.rejects(provider.connectBleDevice({ detectionId: 'silent', peripheral: silent }), /try 4 of 4/);
    assert.equal(interest.matches(silent), false);
});
