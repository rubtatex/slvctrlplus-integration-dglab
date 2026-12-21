/**
 * DG-LAB integration for SlvCtrl+.
 *
 * The server imports this file (see "server" in slvctrlplus.json) and calls its default export
 * with the classes and services an integration may use. It returns how to create the device
 * provider of the "dgLab" device source.
 */
import { KINDS, kindOfName } from './src/protocol.js';
import { openLink } from './src/gatt.js';
import { createDeviceClasses, DEVICE_TYPES } from './src/devices.js';
import { createDemoPeripherals } from './src/simulator.js';

const PROVIDER = 'dgLab';
// The standard "device name" characteristic
const NAME = '1800/2a00';

/** A device that says nothing about itself in its advertisement: no name, service or maker. */
export const isAnonymous = peripheral => {
    const advertisement = peripheral.advertisement ?? {};
    const name = advertisement.localName;

    // "connectable" is not looked at: Windows reports a Coyote 3.0 as not connectable, and it is
    return ('string' !== typeof name || '' === name.trim())
        && 0 === (advertisement.serviceUuids ?? []).length
        && 0 === (advertisement.manufacturerData?.length ?? 0)
        && 0 === (advertisement.serviceData ?? []).length;
};

export default function setup(api) {
    const deviceClasses = createDeviceClasses(api);
    /** Unnamed devices already asked for their name, which were not DG-LAB ones */
    const notOurs = new Set();

    for (const [kind, deviceClass] of Object.entries(deviceClasses)) {
        api.registerDeviceType(DEVICE_TYPES[kind], deviceClass);
    }

    class DgLabDeviceProvider extends api.classes.BleDeviceProvider {
        constructor(settings) {
            super(api.deviceManager, api.bleObserver, api.logger);
            this.settings = settings ?? {};
        }

        async doStart() {
            await super.doStart();

            // Pretend devices, to look at the cards without the hardware: only on request, and
            // once per provider (doStart can run again)
            if ('1' === process.env.SLVCTRLPLUS_DGLAB_DEMO && true !== this.demoAnnounced) {
                this.demoAnnounced = true;
                this.logger.warn('SLVCTRLPLUS_DGLAB_DEMO is set: adding pretend DG-LAB devices');

                for (const { detectionId, peripheral } of createDemoPeripherals()) {
                    api.deviceManager.announceDetectedDevice({ type: 'ble', detectionId, peripheral });
                }
            }
        }

        // These devices are told apart by their name: they advertise no service to filter on.
        // Some machines (seen on Windows with a Coyote 3.0) do not get that name from the
        // advertisement at all: a device that announces nothing about itself is then asked for
        // its name once, and left alone for good when it is somebody else's.
        createScanInterest() {
            return {
                serviceUuids: null,
                matches: peripheral => {
                    const name = peripheral.advertisement?.localName;

                    if ('string' === typeof name && '' !== name.trim()) {
                        return undefined !== kindOfName(name);
                    }

                    return isAnonymous(peripheral) && !notOurs.has(peripheral.id);
                },
            };
        }

        async connectBleDevice({ detectionId, peripheral }) {
            let kind = kindOfName(peripheral.advertisement?.localName);
            let link;

            if (undefined === kind) {
                if (!isAnonymous(peripheral) || notOurs.has(peripheral.id)) {
                    throw new Error(`'${peripheral.advertisement?.localName}' is not a DG-LAB device`);
                }

                // Whatever happens next, this device is not asked twice
                notOurs.add(peripheral.id);
                link = await openLink(peripheral);

                const name = link.has(NAME) ? (await link.read(NAME)).toString('utf-8') : '';

                kind = kindOfName(name);

                if (undefined === kind) {
                    link.close();
                    await peripheral.disconnectAsync?.().catch(() => undefined);
                    throw new Error(`An unnamed Bluetooth device ('${name}') is not a DG-LAB device: left alone from now on`);
                }

                // Ours: it may come back after a disconnection
                notOurs.delete(peripheral.id);
            }

            this.logger.info(`Connecting to ${KINDS[kind].label} (${detectionId})`);

            link ??= await openLink(peripheral);
            const DeviceClass = deviceClasses[kind];
            const demo = true === peripheral.demo;
            const knownDevice = api.knownDeviceRegistry.resolve(
                api.DeviceId.fromDetectionId(detectionId),
                DEVICE_TYPES[kind],
                PROVIDER,
                demo ? `${KINDS[kind].label} (demo)` : KINDS[kind].label,
            );

            const device = new DeviceClass(
                {
                    deviceId: knownDevice.id,
                    deviceName: knownDevice.name,
                    provider: PROVIDER,
                    connectedSince: api.dateFactory.now(),
                    controllable: true,
                },
                peripheral,
                DeviceClass.attributes(this.settings),
                link,
                api.eventEmitterFactory.create(),
                this.logger,
                this.settings,
            );

            try {
                await device.init();
            } catch (e) {
                await device.close().catch(() => undefined);
                throw e;
            }

            // A pretend device leaves nothing behind in the settings
            if (!demo) {
                api.knownDeviceRegistry.persist(knownDevice);
            }

            return device;
        }
    }

    return { createProvider: settings => new DgLabDeviceProvider(settings) };
}
