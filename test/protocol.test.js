// Run with: node --test
// Every expected value below is copied from the DG-LAB documentation.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as p from '../src/protocol.js';

const hex = buffer => buffer.toString('hex').toUpperCase();

test('names', () => {
    assert.equal(p.kindOfName('47L121000'), 'coyote3');
    assert.equal(p.kindOfName('D-LAB ESTIM01'), 'coyote2');
    assert.equal(p.kindOfName('47L120300'), 'pawprint');
    assert.equal(p.kindOfName('47L120100'), 'pawprint');
    assert.equal(p.kindOfName('47L124000'), 'civet');
    assert.equal(p.kindOfName('47L127000'), 'opossum');
    assert.equal(p.kindOfName('LVS-Domi'), undefined);
    assert.equal(p.kindOfName(undefined), undefined);
});

test('Coyote 3.0: frequency conversion', () => {
    assert.equal(p.v3Frequency(10), 10);
    assert.equal(p.v3Frequency(100), 100);
    assert.equal(p.v3Frequency(101), 100);
    assert.equal(p.v3Frequency(600), 200);
    assert.equal(p.v3Frequency(1000), 240);
    assert.equal(p.v3Frequency(5), 10);
    assert.equal(p.v3Frequency(2000), 10);
});

test('Coyote 3.0: B0 examples of the documentation', () => {
    // No.1 step 1: pulse on A only, intensity unchanged
    assert.equal(hex(p.v3B0({ a: { frequencies: [10, 10, 10, 10], intensities: [0, 10, 20, 30] } })),
        'B00000000A0A0A0A000A141E0000000000000065');
    // No.2 step 1: A + 5, no response asked
    assert.equal(hex(p.v3B0({ modeA: p.V3_INCREASE, strengthA: 5, a: { frequencies: [10, 10, 10, 10], intensities: [0, 10, 20, 30] } })),
        'B00405000A0A0A0A000A141E0000000000000065');
    // No.2 step 4: A + 10 with sequence number 1
    assert.equal(hex(p.v3B0({ sequence: 1, modeA: p.V3_INCREASE, strengthA: 10, a: { frequencies: [40, 60, 80, 100], intensities: [100, 90, 90, 90] } })),
        'B0140A00283C5064645A5A5A0000000000000065');
    // No.4 step 2: both channels
    assert.equal(hex(p.v3B0({
        a: { frequencies: [15, 15, 15, 15], intensities: [40, 50, 60, 70] },
        b: { frequencies: [10, 10, 10, 10], intensities: [10, 10, 10, 10] },
    })), 'B00000000F0F0F0F28323C460A0A0A0A0A0A0A0A');
});

test('Coyote 3.0: built-in pulse rows', () => {
    const row = (period, pulse) => {
        const steady = p.v3Steady(period, pulse);
        return hex(Buffer.from([...steady.frequencies, ...steady.intensities]));
    };
    assert.equal(row(10, 60), '0A0A0A0A3C3C3C3C');
    assert.equal(row(19, 100), '1313131364646464');
});

test('Coyote 3.0: absolute zero on both channels, both silent', () => {
    assert.equal(hex(p.v3B0({ sequence: 1, modeA: p.V3_ABSOLUTE, modeB: p.V3_ABSOLUTE })),
        'B01F0000000000000000006500000000' + '00000065');
});

test('Coyote 3.0: BF and B1', () => {
    assert.equal(hex(p.v3BF({ limitA: 150, limitB: 30, frequencyBalanceA: 160, frequencyBalanceB: 160, intensityBalanceA: 0, intensityBalanceB: 0 })),
        'BF961EA0A00000');
    assert.deepEqual(p.v3ParseB1(Buffer.from('B1011900', 'hex')), { sequence: 1, strengthA: 25, strengthB: 0 });
    assert.equal(p.v3ParseB1(Buffer.from('BE00', 'hex')), undefined);
});

test('Coyote 2.0: pulse bytes of the built-in pulses', () => {
    assert.equal(hex(p.v2Wave(1, 9, 0)), '210100');
    assert.equal(hex(p.v2Wave(1, 9, 20)), '21010A');
    assert.equal(hex(p.v2Wave(1, 10, 3)), '418101');
    assert.equal(hex(p.v2Wave(1, 15, 13)), 'E18106');
    assert.equal(hex(p.v2Wave(1, 41, 13)), '218506');
});

test('Coyote 2.0: X/Y, width and intensity', () => {
    assert.deepEqual(p.v2XY(10), { x: 1, y: 9 });
    assert.deepEqual(p.v2XY(1000), { x: 15, y: 985 });
    assert.equal(p.v2Width(100), 20);
    assert.equal(p.v2Width(0), 0);
    // A = 10 steps (70), B = 20 steps (140)
    const bytes = p.v2Strength(70, 140);
    assert.deepEqual(p.v2ParseStrength(bytes), { rawA: 70, rawB: 140 });
    assert.deepEqual(p.v2ParseStrength(p.v2Strength(5000, 0)), { rawA: 2047, rawB: 0 });
});

test('Civet', () => {
    assert.equal(hex(p.civetReporting(true)), '5001D00000000000000000000000000000');
    assert.equal(hex(p.civetReporting(false)), '5001000000000000000000000000000000');
    assert.equal(hex(p.civetResetPressure()), '66000000000000000000000002');
    assert.equal(hex(p.civetOrientation(3)), '66000000000000000000030000');
    assert.equal(p.civetParsePressure(Buffer.from('D0010000000000001603000000000000' + '00', 'hex')), 7.9);
    assert.equal(p.civetParsePressure(Buffer.from('D001000000000000A806000000000000' + '00', 'hex')), 17.04);
});

test('Civet: pressure level and arousal', () => {
    assert.equal(p.civetPercent(5, 0, 20), 25);
    assert.equal(p.civetPercent(30, 0, 20), 100);
    assert.equal(p.civetPercent(2, 5, 20), 0);
    assert.equal(p.civetPercent(5, 10, 10), 0);

    // A steady pressure is no arousal, whatever its value
    let state = p.civetArousalStart();
    for (let t = 0; t <= 5000; t += 100) {
        state = p.civetArousalStep(state, 8, t, 20);
    }
    assert.equal(state.level, 0);

    // A one-second squeeze 5 kPa above it, in a 20 kPa range: about a quarter
    for (let t = 5100; t <= 6000; t += 100) {
        state = p.civetArousalStep(state, 13, t, 20);
    }
    assert.ok(state.level > 20 && state.level < 26, String(state.level));

    // Back to rest: it fades, by about half in ten seconds
    const peak = state.level;
    for (let t = 6100; t <= 16000; t += 100) {
        state = p.civetArousalStep(state, 8, t, 20);
    }
    assert.ok(state.level > peak * 0.4 && state.level < peak * 0.6, String(state.level));

    // Never above 100, and a long gap between readings counts for one second at most
    state = p.civetArousalStep(state, 200, 600000, 20);
    assert.ok(state.level <= 100);
});

test('Opossum', () => {
    assert.equal(hex(p.opossumB3(160, null)), 'B3A0FF');
    assert.equal(hex(p.opossumB3(null, 200)), 'B3FFC8');
    assert.equal(hex(p.opossumB3(10, 20)), 'B30A14');
    assert.equal(hex(p.opossumReporting(true)), '500101');
    assert.equal(hex(p.opossumB0(100, 0)), 'B0000000000000006464646400000000' + '00000000');
    assert.equal(hex(p.opossumB2(10, 20)), 'B2FFFF00FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF08090A14');
    assert.deepEqual(p.opossumParseB3(Buffer.from('B30A14', 'hex')), { strengthA: 10, strengthB: 20 });
});

test('Pawprint', () => {
    assert.equal(hex(p.pawprintRawMode()), '5001D00100000000000000000000000000');
    assert.equal(hex(p.pawprintNoTrigger()), '5001000000000000000000000000000000');
    assert.equal(hex(p.pawprintLight(6)), '7006');
    assert.deepEqual(p.pawprintParse(Buffer.from('51010355', 'hex')), { type: 'status', color: 1, deviceType: 3, battery: 85 });
    assert.deepEqual(p.pawprintParse(Buffer.from('D0010701' + '0A' + 'F6' + '14' + '00' + '98', 'hex')), {
        type: 'readings', color: 1, pressed: true, acceleration: 10, angleX: -10, angleY: 20, angleZ: 0, voltage: 1.33,
    });
    assert.equal(p.pawprintVoltage(255), 2.1);
});
