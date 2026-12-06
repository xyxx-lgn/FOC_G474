(function (root) {
  "use strict";

  const EPS = 1e-7;
  const sq = value => value * value;
  const dist2 = (a, b) => sq(b[0] - a[0]) + sq(b[1] - a[1]);
  const distance = (a, b) => Math.sqrt(dist2(a, b));
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const format = value => value.toFixed(3);
  const pointLabel = p => `(${format(p[0])}, ${format(p[1])}) mm`;
  const isPoint = p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
  const positive = x => Number.isFinite(x) && x > 0;
  const nonnegative = (x, fallback) => Number.isFinite(x) && x >= 0 ? x : fallback;
  const list = x => Array.isArray(x) ? x : [];
  const box = (a, b, r = 0) => [
    Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r,
    Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r
  ];
  const expanded = (b, r) => [b[0] - r, b[1] - r, b[2] + r, b[3] + r];
  const boxOverlap = (a, b) => a[0] <= b[2] + EPS && a[2] + EPS >= b[0]
    && a[1] <= b[3] + EPS && a[3] + EPS >= b[1];

  function pointSegmentDist2(p, a, b) {
    const d2 = dist2(a, b);
    if (d2 <= EPS * EPS) return dist2(p, a);
    const u = ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / d2;
    if (u <= 0) return dist2(p, a);
    if (u >= 1) return dist2(p, b);
    return sq(p[0] - a[0] - u * (b[0] - a[0])) + sq(p[1] - a[1] - u * (b[1] - a[1]));
  }

  function segmentDist2(a, b, c, d) {
    if (boxOverlap(box(a, b), box(c, d))) {
      const u = cross(a, b, c);
      const v = cross(a, b, d);
      const w = cross(c, d, a);
      const x = cross(c, d, b);
      if (((u <= 0 && v >= 0) || (u >= 0 && v <= 0))
        && ((w <= 0 && x >= 0) || (w >= 0 && x <= 0))) return 0;
    }
    return Math.min(pointSegmentDist2(a, c, d), pointSegmentDist2(b, c, d),
      pointSegmentDist2(c, a, b), pointSegmentDist2(d, a, b));
  }

  function edgesOf(points) {
    return points.map((p, i) => [p, points[(i + 1) % points.length]]);
  }

  function inPolygon(point, edges) {
    const [x, y] = point;
    let inside = false;
    for (const [[ax, ay], [bx, by]] of edges) {
      if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
    }
    return inside;
  }

  function polygonPoints(input) {
    if (!Array.isArray(input) || !input.every(isPoint)) return [];
    const points = input.filter((p, i) => !i || dist2(p, input[i - 1]) > EPS * EPS);
    if (points.length > 1 && dist2(points[0], points[points.length - 1]) <= EPS * EPS) points.pop();
    return points.length >= 3 ? points : [];
  }

  class Grid {
    constructor(size) {
      this.size = size;
      this.cells = new Map();
    }

    visit(bounds, callback) {
      const [x0, y0, x1, y1] = bounds.map(value => Math.floor(value / this.size));
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) callback(`${x},${y}`);
      }
    }

    find(bounds) {
      const matches = new Set();
      this.visit(bounds, key => {
        const items = this.cells.get(key);
        if (items) for (const item of items) matches.add(item);
      });
      return matches;
    }

    add(item) {
      this.visit(item.bounds, key => {
        if (!this.cells.has(key)) this.cells.set(key, []);
        this.cells.get(key).push(item);
      });
    }
  }

  function validate(board, config = {}) {
    const errors = [];
    const warnings = [];
    const counts = {
      tracks: 0, segments: 0, vias: 0, pads: 0, regions: 0,
      nets: 0, shorts: 0, clearance: 0, disconnected: 0
    };
    const maxIssues = Math.max(1, Math.floor(nonnegative(config.maxIssues, 40)));
    const suppressed = [0, 0];
    const unique = new Set();
    function report(kind, key, message) {
      const id = `${kind}:${key}`;
      if (unique.has(id)) return;
      unique.add(id);
      const output = kind ? warnings : errors;
      if (output.length < maxIssues) output.push(message);
      else suppressed[kind]++;
    }

    if (!board || ![2, 4, 6].includes(board.layers) || !positive(board.od)
      || !Number.isFinite(board.id) || board.id < 0 || board.id >= board.od) {
      return { errors: ["板层数、外径或中心孔径无效。"], warnings, counts };
    }

    const clearance = nonnegative(config.clearance ?? config.minClearance ?? board.clearance, 0.15);
    const edgeClearance = nonnegative(config.edgeClearance ?? config.minEdgeClearance ?? board.edgeClearance, 0.25);
    const validLayer = layer => Number.isInteger(layer) && layer >= 0 && layer < board.layers;
    const layerLabel = layer => layer === 0 ? "顶层" : layer === board.layers - 1 ? "底层" : `第 ${layer + 1} 层`;
    const gridSize = Math.max(0.8, clearance * 2, board.od / 96);
    const grids = Array.from({ length: board.layers }, () => new Grid(gridSize));
    const drillGrid = new Grid(gridSize);
    const holes = [];
    const outline = polygonPoints(board.outline);
    if (board.outline != null && !outline.length) report(0, "outline", "自定义板框缺少有效闭合边界。");
    const outlineEdges = edgesOf(outline);
    const origin = [0, 0];
    const outlineGrid = new Grid(gridSize);
    const centeredRadius = outlineEdges.length && inPolygon(origin, outlineEdges)
      ? Math.sqrt(outlineEdges.reduce((min, [a, b]) => Math.min(min, pointSegmentDist2(origin, a, b)), Infinity))
      : 0;
    for (const [a, b] of outlineEdges) outlineGrid.add({ a, b, bounds: box(a, b) });
    const allLayers = grids.map((_, i) => i);
    const nodes = [];
    const nodesByNet = new Map();
    const pairFindings = new Map();

    function boundaryDistance(a, b) {
      let margin;
      if (outlineEdges.length) {
        const nearest = outlineEdges.reduce((min, [c, d]) => Math.min(min, segmentDist2(a, b, c, d)), Infinity);
        margin = Math.sqrt(nearest);
        if (!inPolygon(a, outlineEdges) || !inPolygon(b, outlineEdges)) margin = -margin;
      } else {
        margin = board.od / 2 - Math.max(Math.hypot(...a), Math.hypot(...b));
      }
      if (board.id > 0) {
        margin = Math.min(margin, Math.sqrt(pointSegmentDist2(origin, a, b)) - board.id / 2);
      }
      return margin;
    }

    function violatesEdge(item) {
      const { a, b, r, bounds } = item;
      const required = r + edgeClearance;
      if (board.id > 0 && Math.sqrt(pointSegmentDist2(origin, a, b)) - board.id / 2 + EPS < required) return true;
      const outer = Math.max(Math.hypot(...a), Math.hypot(...b)) + required;
      if (!outlineEdges.length) return outer > board.od / 2 + EPS;
      if (outer <= centeredRadius + EPS) return false;
      if (!inPolygon(a, outlineEdges) || !inPolygon(b, outlineEdges)) return true;
      for (const edge of outlineGrid.find(expanded(bounds, edgeClearance))) {
        const d = Math.sqrt(segmentDist2(a, b, edge.a, edge.b));
        if ((d <= EPS && required <= EPS) || d + EPS < required) return true;
      }
      return false;
    }

    function edgeContact(d2, radius) {
      return d2 <= sq(radius + EPS) || Math.sqrt(d2) - radius + EPS < clearance;
    }

    list(board.holes).forEach((hole, index) => {
      const p = [hole.x, hole.y];
      if (!isPoint(p) || !positive(hole.diameter)) {
        report(0, `hole:${index}`, `机械孔 ${index + 1} 的坐标或孔径无效。`);
        return;
      }
      const r = hole.diameter / 2;
      if (boundaryDistance(p, p) < r - EPS) {
        report(0, `holeEdge:${index}`, `机械孔 ${index + 1} 与板边或中心孔相交。`);
      }
      const feature = { p, r, index, bounds: box(p, p, r) };
      holes.push(feature);
      drillGrid.add(feature);
    });

    function newNode(kind, net, label, location, ends) {
      const node = {
        id: nodes.length, parent: nodes.length, kind, net, label, location, ends,
        connections: new Set(), contactLayers: new Set(), routeContacts: new Map()
      };
      nodes.push(node);
      if (!nodesByNet.has(net)) nodesByNet.set(net, []);
      nodesByNet.get(net).push(node);
      return node;
    }

    function find(id) {
      let node = nodes[id];
      while (node.parent !== node.id) {
        node.parent = nodes[node.parent].parent;
        node = nodes[node.parent];
      }
      return node.id;
    }

    function connect(a, b, layer) {
      if (a === b) return;
      const aRoot = find(a.id);
      const bRoot = find(b.id);
      if (aRoot !== bRoot) nodes[Math.max(aRoot, bRoot)].parent = Math.min(aRoot, bRoot);
      a.connections.add(b.id);
      b.connections.add(a.id);
      if (a.kind !== "via" || b.kind !== "via") {
        a.contactLayers.add(layer);
        b.contactLayers.add(layer);
      }
    }

    function showEdge(item) {
      const { a, b, r, node } = item;
      if (violatesEdge(item)) {
        report(0, `edge:${node.kind}:${node.id}`, `${node.label} 在 ${pointLabel(a)} 附近距板边或中心孔过近，要求 ${format(edgeClearance)} mm。`);
      }
      for (const hole of drillGrid.find(expanded(item.bounds, edgeClearance))) {
        const d = Math.sqrt(pointSegmentDist2(hole.p, a, b)) - r - hole.r;
        if (d + EPS < edgeClearance) {
          report(0, `drill:${node.kind}:${node.id}:${hole.index}`,
            `${node.label} 距机械孔 ${hole.index + 1} 仅 ${format(d)} mm，要求 ${format(edgeClearance)} mm。`);
        }
      }
    }

    function isEndpoint(p, node) {
      return node.ends.some(q => dist2(p, q) <= EPS * EPS);
    }

    function checkSameRoute(item, other, d2, edgeGap, layer) {
      if (item.node.kind !== "track" || other.node.kind !== "track") {
        const line = item.node.kind === "track" ? item : other;
        const terminal = line === item ? other : item;
        if (line.node.kind === "track") {
          if (!terminal.node.routeContacts.has(line.node.id)) {
            terminal.node.routeContacts.set(line.node.id, []);
          }
          terminal.node.routeContacts.get(line.node.id).push([line.start, line.finish]);
        }
        return;
      }
      const aNode = item.node;
      const bNode = other.node;
      if (aNode === bNode) {
        if (item.index - other.index <= 1) return;
        const pathGap = item.start - other.finish;
        const closed = dist2(aNode.ends[0], aNode.ends[1]) <= EPS * EPS;
        const seamGap = aNode.length - item.finish + other.start;
        if (closed && seamGap < item.r * 6) return;
        if (d2 <= EPS * EPS) {
          report(0, `self-cross:${aNode.id}`, `${aNode.label} 在 ${pointLabel(item.a)} 附近自交，线圈匝数可能被旁路。`);
        } else if (edgeGap <= EPS && pathGap > item.r * 6) {
          report(1, `self-touch:${aNode.id}`, `${aNode.label} 的非相邻铜线在 ${pointLabel(item.a)} 附近接触。`);
        }
        return;
      }
      if (d2 > EPS * EPS) return;
      const sharedEnd = [item.a, item.b].some(p => [other.a, other.b].some(q =>
        dist2(p, q) <= EPS * EPS && (isEndpoint(p, aNode) || isEndpoint(q, bNode))));
      if (!sharedEnd) {
        const ids = [aNode.id, bNode.id].sort((a, b) => a - b);
        report(1, `cross:${ids.join(":")}`, `${aNode.net} 的同网络铜线在${layerLabel(layer)} ${pointLabel(item.a)} 附近交叉，请核对是否旁路线圈。`);
      }
    }

    function recordPair(item, other, layer, edgeGap) {
      const nets = [item.node.net, other.node.net].sort();
      const key = JSON.stringify([layer, ...nets]);
      const current = pairFindings.get(key);
      if (!current || edgeGap < current.gap) {
        pairFindings.set(key, { nets, layer, gap: edgeGap, location: item.a });
      }
    }

    function addCopper(item, layers) {
      item.bounds = box(item.a, item.b, item.r);
      showEdge(item);
      const query = expanded(item.bounds, clearance);
      for (const layer of layers) {
        const grid = grids[layer];
        for (const other of grid.find(query)) {
          if (!boxOverlap(query, other.bounds)) continue;
          const d2 = segmentDist2(item.a, item.b, other.a, other.b);
          const edgeGap = Math.sqrt(d2) - item.r - other.r;
          if (item.node.net === other.node.net) {
            if (edgeGap <= EPS) {
              connect(item.node, other.node, layer);
              checkSameRoute(item, other, d2, edgeGap, layer);
            }
          } else if (edgeGap <= EPS || edgeGap + EPS < clearance) {
            recordPair(item, other, layer, edgeGap);
          }
        }
        grid.add(item);
      }
    }

    list(board.tracks).forEach((track, index) => {
      const { net, layer, width, points } = track;
      if (typeof net !== "string" || !net.trim() || !validLayer(layer) || !positive(width)
        || !Array.isArray(points) || points.length < 2 || !points.every(isPoint)) {
        report(0, `track:${index}`, `走线 ${index + 1} 的网络、层、线宽或坐标无效。`);
        return;
      }
      const segments = [];
      let length = 0;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1];
        const b = points[i];
        const step = distance(a, b);
        if (step <= EPS) continue;
        segments.push({ a, b, index: segments.length, start: length, finish: length + step });
        length += step;
      }
      if (!segments.length) {
        report(0, `zero:${index}`, `${net} 的走线 ${index + 1} 没有有效长度。`);
        return;
      }
      counts.tracks++;
      counts.segments += segments.length;
      const ends = [points[0], points[points.length - 1]];
      const node = newNode("track", net, `${net} 走线 ${index + 1}`, points[0], ends);
      node.length = length;
      for (const segment of segments) addCopper({ ...segment, r: width / 2, node }, [layer]);
    });

    function addCircularFeature(feature, index, kind) {
      const { net, x, y, diameter } = feature;
      const p = [x, y];
      const label = kind === "via" ? `${net} 过孔 ${index + 1}` : `焊盘 ${feature.label || net || index + 1}`;
      if (typeof net !== "string" || !net.trim() || !isPoint(p) || !positive(diameter)) {
        report(0, `${kind}:${index}`, `${label} 的网络、坐标或外径无效。`);
        return;
      }
      if (kind === "via" && (!positive(feature.drill) || feature.drill >= diameter)) {
        report(0, `viaDrill:${index}`, `${label} 的钻孔直径必须大于零且小于外径。`);
        return;
      }
      if (kind === "via") counts.vias++;
      else counts.pads++;
      const node = newNode(kind, net, label, p, [p]);
      addCopper({ a: p, b: p, r: diameter / 2, node }, kind === "via" ? allLayers : [0]);
    }
    list(board.vias).forEach((via, index) => addCircularFeature(via, index, "via"));
    list(board.pads).forEach((pad, index) => addCircularFeature(pad, index, "pad"));

    // The generated rotor target usually has passive copper regions without signal nets.
    // Validate their outline separately, then compare them with any neighboring copper.
    const regionLayers = grids.map(() => []);
    list(board.regions).forEach((region, index) => {
      const { layer } = region;
      const points = polygonPoints(region.points);
      if (!points.length || !validLayer(layer)) {
        report(0, `region:${index}`, `铜区域 ${index + 1} 的层或轮廓无效。`);
        return;
      }
      counts.regions++;
      const edges = edgesOf(points);
      const bounds = points.reduce((b, [x, y]) => [
        Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)
      ], [Infinity, Infinity, -Infinity, -Infinity]);
      const label = `铜区域 ${index + 1}`;
      const node = { kind: "region", id: index, label };
      for (const [a, b] of edges) showEdge({ a, b, r: 0, node, bounds: box(a, b) });
      const area = edges.reduce((sum, [a, b]) => sum + a[0] * b[1] - a[1] * b[0], 0);
      if (Math.abs(area) < EPS) report(0, `regionArea:${index}`, `${label} 没有有效面积。`);
      for (let i = 0; i < edges.length; i++) {
        const [a, b] = edges[i];
        for (let j = i + 2; j < edges.length; j++) {
          if (i === 0 && j === edges.length - 1) continue;
          const [c, d] = edges[j];
          if (segmentDist2(a, b, c, d) <= EPS * EPS) {
            report(0, `regionSelf:${index}`, `${label} 的铜轮廓自交。`);
          }
        }
      }
      for (const hole of holes) {
        if (inPolygon(hole.p, edges)) report(0, `drill:region:${index}:${hole.index}`, `${label} 覆盖了机械孔 ${hole.index + 1}。`);
      }
      if (board.id > 0 && inPolygon([0, 0], edges)) {
        report(0, `regionId:${index}`, `${label} 覆盖了中心孔。`);
      }
      for (const copper of grids[layer].find(expanded(bounds, clearance))) {
        if (!boxOverlap(expanded(bounds, clearance), copper.bounds)) continue;
        const near = edges.some(([a, b]) => edgeContact(segmentDist2(copper.a, copper.b, a, b), copper.r));
        if (near || inPolygon(copper.a, edges) || inPolygon(copper.b, edges)) {
          report(0, `regionTrack:${index}:${copper.node.id}`, `${label} 与 ${copper.node.label} 接触或间距不足。`);
        }
      }
      for (const other of regionLayers[layer]) {
        if (!boxOverlap(expanded(bounds, clearance), other.bounds)) continue;
        const near = edges.some(([a, b]) => other.edges.some(([c, d]) => edgeContact(segmentDist2(a, b, c, d), 0)));
        if (near || inPolygon(points[0], other.edges) || inPolygon(other.points[0], edges)) {
          report(0, `regionPair:${index}:${other.index}`, `${label} 与铜区域 ${other.index + 1} 接触或间距不足。`);
        }
      }
      regionLayers[layer].push({ index, bounds, points, edges });
    });

    for (const [key, issue] of pairFindings) {
      const pair = `${issue.nets.join(" 与 ")} 在${layerLabel(issue.layer)} ${pointLabel(issue.location)} 附近`;
      if (issue.gap <= EPS) {
        counts.shorts++;
        report(0, `pair:${key}`, `${pair}发生短路。`);
      } else {
        counts.clearance++;
        report(0, `pair:${key}`, `${pair}的铜间距仅 ${format(issue.gap)} mm，要求 ${format(clearance)} mm。`);
      }
    }

    counts.nets = nodesByNet.size;
    for (const [net, members] of nodesByNet) {
      const groups = new Set(members.map(node => find(node.id)));
      if (groups.size > 1) {
        counts.disconnected += groups.size - 1;
        report(0, `open:${net}`, `${net} 有 ${groups.size} 个彼此断开的铜连接。`);
      }
      for (const node of members) {
        if (node.kind === "pad" && !node.connections.size) {
          report(0, `floating:${node.id}`, `${node.label} 未接到走线或过孔。`);
        }
        if (node.kind === "via" && !node.connections.size) {
          report(0, `floating:${node.id}`, `${node.label} 未接到任何铜线或焊盘。`);
        } else if (node.kind === "via" && node.contactLayers.size === 1) {
          report(1, `singleLayer:${node.id}`, `${node.label} 仅接到一层铜，请核对是否漏接另一层。`);
        }
        for (const [trackId, contacts] of node.routeContacts) {
          const line = nodes[trackId];
          contacts.sort(([a], [b]) => a - b);
          const first = contacts[0][0];
          let end = contacts[0][1];
          let groups = 1;
          for (const [start, finish] of contacts.slice(1)) {
            if (start > end + EPS) groups++;
            end = Math.max(end, finish);
          }
          if (dist2(line.ends[0], line.ends[1]) <= EPS * EPS && first <= EPS && end >= line.length - EPS) groups--;
          if (groups > 1) {
            report(0, `terminalBypass:${node.id}:${trackId}`,
              `${node.label} 在 ${pointLabel(node.location)} 同时接触同一走线的非相邻位置，可能旁路部分线圈。`);
          }
        }
      }
    }

    if (suppressed[0]) errors.push(`另有 ${suppressed[0]} 项错误未展开。`);
    if (suppressed[1]) warnings.push(`另有 ${suppressed[1]} 项提示未展开。`);
    return { errors, warnings, counts };
  }

  const api = { validate };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CoilValidation = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
