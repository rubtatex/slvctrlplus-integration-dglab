import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PATTERNS, patternSetsFrequency } from '../src/patterns.js';

// The cards the manifest describes are drawn by the app from the attributes of the devices:
// what they name must exist, and what they show of the patterns must be what is played.
const manifest = JSON.parse(fs.readFileSync(new URL('../slvctrlplus.json', import.meta.url), 'utf8'));
const cardOf = model => manifest.devices.find(device => device.model === model).card;

test('every device describes a card', () => {
    for (const device of manifest.devices) {
        assert.equal(typeof device.card, 'object', device.name);
    }
    assert.equal(cardOf('dgLabPawprint').hidden, true);
});

test('the pattern pictures are the patterns that are played', () => {
    const pictures = cardOf('dgLabCoyote3').previews.patterns;

    assert.deepEqual(Object.keys(pictures), PATTERNS.map(pattern => pattern.name));
    for (const pattern of PATTERNS.slice(1)) {
        assert.deepEqual(pictures[pattern.name], pattern.steps.map(step => step.level), pattern.name);
    }
});

test('the frequency is locked for exactly the patterns that set it', () => {
    const channel = cardOf('dgLabCoyote3').body.find(block => 'Channel A' === block.title);
    const slider = channel.blocks.find(block => 'slider' === block.type);
    const locked = slider.disabledWhen.all.find(part => 'patternA' === part.attribute).in;

    assert.deepEqual(locked, PATTERNS.map((_, index) => index).filter(patternSetsFrequency));
});

test('a card stays small enough for the server to pass it on', () => {
    for (const device of manifest.devices) {
        assert.ok(JSON.stringify(device.card).length < 30000, device.name);
    }
});
