/**
 * Finds the characteristics of a connected peripheral by their 16-bit numbers, whatever way the
 * Bluetooth stack of the machine spells them ("180c", "0000180c-0000-1000-…", "955a180b-…").
 */

const shortId = uuid => {
    const plain = String(uuid).replace(/-/g, '').toLowerCase();

    return 32 === plain.length ? plain.slice(4, 8) : plain.padStart(4, '0');
};

const withTimeout = async (promise, ms, message) => {
    let timer;

    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
};

const CONNECT_TIMEOUT_MS = 8000;
const DISCOVER_TIMEOUT_MS = 8000;
const WRITE_TIMEOUT_MS = 2000;

/**
 * Connects and returns a link: { has, write, read, subscribe, close }.
 * Characteristics are addressed as "service/characteristic", e.g. "180c/150a".
 */
export const openLink = async peripheral => {
    if ('connected' !== peripheral.state) {
        await withTimeout(peripheral.connectAsync(), CONNECT_TIMEOUT_MS, 'Timed out while connecting');
    }

    const { services } = await withTimeout(
        peripheral.discoverAllServicesAndCharacteristicsAsync(),
        DISCOVER_TIMEOUT_MS,
        'Timed out while reading the services of the device',
    );

    const characteristics = new Map();

    for (const service of services) {
        for (const characteristic of service.characteristics ?? []) {
            characteristics.set(`${shortId(service.uuid)}/${shortId(characteristic.uuid)}`, characteristic);
        }
    }

    const subscriptions = [];

    const get = key => {
        const characteristic = characteristics.get(key);

        if (undefined === characteristic) {
            throw new Error(`The device has no ${key} characteristic`);
        }

        return characteristic;
    };

    return {
        has: key => characteristics.has(key),

        write: async (key, buffer) => {
            const characteristic = get(key);
            // Without response only when the device offers nothing else
            const withoutResponse = !(characteristic.properties ?? []).includes('write');

            await withTimeout(characteristic.writeAsync(buffer, withoutResponse), WRITE_TIMEOUT_MS, `Timed out while writing to ${key}`);
        },

        read: async key => withTimeout(get(key).readAsync(), WRITE_TIMEOUT_MS, `Timed out while reading ${key}`),

        subscribe: async (key, listener) => {
            const characteristic = get(key);

            characteristic.on('data', listener);
            subscriptions.push([characteristic, listener]);
            await withTimeout(characteristic.subscribeAsync(), WRITE_TIMEOUT_MS, `Timed out while subscribing to ${key}`);
        },

        close: () => {
            for (const [characteristic, listener] of subscriptions) {
                characteristic.off('data', listener);
            }
            subscriptions.length = 0;
        },
    };
};
