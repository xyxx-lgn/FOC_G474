(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.CoilExport = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";

  const encoder = new TextEncoder();
  const CAD_ORIGIN = 100;
  const EDGE_WIDTH = 0.05;
  const MASK_EXPANSION = 0.05;
  const SILK_WIDTH = 0.15;
  const SILK_HEIGHT = 0.75;
  const SILK_ADVANCE = 0.57;
  const DEFAULT_PAD_CORNER_RADIUS = 0.225;
  const kicadAuxLayers = [
    [32, "B.Adhes", "user"], [33, "F.Adhes", "user"],
    [34, "B.Paste", "user"], [35, "F.Paste", "user"],
    [36, "B.SilkS", "user"], [37, "F.SilkS", "user"],
    [38, "B.Mask", "user"], [39, "F.Mask", "user"],
    [40, "Dwgs.User", "user"], [41, "Cmts.User", "user"],
    [42, "Eco1.User", "user"], [43, "Eco2.User", "user"],
    [44, "Edge.Cuts", "user"], [45, "Margin", "user"],
    [46, "B.CrtYd", "user"], [47, "F.CrtYd", "user"],
    [48, "B.Fab", "user"], [49, "F.Fab", "user"],
  ];

  function safeName(name) {
    const clean = String(name ?? "").trim()
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
      .replace(/^\.+|[. ]+$/g, "").slice(0, 90).replace(/[. ]+$/g, "");
    if (!clean) return "coil-board";
    return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean) ? "_" + clean : clean;
  }

  function number(value) {
    if (!Number.isFinite(value)) throw new Error("发现无效的 PCB 坐标或尺寸");
    const rounded = Math.round(value * 1e6) / 1e6;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(6).replace(/0+$/, "");
  }

  function quote(value) {
    return JSON.stringify(String(value ?? "").replace(/[\u0000-\u001f]/g, " "));
  }

  function normalizePolygon(points) {
    const first = points[0];
    const end = points[points.length - 1];
    if (points.length > 1 && first[0] === end[0] && first[1] === end[1]) {
      return points.slice(0, -1);
    }
    return points;
  }

  function copperLayers(count) {
    if (![2, 4, 6].includes(count)) throw new Error("PCB 层数须为 2、4 或 6");
    const layers = [[0, "F.Cu", "signal"]];
    for (let i = 1; i < count - 1; i++) layers.push([i, "In" + i + ".Cu", "signal"]);
    layers.push([31, "B.Cu", "signal"]);
    return layers;
  }

  function mountingHoles(board) {
    return (board.holes ?? []).filter((hole) =>
      !(board.id > 0 && Math.hypot(hole.x, hole.y) < 1e-6));
  }

  function cadPoint(point) {
    return number(CAD_ORIGIN + point[0]) + " " + number(CAD_ORIGIN - point[1]);
  }

  function mapNetNames(board) {
    const names = new Set();
    for (const feature of [...(board.tracks ?? []), ...(board.vias ?? []), ...(board.pads ?? [])]) {
      if (feature.net) names.add(feature.net);
    }
    return new Map(Array.from(names, (name, index) => [name, index + 1]));
  }

  function roundedPadRadius(pad) {
    return pad.cornerRadius ?? DEFAULT_PAD_CORNER_RADIUS;
  }

  function segments(points, closed, emit) {
    const limit = closed ? points.length : points.length - 1;
    for (let i = 0; i < limit; i++) {
      const start = points[i];
      const end = points[(i + 1) % points.length];
      if (start[0] !== end[0] || start[1] !== end[1]) emit(start, end);
    }
  }

  const silkGlyphs = {
    A: ["0,4 0,1 1,0 2,1 2,4", "0,2 2,2"],
    B: ["0,4 0,0 1,0 2,1 1,2 0,2", "1,2 2,3 1,4 0,4"],
    C: ["2,0 0,0 0,4 2,4"],
    D: ["0,4 0,0 1,0 2,1 2,3 1,4 0,4"],
    E: ["2,0 0,0 0,4 2,4", "0,2 2,2"],
    F: ["0,4 0,0 2,0", "0,2 2,2"],
    G: ["2,0 0,0 0,4 2,4 2,2 1,2"],
    H: ["0,0 0,4", "2,0 2,4", "0,2 2,2"],
    I: ["1,0 1,4", "0,0 2,0", "0,4 2,4"],
    J: ["2,0 2,4 0,4 0,3"],
    K: ["0,0 0,4", "2,0 0,2 2,4"],
    L: ["0,0 0,4 2,4"],
    M: ["0,4 0,0 1,2 2,0 2,4"],
    N: ["0,4 0,0 2,4 2,0"],
    O: ["0,0 2,0 2,4 0,4 0,0"],
    P: ["0,4 0,0 2,0 2,2 0,2"],
    Q: ["0,0 2,0 2,4 0,4 0,0", "1,3 2,4"],
    R: ["0,4 0,0 2,0 2,2 0,2", "1,2 2,4"],
    S: ["2,0 0,0 0,2 2,2 2,4 0,4"],
    T: ["0,0 2,0", "1,0 1,4"],
    U: ["0,0 0,4 2,4 2,0"],
    V: ["0,0 1,4 2,0"],
    W: ["0,0 0,4 1,2 2,4 2,0"],
    X: ["0,0 2,4", "2,0 0,4"],
    Y: ["0,0 1,2 2,0", "1,2 1,4"],
    Z: ["0,0 2,0 0,4 2,4"],
    0: ["0,0 2,0 2,4 0,4 0,0"],
    1: ["0,1 1,0 1,4", "0,4 2,4"],
    2: ["0,0 2,0 2,2 0,2 0,4 2,4"],
    3: ["0,0 2,0 2,4 0,4", "0,2 2,2"],
    4: ["0,0 0,2 2,2", "2,0 2,4"],
    5: ["2,0 0,0 0,2 2,2 2,4 0,4"],
    6: ["2,0 0,0 0,4 2,4 2,2 0,2"],
    7: ["0,0 2,0 1,4"],
    8: ["0,0 2,0 2,4 0,4 0,0", "0,2 2,2"],
    9: ["2,4 2,0 0,0 0,2 2,2"],
    "-": ["0,2 2,2"], "_": ["0,4 2,4"],
  };

  function silkStrokes(label, x, y) {
    const startX = x - ((label.length - 1) * SILK_ADVANCE + 0.34) / 2;
    const topY = y + SILK_HEIGHT / 2;
    return Array.from(label).flatMap((character, index) =>
      (silkGlyphs[character] ?? []).map((encoded) => encoded.split(" ").map((pair) => [
        startX + SILK_ADVANCE * index + Number(pair[0]) * 0.17,
        topY - Number(pair[2]) * SILK_HEIGHT / 4,
      ])));
  }

  function outlineClearance(point, outline) {
    let inside = false;
    let minimum = Infinity;
    const [x, y] = point;
    segments(outline, true, ([ax, ay], [bx, by]) => {
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
      const dx = bx - ax;
      const dy = by - ay;
      const fraction = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
      minimum = Math.min(minimum, Math.hypot(x - ax - fraction * dx, y - ay - fraction * dy));
    });
    return inside ? minimum : -minimum;
  }

  function padLabels(board) {
    const pads = board.pads ?? [];
    const obstacles = [...pads.map((pad) => ({ ...pad, diameter: pad.diameter + 2 * MASK_EXPANSION })),
      ...mountingHoles(board)];
    const labels = [];
    const outer = board.outline?.length >= 3 ? normalizePolygon(board.outline) : null;
    for (const pad of pads) {
      const value = String(pad.label ?? "").toUpperCase();
      if (!value || !/^[A-Z0-9_-]{1,10}$/.test(value)) continue;
      const halfWidth = (value.length - 1) * SILK_ADVANCE / 2 + 0.27;
      const halfHeight = SILK_HEIGHT / 2 + 0.11;
      // Direction-specific distances allow a label to fit next to closely pitched pads.
      const radial = Math.atan2(pad.y, pad.x);
      const headings = [radial, radial + Math.PI, radial + Math.PI / 2, radial - Math.PI / 2,
        0, Math.PI, Math.PI / 2, -Math.PI / 2, Math.PI / 4, -Math.PI / 4, 3 * Math.PI / 4, -3 * Math.PI / 4];
      let placed = false;
      for (const step of [0, 0.35, 0.7, 1.05, 1.4, 1.75, 2.1, 2.45]) {
        for (const angle of headings) {
          const dx = Math.cos(angle);
          const dy = Math.sin(angle);
          const distance = pad.diameter / 2 + 0.25 + Math.abs(dx) * halfWidth + Math.abs(dy) * halfHeight + step;
          const x = pad.x + distance * dx;
          const y = pad.y + distance * dy;
          const probe = [
            [x - halfWidth, y - halfHeight], [x - halfWidth, y + halfHeight],
            [x + halfWidth, y - halfHeight], [x + halfWidth, y + halfHeight],
            [x, y], [x - halfWidth, y], [x + halfWidth, y], [x, y - halfHeight], [x, y + halfHeight],
          ];
          if (probe.some((point) => (outer ? outlineClearance(point, outer) :
            board.od / 2 - Math.hypot(...point)) < 0.18)) continue;
          if (board.id > 0 && Math.hypot(Math.max(0, Math.abs(x) - halfWidth),
            Math.max(0, Math.abs(y) - halfHeight)) < board.id / 2 + 0.18) continue;
          if (obstacles.some((item) => Math.hypot(Math.max(0, Math.abs(x - item.x) - halfWidth),
            Math.max(0, Math.abs(y - item.y) - halfHeight)) < item.diameter / 2 + 0.18)) continue;
          if (labels.some((label) => Math.abs(x - label.x) < halfWidth + label.halfWidth + 0.16 &&
            Math.abs(y - label.y) < halfHeight + label.halfHeight + 0.16)) continue;
          labels.push({ value, x, y, halfWidth, halfHeight });
          placed = true;
          break;
        }
        if (placed) break;
      }
    }
    return labels;
  }

  function toKiCad(board) {
    const layers = copperLayers(board.layers);
    const layerName = (index) => {
      if (!layers[index]) throw new Error("铜层编号超出 PCB 层数");
      return layers[index][1];
    };
    const netIds = mapNetNames(board);
    const netId = (net) => netIds.get(net) || 0;
    const tracks = board.tracks ?? [];
    const vias = board.vias ?? [];
    const pads = board.pads ?? [];
    const holes = mountingHoles(board);
    const regions = board.regions ?? [];
    const body = [];

    let trackCount = vias.length;
    for (const track of tracks) {
      segments(track.points, false, (start, end) => {
        body.push("  (segment (start " + cadPoint(start) + ") (end " + cadPoint(end) +
          ") (width " + number(track.width) + ") (layer " + layerName(track.layer) +
          ") (net " + netId(track.net) + "))");
        trackCount++;
      });
    }
    for (const via of vias) {
      body.push("  (via (at " + cadPoint([via.x, via.y]) + ") (size " + number(via.diameter) +
        ") (drill " + number(via.drill) + ") (layers F.Cu B.Cu) (net " + netId(via.net) + "))");
    }

    const moduleText = (kind, value) =>
      "    (fp_text " + kind + " " + quote(value) + " (at 0 0) (layer F.Fab) hide " +
      "(effects (font (size 1 1) (thickness 0.15))))";

    pads.forEach((pad, index) => {
      const diameter = number(pad.diameter);
      const net = netId(pad.net);
      const roundrect = pad.shape === "roundrect";
      const width = roundrect ? number(pad.width) : diameter;
      const height = roundrect ? number(pad.height) : diameter;
      const shape = roundrect ? "roundrect" : "circle";
      const corner = roundrect ? " (roundrect_rratio " + number(roundedPadRadius(pad) / Math.min(pad.width, pad.height)) + ")" : "";
      body.push(
        "  (module CoilTerminal (layer F.Cu) (at " + cadPoint([pad.x, pad.y]) + ")",
        moduleText("reference", "TP" + (index + 1)),
        moduleText("value", pad.label ?? pad.net ?? "Pad"),
        "    (attr smd)",
        "    (pad 1 smd " + shape + " (at 0 0) (size " + width + " " + height + ") (layers F.Cu F.Mask)" + corner +
          (net ? " (net " + net + " " + quote(pad.net) + ")" : "") + ")",
        "  )"
      );
    });

    holes.forEach((hole, index) => {
      const diameter = number(hole.diameter);
      body.push(
        "  (module MountingHole (layer F.Cu) (at " + cadPoint([hole.x, hole.y]) + ")",
        moduleText("reference", "H" + (index + 1)),
        moduleText("value", "NPTH " + diameter + " mm"),
        "    (pad \"\" np_thru_hole circle (at 0 0) (size " + diameter + " " + diameter +
          ") (drill " + diameter + ") (layers *.Cu *.Mask))",
        "  )"
      );
    });

    let drawingCount = 0;
    for (const region of regions) {
      // KiCad 5.1 fills graphics polygons on copper by default. EasyEDA imports these
      // as solid copper fills that survive the first automatic rebuild of pours.
      const points = normalizePolygon(region.points);
      if (points.length < 3) continue;
      const vertices = points.map((point) => "(xy " + cadPoint(point) + ")").join(" ");
      body.push("  (gr_poly (pts " + vertices + ") (layer " + layerName(region.layer) + ") (width 0))");
      drawingCount++;
    }

    if (board.outline?.length >= 3) {
      segments(normalizePolygon(board.outline), true, (start, end) => {
        body.push("  (gr_line (start " + cadPoint(start) + ") (end " + cadPoint(end) +
          ") (layer Edge.Cuts) (width " + EDGE_WIDTH + "))");
        drawingCount++;
      });
    } else {
      body.push("  (gr_circle (center " + cadPoint([0, 0]) + ") (end " +
        cadPoint([board.od / 2, 0]) + ") (layer Edge.Cuts) (width " + EDGE_WIDTH + "))");
      drawingCount++;
    }
    if (board.id > 0) {
      body.push("  (gr_circle (center " + cadPoint([0, 0]) + ") (end " +
        cadPoint([board.id / 2, 0]) + ") (layer Edge.Cuts) (width " + EDGE_WIDTH + "))");
      drawingCount++;
    }
    for (const label of padLabels(board)) {
      for (const path of silkStrokes(label.value, label.x, label.y)) {
        segments(path, false, (start, end) => {
          body.push("  (gr_line (start " + cadPoint(start) + ") (end " + cadPoint(end) +
            ") (layer F.SilkS) (width " + SILK_WIDTH + "))");
          drawingCount++;
        });
      }
      // Preserve searchable label text without adding a second physical silk image.
      body.push("  (gr_text " + quote(label.value) + " (at " + cadPoint([label.x, label.y]) +
        ") (layer F.Fab) (effects (font (size " + SILK_HEIGHT + " " + SILK_HEIGHT +
        ") (thickness " + SILK_WIDTH + "))))");
      drawingCount++;
    }

    const output = [
      "(kicad_pcb (version 20171130) (host pcbnew \"5.1.12\")",
      "",
      "  (general",
      "    (thickness " + number(board.thickness ?? 1.6) + ")",
      "    (drawings " + drawingCount + ")",
      "    (tracks " + trackCount + ")",
      "    (zones 0)",
      "    (modules " + (pads.length + holes.length) + ")",
      "    (nets " + (netIds.size + 1) + ")",
      "  )",
      "  (page A4)",
      "  (title_block (title " + quote(board.name ?? "Coil Board") + "))",
      "  (layers",
      ...[...layers, ...kicadAuxLayers].map((layer) => "    (" + layer.join(" ") + ")"),
      "  )",
      "  (setup",
      "    (solder_mask_min_width 0)",
      "    (pad_to_mask_clearance " + MASK_EXPANSION + ")",
      "  )",
      "  (net 0 \"\")",
      ...Array.from(netIds, ([name, id]) => "  (net " + id + " " + quote(name) + ")"),
      "",
      ...body,
      ")",
      "",
    ];
    return output.join("\n");
  }

  function toDxf(board) {
    const pairs = [
      0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1015",
      9, "$INSUNITS", 70, 4, 9, "$MEASUREMENT", 70, 1, 0, "ENDSEC",
      0, "SECTION", 2, "TABLES", 0, "TABLE", 2, "LAYER", 70, 3,
      0, "LAYER", 100, "AcDbSymbolTableRecord", 100, "AcDbLayerTableRecord",
      2, "OUTLINE", 70, 0, 62, 7, 6, "CONTINUOUS",
      0, "LAYER", 100, "AcDbSymbolTableRecord", 100, "AcDbLayerTableRecord",
      2, "CUTOUT", 70, 0, 62, 1, 6, "CONTINUOUS",
      0, "LAYER", 100, "AcDbSymbolTableRecord", 100, "AcDbLayerTableRecord",
      2, "NPTH", 70, 0, 62, 3, 6, "CONTINUOUS",
      0, "ENDTAB", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
    ];
    const circle = (layer, x, y, radius) => pairs.push(
      0, "CIRCLE", 100, "AcDbEntity", 8, layer, 100, "AcDbCircle",
      10, number(x), 20, number(y), 30, 0, 40, number(radius)
    );
    if (board.outline?.length >= 3) {
      const points = normalizePolygon(board.outline);
      pairs.push(0, "LWPOLYLINE", 100, "AcDbEntity", 8, "OUTLINE", 100, "AcDbPolyline",
        90, points.length, 70, 1);
      for (const [x, y] of points) pairs.push(10, number(x), 20, number(y));
    } else {
      circle("OUTLINE", 0, 0, board.od / 2);
    }
    if (board.id > 0) circle("CUTOUT", 0, 0, board.id / 2);
    for (const hole of mountingHoles(board)) circle("NPTH", hole.x, hole.y, hole.diameter / 2);
    pairs.push(0, "ENDSEC", 0, "EOF", "");
    return pairs.join("\r\n");
  }

  // Uncompressed UTF-8 ZIP files work from file:// as well as a web server.
  const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
    for (let i = 0; i < 8; i++) byte = (byte >>> 1) ^ ((byte & 1) ? 0xedb88320 : 0);
    return byte;
  });

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return (crc ^ 0xffffffff) >>> 0;
  }

  function zip(files) {
    const entries = files.map(([name, content]) => {
      const bytes = typeof content === "string" ? encoder.encode(content) : content;
      return { name: encoder.encode(name), bytes, crc: crc32(bytes) };
    });
    const localSize = entries.reduce((total, entry) => total + 30 + entry.name.length + entry.bytes.length, 0);
    const centralSize = entries.reduce((total, entry) => total + 46 + entry.name.length, 0);
    const data = new Uint8Array(localSize + centralSize + 22);
    const view = new DataView(data.buffer);
    const u16 = (at, val) => view.setUint16(at, val, true);
    const u32 = (at, val) => view.setUint32(at, val, true);
    let local = 0;
    let central = localSize;
    for (const entry of entries) {
      u32(local, 0x04034b50);
      u16(local + 4, 20);
      u16(local + 6, 0x800);
      u16(local + 12, 33); // 1980-01-01, a valid fixed DOS date
      u32(local + 14, entry.crc);
      u32(local + 18, entry.bytes.length);
      u32(local + 22, entry.bytes.length);
      u16(local + 26, entry.name.length);
      data.set(entry.name, local + 30);
      data.set(entry.bytes, local + 30 + entry.name.length);

      u32(central, 0x02014b50);
      u16(central + 4, 20);
      u16(central + 6, 20);
      u16(central + 8, 0x800);
      u16(central + 14, 33);
      u32(central + 16, entry.crc);
      u32(central + 20, entry.bytes.length);
      u32(central + 24, entry.bytes.length);
      u16(central + 28, entry.name.length);
      u32(central + 42, local);
      data.set(entry.name, central + 46);
      local += 30 + entry.name.length + entry.bytes.length;
      central += 46 + entry.name.length;
    }
    u32(central, 0x06054b50);
    u16(central + 8, entries.length);
    u16(central + 10, entries.length);
    u32(central + 12, centralSize);
    u32(central + 16, localSize);
    return data;
  }

  function toKiCadZip(boards) {
    const used = new Set();
    const list = Array.isArray(boards) ? boards : [boards];
    const files = [];
    for (const board of list) {
      const stem = safeName(board.name);
      let name = stem;
      let copy = 2;
      while (used.has(name.toLowerCase())) name = stem + "-" + copy++;
      used.add(name.toLowerCase());
      files.push(
        [name + ".kicad_pcb", toKiCad(board)],
        [name + ".pro", "update=1970-01-01\nversion=1\n[general]\nversion=1\n[pcbnew]\nversion=1\n"]
      );
    }
    return zip(files);
  }

  function gerberPoint([x, y]) {
    // Gerber and the board model both use a Y-up axis.
    return "X" + Math.round((CAD_ORIGIN + x) * 1e6) + "Y" + Math.round((CAD_ORIGIN + y) * 1e6);
  }

  function gerber(fileFunction, draw) {
    const apertures = new Map();
    const macros = [];
    const body = [];
    let selected;
    function aperture(definition) {
      if (!apertures.has(definition)) apertures.set(definition, apertures.size + 10);
      const id = apertures.get(definition);
      if (id !== selected) {
        body.push("D" + id + "*");
        selected = id;
      }
    }
    function path(points, width, closed = false) {
      if (points.length < 2) return;
      aperture("C," + number(width));
      body.push(gerberPoint(points[0]) + "D02*");
      segments(points, closed, (_, end) => body.push(gerberPoint(end) + "D01*"));
    }
    function flash(x, y, diameter) {
      aperture("C," + number(diameter));
      body.push(gerberPoint([x, y]) + "D03*");
    }
    function flashPad(pad, expansion = 0) {
      if (pad.shape !== "roundrect") {
        flash(pad.x, pad.y, pad.diameter + 2 * expansion);
        return;
      }
      const width = pad.width + 2 * expansion;
      const height = pad.height + 2 * expansion;
      const corner = roundedPadRadius(pad) + expansion;
      const id = "COILRR_" + [width, height, corner].map(v => Math.round(v * 1e6)).join("_");
      if (!apertures.has(id)) {
        const centerX = width / 2 - corner;
        const centerY = height / 2 - corner;
        // The two rectangular bars and four corner circles form an exact roundrect.
        const bars = [
          [21, 1, width - 2 * corner, height, 0, 0, 0],
          [21, 1, width, height - 2 * corner, 0, 0, 0],
        ];
        const circles = [-centerX, centerX].flatMap(x =>
          [-centerY, centerY].map(y => [1, 1, 2 * corner, x, y, 0]));
        macros.push("%AM" + id + "*\n" + [...bars, ...circles].map(row => row.map(number).join(",") + "*").join("\n") + "%");
      }
      aperture(id);
      body.push(gerberPoint([pad.x, pad.y]) + "D03*");
    }
    function region(points) {
      const outline = normalizePolygon(points);
      if (outline.length < 3) return;
      body.push("G36*", gerberPoint(outline[0]) + "D02*");
      segments(outline, true, (_, end) => body.push(gerberPoint(end) + "D01*"));
      body.push("G37*");
    }
    function circle(radius, width) {
      aperture("C," + number(width));
      const point = gerberPoint([radius, 0]);
      const left = gerberPoint([-radius, 0]);
      const magnitude = Math.round(radius * 1e6);
      body.push(point + "D02*", "G75*", "G02*", left + "I-" + magnitude + "J0D01*",
        point + "I" + magnitude + "J0D01*", "G01*");
    }
    draw({ path, flash, flashPad, region, circle });
    return [
      "G04 Inductive coil board*",
      "%FSLAX46Y46*%",
      "%MOMM*%",
      "%TF.FileFunction," + fileFunction + "*%",
      "%LPD*%",
      ...macros,
      ...Array.from(apertures, ([definition, id]) => "%ADD" + id + definition + "*%"),
      "G01*",
      ...body,
      "M02*",
      "",
    ].join("\n");
  }

  function excellon(holes) {
    const sizes = new Map();
    for (const hole of holes) {
      const size = number(hole.diameter);
      if (!sizes.has(size)) sizes.set(size, []);
      sizes.get(size).push(hole);
    }
    const tool = (id) => "T" + String(id).padStart(2, "0");
    const coordinate = (value) => {
      const rounded = number(value);
      return rounded.includes(".") ? rounded : rounded + ".0";
    };
    const tools = Array.from(sizes);
    const body = [];
    tools.forEach(([, punches], index) => {
      body.push(tool(index + 1));
      for (const hole of punches) {
        body.push("X" + coordinate(CAD_ORIGIN + hole.x) + "Y" + coordinate(CAD_ORIGIN + hole.y));
      }
    });
    return [
      "M48", "METRIC,TZ", "G90", ...tools.map(([size], index) => tool(index + 1) + "C" + size),
      "%", "G05", ...body, "T00", "M30", "",
    ].join("\n");
  }

  function toGerberZip(board) {
    const layers = copperLayers(board.layers);
    const vias = board.vias ?? [];
    const pads = board.pads ?? [];
    const files = [];
    for (let i = 0; i < layers.length; i++) {
      const top = i === 0;
      const bottom = i === layers.length - 1;
      const suffix = top ? "TopLayer.GTL" : bottom ? "BottomLayer.GBL" : "InnerLayer" + i + ".G" + i;
      const kind = top ? "Top" : bottom ? "Bot" : "Inr";
      files.push(["Gerber_" + suffix, gerber("Copper,L" + (i + 1) + "," + kind, (pen) => {
        for (const track of board.tracks ?? []) {
          if (track.layer === i) pen.path(track.points, track.width);
        }
        for (const region of board.regions ?? []) {
          if (region.layer === i) pen.region(region.points);
        }
        for (const via of vias) pen.flash(via.x, via.y, via.diameter);
        if (top) {
          for (const pad of pads) pen.flashPad(pad);
        }
      })]);
    }
    files.push(
      ["Gerber_TopSolderMaskLayer.GTS", gerber("Soldermask,Top", (pen) => {
        for (const pad of pads) pen.flashPad(pad, MASK_EXPANSION);
      })],
      ["Gerber_BottomSolderMaskLayer.GBS", gerber("Soldermask,Bot", () => {})],
      ["Gerber_BoardOutline.GKO", gerber("Profile,NP", (pen) => {
        if (board.outline?.length >= 3) {
          pen.path(normalizePolygon(board.outline), EDGE_WIDTH, true);
        } else {
          pen.circle(board.od / 2, EDGE_WIDTH);
        }
        if (board.id > 0) pen.circle(board.id / 2, EDGE_WIDTH);
      })]
    );
    const labels = padLabels(board);
    if (labels.length) {
      files.push(["Gerber_TopSilkLayer.GTO", gerber("Legend,Top", (pen) => {
        for (const label of labels) {
          for (const path of silkStrokes(label.value, label.x, label.y)) pen.path(path, SILK_WIDTH);
        }
      })]);
    }
    const platedHoles = vias.map((via) => ({ x: via.x, y: via.y, diameter: via.drill }));
    const mechanicalDrills = mountingHoles(board);
    if (platedHoles.length) files.push(["Drill_PTH_Through.DRL", excellon(platedHoles)]);
    if (mechanicalDrills.length) files.push(["Drill_NPTH_Through.DRL", excellon(mechanicalDrills)]);
    return zip(files);
  }

  return { safeName, toKiCad, toKiCadZip, toDxf, toGerberZip };
});
