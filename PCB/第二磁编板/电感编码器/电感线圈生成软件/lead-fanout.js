(function (root) {
  "use strict";

  const validation = typeof module === "object" && module.exports ? require("./validate") : root.CoilValidation;
  const DEG = Math.PI / 180;
  const EPS = 1e-7;
  const LAND_SIZE = 0.9;
  const LAND_CORNER = LAND_SIZE / 4;
  const LAND_DIAMETER = 2 * (Math.SQRT2 * (LAND_SIZE / 2 - LAND_CORNER) + LAND_CORNER);
  const polar = (r, angle) => [r * Math.cos(angle), r * Math.sin(angle)];
  const xy = feature => [feature.x, feature.y];
  const radius = ([x, y]) => Math.hypot(x, y);
  const angle = ([x, y]) => Math.atan2(y, x);
  const deltaAngle = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
  const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < EPS;
  const stableScore = score => Math.round(score * 1e7) / 1e7;

  // An angled detour adds projected area compared to a straight segment.
  // Prefer candidates that add the least area to the winding.
  function detourArea(points) {
    let doubledArea = 0;
    for (let i = 0; i < points.length; i++) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[(i + 1) % points.length];
      doubledArea += x1 * y2 - y1 * x2;
    }
    return Math.abs(doubledArea);
  }

  function scorePath(points, terminal) {
    let length = 0, maxTurn = 0;
    let incoming = null;
    for (let i = 1; i <= points.length; i++) {
      const [x0, y0] = points[i - 1];
      const [x1, y1] = points[i] || terminal;
      const dx = x1 - x0, dy = y1 - y0;
      // Along a straight segment, r² increases when its derivative at the
      // segment start is positive. Testing only vertex radii misses backtracking.
      if (x0 * dx + y0 * dy < -EPS) return Infinity;
      const heading = Math.atan2(dy, dx);
      if (incoming !== null) maxTurn = Math.max(maxTurn, Math.abs(deltaAngle(heading, incoming)));
      incoming = heading;
      length += Math.hypot(dx, dy);
    }
    return stableScore(length + 12 * maxTurn + 0.06 * detourArea(points));
  }

  function candidates(start, transfer, terminal) {
    const startRadius = radius(start), dr = radius(transfer) - startRadius;
    if (dr <= EPS) return [];
    const startAngle = angle(start), angularChange = deltaAngle(angle(transfer), startAngle);
    const position = (fraction, extra) =>
      polar(startRadius + dr * fraction, startAngle + angularChange * fraction + extra * DEG);
    const proposals = [[start, transfer]];
    const lateralSteps = [0, 0.5, -0.5, 1, -1, 2, -2, 3, -3, 4, -4, 6, -6, 8, -8, 10, -10];
    for (const extra of lateralSteps) {
      for (const f of [0.05, 0.10, 0.18, 0.28, 0.4, 0.55, 0.72]) {
        proposals.push([start, position(f, extra), transfer]);
      }
      for (const [f, g] of [[0.12, 0.55], [0.18, 0.72], [0.25, 0.75]]) {
        proposals.push([start, position(f, extra), position(g, extra * 0.55), transfer]);
        proposals.push([start, position(f, extra), position(g, extra), transfer]);
      }
    }
    return proposals.map(points => ({ points, score: scorePath(points, terminal) }))
      .filter(candidate => Number.isFinite(candidate.score))
      .sort((a, b) => a.score - b.score);
  }

  function pointDistance(point, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared < EPS * EPS ? 0 : Math.max(0, Math.min(1,
      ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / lengthSquared));
    return Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy);
  }

  function segmentsClose(a, b, c, d, minimum) {
    if (Math.max(a[0], b[0]) + minimum < Math.min(c[0], d[0]) ||
        Math.max(c[0], d[0]) + minimum < Math.min(a[0], b[0]) ||
        Math.max(a[1], b[1]) + minimum < Math.min(c[1], d[1]) ||
        Math.max(c[1], d[1]) + minimum < Math.min(a[1], b[1])) return false;
    const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    return Math.min(pointDistance(a, c, d), pointDistance(b, c, d),
      pointDistance(c, a, b), pointDistance(d, a, b)) < minimum;
  }

  function copperCheck(board, cfg) {
    const spacing = cfg.spacing + 0.025;
    const byLayer = Array.from({ length: board.layers }, () => []);
    const presentVias = [];
    const surfacePads = [];
    const holes = board.holes.map(hole => ({ at: xy(hole), r: hole.diameter / 2 }));

    function addTrack(trace) {
      const { points, width, layer } = trace;
      for (let i = 1; i < points.length; i++) {
        byLayer[layer].push({ a: points[i - 1], b: points[i], r: width / 2, trace });
      }
    }
    function addVia(via) {
      presentVias.push({ at: xy(via), r: via.diameter / 2 });
    }
    function addPad(pad) {
      surfacePads.push({ at: xy(pad), r: pad.diameter / 2 });
    }
    board.tracks.forEach(addTrack);
    board.vias.forEach(addVia);

    function segmentClear(a, b, width, layer, joins = [], sourceTrace = null) {
      const r = width / 2;
      const bound = r + cfg.edgeClearance;
      if (Math.max(radius(a), radius(b)) > board.od / 2 - bound) return false;
      if (board.id > 0 && pointDistance([0, 0], a, b) < board.id / 2 + bound) return false;
      if (holes.some(hole => pointDistance(hole.at, a, b) < hole.r + bound)) return false;
      const closeFeature = feature => !joins.some(join => same(join, feature.at)) &&
        pointDistance(feature.at, a, b) < feature.r + r + spacing;
      if (presentVias.some(closeFeature) || ((layer === 0 || layer === null) && surfacePads.some(closeFeature))) return false;
      const layerCopper = layer === null ? byLayer.flat() : byLayer[layer];
      return !layerCopper.some(segment =>
        !(segment.trace === sourceTrace && (same(segment.a, a) || same(segment.b, a))) &&
        segmentsClose(a, b, segment.a, segment.b, r + segment.r + spacing));
    }
    return { segmentClear, addTrack, addVia, addPad };
  }

  function attemptRoute(board, cfg, assignment, order) {
    const fail = message => ({ board, errors: [message] });
    if (board.layers !== 4 || cfg.rxTracks !== 1 || cfg.rxBand !== "full" || cfg.statorOutline !== "ring") {
      return fail("外圈接线端需要四层定子、全宽单接收环和整圈外扩板框。");
    }
    const minPadRadius = cfg.od / 2 + LAND_DIAMETER / 2 + 0.025;
    const maxPadRadius = Math.min(cfg.od / 2 + 1.45,
      board.od / 2 - LAND_DIAMETER / 2 - cfg.edgeClearance - 0.025);
    if (minPadRadius >= maxPadRadius - EPS) {
      return fail("线圈外侧空间不足以放置接线焊盘，请增大定子板外径。");
    }
    const preferredRadius = cfg.od / 2 + 0.75;
    const leadRadius = Math.max(minPadRadius, Math.min(maxPadRadius, preferredRadius));
    const fanout = { ...board, pads: [], vias: [...board.vias], tracks: [...board.tracks] };
    const groupAngles = new Map([["TX", cfg.txLeadAngle], ["RX_COS", cfg.cosLeadAngle], ["RX_SIN", cfg.sinLeadAngle]]);
    const groups = new Map();
    const asVia = (net, [x, y]) => ({ net, x, y, diameter: cfg.viaDiameter, drill: cfg.viaDrill });
    const asTrack = (net, layer, points) => ({ net, layer, width: cfg.traceWidth, points, kind: "fanout" });
    const endpoints = [];
    for (const originalPad of board.pads) {
      const { net, label } = originalPad;
      if (!groupAngles.has(net)) return fail("当前线圈的端子名称与外圈引出不匹配。");
      const start = xy(originalPad);
      let sourceTrace = board.tracks.find(trace => trace.net === net && trace.layer === 0 &&
        (same(start, trace.points[0]) || same(start, trace.points.at(-1))));
      const adjacent = sourceTrace?.points.length === 2 && sourceTrace.points.find(p => !same(start, p));
      const reuseVia = net !== "TX" && adjacent && board.vias.some(via => via.net === net && same(adjacent, xy(via)));
      if (reuseVia) {
        fanout.tracks = fanout.tracks.filter(trace => trace !== sourceTrace);
        sourceTrace = null;
      }
      if (!sourceTrace && !reuseVia) return fail(`${label} 没有可用的线圈端点。`);
      endpoints.push({ originalPad, net, label, start: reuseVia ? adjacent : start, sourceTrace, reuseVia });
    }
    const check = copperCheck(fanout, cfg);
    const addVia = via => { fanout.vias.push(via); check.addVia(via); };
    const addTrack = trace => { fanout.tracks.push(trace); check.addTrack(trace); };
    for (const port of endpoints) {
      const { start, label, net, sourceTrace, reuseVia } = port;
      if (!reuseVia && net !== "TX") {
        if (!check.segmentClear(start, start, cfg.viaDiameter, null, [], sourceTrace)) {
          return fail(`${label} 的换层过孔空间不足，请调整引出角或减小过孔直径。`);
        }
        addVia(asVia(net, start));
      }
      if (!groups.has(net)) groups.set(net, []);
      groups.get(net).push(port);
    }

    const leads = [];
    const terminalSpacing = LAND_DIAMETER + cfg.spacing + 0.04;
    const viaToPad = (cfg.viaDiameter + LAND_DIAMETER) / 2 + cfg.spacing + 0.04;
    const radialSteps = [0, 0.2, -0.2, 0.4, -0.4, 0.6, -0.6];
    const radii = [
      ...radialSteps.map(offset => leadRadius + offset).filter(r => r >= minPadRadius && r <= maxPadRadius),
      minPadRadius, maxPadRadius
    ];
    for (const [net, group] of groups) {
      if (group.length !== 2) return fail(`${net} 需要两个接线端子。`);
      const axis = groupAngles.get(net) * DEG;
      group.sort((a, b) => stableScore(deltaAngle(angle(xy(a.originalPad)), axis)) -
        stableScore(deltaAngle(angle(xy(b.originalPad)), axis)) || a.label.localeCompare(b.label, "en"));
      const flip = net === "RX_COS" ? assignment & 1 : net === "RX_SIN" ? assignment & 2 : false;
      if (flip) group.reverse();
      let pair;
      for (const r of radii) {
        const half = Math.asin(terminalSpacing / (2 * r));
        if (!Number.isFinite(half)) continue;
        const proposal = group.map((port, i) => {
          const a = axis + (i === 0 ? -half : half);
          return { ...port, angle: a, r, terminal: polar(r, a) };
        });
        if (!proposal.every(port => check.segmentClear(port.terminal, port.terminal, LAND_DIAMETER, 0))) continue;
        pair = proposal;
        break;
      }
      if (!pair) return fail(`${net} 的外圈焊盘靠近其他焊盘或安装孔，请调整引出角或扩大外圈。`);
      for (const port of pair) {
        const [x, y] = port.terminal;
        const pad = { ...port.originalPad, x, y, shape: "roundrect",
          width: LAND_SIZE, height: LAND_SIZE, cornerRadius: LAND_CORNER, diameter: LAND_DIAMETER };
        fanout.pads.push(pad);
        check.addPad(pad);
        leads.push(port);
      }
    }

    // Begin with the inner layer least occupied by the receive windings.
    const pairLayers = new Map();
    const ports = order === "reverse" ? leads.slice().reverse() : order === "sin-first" ?
      [...leads.slice(0, 2), ...leads.slice(4), ...leads.slice(2, 4)] :
      order === "reverse-sin" ? [...leads.slice(0, 4), ...leads.slice(4).reverse()] : leads;
    let worstBend = 0, totalScore = 0;
    for (const port of ports) {
      const { terminal, start, r, net, sourceTrace } = port;
      if (net === "TX") {
        const score = scorePath([start], terminal);
        if (Number.isFinite(score) && check.segmentClear(start, terminal, cfg.traceWidth, 0, [terminal], sourceTrace)) {
          addTrack(asTrack(net, 0, [start, terminal]));
          totalScore += score;
          continue;
        }
        if (!check.segmentClear(start, start, cfg.viaDiameter, null, [], sourceTrace)) {
          return fail(`${port.label} 的换层过孔空间不足，请调整引出角或减小过孔直径。`);
        }
        addVia(asVia(net, start));
      }
      const layers = pairLayers.get(net) === 1 ? [1, 2] : [2, 1];
      let result;
      for (const inset of [viaToPad, viaToPad + 0.35, viaToPad + 0.7]) {
        const transfer = polar(r - inset, port.angle);
        if (!check.segmentClear(transfer, transfer, cfg.viaDiameter, null) ||
            !check.segmentClear(transfer, terminal, cfg.traceWidth, 0, [terminal])) continue;
        const attempts = candidates(start, transfer, terminal);
        for (const layer of layers) {
          const candidate = attempts.find(({ points, score }) => (!result || score < result.score) &&
            points.slice(1).every((p, i) => check.segmentClear(points[i], p, cfg.traceWidth, layer, i === 0 ? [start] : [])));
          if (candidate) result = { layer, points: candidate.points, transfer, score: candidate.score };
        }
      }
      if (!result) return fail(`${port.label} 无法在当前角度引到外圈，请调整角度或增大外圈。`);
      const points = [...result.points, terminal];
      let heading = null;
      for (let i = 1; i < points.length; i++) {
        const [x0, y0] = points[i - 1], [x1, y1] = points[i];
        const next = Math.atan2(y1 - y0, x1 - x0);
        if (heading !== null) worstBend = Math.max(worstBend, Math.abs(deltaAngle(next, heading)));
        heading = next;
      }
      totalScore += result.score;
      pairLayers.set(net, result.layer);
      addVia(asVia(net, result.transfer));
      addTrack(asTrack(net, result.layer, result.points));
      addTrack(asTrack(net, 0, [result.transfer, terminal]));
    }

    const padsByLabel = new Map(fanout.pads.map(pad => [pad.label, pad]));
    fanout.pads = board.pads.map(pad => padsByLabel.get(pad.label));
    const checked = validation.validate(fanout, { clearance: cfg.spacing, edgeClearance: cfg.edgeClearance });
    return checked.errors.length ? { board, errors: checked.errors } :
      { board: fanout, errors: [], worstBend, totalScore };
  }

  function route(board, cfg) {
    const strategies = [[0, "forward"], [0, "reverse-sin"], [2, "forward"], [3, "forward"],
      [0, "reverse"], [1, "forward"], [1, "reverse"], [3, "reverse"], [0, "sin-first"]];
    let best = null, firstError;
    for (const [assignment, order] of strategies) {
      const attempt = attemptRoute(board, cfg, assignment, order);
      if (attempt.errors.length) {
        firstError ??= attempt;
        continue;
      }
      const rank = stableScore(attempt.totalScore + 30 * attempt.worstBend);
      if (!best || rank < best.rank) best = { ...attempt, rank };
      if (attempt.worstBend <= Math.PI / 4) break;
    }
    return best ? { board: best.board, errors: [] } : firstError;
  }

  const api = { route };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CoilLeadFanout = api;
})(typeof globalThis === "object" ? globalThis : this);
