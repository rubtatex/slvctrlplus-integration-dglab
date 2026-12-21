/**
 * Pretend DG-LAB devices, to look at their cards without owning the hardware.
 *
 * Only used when the server is started with SLVCTRLPLUS_DGLAB_DEMO=1. Each one is a stand-in
 * for the Bluetooth peripheral: it goes through the same code as a real device and answers the
 * way the documentation says the device does. Nothing is saved in the settings.
 */
import { EventEmitter } from 'node:events';
import * as p from './protocol.js';

const REPORT_MS = 500;

class DemoCharacteristic extends EventEmitter {
    constructor(uuid, properties, { read, write } = {}) {
        super();
        this.uuid = uuid;
        this.properties = properties;
        this.onRead = read;
        this.onWrite = write;
    }

    async writeAsync(buffer) {
        this.onWrite?.(Buffer.from(buffer));
    }

    async readAsync() {
        return this.onRead?.() ?? Buffer.alloc(0);
    }

    async subscribeAsync() { /* always listening */ }
}

class DemoPeripheral extends EventEmitter {
    constructor(id, localName) {
        super();
        this.id = id;
        this.rssi = -48;
        this.state = 'disconnected';
        this.advertisement = { localName, serviceUuids: [] };
        this.services = [];
        this.timers = [];
        this.demo = true;
    }

    every(ms, action) {
        this.timers.push(setInterval(() => {
            if ('connected' === this.state) {
                action();
            }
        }, ms));
    }

    async connectAsync() { this.state = 'connected'; }

    // No 'disconnect' event: that one stands for a lost link, which the server tries to resume
    async disconnectAsync() {
        this.state = 'disconnected';
        for (const timer of this.timers) {
            clearInterval(timer);
        }
        this.timers = [];
    }

    async updateRssiAsync() { return this.rssi; }

    cancelConnect() { this.state = 'disconnected'; }

    async discoverAllServicesAndCharacteristicsAsync() {
        return { services: this.services, characteristics: this.services.flatMap(service => service.characteristics) };
    }
}

const batteryService = level => ({
    uuid: '180a',
    characteristics: [new DemoCharacteristic('1500', ['read', 'notify'], { read: () => Buffer.from([level]) })],
});

/** A 180C service: commands go to `onCommand`, which answers through `notify(buffer)`. */
const commandService = onCommand => {
    const notifyCharacteristic = new DemoCharacteristic('150b', ['notify']);
    const notify = buffer => notifyCharacteristic.emit('data', buffer, true);
    const writeCharacteristic = new DemoCharacteristic('150a', ['write'], { write: data => onCommand(data, notify) });

    return { service: { uuid: '180c', characteristics: [writeCharacteristic, notifyCharacteristic] }, notify };
};

const coyote3 = id => {
    const peripheral = new DemoPeripheral(id, '47L121000');
    const strength = [0, 0];
    const limit = [p.STRENGTH_MAX, p.STRENGTH_MAX];

    const { service } = commandService((data, notify) => {
        if (0xBF === data[0] && data.length >= 3) {
            limit[0] = data[1];
            limit[1] = data[2];
            return;
        }
        if (0xB0 !== data[0] || data.length < 4) {
            return;
        }

        const sequence = data[1] >> 4;
        const modes = [(data[1] >> 2) & 0b11, data[1] & 0b11];
        let changed = false;

        modes.forEach((mode, channel) => {
            const setting = data[2 + channel] > p.STRENGTH_MAX ? 0 : data[2 + channel];
            const before = strength[channel];

            if (p.V3_INCREASE === mode) {
                strength[channel] += setting;
            } else if (p.V3_DECREASE === mode) {
                strength[channel] -= setting;
            } else if (p.V3_ABSOLUTE === mode) {
                strength[channel] = setting;
            }

            strength[channel] = Math.max(0, Math.min(limit[channel], strength[channel]));
            changed = changed || before !== strength[channel];
        });

        // The device answers a numbered request, and reports any change
        if (0 !== sequence || changed) {
            notify(Buffer.from([0xB1, sequence, strength[0], strength[1]]));
        }
    });

    peripheral.services = [service, batteryService(87)];

    return peripheral;
};

const coyote2 = id => {
    const peripheral = new DemoPeripheral(id, 'D-LAB ESTIM01');
    const base = short => `955a${short}0fe2f5aaa09484b8d4f3e8ad`;

    peripheral.services = [
        {
            uuid: base('180b'),
            characteristics: [
                new DemoCharacteristic(base('1504'), ['read', 'write', 'notify']),
                new DemoCharacteristic(base('1505'), ['read', 'write']),
                new DemoCharacteristic(base('1506'), ['read', 'write']),
            ],
        },
        { uuid: base('180a'), characteristics: [new DemoCharacteristic(base('1500'), ['read', 'notify'], { read: () => Buffer.from([64]) })] },
    ];

    return peripheral;
};

const opossum = id => {
    const peripheral = new DemoPeripheral(id, '47L127000');
    const strength = [0, 0];
    const buttons = [0, 1 << 13, 0, 1 << 8, 0, (1 << 13) | (1 << 12), 0, 1 << 2];
    let step = 0;

    const { service, notify } = commandService((data, answer) => {
        if (0xB3 === data[0] && data.length >= 3) {
            [1, 2].forEach(index => {
                if (0xFF !== data[index]) {
                    strength[index - 1] = Math.min(p.STRENGTH_MAX, data[index]);
                }
            });
            answer(Buffer.from([0xB3, strength[0], strength[1]]));
        }
    });

    // Somebody pressing a button now and then
    peripheral.every(2000, () => {
        const message = Buffer.alloc(16);

        step += 1;
        message[0] = 0xD0;
        message[1] = step & 0xFF;
        message.writeUInt16LE(buttons[step % buttons.length], 2);
        notify(message);
    });
    peripheral.services = [service, batteryService(72)];

    return peripheral;
};

const civet = id => {
    const peripheral = new DemoPeripheral(id, '47L124000');
    let reporting = false;
    let offset = 0;
    let tick = 0;
    const raw = () => 9 + 6 * Math.sin(tick / 6);

    const { service, notify } = commandService(data => {
        if (0x50 === data[0]) {
            reporting = 0xD0 === data[2];
        } else if (0x66 === data[0] && data.length >= 13 && 0x02 === data[12]) {
            offset = raw();
        }
    });

    peripheral.every(REPORT_MS, () => {
        if (!reporting) {
            return;
        }

        const message = Buffer.alloc(17);

        tick += 1;
        message[0] = 0xD0;
        message[1] = 0x01;
        message.writeInt16LE(Math.round((raw() - offset) * 100), 8);
        notify(message);
    });
    peripheral.services = [service, batteryService(55)];

    return peripheral;
};

const pawprint = id => {
    const peripheral = new DemoPeripheral(id, '47L120300');
    let raw = false;
    let tick = 0;

    const { service, notify } = commandService((data, answer) => {
        if (0x50 === data[0]) {
            raw = 0xD0 === data[2];
            answer(Buffer.from([0x51, data[1], 0x03, 91]));
        }
    });

    peripheral.every(REPORT_MS, () => {
        if (!raw) {
            return;
        }

        const message = Buffer.alloc(9);

        tick += 1;
        message[0] = 0xD0;
        message[1] = 0x01;
        message[2] = tick & 0xFF;
        // Held for two seconds out of every six
        message[3] = tick % 12 < 4 ? 1 : 0;
        message[4] = Math.round(8 + 6 * Math.abs(Math.sin(tick / 5)));
        message.writeInt8(Math.round(40 * Math.sin(tick / 8)), 5);
        message.writeInt8(Math.round(25 * Math.cos(tick / 10)), 6);
        message.writeInt8(Math.round(10 * Math.sin(tick / 14)), 7);
        message[8] = Math.round(120 + 30 * Math.sin(tick / 9));
        notify(message);
    });
    // The Pawprint has no battery characteristic: its level comes in its own messages
    peripheral.services = [service];

    return peripheral;
};

/** One pretend peripheral of each kind, with the id the server will know it by. */
export const createDemoPeripherals = () => [
    ['d6a1a000-0000-4000-8000-000000000001', coyote3],
    ['d6a1a000-0000-4000-8000-000000000002', coyote2],
    ['d6a1a000-0000-4000-8000-000000000003', pawprint],
    ['d6a1a000-0000-4000-8000-000000000004', civet],
    ['d6a1a000-0000-4000-8000-000000000005', opossum],
].map(([detectionId, create]) => ({ detectionId, peripheral: create(detectionId) }));
