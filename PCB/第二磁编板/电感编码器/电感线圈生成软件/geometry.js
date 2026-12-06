(function (root) {
  "use strict";

  const TAU = 2 * Math.PI;
  const DEG = Math.PI / 180;
  const EPS = 1e-8;
  const outline = typeof module === "object" && module.exports ? require("./outline") : root.CoilOutline;
  const validation = typeof module === "object" && module.exports ? require("./validate") : root.CoilValidation;
  const fanout = typeof module === "object" && module.exports ? require("./lead-fanout") : root.CoilLeadFanout;
  const rxExtrema = typeof module === "object" && module.exports ? require("./rx-extrema") : root.CoilRxExtrema;
  const defaults = Object.freeze({
    od: 70, id: 41, rotorOD: 70, rotorID: 42,
    statorOutline: "ring", statorBoardOD: 88,
    layers: 4, thickness: 1.0, rotorThickness: 0.8,
    periods: 1, innerPeriods: 1, rxTracks: 1, rxBand: "full", trackGap: 2.0, gap: 1.0,
    traceWidth: 0.25, spacing: 0.20, viaDiameter: 0.58, viaDrill: 0.30,
    padDiameter: 1.20, edgeClearance: 0.45, txTurns: 6, txPosition: "outer", txStack: "double",
    txLeadAngle: 270, cosLeadAngle: 0, sinLeadAngle: 90, rxLeadMode: "auto", rxMainLayers: "adjacent", leadPlacement: "local",
    rxTopology: "auto",
    rxAmplitude: 0, rotorFill: 0.50, rotorShape: "sector", rotorCoverage: "rx", rotorPhase: 0,
    statorMountCount: 4, statorMountPCD: 78, statorMountDiameter: 3.2, statorMountPhase: 0,
    rotorMountCount: 0, rotorMountPCD: 48, rotorMountDiameter: 3.2, rotorMountPhase: 0,
    earCount: 4, earPCD: 78, earDiameter: 10, earAngle: 0
  });

  const numberSpecs = {
    od: [10, 240], id: [0, 235], rotorOD: [10, 240], rotorID: [0, 235], statorBoardOD: [10, 240],
    thickness: [0.2, 4], rotorThickness: [0.2, 4], periods: [1, 24, true],
    innerPeriods: [1, 24, true], rxTracks: [1, 2, true], trackGap: [0.4, 30],
    gap: [0.05, 20], traceWidth: [0.10, 2.0], spacing: [0.10, 3.0],
    viaDiameter: [0.30, 3.0], viaDrill: [0.15, 2.0], padDiameter: [0.45, 5],
    edgeClearance: [0.15, 5], txTurns: [1, 30, true], rxAmplitude: [0, 60],
    rotorFill: [0.1, 0.9], rotorPhase: [-360, 360], txLeadAngle: [-360, 360],
    cosLeadAngle: [-360, 360], sinLeadAngle: [-360, 360],
    statorMountCount: [0, 24, true], statorMountPCD: [0, 240], statorMountDiameter: [0.5, 16],
    statorMountPhase: [-360, 360], rotorMountCount: [0, 24, true], rotorMountPCD: [0, 240],
    rotorMountDiameter: [0.5, 16], rotorMountPhase: [-360, 360],
    earCount: [0, 24, true], earPCD: [0, 240], earDiameter: [1, 40], earAngle: [-360, 360]
  };

  const point = (radius, angle) => [radius * Math.cos(angle), radius * Math.sin(angle)];
  const show = value => value.toFixed(2);
  const trackLength = tracks => tracks.reduce((sum, item) => sum + item.points.slice(1).reduce((line, p, i) =>
    line + Math.hypot(p[0] - item.points[i][0], p[1] - item.points[i][1]), 0), 0);

  function configFrom(input, errors) {
    const cfg = { ...defaults, ...input };
    for (const [field, [min, max, integer]] of Object.entries(numberSpecs)) {
      const value = typeof cfg[field] === "string" && cfg[field].trim() === "" ? NaN : Number(cfg[field]);
      if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
        errors.push(`参数 ${field} 应为 ${min}–${max}${integer ? " 范围内的整数" : " 之间的数值"}。`);
        cfg[field] = defaults[field];
      } else {
        cfg[field] = value;
      }
    }
    cfg.layers = Number(cfg.layers);
    if (![2, 4, 6].includes(cfg.layers)) errors.push("定子层数应为 2、4 或 6。");
    if (!["ring", "ears"].includes(cfg.statorOutline)) errors.push("定子外形应选择整圈外扩或外伸固定耳。");
    if (!["outer", "inner"].includes(cfg.txPosition)) errors.push("激励线圈位置应选择外圈或内圈。");
    if (!["single", "double"].includes(cfg.txStack)) errors.push("请选择 TX 单层或双层串联。");
    if (!["auto", "custom"].includes(cfg.rxLeadMode)) errors.push("请选择接收引出角设置。");
    if (!["local", "perimeter"].includes(cfg.leadPlacement)) errors.push("引出焊盘请选择绕组旁或外圈器件区。");
    if (!["adjacent", "outer"].includes(cfg.rxMainLayers)) errors.push("请选择 RX 顶层＋第一内层或顶层＋底层。");
    if (!["auto", "extrema", "classic"].includes(cfg.rxTopology)) errors.push("请选择有效的 RX 换层方式。");
    if (!["full", "outer", "inner"].includes(cfg.rxBand)) errors.push("单接收环可选择全宽、外环或内环。");
    if (!["sector", "tapered"].includes(cfg.rotorShape)) errors.push("请选择扇区或渐变靶片铜形。");
    if (!["rx", "tx-rx"].includes(cfg.rotorCoverage)) errors.push("请选择靶铜覆盖范围。");
    if (cfg.id >= cfg.od || cfg.rotorID >= cfg.rotorOD) errors.push("中心孔径应小于各自板子的外径。");
    if (cfg.viaDrill + 0.20 > cfg.viaDiameter + EPS) errors.push("过孔焊盘与钻孔之间的单边铜环至少需要 0.10 mm。");
    if (cfg.padDiameter < cfg.traceWidth + EPS) errors.push("接线焊盘直径应大于线宽。");
    return cfg;
  }

  function makeBoard(name, layers, od, id, thickness, cfg) {
    return { name, layers, od, id, thickness, clearance: cfg.spacing,
      edgeClearance: cfg.edgeClearance, tracks: [], vias: [], pads: [], regions: [], holes: [] };
  }

  function outlineWithEars(board, cfg, errors) {
    if (!cfg.earCount) return;
    const radius = board.od / 2;
    const earRadius = cfg.earDiameter / 2;
    const centerRadius = cfg.earPCD / 2;
    if (centerRadius >= radius + earRadius - 0.25 || centerRadius <= radius - earRadius + 0.05) {
      errors.push("固定耳应适当伸出定子外缘并与主板框重叠。请检查固定耳分度圆和直径。");
      return;
    }
    const spacingAngle = TAU / cfg.earCount;
    if (cfg.earCount > 1 && 2 * centerRadius * Math.sin(spacingAngle / 2) <= cfg.earDiameter) {
      errors.push("相邻固定耳相交。请减少固定耳数量、减小直径或增加分度圆。");
      return;
    }
    const intersection = Math.acos((radius * radius + centerRadius * centerRadius - earRadius * earRadius) / (2 * radius * centerRadius));
    const pointAtEarJoin = point(radius, intersection);
    const earArc = Math.atan2(pointAtEarJoin[1], pointAtEarJoin[0] - centerRadius);
    const scaleFor = r => Math.max(12, Math.PI / Math.acos(1 - Math.min(0.01 / r, 1)) / TAU);
    board.outline = [];
    for (let n = 0; n < cfg.earCount; n++) {
      const angle = cfg.earAngle * DEG + n * spacingAngle;
      const [x, y] = point(centerRadius, angle);
      const ear = curve(angle - earArc, angle + earArc, () => earRadius, scaleFor(earRadius));
      board.outline.push(...ear.slice(0, -1).map(([dx, dy]) => [x + dx, y + dy]));
      const rim = curve(angle + intersection, angle + spacingAngle - intersection, () => radius, scaleFor(radius));
      board.outline.push(...rim.slice(0, -1));
    }
  }

  function mountingHoles(board, count, pcd, diameter, phase, errors, label) {
    if (count > 1 && pcd * Math.sin(Math.PI / count) <= diameter + EPS) {
      errors.push(`${label}安装孔之间相交。`);
    }
    for (let n = 0; n < count; n++) {
      const [x, y] = point(pcd / 2, phase * DEG + n * TAU / count);
      board.holes.push({ x, y, diameter });
    }
  }

  function curve(from, to, radius, scale) {
    const steps = Math.max(1, Math.ceil(Math.abs(to - from) * scale));
    return Array.from({ length: steps + 1 }, (_, i) => {
      const angle = from + (to - from) * i / steps;
      return point(radius(angle), angle);
    });
  }

  function track(board, net, layer, width, points) {
    board.tracks.push({ net, layer, width, points });
  }

  function via(board, net, p, cfg) {
    board.vias.push({ net, x: p[0], y: p[1], diameter: cfg.viaDiameter, drill: cfg.viaDrill });
  }

  function pad(board, net, p, label, cfg) {
    board.pads.push({ net, x: p[0], y: p[1], diameter: cfg.padDiameter, label });
  }

  function txDimensions(cfg) {
    const double = cfg.txStack === "double" && cfg.txTurns > 1;
    const pitch = cfg.traceWidth + cfg.spacing + 0.055;
    const viaPitch = (cfg.viaDiameter + cfg.traceWidth) / 2 + cfg.spacing + 0.035;
    const turnsPerLayer = double ? Math.ceil(cfg.txTurns / 2) : cfg.txTurns;
    const routedPitch = double ? Math.max(pitch, viaPitch) : pitch;
    return { double, pitch: routedPitch, radialSpan: turnsPerLayer * routedPitch };
  }

  function txLayout(board, cfg, inner, outer, dimensions, compact) {
    const w = cfg.traceWidth;
    const bottom = board.layers - 1;
    const { double, pitch, radialSpan } = dimensions;
    const net = "TX";
    const isOuter = cfg.txPosition === "outer";
    const fromRadius = isOuter ? outer - radialSpan : inner + radialSpan;
    const toRadius = isOuter ? outer : inner;
    const lead = cfg.txLeadAngle * DEG;
    const leadRadius = toRadius + (isOuter ? 1 : -1) * (cfg.padDiameter / 2 + cfg.spacing + w / 2 + 0.08);
    const shortAngle = (cfg.padDiameter + cfg.spacing + (compact ? 0.15 : 0.35)) / leadRadius;
    const start = lead + shortAngle / 2;
    const toPad = point(leadRadius, start);
    const fromPad = point(leadRadius, lead - shortAngle / 2);
    const sampling = Math.max(65, toRadius * 4, fromRadius * 4);

    if (double) {
      const bottomTurns = Math.floor(cfg.txTurns / 2);
      const topTurns = cfg.txTurns - bottomTurns;
      const sourceAngle = lead - shortAngle * 1.10;
      const jointAngle = lead + TAU * bottomTurns;
      const endAngle = start + TAU * (bottomTurns + topTurns);
      const source = point(leadRadius, sourceAngle);
      const joint = point(fromRadius, jointAngle);
      // Both branches increase polar angle along the current path. Their fields
      // add even though their radial travel is in opposite directions.
      const winding = (a, b, ra, rb) => curve(a, b, angle => ra + (rb - ra) * (angle - a) / (b - a), sampling);
      const lowerPoints = winding(sourceAngle, jointAngle, toRadius, fromRadius);
      const topPoints = winding(jointAngle, endAngle, fromRadius, toRadius);
      lowerPoints[lowerPoints.length - 1] = joint;
      topPoints[0] = joint;
      track(board, net, 0, w, [fromPad, source]);
      via(board, net, source, cfg);
      track(board, net, bottom, w, [source, ...lowerPoints]);
      via(board, net, joint, cfg);
      track(board, net, 0, w, [...topPoints, toPad]);
      pad(board, net, fromPad, "LCIN", cfg);
      pad(board, net, toPad, "LCOUT", cfg);
      return { inner: Math.min(fromRadius, toRadius), outer: Math.max(fromRadius, toRadius),
        pitch, radialSpan, turnsByLayer: { 0: topTurns, [bottom]: bottomTurns }, leadAngle: cfg.txLeadAngle };
    }

    const end = start + TAU * cfg.txTurns;
    const startPoint = point(fromRadius, start);
    const turns = curve(start, end, a => fromRadius + (toRadius - fromRadius) * (a - start) / (end - start), sampling);
    const endpoint = point(toRadius, end);
    turns[0] = startPoint;
    turns[turns.length - 1] = endpoint;
    track(board, net, 0, w, [...turns, toPad]);
    via(board, net, startPoint, cfg);

    const transferRadius = leadRadius;
    const transferAngle = end - shortAngle * 1.55;
    const transfer = point(transferRadius, transferAngle);
    // The return trace crosses all TX turns on the opposite face. Its two vias
    // are at the innermost winding end and past the outermost winding end.
    const bottomKick = point(fromRadius + (isOuter ? 1 : -1) * pitch * 0.5, start - shortAngle * 0.5);
    track(board, net, bottom, w, [startPoint, bottomKick, transfer]);
    via(board, net, transfer, cfg);
    track(board, net, 0, w, [transfer, fromPad]);
    pad(board, net, fromPad, "LCIN", cfg);
    pad(board, net, toPad, "LCOUT", cfg);
    return { inner: Math.min(fromRadius, toRadius), outer: Math.max(fromRadius, toRadius),
      pitch, radialSpan, turnsByLayer: { 0: cfg.txTurns }, leadAngle: cfg.txLeadAngle };
  }

  function rxBalanced(board, cfg, ring, errors, leadStyle) {
    const { radius, amplitude, periods } = ring;
    const matched = ring.routing === "matched";
    const w = cfg.traceWidth;
    const channels = [
      { suffix: "COS", input: 0, phase: 0, leadAngle: cfg.cosLeadAngle },
      { suffix: "SIN", input: 1, phase: Math.PI / 2, leadAngle: cfg.sinLeadAngle },
    ];
    const [mainForward, mainReturn] = ring.mainLayers;
    const bridges = 2;
    // With the return winding on the bottom face, move the seam links and
    // terminal routing to the now unused first inner layer.
    const bottom = board.layers - 1;
    const turnaround = mainReturn === bottom ? 1 : bottom;
    const sampling = Math.max(85, (radius + amplitude) * 4, periods * 22);
    const viaGap = (cfg.viaDiameter + w) / 2 + cfg.spacing + 0.07;
    const nearestRadius = radius - amplitude;
    const leadGap = (cfg.padDiameter + cfg.viaDiameter) / 2 + cfg.spacing + 0.12;
    // The two seam via centers must be at least one diameter plus clearance apart.
    const slitHalf = leadStyle
      ? Math.asin((cfg.viaDiameter + cfg.spacing + leadStyle.viaMargin) / (2 * nearestRadius))
      : (cfg.viaDiameter + cfg.spacing + 0.20) / nearestRadius;
    const branches = channels.flatMap(channel => [1, -1].map(sign => ({
      channel, sign, layer: sign === 1 ? mainForward : mainReturn, intervals: [],
      radial: theta => radius + sign * amplitude * Math.cos(periods * theta - channel.phase),
    })));

    // Dip to a common layer at the isolated intersections of both main layers.
    // Alternating the two channels distributes the local bridges between them.
    const slope = periods * amplitude / nearestRadius;
    const required = viaGap * Math.sqrt(1 + slope * slope) / (Math.SQRT2 * amplitude);
    if (!matched && required >= Math.sin(Math.PI / 8)) {
      errors.push(`${ring.label}的同层跨线空间不足。请增大环宽、减小孔盘或降低极对数。`);
      return { cos: null, sin: null };
    }
    const crossingHalf = Math.asin(required) / periods;
    for (let k = -2 * periods - 3; !matched && k <= 4 * periods + 3; k++) {
      const theta = (Math.PI / 4 + Math.PI * k) / periods;
      const first = k % 2 === 0 ? 0 : 2;
      for (const branch of branches.slice(first, first + 2))
        branch.intervals.push([theta - crossingHalf, theta + crossingHalf]);
    }

    const metrics = {};
    const prefix = cfg.rxTracks === 1 ? "" : ring.name === "RX_IN" ? "I-" : "O-";
    const pendingPads = [];
    for (const channel of channels) {
      const net = `${ring.name}_${channel.suffix}`;
      const [plus, minus] = branches.filter(branch => branch.channel === channel);
      // Preserve the sinusoidal kernel's phase. Move only the seam to a
      // nearby clear position, then route the pads to the requested azimuth.
      const lead = channel.leadAngle * DEG;
      const clearanceAt = (branch, theta) => Math.min(...branches.filter(b => b !== branch)
        .map(other => Math.abs(branch.radial(theta) - other.radial(theta)))) / Math.sqrt(1 + slope * slope);
      const candidateStep = Math.PI / (64 * periods);
      const offsets = [0, ...Array.from({ length: 40 }, (_, i) => [i + 1, -i - 1]).flat()];
      let seam;
      let skip = (channel.input === 0 && leadStyle?.nextCosSeam ? 1 : 0)
        + (matched && channel.input === 1 ? leadStyle?.skipSinSeams ?? 0 : 0);
      for (const offset of offsets) {
        const test = lead + offset * candidateStep;
        if (test < -TAU || test > TAU * 2) continue;
        if (matched) {
          const peak = Math.round((periods * test - channel.phase) / Math.PI);
          const peakClearance = (cfg.viaDiameter + cfg.spacing + 0.04) / nearestRadius;
          if (Math.abs(test - (channel.phase + peak * Math.PI) / periods) <= slitHalf + peakClearance) continue;
        }
        if ([plus, minus].some(branch => branch.intervals.some(([a, b]) =>
          a - slitHalf <= test && test <= b + slitHalf))) continue;
        if ([test + slitHalf, test - slitHalf].some(theta => [plus, minus].some(branch => clearanceAt(branch, theta) <= viaGap))) continue;
        if (Math.abs(plus.radial(test) - minus.radial(test)) < cfg.padDiameter + cfg.spacing + 0.12) continue;
        if (skip > 0) {
          skip--;
          continue;
        }
        seam = test;
        break;
      }
      if (seam === undefined) {
        errors.push(`${ring.label} ${channel.suffix} 引出附近没有可用的换层空间。请调整引出角或增大接收环宽。`);
        metrics[channel.suffix.toLowerCase()] = null;
        continue;
      }
      const from = seam + slitHalf;
      const to = seam + TAU - slitHalf;
      const layerLength = Array(board.layers).fill(0);
      const record = (layer, points, kind) => {
        track(board, net, layer, w, points);
        if (matched && kind) board.tracks.at(-1).kind = kind;
        layerLength[layer] += points.slice(1).reduce((sum, p, i) =>
          sum + Math.hypot(p[0] - points[i][0], p[1] - points[i][1]), 0);
      };
      let crossingCount = 0;
      let peakVias = 0;
      for (const branch of [plus, minus]) {
        let cursor = from;
        if (matched) {
          // The profiles meet in projection with opposite radial slopes.
          // Put the rising and falling branches on separate copper layers.
          const layerAt = theta => branch.sign * Math.sin(periods * theta - channel.phase) < 0 ? mainForward : mainReturn;
          for (let k = Math.floor((periods * from - channel.phase) / Math.PI) + 1; ; k++) {
            const peak = (channel.phase + k * Math.PI) / periods;
            if (peak >= to - EPS) break;
            const points = curve(cursor, peak, branch.radial, sampling);
            record(layerAt((cursor + peak) / 2), points, "rx-active");
            via(board, net, points.at(-1), cfg);
            board.vias.at(-1).reason = "extremum";
            peakVias++;
            cursor = peak;
          }
          record(layerAt((cursor + to) / 2), curve(cursor, to, branch.radial, sampling), "rx-active");
          continue;
        }
        for (const [a, b] of branch.intervals) {
          if (a <= from + EPS || b >= to - EPS) continue;
          via(board, net, point(branch.radial(a), a), cfg);
          via(board, net, point(branch.radial(b), b), cfg);
          record(branch.layer, curve(cursor, a, branch.radial, sampling));
          record(bridges, curve(a, b, branch.radial, sampling));
          cursor = b;
          crossingCount++;
        }
        record(branch.layer, curve(cursor, to, branch.radial, sampling));
      }
      const pEnd = point(plus.radial(to), to), nEnd = point(minus.radial(to), to);
      via(board, net, pEnd, cfg);
      via(board, net, nEnd, cfg);
      record(turnaround, [pEnd, nEnd], "rx-seam");

      for (const [branch, sign] of [[plus, "P"], [minus, "N"]]) {
        const at = point(branch.radial(from), from);
        via(board, net, at, cfg);
        pendingPads.push({ at, bestRadius: branch.radial(seam), lead, from, record, net,
          label: `${prefix}IN${channel.input}${sign}` });
      }
      metrics[channel.suffix.toLowerCase()] = { net, leadAngle: channel.leadAngle, seamAngle: seam / DEG,
        seamWidthDeg: 2 * slitHalf / DEG, phaseElectrical: channel.phase / DEG, layerLength, crossings: crossingCount };
      if (matched) Object.assign(metrics[channel.suffix.toLowerCase()], {
        topology: "matched", mainLayers: [...ring.mainLayers], peakVias
      });
    }

    const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const segmentDistance = (p, a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
    };
    const pointFits = (pt, size, layer, accept = null) => {
      const clearance = cfg.spacing + 0.025;
      const r = Math.hypot(...pt);
      if (r < cfg.id / 2 + cfg.edgeClearance + size / 2 || r > cfg.od / 2 - cfg.edgeClearance - size / 2) return false;
      const nearby = (thing, required) => Math.abs(thing.x - pt[0]) < required && Math.abs(thing.y - pt[1]) < required
        && distance(pt, [thing.x, thing.y]) < required;
      if (board.vias.some(thing => (!accept || distance(accept, [thing.x, thing.y]) > EPS)
        && nearby(thing, (size + thing.diameter) / 2 + clearance))) return false;
      if (layer !== turnaround && board.pads.some(thing => nearby(thing, (size + thing.diameter) / 2 + clearance))) return false;
      if (board.holes.some(thing => nearby(thing, (size + thing.diameter) / 2 + cfg.edgeClearance))) return false;
      return !board.tracks.some(trace => {
        if (layer !== null && layer !== trace.layer) return false;
        const required = (size + trace.width) / 2 + clearance;
        return trace.points.some((a, i) => {
          const b = trace.points[i + 1];
          if (!b || (accept && (distance(accept, a) < EPS || distance(accept, b) < EPS))) return false;
          if (Math.min(a[0], b[0]) - required > pt[0] || Math.max(a[0], b[0]) + required < pt[0] ||
            Math.min(a[1], b[1]) - required > pt[1] || Math.max(a[1], b[1]) + required < pt[1]) return false;
          return segmentDistance(pt, a, b) < required;
        });
      });
    };

    function routeFits(points, layer, start) {
      return points.slice(1).every((b, i) => {
        const a = points[i], length = distance(a, b);
        const steps = Math.max(1, Math.ceil(length / 0.12));
        return Array.from({ length: steps }, (_, step) => (step + 1) / steps).every(t => {
          const pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
          return pointFits(pt, w, layer, distance(start, pt) < leadGap ? start : null);
        });
      });
    }

    for (const port of pendingPads) {
      const { at, lead, bestRadius, net, record, label } = port;
      const size = cfg.padDiameter;
      const preferred = angle => (lead - port.from) >= 0 ? -angle : angle;
      const shifts = [0, ...Array.from({ length: 18 }, (_, i) => [(i + 1) * 0.15, -(i + 1) * 0.15]).flat()];
      let selected;
      for (const delta of shifts) {
        const padRadius = bestRadius + delta;
        const terminal = point(padRadius, lead);
        if (!(padRadius > nearestRadius - 0.65 && padRadius < radius + amplitude + 0.65) || !pointFits(terminal, size, 0)) continue;
        const transferAngles = [1, -1, 1.5, -1.5, 2, -2, 2.5, -2.5].map(f => lead + preferred(f * leadGap / padRadius));
        for (const turn of transferAngles) {
          const transfer = point(padRadius, turn);
          if (!pointFits(transfer, cfg.viaDiameter, null)
            || !routeFits([transfer, terminal], 0, transfer)) continue;
          const fromAngle = port.from;
          const alternatives = [[at, transfer], [at, ...curve(fromAngle, turn, () => padRadius, 24), transfer],
            [at, point(Math.hypot(...at), turn), transfer]];
          const route = alternatives.find(points => routeFits(points, turnaround, at));
          if (!route) continue;
          selected = { transfer, terminal, route };
          break;
        }
        if (selected) break;
      }
      if (!selected) {
        errors.push(`${ring.label} ${label} 在指定角度没有足够的引出空间。请调整引出角或放宽线圈区。`);
        continue;
      }
      const { transfer, terminal, route } = selected;
      via(board, net, transfer, cfg);
      record(turnaround, route.filter((p, i) => !i || distance(p, route[i - 1]) > EPS), "rx-lead");
      record(0, [transfer, terminal], "rx-lead");
      pad(board, net, terminal, label, cfg);
    }
    return metrics;
  }

  function rxLayout(board, cfg, ring, cosine, errors, seamOffset, compact) {
    const radius = ring.radius;
    const amplitude = ring.amplitude;
    const period = ring.periods;
    const w = cfg.traceWidth;
    const upper = 0;
    const lower = board.layers - 1;
    const primary = cosine ? upper : lower;
    const bridgeLayer = cosine ? upper + 1 : lower - 1;
    const dedicated = board.layers >= 4;
    const returnLayer = dedicated ? bridgeLayer : primary;
    const phase = cosine ? 0 : Math.PI / 2;
    const suffix = cosine ? "COS" : "SIN";
    const channel = cosine ? "0" : "1";
    const net = `${ring.name}_${suffix}`;
    const slitWidth = cfg.padDiameter + cfg.viaDiameter + 2 * cfg.spacing + (compact ? 0.05 : 0.42);
    const slitHalf = slitWidth / (2 * (radius - amplitude));
    const viaClearance = (cfg.viaDiameter + w) / 2 + cfg.spacing + 0.06;
    const slope = period * amplitude / radius;
    const requiredSine = viaClearance * Math.sqrt(1 + slope * slope) / (2 * amplitude);
    if (!dedicated && requiredSine > 0.66) {
      errors.push(`${ring.label}的${suffix}换层过孔缺少铜间距。请增加径向空间或减小线宽和过孔。`);
      return null;
    }
    const bridgeHalf = dedicated ? 0 : Math.asin(requiredSine) / period;
    const requested = cosine ? cfg.cosLeadAngle : cfg.sinLeadAngle;
    // At the factory presets keep the natural extrema as the seam on
    // narrow or 2-layer geometry. At custom positions keep the spatial phase,
    // and use the requested seam, subject to clearance validation.
    const autoSeam = cfg.rxLeadMode === "auto" && requested === (cosine ? defaults.cosLeadAngle : defaults.sinLeadAngle);
    const natural = phase / period + seamOffset / period;
    const seam = autoSeam ? natural : requested * DEG;
    const from = seam + slitHalf;
    const to = seam + TAU - slitHalf;
    if (slitHalf * period > 0.62) {
      errors.push(`${ring.label}的${suffix}接线区与跨线区过近。请降低周期数、缩小焊盘或增加感应区半径与板层。`);
      return null;
    }
    const outerR = a => radius + amplitude * Math.cos(period * a - phase);
    const innerR = a => radius - amplitude * Math.cos(period * a - phase);
    const sampling = Math.max(85, (radius + amplitude) * 4, period * 22);
    const crossings = [];
    const firstCross = Math.floor((period * from - phase - Math.PI / 2) / Math.PI);
    for (let n = firstCross; n <= firstCross + 2 * period + 2; n++) {
      const a = (phase + Math.PI / 2 + Math.PI * n) / period;
      if (!dedicated && a > from + EPS && a < to - EPS) crossings.push(a);
    }
    if (crossings.some(a => a - bridgeHalf <= from || a + bridgeHalf >= to)) {
      errors.push(`${ring.label}的${suffix}接线区截断了线圈跨线区。请减少周期数或缩小焊盘。`);
      return null;
    }

    const aStart = point(outerR(from), from);
    const bStart = point(innerR(from), from);
    const forward = curve(from, to, outerR, sampling);
    forward[0] = aStart;
    // Traversing out and back winds the lobes in opposite senses. Layer
    // changes preserve that path and prevent opposite branches making contact.
    if (dedicated) {
      const bEnd = point(innerR(to), to);
      track(board, net, primary, w, [...forward, bEnd]);
      via(board, net, bEnd, cfg);
      track(board, net, returnLayer, w, curve(to, from, innerR, sampling));
    } else {
      let previous = from;
      for (const crossing of crossings) {
        const inAngle = crossing - bridgeHalf;
        const outAngle = crossing + bridgeHalf;
        const inPoint = point(innerR(inAngle), inAngle);
        const outPoint = point(innerR(outAngle), outAngle);
        const primarySection = curve(previous, inAngle, innerR, sampling);
        primarySection[primarySection.length - 1] = inPoint;
        if (previous === from) primarySection[0] = bStart;
        track(board, net, primary, w, primarySection);
        via(board, net, inPoint, cfg);
        const crossingSection = curve(inAngle, outAngle, innerR, sampling);
        crossingSection[0] = inPoint;
        crossingSection[crossingSection.length - 1] = outPoint;
        track(board, net, bridgeLayer, w, crossingSection);
        via(board, net, outPoint, cfg);
        previous = outAngle;
      }
      const finalBranch = curve(previous, to, innerR, sampling);
      if (!crossings.length) finalBranch[0] = bStart;
      track(board, net, primary, w, [...forward, ...finalBranch.reverse()]);
    }

    const terminals = [[aStart, outerR(from), "P", primary], [bStart, innerR(from), "N", returnLayer]];
    for (const [startPoint, terminalRadius, sign, layer] of terminals) {
      const terminalAngle = autoSeam ? from - (cfg.padDiameter / 2 + cfg.viaDiameter / 2 + cfg.spacing + 0.15) / terminalRadius : seam;
      const terminal = point(terminalRadius, terminalAngle);
      if (layer !== 0) via(board, net, startPoint, cfg);
      track(board, net, 0, w, [startPoint, terminal]);
      const ringPrefix = cfg.rxTracks === 1 ? "" : ring.name === "RX_IN" ? "I-" : "O-";
      const label = `${ringPrefix}IN${channel}${sign}`;
      pad(board, net, terminal, label, cfg);
    }
    return { net, layer: primary, bridgeLayer, crossings: crossings.length, seamAngle: seam / DEG,
      seamWidthDeg: 2 * slitHalf / DEG, leadAngle: requested, autoLead: autoSeam, phaseElectrical: phase / DEG };
  }

  function rotorCopper(board, cfg, rings, tx, warnings, errors) {
    const edgeInner = cfg.rotorID / 2 + cfg.edgeClearance;
    const edgeOuter = cfg.rotorOD / 2 - cfg.edgeClearance;
    const opposingViewPhase = -cfg.rotorPhase * DEG;
    const extendToTx = cfg.rotorCoverage === "tx-rx" && cfg.rxTracks === 1
      && cfg.rxBand === "full" && cfg.rotorShape === "sector";
    if (cfg.rotorCoverage === "tx-rx" && !extendToTx) {
      warnings.push("延伸至 TX 仅用于完整单接收环的环形扇区，当前靶铜沿用 RX 覆盖。");
    }
    for (const ring of rings) {
      const halfTrace = cfg.traceWidth / 2;
      const rxInner = Math.max(edgeInner, ring.minR - halfTrace);
      const rxOuter = Math.min(edgeOuter, ring.maxR + halfTrace);
      if (rxOuter - rxInner < 0.35) {
        errors.push(`${ring.label}与靶片的有效径向区几乎没有重叠。请增大靶板铜区或修改定子尺寸。`);
        continue;
      }
      if (rxOuter - rxInner < 0.8 * (ring.maxR - ring.minR)) {
        warnings.push(`${ring.label}只有部分径向范围与靶铜重叠，请实测接收幅值。`);
      }
      const inner = extendToTx ? Math.max(edgeInner, Math.min(rxInner, tx.inner - halfTrace)) : rxInner;
      const outer = extendToTx ? Math.min(edgeOuter, Math.max(rxOuter, tx.outer + halfTrace)) : rxOuter;
      if (extendToTx && (inner > tx.inner - halfTrace + EPS || outer < tx.outer + halfTrace - EPS)) {
        warnings.push("靶板外径或中孔限制了 TX 覆盖范围，靶铜已保留设定的板边间距。");
      }
      ring.targetInnerRadius = inner;
      ring.targetOuterRadius = outer;
      const pitch = TAU / ring.periods;
      const half = pitch * cfg.rotorFill / 2;
      for (let n = 0; n < ring.periods; n++) {
        const center = opposingViewPhase + pitch * n;
        const start = center - half;
        const end = center + half;
        const scale = Math.max(85, outer * 4);
        const outerCurve = cfg.rotorShape === "sector"
          ? () => outer
          : a => inner + (outer - inner) * Math.pow(Math.max(0, Math.cos((a - center) * Math.PI / (2 * half))), 0.7);
        const top = curve(start, end, outerCurve, scale);
        const base = curve(end, start, () => inner, scale);
        // The target is shown from its own copper side. The assembled preview
        // looks through the stator, so the application reflects these points.
        board.regions.push({ layer: 0, points: cfg.rotorShape === "sector" ? [...top, ...base] : [...top, ...base.slice(1, -1)] });
      }
    }
  }

  function buildLayout(input, leadStyle) {
    const errors = [];
    const warnings = [];
    const cfg = configFrom(input, errors);
    const metrics = { rx: [], tx: null, radialWidth: (cfg.od - cfg.id) / 2, statorTrackLength: 0 };
    if (errors.length) return { config: cfg, stator: null, rotor: null, warnings, errors, metrics };
    const stator = makeBoard("stator", cfg.layers, outline.boardDiameter(cfg, errors), cfg.id, cfg.thickness, cfg);
    const rotor = makeBoard("rotor", 2, cfg.rotorOD, cfg.rotorID, cfg.rotorThickness, cfg);
    if (cfg.statorOutline === "ears") outlineWithEars(stator, cfg, errors);
    mountingHoles(stator, cfg.statorMountCount, cfg.statorMountPCD, cfg.statorMountDiameter, cfg.statorMountPhase, errors, "定子");
    mountingHoles(rotor, cfg.rotorMountCount, cfg.rotorMountPCD, cfg.rotorMountDiameter, cfg.rotorMountPhase, errors, "靶板");
    metrics.outerBand = outline.bandMetrics(stator, cfg);

    const margin = cfg.edgeClearance + cfg.padDiameter / 2 + 0.08;
    const leadAllowance = (cfg.padDiameter + cfg.traceWidth) / 2 + cfg.spacing + 0.08;
    const txMargin = cfg.padDiameter / 2 + Math.max(cfg.traceWidth, cfg.viaDiameter) / 2 + cfg.spacing + 0.08;
    const txSizing = txDimensions(cfg);
    const txExtent = txSizing.radialSpan + leadAllowance + txMargin;
    const rxInner = cfg.id / 2 + margin + (cfg.txPosition === "inner" ? txExtent : 0);
    const rxOuter = cfg.od / 2 - margin - (cfg.txPosition === "outer" ? txExtent : 0);
    const bandCount = cfg.rxTracks === 2 || cfg.rxBand !== "full" ? 2 : 1;
    if (cfg.rxTopology !== "extrema" && cfg.rxMainLayers === "outer" && (cfg.layers !== 4 || bandCount !== 1)) {
      warnings.push("RX 顶层＋底层选项适用于四层、全宽单接收环。当前结构沿用原有布线。");
    }
    const available = rxOuter - rxInner - (bandCount - 1) * cfg.trackGap;
    const radialWidth = available / bandCount;
    if (radialWidth < Math.max(1.35, cfg.padDiameter + cfg.spacing + 0.35) || (cfg.txPosition === "inner" && cfg.id < 2)) {
      errors.push("环形空间不足以容纳当前激励匝数、接线焊盘和接收线圈。请增大定子外径、减少匝数或减少接收环数。");
      return { config: cfg, stator, rotor, warnings, errors, metrics };
    }
    const txInner = cfg.id / 2 + margin + leadAllowance;
    const txOuter = cfg.od / 2 - margin - leadAllowance;
    metrics.tx = txLayout(stator, cfg, txInner, txOuter, txSizing, Boolean(leadStyle));
    const indices = cfg.rxTracks === 2 ? [0, 1] : [cfg.rxBand === "outer" ? 1 : 0];
    for (const index of indices) {
      const min = rxInner + index * (radialWidth + cfg.trackGap);
      const max = min + radialWidth;
      const amplitude = cfg.rxAmplitude || radialWidth / 2;
      const ring = { name: cfg.rxTracks === 1 ? "RX" : index === 0 ? "RX_IN" : "RX_OUT",
        label: cfg.rxTracks === 1 ? "接收环" : index === 0 ? "内接收环" : "外接收环",
        radius: (min + max) / 2, amplitude, periods: bandCount === 2 && index === 0 ? cfg.innerPeriods : cfg.periods };
      ring.minR = ring.radius - amplitude;
      ring.maxR = ring.radius + amplitude;
      if (amplitude > radialWidth / 2 + EPS || ring.minR <= 0) {
        errors.push(`${ring.label}的波形径向半幅超过 ${show(radialWidth / 2)} mm。`);
        continue;
      }
      const seamOffset = cfg.layers === 2 ? 0.22 : 0;
      if (cfg.rxTopology === "extrema" || (cfg.rxTopology === "auto" && bandCount === 1 && ring.periods > 1)) {
        ring.routing = "extrema";
        ring.mainLayers = cfg.rxMainLayers === "outer" ? [0, cfg.layers - 1] : [0, 1];
        Object.assign(ring, rxExtrema.layout(stator, cfg, ring, errors));
      } else if (cfg.layers >= 4 && bandCount === 1) {
        ring.routing = cfg.rxTopology === "auto" && ring.periods === 1 ? "matched" : "balanced";
        ring.mainLayers = cfg.layers === 4 && cfg.rxMainLayers === "outer" ? [0, 3] : [0, 1];
        Object.assign(ring, rxBalanced(stator, cfg, ring, errors, leadStyle));
      }
      else {
        ring.routing = "independent";
        ring.cos = rxLayout(stator, cfg, ring, true, errors, seamOffset, Boolean(leadStyle));
        ring.sin = rxLayout(stator, cfg, ring, false, errors, seamOffset, Boolean(leadStyle));
      }
      metrics.rx.push(ring);
    }
    rotorCopper(rotor, cfg, metrics.rx, metrics.tx, warnings, errors);
    if (metrics.rx.length && metrics.rx.every(ring => ring.periods > 1)) {
      warnings.push("每机械圈有多个电周期。单路正余弦无法独立确定上电所在扇区。");
    }
    if (cfg.rxTracks === 2) warnings.push("两组接收环共有四路线圈输出。LDC5071 一颗只读两路，双环采集需独立的第二组解调或切换设计，并验证两环耦合。");
    if (cfg.gap > 0.33 * radialWidth) warnings.push("气隙相对接收环宽度较大，请检查靶片叠装后的信号幅度与温漂。");
    metrics.statorTrackLength = trackLength(stator.tracks);
    return { config: cfg, stator, rotor, warnings, errors, metrics };
  }

  function buildWinding(input, skipSinSeams = 0) {
    const compactStyles = [{ viaMargin: 0.10, skipSinSeams },
      { viaMargin: 0.10, nextCosSeam: true, skipSinSeams }, { viaMargin: 0.50, skipSinSeams }];
    for (const style of compactStyles) {
      const result = buildLayout(input, style);
      if (!result.stator || !result.metrics.rx.length) return result;
      const check = result.errors.length ? null : validation.validate(windingForCheck(result.stator), { maxIssues: 1 });
      if (check && !check.errors.length && !check.warnings.length) return result;
      if (!result.metrics.rx.some(ring => ["balanced", "matched"].includes(ring.routing))) break;
    }
    return skipSinSeams === 0 ? buildLayout(input, null) : buildLayout(input, compactStyles[0]);
  }

  function windingForCheck(stator) {
    if (!stator.vias.some(via => via.reason === "lead-placeholder")) return stator;
    return { ...stator, vias: stator.vias.filter(via => via.reason !== "lead-placeholder") };
  }

  function build(input = {}, skipSinSeams = 0) {
    const result = buildWinding(input, skipSinSeams);
    const { config, stator, errors, metrics } = result;
    if (config.leadPlacement !== "perimeter" || !stator || errors.length) return result;
    if (config.layers !== 4 || config.rxTracks !== 1 || config.rxBand !== "full" || config.statorOutline !== "ring") {
      errors.push("外圈引出适用于整圈外扩、四层板、完整单接收环。请调整板型，或选回绕组旁引出。");
      return result;
    }
    const windingCheck = validation.validate(windingForCheck(stator), { maxIssues: 3 });
    if (windingCheck.errors.length || windingCheck.warnings.length) {
      errors.push(...[...windingCheck.errors, ...windingCheck.warnings].map(message => `绕组：${message}`));
      return result;
    }
    const routed = fanout.route(stator, config);
    if (routed.errors.length) {
      if (skipSinSeams === 0 && metrics.rx[0]?.routing === "matched") {
        // Keep the port angles fixed. Open the same narrow slot at another
        // nearby position so its leads can escape obstacles on either layer.
        for (const skip of [2, 1, 3]) {
          const alternative = build(input, skip);
          if (!alternative.errors.length) return alternative;
        }
      }
      errors.push(...routed.errors);
      return result;
    }
    const check = validation.validate(routed.board, { maxIssues: 3 });
    if (check.errors.length || check.warnings.length) {
      errors.push(...[...check.errors, ...check.warnings].map(message => `外圈引出：${message}`));
      return result;
    }
    metrics.statorTrackLength = trackLength(routed.board.tracks);
    metrics.leadPlacement = "perimeter";
    result.stator = routed.board;
    return result;
  }

  const api = { defaults, build };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CoilGeometry = api;
})(typeof globalThis === "object" ? globalThis : this);
