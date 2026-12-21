// Pulse patterns of the two Coyotes. A pattern is a list of steps played in a loop, 0.1 s each.
//
// A step is { level, period }:
//   level   0-100, how much of the channel's own pulse setting is played
//   period  the frequency value of the DG-LAB protocols (10-1000, roughly ms between pulses),
//           or null to keep the frequency chosen on the channel
//
// "Breathing" and "Tide" are the two built-in pulses the DG-LAB documentation publishes, step for
// step. The others are simple shapes written for this integration; they leave the frequency alone.

const shape = levels => levels.map(level => ({ level, period: null }));

const breathing = [0, 20, 40, 60, 80, 100, 100, 100, 0, 0, 0, 0].map(level => ({ level, period: 10 }));

const tide = [
    [10, 0], [11, 16], [13, 33], [14, 50], [16, 66], [18, 83], [19, 100], [21, 92], [22, 84], [24, 76], [26, 68],
    [26, 0], [27, 16], [29, 33], [30, 50], [32, 66], [34, 83], [35, 100], [37, 92], [38, 84], [40, 76], [42, 68],
    [10, 0],
].map(([period, level]) => ({ level, period }));

const WAVE_STEPS = 20;
const RAMP_STEPS = 30;

/** Index 0 is "no pattern": a steady pulse. The index is what the device attribute holds. */
export const PATTERNS = [
    { name: 'No pattern', steps: null },
    { name: 'Breathing', steps: breathing },
    { name: 'Tide', steps: tide },
    // Half a second on, half a second off
    { name: 'Pulse', steps: shape([100, 100, 100, 100, 100, 0, 0, 0, 0, 0]) },
    // A smooth rise and fall over two seconds, never fully off
    {
        name: 'Wave',
        steps: shape(Array.from(
            { length: WAVE_STEPS },
            (_, i) => Math.round(60 - 40 * Math.cos((2 * Math.PI * i) / WAVE_STEPS)),
        )),
    },
    // Three seconds up, then a one-second rest
    {
        name: 'Ramp',
        steps: shape([
            ...Array.from({ length: RAMP_STEPS }, (_, i) => Math.round(((i + 1) / RAMP_STEPS) * 100)),
            ...new Array(10).fill(0),
        ]),
    },
];

/** The step to play at a position in a pattern, or null for "no pattern". */
export const patternStep = (index, position) => {
    const steps = PATTERNS[index]?.steps ?? null;

    return null === steps ? null : steps[position % steps.length];
};

/** Whether a pattern sets the frequency itself. */
export const patternSetsFrequency = index => (PATTERNS[index]?.steps ?? []).some(step => null !== step.period);
