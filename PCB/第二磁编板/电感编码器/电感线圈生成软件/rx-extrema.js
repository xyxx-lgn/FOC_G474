(function (root) {
  "use strict";

  const TAU = 2 * Math.PI;
  const DEG = Math.PI / 180;
  const EPS = 1e-8;
  const polar = (radius, angle) => [radius * Math.cos(angle), radius * Math.sin(angle)];
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const angleOf = ([x, y]) => Math.atan2(y, x);
  const radiusOf = p => Math.hypot(...p);
  const difference = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

  function curve(from, to, radial, density) {
    const steps = Math.max(1, Math.ceil(Math.abs(to - from) * density));
    return Array.from({ length: steps + 1 }, (_, i) => {
      const angle = from + (to - from) * i / steps;
      return polar(radial(angle), angle);
    });
  }

  function makeChannel(cfg, ring, mainLayers, channel, seam, slot) {
    const { name, radius, amplitude, periods } = ring;
    const phase = channel * Math.PI / 2;
    const suffix = channel === 0 ? "COS" : "SIN";
    const net = `${name}_${suffix}`;
    const lead = (channel === 0 ? cfg.cosLeadAngle : cfg.sinLeadAngle) * DEG;
    const labelPrefix = cfg.rxTracks === 1 ? "" : name === "RX_IN" ? "I-" : "O-";
    const center = polar(radius, seam);
    const geometry = { tracks: [], vias: [], ports: [], layerLength: Array(cfg.layers).fill(0) };
    const from = seam + slot;
    const to = seam + Math.sign(slot) * TAU;
    const sampling = Math.max(85, (radius + amplitude) * 4, periods * 22);
    const addTrack = (layer, points, kind) => {
      geometry.tracks.push({ net, layer, width: cfg.traceWidth, points, kind });
      geometry.layerLength[layer] += points.slice(1).reduce((sum, p, i) => sum + distance(p, points[i]), 0);
    };
    const addVia = ([x, y], reason) => {
      geometry.vias.push({ net, x, y, diameter: cfg.viaDiameter, drill: cfg.viaDrill, reason });
    };

    // Equal-radius crossings are always between one rising and one falling
    // profile. Their copper layers are different without any crossing detour.
    let peakVias = 0;
    const direction = Math.sign(slot);
    for (const sign of [1, -1]) {
      const radial = theta => radius + sign * amplitude * Math.cos(periods * theta - phase);
      const layerAt = theta => mainLayers[sign * Math.sin(periods * theta - phase) < 0 ? 0 : 1];
      const scaledStart = (periods * from - phase) / Math.PI;
      const firstExtremum = direction > 0 ? Math.floor(scaledStart) + 1 : Math.ceil(scaledStart) - 1;
      let start = from;
      for (let i = 0; i < 2 * periods; i++) {
        const k = firstExtremum + direction * i;
        const end = (phase + k * Math.PI) / periods;
        if (direction * (to - end) <= EPS) break;
        const points = curve(start, end, radial, sampling);
        addTrack(layerAt((start + end) / 2), points, "rx-active");
        addVia(points.at(-1), "extremum");
        peakVias++;
        start = end;
      }
      const points = curve(start, to, radial, sampling);
      // Snap both projected endpoints to a common coordinate for the closure.
      points[points.length - 1] = center;
      addTrack(layerAt((start + to) / 2), points, "rx-active");
      const next = (phase + firstExtremum * Math.PI) / periods;
      geometry.ports.push({ net, channel, lead, seam, start: polar(radial(from), from),
        layer: layerAt((from + next) / 2),
        label: `${labelPrefix}IN${channel}${sign * direction > 0 ? "P" : "N"}` });
    }
    addVia(center, "seam");

    return { ...geometry, metrics: {
      net, topology: "extrema", mainLayers: [...mainLayers], peakVias,
      seamAngle: seam / DEG, seamWidthDeg: Math.abs(slot) / DEG,
      leadAngle: lead / DEG, phaseElectrical: phase / DEG,
      layerLength: geometry.layerLength,
    } };
  }

  function pointSegmentDistance(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const from = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
    const t = Math.max(0, Math.min(1, from));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  }

  function segmentDistance(a, b, c, d) {
    const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return 0;
    return Math.min(pointSegmentDistance(a, c, d), pointSegmentDistance(b, c, d),
      pointSegmentDistance(c, a, b), pointSegmentDistance(d, a, b));
  }

  function makeClearance(board, cfg) {
    const cellSize = 2;
    const margin = cfg.spacing + 0.03;
    const buckets = new Map();
    function cellKeys(a, b, gap) {
      const x0 = Math.floor((Math.min(a[0], b[0]) - gap) / cellSize);
      const y0 = Math.floor((Math.min(a[1], b[1]) - gap) / cellSize);
      const x1 = Math.floor((Math.max(a[0], b[0]) + gap) / cellSize);
      const y1 = Math.floor((Math.max(a[1], b[1]) + gap) / cellSize);
      const keys = [];
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) keys.push(x + "," + y);
      return keys;
    }
    function add(item) {
      for (const key of cellKeys(item.a, item.b, item.size / 2)) {
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(item);
      }
    }
    const addTrack = trace => trace.points.slice(1).forEach((p, i) => add({
      a: trace.points[i], b: p, size: trace.width, layer: trace.layer, net: trace.net,
    }));
    const addPoint = (item, layer, kind) => {
      const point = [item.x, item.y];
      add({ a: point, b: point, size: item.diameter, layer, kind, net: item.net });
    };
    const addVia = via => addPoint(via, null, "via");
    const addPad = pad => addPoint(pad, 0, "pad");
    for (const t of board.tracks) addTrack(t);
    for (const v of board.vias) addVia(v);
    for (const p of board.pads) addPad(p);
    for (const h of board.holes) addPoint(h, null, "hole");

    function clear(a, b, size, layer, net, source = null) {
      const edgeDistance = size / 2 + cfg.edgeClearance;
      if (Math.max(radiusOf(a), radiusOf(b)) > board.od / 2 - edgeDistance + EPS ||
        (board.id > 0 && pointSegmentDistance([0, 0], a, b) < board.id / 2 + edgeDistance - EPS)) return false;
      const test = new Set(cellKeys(a, b, size / 2 + Math.max(margin, cfg.edgeClearance))
        .flatMap(key => buckets.get(key) || []));
      for (const item of test) {
        if (layer != null && item.layer != null && item.layer !== layer) continue;
        if (net === item.net && source) {
          const apart = (size + item.size) / 2 + margin;
          if (distance(item.a, source) <= apart || distance(item.b, source) <= apart) continue;
        }
        const spacing = item.kind === "hole" ? cfg.edgeClearance : margin;
        if (segmentDistance(a, b, item.a, item.b) < (size + item.size) / 2 + spacing - EPS) return false;
      }
      return true;
    }
    return { addTrack, addVia, addPad, clear };
  }

  function layout(board, cfg, ring, errors, options = {}) {
    const mainLayers = ring.mainLayers || (cfg.rxMainLayers === "outer" ? [0, cfg.layers - 1] : [0, 1]);
    const slots = [0.22, 0.29, 0.36, 0.43, 0.51, 0.59, 0.68, 0.76].map(value => value / ring.periods);
    const leadAngles = [cfg.cosLeadAngle, cfg.sinLeadAngle].map(a => a * DEG);
    const allCandidates = leadAngles.map((lead, index) => {
      // A zero of one winding is an extremum of the other. The closure via
      // is at the center radius and separated from the other's extreme radii.
      const phase = index * Math.PI / 2;
      const nearest = Math.round((ring.periods * lead - phase - Math.PI / 2) / Math.PI);
      return [0, -1, 1].map(offset => (phase + Math.PI / 2 + Math.PI * (nearest + offset)) / ring.periods)
        .sort((a, b) => Math.abs(difference(a, lead)) - Math.abs(difference(b, lead)));
    });
    const before = { tracks: board.tracks.length, vias: board.vias.length, pads: board.pads.length };
    const directions = cfg.rxLeadMode === "custom" ? [[1, 1], [-1, -1], [-1, 1], [1, -1]] : [[1, 1], [-1, -1]];
    for (const [cosDirection, sinDirection] of directions) {
      for (const first of allCandidates[0]) for (const second of allCandidates[1]) {
        for (const slot of slots) {
          const channels = [makeChannel(cfg, ring, mainLayers, 0, first, slot * cosDirection),
            makeChannel(cfg, ring, mainLayers, 1, second, slot * sinDirection)];
          const newTracks = channels.flatMap(channel => channel.tracks);
          const newVias = channels.flatMap(channel => channel.vias);
          const trial = { ...board, tracks: [...board.tracks, ...newTracks], vias: [...board.vias, ...newVias], pads: [...board.pads] };
          const check = makeClearance(trial, cfg);
          const ports = channels.flatMap(channel => channel.ports);
          if (!ports.every(port => check.clear(port.start, port.start, cfg.viaDiameter, null, port.net, port.start))) continue;
          if (!routePorts(trial, cfg, ring, check, ports, options)) continue;
          board.tracks.push(...trial.tracks.slice(before.tracks));
          board.vias.push(...trial.vias.slice(before.vias));
          board.pads.push(...trial.pads.slice(before.pads));
          return { cos: channels[0].metrics, sin: channels[1].metrics };
        }
      }
    }
    errors.push(`${ring.label}的峰谷换层引出空间不足，请调整引出角、增大环宽或减小过孔。`);
    return { cos: null, sin: null };
  }

  function routePorts(board, cfg, ring, check, ports, options) {
    const addVia = (net, [x, y], reason) => {
      const via = { net, x, y, diameter: cfg.viaDiameter, drill: cfg.viaDrill, reason };
      board.vias.push(via);
      check.addVia(via);
    };
    const addTrack = (net, layer, points) => {
      const track = { net, layer, width: cfg.traceWidth, points, kind: "rx-lead" };
      board.tracks.push(track);
      check.addTrack(track);
    };
    const addPad = (port, [x, y]) => {
      const pad = { net: port.net, x, y, diameter: cfg.padDiameter, label: port.label };
      board.pads.push(pad);
      check.addPad(pad);
    };

    const preferNatural = options.naturalPorts || cfg.leadPlacement === "perimeter" || cfg.rxLeadMode !== "custom";
    const spareLayers = Array.from({ length: board.layers - 1 }, (_, i) => i + 1)
      .sort((a, b) => Number(ring.mainLayers?.includes(a)) - Number(ring.mainLayers?.includes(b)));
    const clearance = (cfg.padDiameter + cfg.viaDiameter) / 2 + cfg.spacing + 0.10;
    for (const port of ports) {
      const { start, net, lead, layer } = port;
      if (!check.clear(start, start, cfg.viaDiameter, null, net, start)) return false;
      const a = angleOf(start), r = radiusOf(start);
      const candidates = [];
      if (preferNatural) {
        for (const dr of [0, 0.45, -0.45, 0.9, -0.9, 1.4, -1.4, 2, -2]) {
          for (const offset of [0, 0.6, -0.6, 1.1, -1.1, 1.7, -1.7, 2.25, -2.25]) {
            const padAngle = a - offset * clearance / r;
            const padRadius = r + dr;
            const p = polar(padRadius, padAngle);
            if (distance(p, start) >= clearance) candidates.push(p);
          }
        }
      } else {
        for (const dr of [0, 0.38, -0.38, 0.76, -0.76, 1.14, -1.14, 1.52, -1.52, 2, -2, 2.5, -2.5, 3, -3])
          candidates.push(polar(r + dr, lead));
      }
      let found = false;
      for (const terminal of candidates) {
        if (!check.clear(terminal, terminal, cfg.padDiameter, 0, net)) continue;
        if (check.clear(start, terminal, cfg.traceWidth, 0, net, start)) {
          // In the four-layer outer fanout the existing builder reuses this
          // adjacent seam via and removes the temporary pad's top copper stub.
          if (layer !== 0 || cfg.leadPlacement === "perimeter")
            addVia(net, start, layer === 0 ? "lead-placeholder" : "lead");
          addTrack(net, 0, [start, terminal]);
          addPad(port, terminal);
          found = true;
          break;
        }
        const targetAngle = angleOf(terminal), targetRadius = radiusOf(terminal);
        const transferPoints = [
          polar(targetRadius + clearance, targetAngle),
          polar(targetRadius - clearance, targetAngle),
          polar(targetRadius, targetAngle + clearance / targetRadius),
          polar(targetRadius, targetAngle - clearance / targetRadius),
        ];
        for (const transfer of transferPoints) {
          if (!check.clear(transfer, transfer, cfg.viaDiameter, null, net) ||
            !check.clear(transfer, terminal, cfg.traceWidth, 0, net)) continue;
          const escape = spareLayers.find(candidate => candidate !== layer &&
            check.clear(start, transfer, cfg.traceWidth, candidate, net, start));
          if (escape === undefined) continue;
          addVia(net, start, "lead");
          addVia(net, transfer, "lead");
          addTrack(net, escape, [start, transfer]);
          addTrack(net, 0, [transfer, terminal]);
          addPad(port, terminal);
          found = true;
          break;
        }
        if (found) break;
      }
      if (!found) return false;
    }
    return true;
  }

  const api = { layout };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CoilRxExtrema = api;
})(typeof globalThis === "object" ? globalThis : this);
