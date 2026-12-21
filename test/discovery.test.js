import test from 'node:test';
import assert from 'node:assert/strict';
import { isAnonymous } from '../index.js';

test('a device that announces nothing about itself may be asked for its name', () => {
    assert.equal(isAnonymous({ advertisement: { localName: null, serviceUuids: [], manufacturerData: undefined } }), true);
    assert.equal(isAnonymous({ advertisement: { localName: '  ', serviceUuids: [], manufacturerData: Buffer.alloc(0) } }), true);
    assert.equal(isAnonymous({}), true);
});

test('a device that says who it is is left alone', () => {
    assert.equal(isAnonymous({ advertisement: { localName: 'DoorLocker' } }), false);
    assert.equal(isAnonymous({ advertisement: { serviceUuids: ['fcb9'] } }), false);
    assert.equal(isAnonymous({ advertisement: { manufacturerData: Buffer.from('4c0012', 'hex') } }), false);
    assert.equal(isAnonymous({ advertisement: { serviceData: [{ uuid: 'feaa', data: Buffer.alloc(1) }] } }), false);
    // Windows says so of a Coyote 3.0, which connects all the same
    assert.equal(isAnonymous({ connectable: false, advertisement: {} }), true);
});

test('a device whose maker bytes name no real maker still counts as anonymous (a Coyote 3.0 seen from Linux)', () => {
    assert.equal(isAnonymous({ advertisement: { manufacturerData: Buffer.from('6537d7dbb85b2c99ce499d479a60', 'hex') } }), true);
    assert.equal(isAnonymous({ advertisement: { manufacturerData: Buffer.from('8f031058', 'hex') } }), false);
    assert.equal(isAnonymous({ advertisement: { manufacturerData: Buffer.from('4c', 'hex') } }), false);
});
