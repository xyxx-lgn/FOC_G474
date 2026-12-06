"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { build, defaults } = require("./geometry");
const { validate } = require("./validate");

const asymmetric = { layers: 6, rxTracks: 2, periods: 8, statorMountPhase: 27, rotorPhase: 37 };
const customLeads = { txStack: "single", txLeadAngle: 245, cosLeadAngle: 20, sinLeadAngle: 110, rxLeadMode: "custom" };
const compact65 = { od: 65, rotorOD: 65, rotorCoverage: "tx-rx",
  txLeadAngle: 25, cosLeadAngle: 42, sinLeadAngle: 65, rxLeadMode: "custom" };
const perimeterUser = { od: 67, id: 41, statorBoardOD: 85, rotorOD: 75, rotorID: 41, rotorCoverage: "tx-rx",
  leadPlacement: "perimeter", txLeadAngle: 10, cosLeadAngle: 0, sinLeadAngle: -10,
  statorMountCount: 2, statorMountPCD: 80, statorMountDiameter: 3.1, statorMountPhase: 90,
  rotorMountCount: 2, rotorMountPCD: 70, rotorMountDiameter: 2.1 };
const onePoleReference = { od: 68, id: 41, statorBoardOD: 88, rotorOD: 75, rotorID: 41, rotorCoverage: "tx-rx",
  leadPlacement: "perimeter", txLeadAngle: 5, cosLeadAngle: 0, sinLeadAngle: -5,
  statorMountCount: 2, statorMountPCD: 80, statorMountDiameter: 2.55, statorMountPhase: 90,
  rotorMountCount: 2, rotorMountPCD: 70, rotorMountDiameter: 3, rotorMountPhase: -45 };
const cases = [
  ["default", {}, 1, 6],
  ["two-layer", { layers: 2 }, 1, 6],
  ["two-layer-custom", { layers: 2, rxLeadMode: "custom", txLeadAngle: 25, cosLeadAngle: 42, sinLeadAngle: 60 }, 1, 6],
  ["six-layer", { layers: 6 }, 1, 6],
  ["inner-only", { rxBand: "inner", innerPeriods: 2 }, 2, 6],
  ["outer-only", { rxBand: "outer", periods: 3 }, 3, 6],
  ["dual", { rxTracks: 2 }, 2, 10],
  ["dual-custom", { layers: 6, rxTracks: 2, periods: 3, rxLeadMode: "custom" }, 4, 10],
  ["dual-asymmetric", asymmetric, 9, 10],
  ["tapered", { layers: 6, periods: 5, rotorShape: "tapered" }, 5, 6],
  ["single-layer-tx", { txStack: "single" }, 1, 6],
  ["custom-leads", customLeads, 1, 6],
  ["compact-leads", { txLeadAngle: 25, cosLeadAngle: 42, sinLeadAngle: 60, rxLeadMode: "custom" }, 1, 6],
  ["outer-rx-compact-leads", { rxMainLayers: "outer", txLeadAngle: 25, cosLeadAngle: 42, sinLeadAngle: 60, rxLeadMode: "custom" }, 1, 6],
  ["four-period-compact", { periods: 4, rxTopology: "classic" }, 4, 6],
  ["eight-period-compact", { periods: 8, rxTopology: "classic" }, 8, 6],
  ["twelve-period-fallback", { periods: 12, rxTopology: "classic" }, 12, 6],
  ["extend-to-tx-65", compact65, 1, 6],
  ["outer-rx-default", { rxMainLayers: "outer" }, 1, 6],
  ["outer-rx-custom", { rxMainLayers: "outer", txLeadAngle: -22, cosLeadAngle: 0, sinLeadAngle: 22, rxLeadMode: "custom" }, 1, 6],
  ["independent-rx-leads", { cosLeadAngle: 20, rxLeadMode: "custom" }, 1, 6],
  ["wider-electronics-band", { statorBoardOD: 100 }, 1, 6],
  ["inner-tx", { txPosition: "inner", txTurns: 4 }, 1, 6],
  ["modified-size", { od: 80, id: 43, rotorOD: 80, rotorID: 44, statorBoardOD: 98, statorMountPCD: 88, txTurns: 7 }, 1, 6],
  ["legacy-ear-outline", { statorOutline: "ears", earAngle: 18, statorMountPhase: 18 }, 1, 6],
];

function verifyWindingPaths(board) {
  const coordinates = (p) => p.map(n => Math.round(n * 1e5)).join(",");
  const viaAt = new Set(board.vias.map(via => coordinates([via.x, via.y])));
  const nets = new Set(board.pads.map(pad => pad.net));
  const paths = new Map();
  for (const net of nets) {
    const graph = new Map();
    const identify = (p, layer) => {
      const xy = coordinates(p);
      return viaAt.has(xy) ? xy : xy + "/" + layer;
    };
    for (const trace of board.tracks.filter(trace => trace.net === net)) {
      const a = identify(trace.points[0], trace.layer);
      const b = identify(trace.points.at(-1), trace.layer);
      assert.notEqual(a, b, "Winding branch returns to its own endpoint");
      if (!graph.has(a)) graph.set(a, []);
      if (!graph.has(b)) graph.set(b, []);
      graph.get(a).push({ key: b, trace, reversed: false });
      graph.get(b).push({ key: a, trace, reversed: true });
    }
    const terminals = board.pads.filter(pad => pad.net === net);
    const positiveIndex = terminals.findIndex(pad => pad.label.endsWith("P"));
    if (positiveIndex === 1) terminals.reverse();
    const leads = terminals.map(pad => identify([pad.x, pad.y], 0));
    assert.equal(leads.length, 2);
    assert.deepEqual([...graph].filter(([, adjacent]) => adjacent.length === 1).map(([key]) => key).sort(), leads.slice().sort());
    assert.ok([...graph.values()].every(adjacent => adjacent.length <= 2));
    const stack = [leads[0]], seen = new Set();
    while (stack.length) {
      const node = stack.pop();
      if (seen.has(node)) continue;
      seen.add(node);
      stack.push(...graph.get(node).map(edge => edge.key));
    }
    assert.equal(seen.size, graph.size, "Winding has an isolated branch");
    for (const via of board.vias.filter(via => via.net === net)) {
      assert.equal(graph.get(coordinates([via.x, via.y])).length, 2);
    }
    const route = [];
    let cursor = leads[0];
    let previous = null;
    while (cursor !== leads[1]) {
      const edge = graph.get(cursor).find(option => option.key !== previous);
      assert.ok(edge, net);
      route.push(edge);
      previous = cursor;
      cursor = edge.key;
    }
    paths.set(net, route);
  }
  return paths;
}

function* windingSegments(path, kind) {
  for (const { trace, reversed } of path) {
    if (kind && trace.kind !== kind) continue;
    const sequence = reversed ? trace.points.slice().reverse() : trace.points;
    for (let i = 1; i < sequence.length; i++) yield [sequence[i - 1], sequence[i], trace.layer];
  }
}

function turnsByLayer(path) {
  const turns = new Map();
  for (const [[x1, y1], [x2, y2], layer] of windingSegments(path)) {
    const angle = Math.atan2(x1 * y2 - y1 * x2, x1 * x2 + y1 * y2);
    turns.set(layer, (turns.get(layer) ?? 0) + angle / (2 * Math.PI));
  }
  return [...turns.values()];
}

function planarMoment(path, period) {
  // Equal-depth geometric approximation. Lead geometry is included, but copper
  // stack depth, source field distribution and target loss are not modeled.
  const result = [0, 0];
  const segments = [...windingSegments(path)];
  segments.push([segments.at(-1)[1], segments[0][0]]);
  for (const [[x1, y1], [x2, y2]] of segments) {
    const angle = Math.atan2(y1 + y2, x1 + x2);
    const signedArea = (x1 * y2 - y1 * x2) / 2;
    result[0] += signedArea * Math.cos(period * angle);
    result[1] += signedArea * Math.sin(period * angle);
  }
  return result;
}

function verifyRxBalance(windings, ring) {
  const cosRoute = windings.get(ring.cos.net);
  const sinRoute = windings.get(ring.sin.net);
  const cos = planarMoment(cosRoute, ring.periods);
  const sin = planarMoment(sinRoute, ring.periods);
  const cosAmplitude = Math.hypot(...cos);
  const sinAmplitude = Math.hypot(...sin);
  const difference = Math.abs(cosAmplitude - sinAmplitude) / Math.max(cosAmplitude, sinAmplitude);
  const cosPhaseBetween = (cos[0] * sin[0] + cos[1] * sin[1]) / (cosAmplitude * sinAmplitude);
  const phaseMargin = Math.sin(8 * Math.PI / 180);
  assert.ok(difference < 0.10, ring.label + " projected area mismatch " + (difference * 100).toFixed(1) + "%");
  assert.ok(Math.abs(cosPhaseBetween) < phaseMargin, ring.label + " has shifted its geometric quadrature");
  assert.ok(Math.abs(cos[1] / cosAmplitude) < phaseMargin && Math.abs(sin[0] / sinAmplitude) < phaseMargin,
    ring.label + " active winding phase should not follow the lead positions");
  const lengthByLayer = (path) => {
    const lengths = new Map();
    for (const [[x1, y1], [x2, y2], layer] of windingSegments(path)) {
      lengths.set(layer, (lengths.get(layer) ?? 0) + Math.hypot(x2 - x1, y2 - y1));
    }
    const total = [...lengths.values()].reduce((sum, length) => sum + length, 0);
    return new Map([...lengths].map(([layer, length]) => [layer, length / total]));
  };
  const cosShare = lengthByLayer(cosRoute);
  const sinShare = lengthByLayer(sinRoute);
  const copperLayers = new Set([...cosShare.keys(), ...sinShare.keys()]);
  const layerMismatch = [...copperLayers].reduce(
    (sum, layer) => sum + Math.abs((cosShare.get(layer) ?? 0) - (sinShare.get(layer) ?? 0)), 0);
  assert.ok(layerMismatch < 0.15, ring.label + " has excessive difference in per-layer copper shares");
}

function verifyLeadAngle(board, net, requested) {
  const ends = board.pads.filter(pad => pad.net === net);
  assert.equal(ends.length, 2, net);
  const centered = ends
    .map(pad => Math.atan2(pad.y, pad.x))
    .reduce(([x, y], angle) => [x + Math.cos(angle), y + Math.sin(angle)], [0, 0]);
  const actual = Math.atan2(centered[1], centered[0]) * 180 / Math.PI;
  const difference = ((actual - requested + 540) % 360) - 180;
  assert.ok(Math.abs(difference) < 2, net + " pad center deviates by " + difference.toFixed(3) + " degrees");
}

function verifyOutline(name, result) {
  const { stator, config } = result;
  if (config.statorOutline === "ears") {
    assert.equal(stator.od, config.od);
    assert.ok(stator.outline?.length > 3, name);
    const outerRadius = (config.earPCD + config.earDiameter) / 2;
    assert.ok(Math.abs(Math.max(...stator.outline.map(point => Math.hypot(...point))) - outerRadius) < 0.02, name);
    return;
  }
  assert.equal(stator.od, config.statorBoardOD);
  assert.ok(!stator.outline?.length, name);
  const bandWidth = (config.statorBoardOD - config.od) / 2;
  if (bandWidth > 0) {
    assert.equal(result.metrics.outerBand.radialWidth, bandWidth, name);
  }
  const holeRadius = config.statorMountPCD / 2;
  assert.equal(stator.holes.length, config.statorMountCount);
  for (const hole of stator.holes) assert.ok(Math.abs(Math.hypot(hole.x, hole.y) - holeRadius) < 1e-8, name);
  assert.equal(result.rotor.od, config.rotorOD);
}

assert.equal(defaults.od, 70);
assert.equal(defaults.statorBoardOD, 88);
assert.equal(defaults.statorOutline, "ring");
assert.equal(defaults.txStack, "double");
assert.equal(defaults.rxMainLayers, "adjacent");

const manifest = {};
const results = new Map();
for (const [name, input, copperPieces, pads] of cases) {
  const result = build(input);
  assert.deepEqual(result.errors, [], name);
  const statorCheck = validate(result.stator);
  assert.deepEqual(statorCheck.errors, [], name);
  assert.deepEqual(statorCheck.warnings, [], name);
  assert.deepEqual(validate(result.rotor).errors, [], name);
  assert.equal(result.stator.pads.length, pads);
  assert.equal(result.rotor.regions.length, copperPieces);
  assert.equal(result.stator.layers, input.layers ?? 4);
  assert.equal(result.rotor.layers, 2);
  const paths = verifyWindingPaths(result.stator);
  verifyOutline(name, result);
  if (["default", "compact-leads", "outer-rx-compact-leads", "four-period-compact", "eight-period-compact"].includes(name)) {
    const ring = result.metrics.rx[0];
    if (ring.routing === "balanced") {
      assert.ok(ring.cos.seamWidthDeg < 2.5 && ring.sin.seamWidthDeg < 2.5, name);
    }
    assert.deepEqual(result.stator.pads.map(pad => pad.label), ["LCIN", "LCOUT", "IN0P", "IN0N", "IN1P", "IN1N"], name);
  }
  if (name === "default" || name === "single-layer-tx") {
    const layerTurns = turnsByLayer(paths.get("TX"));
    const netTurns = layerTurns.reduce((sum, turns) => sum + turns, 0);
    assert.ok(Math.abs(Math.abs(netTurns) - result.config.txTurns) < 0.05, name);
    const spiralLayers = layerTurns.filter(turns => Math.abs(turns) >= 0.9);
    assert.equal(spiralLayers.length, result.config.txStack === "double" ? 2 : 1, name);
    assert.ok(spiralLayers.every(turns => Math.sign(turns) === Math.sign(netTurns)), name);
  }
  if (name.startsWith("outer-rx-")) {
    const ring = result.metrics.rx[0];
    assert.deepEqual(ring.mainLayers, [0, 3]);
    for (const channel of [ring.cos, ring.sin]) {
      const [top, inner1, inner2, bottom] = channel.layerLength;
      assert.ok(Math.min(top, bottom) > inner1 + inner2, channel.net + " main windings must be on the outer faces");
    }
  }
  if (name === "default" || name.startsWith("outer-rx-") || result.config.rxLeadMode === "custom") {
    verifyLeadAngle(result.stator, "TX", result.config.txLeadAngle);
    for (const ring of result.metrics.rx) {
      if (ring.routing === "balanced") verifyRxBalance(paths, ring);
      verifyLeadAngle(result.stator, ring.cos.net, result.config.cosLeadAngle);
      verifyLeadAngle(result.stator, ring.sin.net, result.config.sinLeadAngle);
    }
  }
  results.set(name, result);
  if (["default", "dual-asymmetric", "extend-to-tx-65"].includes(name)) {
    manifest[name] = { stator: result.stator, rotor: result.rotor };
  }
  if (name === "two-layer" || name === "custom-leads" || name === "compact-leads") manifest[name] = { stator: result.stator };
}
assert.ok(results.get("default").metrics.tx.radialSpan < results.get("single-layer-tx").metrics.tx.radialSpan);
assert.deepEqual(results.get("default").metrics.rx[0].mainLayers, [0, 1]);
const extended = results.get("extend-to-tx-65");
const narrow = build({ ...compact65, rotorCoverage: "rx" });
assert.deepEqual(extended.stator, narrow.stator);
assert.equal(extended.metrics.rx[0].targetInnerRadius, narrow.metrics.rx[0].targetInnerRadius);
assert.ok(extended.metrics.rx[0].targetOuterRadius >= extended.metrics.tx.outer + extended.config.traceWidth / 2 - 1e-8);
assert.ok(extended.metrics.rx[0].targetOuterRadius > narrow.metrics.rx[0].targetOuterRadius + 3);
const clipped = build({ ...compact65, rotorOD: 59 });
assert.ok(clipped.warnings.some(warning => warning.includes("限制了 TX 覆盖")));
assert.deepEqual(validate(clipped.rotor).errors, []);
const innerTx = build({ txPosition: "inner", txTurns: 4, rotorCoverage: "tx-rx" });
assert.equal(innerTx.metrics.rx[0].targetInnerRadius, innerTx.metrics.tx.inner - innerTx.config.traceWidth / 2);
assert.deepEqual(validate(innerTx.rotor).errors, []);
assert.deepEqual(build({ ...asymmetric, rotorCoverage: "tx-rx" }).rotor, results.get("dual-asymmetric").rotor);
assert.deepEqual(results.get("outer-rx-default").rotor, results.get("default").rotor);
assert.deepEqual(results.get("outer-rx-default").metrics.tx, results.get("default").metrics.tx);
const unsupportedOuterMode = build({ rxMainLayers: "outer", rxTracks: 2 });
assert.deepEqual(unsupportedOuterMode.stator, results.get("dual").stator);
assert.ok(unsupportedOuterMode.warnings.some(warning => warning.includes("全宽单接收环")));
const defaultBoard = results.get("default").stator;
const widerBoard = results.get("wider-electronics-band").stator;
for (const copper of ["tracks", "vias", "pads"]) assert.deepEqual(widerBoard[copper], defaultBoard[copper], copper);
const collidingMount = build({ statorMountPCD: 89 });
assert.ok(collidingMount.errors.length || validate(collidingMount.stator).errors.length);

function verifyPerimeter(config) {
  const before = build({ ...config, leadPlacement: "local" });
  const result = build(config);
  assert.deepEqual(result.errors, []);
  const { stator, rotor, metrics } = result;
  const checked = validate(stator);
  assert.deepEqual([checked.errors, checked.warnings], [[], []]);
  const paths = verifyWindingPaths(stator);
  assert.equal(paths.size, 3);
  for (const terminal of stator.pads) {
    const path = paths.get(terminal.net);
    const first = path[0], last = path.at(-1);
    const at = [terminal.x, terminal.y];
    const endsAt = ({ trace }) => trace.points.some(([x, y]) => x === at[0] && y === at[1]);
    assert.ok(endsAt(first) || endsAt(last), terminal.label);
    const fromWinding = endsAt(last) ? path : path.slice().reverse().map(edge => ({ ...edge, reversed: !edge.reversed }));
    const tail = fromWinding.slice(fromWinding.findIndex(({ trace }) => trace.kind === "fanout"));
    const approach = tail.slice(tail.findLastIndex(({ trace }) => trace.kind !== "fanout") + 1);
    assert.ok(approach.length > 0, terminal.label);
    for (const [[x, y], [nx, ny]] of windingSegments(approach)) {
      assert.ok(x * (nx - x) + y * (ny - y) > -1e-7, `${terminal.label} fanout must travel outward`);
    }
  }
  if (metrics.rx[0].routing === "balanced") verifyRxBalance(paths, metrics.rx[0]);
  assert.ok(Math.abs(Math.abs(turnsByLayer(paths.get("TX")).reduce((a, b) => a + b, 0)) - result.config.txTurns) < 0.05);
  assert.deepEqual(rotor, before.rotor, "Moving the leads must not change the target");
  assert.deepEqual(metrics.tx, before.metrics.tx);
  const mayMoveSeam = metrics.rx[0].routing === "matched" && metrics.rx.some((ring, index) =>
    ["cos", "sin"].some(channel => ring[channel].seamAngle !== before.metrics.rx[index][channel].seamAngle));
  if (!mayMoveSeam) assert.deepEqual(metrics.rx, before.metrics.rx);
  assert.deepEqual(stator.pads.map(pad => pad.label), before.stator.pads.map(pad => pad.label));
  for (const pad of stator.pads) {
    const r = Math.hypot(pad.x, pad.y);
    assert.equal(pad.shape, "roundrect");
    assert.deepEqual([pad.width, pad.height], [0.9, 0.9]);
    assert.ok(r - pad.diameter / 2 > config.od / 2, "All terminal copper must be outside the winding band");
    assert.ok(r < config.od / 2 + 1.5, "Landings must stay close to the winding edge");
  }
  for (const [net, requested] of [["TX", config.txLeadAngle], ["RX_COS", config.cosLeadAngle], ["RX_SIN", config.sinLeadAngle]]) {
    const pair = stator.pads.filter(pad => pad.net === net);
    assert.ok(Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y) < 1.55, "Paired landing pitch");
    const angle = Math.atan2(pair[0].y + pair[1].y, pair[0].x + pair[1].x) * 180 / Math.PI;
    assert.ok(Math.abs(((angle - requested + 540) % 360) - 180) < 1e-7, `${net} pad pair angle`);
  }
  for (const via of before.stator.vias.filter(via => !mayMoveSeam || via.net === "TX" || via.reason === "extremum"))
    assert.ok(stator.vias.includes(via) || stator.vias.some(candidate =>
    candidate.x === via.x && candidate.y === via.y && candidate.net === via.net), "Original winding vias must stay in place");
  const isPadStub = track => track.points.length === 2 && before.stator.pads.some(pad =>
    track.layer === 0 && track.net === pad.net && track.points.some(([x, y]) => x === pad.x && y === pad.y));
  const traceKeys = new Set(stator.tracks.map(track => JSON.stringify(track)));
  for (const track of before.stator.tracks.filter(track => !isPadStub(track) && (!mayMoveSeam || track.net === "TX"))) {
    assert.ok(traceKeys.has(JSON.stringify(track)), "Routes forming the active winding must stay in place");
  }
  return result;
}

const perimeter = verifyPerimeter(perimeterUser);
manifest["perimeter-user"] = { stator: perimeter.stator, rotor: perimeter.rotor };
verifyPerimeter({ ...perimeterUser, rxMainLayers: "outer", sinLeadAngle: -20 });
const dense = verifyPerimeter({ ...perimeterUser, txLeadAngle: 4.4, sinLeadAngle: -4.4 });
const nearestGroupPitch = Math.min(...dense.stator.pads.flatMap((a, i) => dense.stator.pads.slice(i + 1)
  .filter(b => a.net !== b.net).map(b => Math.hypot(a.x - b.x, a.y - b.y))));
assert.ok(nearestGroupPitch > 1.30 && nearestGroupPitch < 1.35);
manifest["perimeter-dense"] = { stator: dense.stator };

function verifyExtrema(result, layers, routing = "extrema") {
  assert.deepEqual(result.errors, []);
  const { stator, rotor, metrics } = result;
  const checked = validate(stator);
  assert.deepEqual([checked.errors, checked.warnings], [[], []]);
  assert.deepEqual(validate(rotor).errors, []);
  verifyWindingPaths(stator);
  const ring = metrics.rx[0];
  assert.equal(ring.routing, routing);
  assert.deepEqual(ring.mainLayers, layers);
  for (const channel of [ring.cos, ring.sin]) {
    const phase = channel.phaseElectrical * Math.PI / 180;
    const active = stator.tracks.filter(track => track.net === channel.net && track.kind === "rx-active");
    assert.deepEqual([...new Set(active.map(t => t.layer))].sort(), layers);
    const vias = stator.vias.filter(via => via.net === channel.net && via.reason === "extremum");
    assert.equal(vias.length, 4 * ring.periods);
    for (const { x, y } of vias) {
      const r = Math.hypot(x, y);
      assert.ok(Math.min(Math.abs(r - ring.minR), Math.abs(r - ring.maxR)) < 1e-7);
      assert.ok(Math.abs(Math.sin(ring.periods * Math.atan2(y, x) - phase)) < 1e-7);
    }
  }
}

const extremaUser = build({ ...perimeterUser, periods: 8 });
verifyExtrema(extremaUser, [0, 1]);
verifyExtrema(build({ ...perimeterUser, periods: 8, leadPlacement: "local", layers: 2 }), [0, 1]);
manifest["perimeter-extrema"] = { stator: extremaUser.stator, rotor: extremaUser.rotor };

function intersectionsOnRay(segments, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const points = [];
  for (const [[ax, ay], [bx, by], layer] of segments) {
    const a = cos * ay - sin * ax;
    const b = cos * by - sin * bx;
    if ((a < 0) === (b < 0)) continue;
    const t = a / (a - b);
    const radius = cos * (ax + t * (bx - ax)) + sin * (ay + t * (by - ay));
    if (radius > 0) points.push({ radius, layer, direction: Math.sign(b - a) });
  }
  return points.sort((a, b) => a.direction - b.direction);
}

function verifyRotationalCopper(cosRoute, sinRoute, periods) {
  const cos = [...windingSegments(cosRoute, "rx-active")];
  const sin = [...windingSegments(sinRoute, "rx-active")];
  assert.ok(cos.length > 100 && sin.length > 100, "Expected active copper in both RX channels");
  const rotation = Math.PI / (2 * periods);
  const steps = 720;
  let omitted = 0;
  for (let i = 0; i < steps; i++) {
    // Offset the rays to avoid sampling shared vertices or extremum vias.
    const angle = (i + 0.37) * 2 * Math.PI / steps;
    const a = intersectionsOnRay(cos, angle);
    const b = intersectionsOnRay(sin, angle + rotation);
    if (a.length < 2 || b.length < 2) {
      omitted++;
      continue;
    }
    assert.deepEqual(a.map(p => [p.layer, p.direction]), b.map(p => [p.layer, p.direction]),
      `Rotated RX layer or traversal differs at ${(angle * 180 / Math.PI).toFixed(2)}°`);
    assert.deepEqual(a.map(p => p.direction), [-1, 1], "Each ray should cross the two opposite winding directions");
    a.forEach((p, index) => assert.ok(Math.abs(p.radius - b[index].radius) < 0.005,
      `Rotated RX curves disagree on layer ${p.layer} at ${(angle * 180 / Math.PI).toFixed(2)}°`));
  }
  assert.ok(omitted / steps < 0.20, "Seams must leave the great majority of active copper available for comparison");
}

function verifySignedRx(cosRoute, sinRoute, periods) {
  const [cosX, cosY] = planarMoment(cosRoute, periods);
  const [sinX, sinY] = planarMoment(sinRoute, periods);
  const cosPhase = Math.atan2(cosY, cosX);
  const sinPhase = Math.atan2(sinY, sinX);
  const margin = 12 * Math.PI / 180;
  assert.ok(Math.abs(cosPhase) < margin && Math.abs(sinPhase - Math.PI / 2) < margin,
    `IN0P/IN0N or IN1P/IN1N swapped or displaced: COS=${cosPhase * 180 / Math.PI}°, SIN=${sinPhase * 180 / Math.PI}°`);
  const cosAmplitude = Math.hypot(cosX, cosY);
  const sinAmplitude = Math.hypot(sinX, sinY);
  assert.ok(Math.abs(cosAmplitude - sinAmplitude) < 0.12 * Math.max(cosAmplitude, sinAmplitude),
    "Signed projected RX fundamentals should remain balanced after adding terminals");
}

let referenceTerminals;
for (const [rxMainLayers, layerNumbers] of [["adjacent", [0, 1]], ["outer", [0, 3]]]) {
  const input = { ...onePoleReference, rxMainLayers };
  const result = verifyPerimeter(input);
  verifyExtrema(result, layerNumbers, "matched");
  const paths = verifyWindingPaths(result.stator);
  verifyRotationalCopper(paths.get("RX_COS"), paths.get("RX_SIN"), 1);
  verifySignedRx(paths.get("RX_COS"), paths.get("RX_SIN"), 1);
  // Compare the TX layout before fanout. The older RX geometry does not fit
  // both sets of compact perimeter exits, independent of the unchanged TX.
  const local = build({ ...input, leadPlacement: "local" });
  const classic = build({ ...input, leadPlacement: "local", rxTopology: "classic" });
  const classicFanout = build({ ...input, rxTopology: "classic" });
  assert.deepEqual(local.errors, []);
  assert.deepEqual(classic.errors, []);
  assert.deepEqual(result.rotor, classic.rotor, "RX routing must not modify the rotor geometry");
  if (referenceTerminals) {
    assert.deepEqual(result.stator.pads, referenceTerminals, "Changing only the RX layer pair must preserve this board's terminal assignments");
  } else {
    referenceTerminals = result.stator.pads;
    const topToBottom = referenceTerminals.slice().sort((a, b) => b.y - a.y).map(pad => pad.label);
    assert.deepEqual(topToBottom, ["LCOUT", "LCIN", "IN0P", "IN0N", "IN1P", "IN1N"]);
  }
  for (const type of ["tracks", "vias", "pads"]) {
    const selectTx = board => board[type].filter(entry => entry.net === "TX");
    assert.deepEqual(selectTx(local.stator), selectTx(classic.stator), `RX routing must preserve TX ${type}`);
    if (!classicFanout.errors.length) {
      assert.deepEqual(selectTx(result.stator), selectTx(classicFanout.stator), `RX routing must preserve ${type} for the TX exits`);
    }
  }
  manifest[`reference-one-pole-${rxMainLayers}`] = { stator: result.stator, rotor: result.rotor };
}

const invalid = [{ id: 90 }, { txTurns: 30, txStack: "single" }, { od: 54 }, { rxMainLayers: "unknown" },
  { viaDrill: 0.4, viaDiameter: 0.5 }, { statorBoardOD: 65 }, { leadPlacement: "perimeter", layers: 2 }];
for (const input of invalid) {
  assert.ok(build(input).errors.length, JSON.stringify(input));
}
const qa = path.join(__dirname, "qa");
fs.mkdirSync(qa, { recursive: true });
fs.writeFileSync(path.join(qa, "expected-boards.json"), JSON.stringify(manifest));
console.log("Geometry passed: " + (cases.length + 7) + " layouts including compact perimeter leads and extrema RX, and " + invalid.length + " invalid cases.");
