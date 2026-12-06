"use strict";

const assert = require("node:assert/strict");
const { build } = require("./geometry");
const { MAX_PERIODS, buildModel, sample, decode, signedAngleDeg } = require("./simulation");

const close = (actual, expected, tolerance = 1e-8) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected} by more than ${tolerance}`);
};
const closeAngle = (actual, expected, tolerance) => {
  assert.ok(Number.isFinite(actual), "Expected a decoded angle");
  close(signedAngleDeg(actual - expected), 0, tolerance);
};

function input(periods, phaseDeg) {
  const radians = phaseDeg * Math.PI / 180;
  return { periods, sin: Math.sin(radians), cos: Math.cos(radians) };
}

// The decoder only takes measured phases. Check common setups in both channel
// orders, on arbitrary non-grid angles, including reverse motion across zero.
const absolutePairs = [[1], [1, 8], [8, 1], [5, 8], [31, 32], [63, MAX_PERIODS]];
for (const periods of absolutePairs) {
  const model = buildModel(null, { periods });
  for (const angle of [359.999, 0, -0.001, -19.712, 14.108, 144, -360.25, 684.225]) {
    const result = sample(model, angle);
    assert.equal(result.decoded.valid, true);
    assert.equal(result.decoded.ambiguity, 1);
    closeAngle(result.decoded.angleDeg, angle);
    closeAngle(decode(result.channels).angleDeg, angle);
  }
}

const lowPair = sample(buildModel(null, { periods: [1, 8] }), 144).decoded;
const highPair = sample(buildModel(null, { periods: [31, 32] }), 144).decoded;
assert.ok(highPair.marginDeg > 0 && highPair.marginDeg < lowPair.marginDeg,
  "High consecutive pole counts have closer competing phase fits");

for (const [periods, ambiguity] of [[[8], 8], [[4, 8], 4], [[10, 15], 5], [[32, 32], 32]]) {
  const model = buildModel(null, { periods });
  const result = sample(model, 144).decoded;
  assert.equal(result.valid, true);
  assert.equal(result.angleDeg, null);
  assert.equal(result.ambiguity, ambiguity);
  assert.equal(result.candidatesDeg.length, ambiguity);
  close(result.periodDeg, 360 / ambiguity);
  assert.ok(result.candidatesDeg.some(angle => Math.abs(signedAngleDeg(angle - 144)) < 1e-8));
  assert.ok(model.warnings.some(warning => warning.includes(`${ambiguity} 个等价位置`)));
}

let decoded = decode([input(1, 0), input(2, 180)]);
assert.equal(decoded.valid, false, "Equal fits must not pick a full-circle angle arbitrarily");
assert.equal(decoded.angleDeg, null);
close(decoded.marginDeg, 0);
decoded = decode([{ periods: 1, sin: 0, cos: 0 }]);
assert.equal(decoded.valid, false);
assert.equal(decoded.angleDeg, null);
decoded = decode([input(1, 27), input(8, 217)]);
closeAngle(decoded.angleDeg, 27 + 8 / 65);
assert.ok(decoded.residualDeg > 0);
assert.throws(() => buildModel(null, { periods: [1, MAX_PERIODS + 1] }), RangeError);
assert.throws(() => buildModel(null, { periods: [1.5] }), RangeError);

const ideal = buildModel(null);
const offsets = sample(ideal, 0, { gainMismatch: 0.25, phaseErrorDeg: 5, sinOffset: 0.2, cosOffset: -0.1, harmonic: 0.05 });
close(offsets.channels[0].sin, 1.25 * Math.sin(5 * Math.PI / 180) + 0.2 + 0.05 * Math.sin(15 * Math.PI / 180));
close(offsets.channels[0].cos, 0.95);
assert.deepEqual(sample(ideal, 17.5, { noise: 0.02, seed: 4 }), sample(ideal, 377.5, { noise: 0.02, seed: 4 }));
assert.notDeepEqual(sample(ideal, 17.5, { noise: 0.02, seed: 4 }), sample(ideal, 17.5, { noise: 0.02, seed: 5 }));

const referenceDesign = build();
const before = JSON.stringify(referenceDesign);
const estimated = buildModel(referenceDesign, { mode: "geometry", periods: [31, 32] });
assert.equal(JSON.stringify(referenceDesign), before, "Simulation must not change manufacturing geometry");
assert.equal(estimated.valid, true);
assert.deepEqual(estimated.periods, [1], "Estimate must track the built coil geometry");
for (let angle = 0; angle < 360; angle += 15) {
  closeAngle(sample(estimated, angle).decoded.angleDeg, angle, 3);
}
const quarterTurn = sample(estimated, 90).channels[0];
assert.ok(quarterTurn.sin > 0.9 && Math.abs(quarterTurn.cos) < 0.1, "Positive rotation in assembled view must increase phase");
close(sample(estimated, 0).channels[0].cos, sample(estimated, 360).channels[0].cos);

const narrow = buildModel(build({ rotorFill: 0.2 }), { mode: "geometry" });
const tapered = buildModel(build({ rotorShape: "tapered" }), { mode: "geometry" });
const amplitude = model => sample(model, 0).channels[0].cos;
assert.ok(amplitude(estimated) - amplitude(narrow) > 0.3, "Narrower copper must reduce positive lobe coverage");
assert.ok(amplitude(estimated) - amplitude(tapered) > 0.08, "Copper outline changes must reach the estimate");

const shifted = buildModel(build({ rotorPhase: 22 }), { mode: "geometry" });
closeAngle(sample(shifted, 40).decoded.angleDeg, 62, 3);
const dual = buildModel(build({ rxTracks: 2, innerPeriods: 1, periods: 8 }), { mode: "geometry" });
assert.deepEqual(dual.periods, [1, 8]);
for (let angle = 0; angle < 360; angle += 9.3) {
  closeAngle(sample(dual, angle).decoded.angleDeg, angle, 0.6);
}

const invalidGeometry = buildModel(build({ id: 80 }), { mode: "geometry" });
assert.equal(invalidGeometry.valid, false);
assert.equal(sample(invalidGeometry, 20).decoded.angleDeg, null);

console.log("Simulation passed: configurable 1–64 periods, phase-only decoding and ambiguous sectors, disturbance injection, rotor polygon orientation and coverage, dual-ring geometry, and invalid board handling.");
