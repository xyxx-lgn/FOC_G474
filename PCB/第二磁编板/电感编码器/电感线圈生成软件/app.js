(function () {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const geometry = window.CoilGeometry;
  const validation = window.CoilValidation;
  const exporter = window.CoilExport;
  const desktopMode = new URLSearchParams(window.location.search).get("desktop") === "1";
  const canvas = $("#drawing");
  const context = canvas.getContext("2d");
  let simulation;
  const state = {
    view: "stator",
    result: null,
    checked: false,
    stale: false,
    zoom: 1,
    pan: [0, 0],
    angle: 0,
    visible: new Set(),
    request: 0,
    previewTimer: 0,
    checkTimer: 0,
  };
  const palette = ["#fa827b", "#77d1e8", "#f5bc65", "#76dfaa", "#e5a8ff", "#a1acff"];
  const controls = new Map();
  const fields = {
    dimensions: [
      ["od", "定子线圈区外径", 0.1], ["id", "定子中孔", 0.1],
      ["statorOutline", "定子外形", [["ring", "整圈外扩"], ["ears", "外伸固定耳"]]],
      ["statorBoardOD", "定子 PCB 外径", 0.1],
      ["rotorOD", "靶板外径", 0.1], ["rotorID", "靶板中孔", 0.1],
      ["layers", "定子铜层", [[2, "2 层"], [4, "4 层"], [6, "6 层"]]],
      ["gap", "参考气隙", 0.05],
    ],
    windings: [
      ["rxTracks", "接收环", [[1, "单环"], [2, "内环与外环"]]],
      ["rxBand", "单环位置", [["full", "使用完整环带"], ["inner", "仅内环"], ["outer", "仅外环"]]],
      ["rxMainLayers", "RX 主绕组布层", [["adjacent", "顶层＋内层 1"], ["outer", "顶层＋底层"]]],
      ["rxTopology", "RX 换层方式", [["auto", "自动（单极对对称 / 多极对峰谷）"], ["extrema", "波峰、波谷"], ["classic", "原版跨线"]]],
      ["periods", "外环／整环极对数", 1], ["innerPeriods", "内环极对数", 1],
      ["trackGap", "接收环之间的间距", 0.05],
      ["txTurns", "TX 匝数", 1],
      ["txPosition", "TX 位置", [["outer", "外侧"], ["inner", "内侧"]]],
      ["txStack", "TX 主绕组布层", [["single", "单层：顶层"], ["double", "双层：同向串联"]]],
      ["rotorShape", "靶铜轮廓", [["sector", "环形扇区"], ["tapered", "渐变扇区"]]],
      ["rotorCoverage", "靶铜覆盖范围", [["rx", "覆盖 RX"], ["tx-rx", "覆盖 RX 并延伸至 TX"]]],
      ["rotorFill", "每周期铺铜比例 (%)", 1, 100],
      ["rxAmplitude", "RX 径向振幅（0 为自动）", 0.05],
    ],
    "lead-angles": [
      ["leadPlacement", "引出焊盘位置", [["local", "绕组旁"], ["perimeter", "外沿紧凑引出"]]],
      ["rxLeadMode", "RX 默认角处理", [["auto", "默认值自动避让"], ["custom", "严格按输入角度"]]],
      ["cosLeadAngle", "COS 引出角 (°)", 0.1],
      ["sinLeadAngle", "SIN 引出角 (°)", 0.1],
      ["txLeadAngle", "TX 引出角 (°)", 0.1],
    ],
    fabrication: [
      ["thickness", "定子板厚", 0.05], ["rotorThickness", "靶板板厚", 0.05],
      ["traceWidth", "铜线宽度", 0.01], ["spacing", "最小铜间距", 0.01],
      ["viaDiameter", "过孔铜盘直径", 0.01], ["viaDrill", "过孔钻径", 0.01],
      ["padDiameter", "引出焊盘直径", 0.05], ["edgeClearance", "铜到板边最小间距", 0.05],
    ],
    mounting: [
      ["earCount", "定子外伸耳数量", 1], ["earPCD", "外伸耳分度圆", 0.1],
      ["earDiameter", "外伸耳直径", 0.1], ["earAngle", "外伸耳起始角 (°)", 1],
      ["statorMountCount", "定子安装孔数量", 1], ["statorMountPCD", "定子安装孔分度圆", 0.1],
      ["statorMountDiameter", "定子安装孔直径", 0.1], ["statorMountPhase", "定子孔起始角 (°)", 1],
      ["rotorMountCount", "靶板安装孔数量", 1], ["rotorMountPCD", "靶板安装孔分度圆", 0.1],
      ["rotorMountDiameter", "靶板安装孔直径", 0.1], ["rotorMountPhase", "靶板孔起始角 (°)", 1],
      ["rotorPhase", "靶铜起始角 (°)", 1],
    ],
  };

  function createControls() {
    for (const [group, entries] of Object.entries(fields)) {
      for (const [key, labelText, spec, multiplier = 1] of entries) {
        if (!Object.hasOwn(geometry.defaults, key)) continue;
        const wrap = document.createElement("label");
        wrap.className = "field";
        const label = document.createElement("span");
        label.textContent = labelText;
        const input = document.createElement(Array.isArray(spec) ? "select" : "input");
        input.id = key;
        input.name = key;
        if (Array.isArray(spec)) {
          for (const [value, title] of spec) input.add(new Option(title, value));
        } else {
          input.type = "number";
          input.step = spec;
          input.inputMode = "decimal";
        }
        wrap.append(label, input);
        document.getElementById(group).appendChild(wrap);
        controls.set(key, { input, multiplier, numeric: typeof geometry.defaults[key] === "number", labelText });
      }
    }
  }

  function setFields(config) {
    for (const [key, { input, multiplier, numeric }] of controls) {
      const value = config[key] ?? geometry.defaults[key];
      input.value = numeric ? Math.round(value * multiplier * 1e8) / 1e8 : value;
    }
    updateDependencies();
  }

  function updateDependencies() {
    const singleRing = $("#rxTracks")?.value !== "2";
    const band = $("#rxBand")?.value || "full";
    const continuous = $("#statorOutline")?.value === "ring";
    const enabled = {
      rxBand: singleRing,
      rxMainLayers: $("#layers").value !== "2" && ($("#rxTopology").value === "extrema" || (singleRing && band === "full" && $("#layers").value === "4")),
      rotorCoverage: singleRing && band === "full" && $("#rotorShape").value === "sector",
      periods: !singleRing || band !== "inner",
      innerPeriods: !singleRing || band === "inner",
      trackGap: !singleRing || band !== "full",
      statorBoardOD: continuous,
      earCount: !continuous,
      earPCD: !continuous,
      earDiameter: !continuous,
      earAngle: !continuous,
    };
    for (const [key, active] of Object.entries(enabled)) {
      const entry = controls.get(key);
      if (entry) entry.input.disabled = !active;
    }
  }

  function readFields() {
    const config = { ...geometry.defaults };
    for (const [key, { input, multiplier, numeric, labelText }] of controls) {
      if (numeric && (!input.value.trim() || !Number.isFinite(Number(input.value)))) {
        if (input.disabled) continue;
        throw new Error(`请为「${labelText}」填写有效数字。`);
      }
      config[key] = numeric ? Number(input.value) / multiplier : input.value;
    }
    return config;
  }

  function generate(immediate = false) {
    const request = ++state.request;
    window.clearTimeout(state.previewTimer);
    window.clearTimeout(state.checkTimer);
    state.stale = true;
    state.checked = false;
    updateResults();
    state.previewTimer = window.setTimeout(() => {
      if (request !== state.request) return;
      try {
        const config = readFields();
        const result = geometry.build(config);
        const errors = [...(result.errors || [])];
        const warnings = [...(result.warnings || [])];
        if (!result.stator || !result.rotor) {
          if (!errors.length) errors.push("未能生成两块板，请检查尺寸和层数。");
        }
        state.result = { ...result, config: result.config || config, errors, warnings };
      } catch (error) {
        state.result = { errors: [error.message], warnings: [] };
      }
      syncLayerControls();
      draw();
      if (state.result.errors.length) {
        finishCheck();
        return;
      }
      updateResults();
      $("#validation-badge").textContent = "正在检查几何";
      state.checkTimer = window.setTimeout(() => {
        if (request !== state.request) return;
        const { config, errors, warnings } = state.result;
        try {
          for (const [key, title] of [["stator", "定子"], ["rotor", "靶板"]]) {
            const check = validation.validate(state.result[key], { clearance: config.spacing, edgeClearance: config.edgeClearance });
            errors.push(...check.errors.map((item) => `${title}：${item}`));
            warnings.push(...check.warnings.map((item) => `${title}：${item}`));
          }
        } catch (error) {
          errors.push(`几何检查失败：${error.message}`);
        }
        finishCheck();
      }, immediate ? 20 : 110);
    }, immediate ? 0 : 65);
  }

  function finishCheck() {
    state.checked = !state.result.errors.length;
    state.stale = false;
    updateResults();
    simulation?.setModel(state.checked ? state.result : null);
  }

  function boardLayerName(index, total) {
    if (index === 0) return "顶层";
    if (index === total - 1) return "底层";
    return `内层 ${index}`;
  }

  function syncLayerControls() {
    const holder = $("#preview-layers");
    const prior = [...holder.querySelectorAll("input")];
    const total = state.result?.stator?.layers || 0;
    if (prior.length === total) return;
    state.visible = new Set(Array.from({ length: total }, (_, index) => index));
    holder.replaceChildren();
    for (let index = 0; index < total; index++) {
      const label = document.createElement("label");
      label.style.setProperty("--layer", palette[index]);
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = true;
      input.addEventListener("change", () => {
        if (input.checked) state.visible.add(index);
        else state.visible.delete(index);
        draw();
      });
      const dot = document.createElement("i");
      dot.setAttribute("aria-hidden", "true");
      label.append(input, dot, boardLayerName(index, total));
      holder.append(label);
    }
  }

  function addMessages(holder, kind, messages) {
    if (!messages.length) return;
    const list = document.createElement("ul");
    list.className = kind;
    for (const message of [...new Set(messages)].slice(0, 16)) {
      const item = document.createElement("li");
      item.textContent = message;
      list.append(item);
    }
    holder.append(list);
  }

  function updateResults() {
    const result = state.result;
    const badge = $("#validation-badge");
    const checks = $("#checks");
    const counts = $("#counts");
    const txSummary = $("#tx-summary");
    const rxSummary = $("#rx-summary");
    const outerBand = $("#outer-band");
    checks.replaceChildren();
    counts.textContent = "";
    txSummary.hidden = true;
    rxSummary.hidden = true;
    outerBand.hidden = true;
    if (state.stale) {
      badge.className = "status stale";
      badge.textContent = "参数待检查";
    } else if (state.checked) {
      badge.className = "status ok";
      badge.textContent = "几何检查通过";
    } else {
      badge.className = "status error";
      badge.textContent = "需调整参数";
    }
    if (result?.stator && result?.rotor) {
      const { stator, rotor, config } = result;
      const turns = config.rxTracks === 2 ? `${config.innerPeriods} / ${config.periods} 极对` : `${config.rxBand === "inner" ? config.innerPeriods : config.periods} 极对`;
      counts.textContent = `${stator.layers} 层定子 · ${stator.vias.length} 个镀铜过孔 · ${stator.pads.length} 个引出端 · ${rotor.regions.length} 块靶铜 · ${turns}`;
      const tx = result.metrics?.tx;
      if (tx?.turnsByLayer) {
        const layerTurns = Object.entries(tx.turnsByLayer)
          .map(([layer, count]) => `${boardLayerName(Number(layer), stator.layers)} ${count} 匝`);
        txSummary.hidden = false;
        txSummary.textContent = `TX 主绕组：${layerTurns.join(" + ")}，径向跨度 ${tx.radialSpan.toFixed(2)} mm。`;
      }
      const rxRings = result.metrics?.rx ?? [];
      const rxLayers = rxRings[0]?.mainLayers;
      const seamWidths = rxRings.flatMap(({ cos, sin }) => [cos?.seamWidthDeg, sin?.seamWidthDeg]).filter(Number.isFinite);
      if (rxLayers || seamWidths.length) {
        rxSummary.hidden = false;
        const parts = [];
        if (rxLayers) parts.push(`SIN/COS 主绕组 ${rxLayers.map((layer) => boardLayerName(layer, stator.layers)).join(" + ")}`);
        if (rxRings.some(ring => ring.cos?.topology === "matched")) parts.push("SIN/COS 对称换层");
        if (rxRings.some(ring => ring.routing === "extrema")) parts.push("波峰、波谷换层");
        if (seamWidths.length) {
          const min = Math.min(...seamWidths).toFixed(2);
          const max = Math.max(...seamWidths).toFixed(2);
          parts.push(`RX 绕组接缝 ${min === max ? min : min + "–" + max}°`);
        }
        rxSummary.textContent = parts.join(" · ");
      }
      const band = result.metrics?.outerBand;
      if (band?.radialWidth > 0) {
        outerBand.hidden = false;
        let terminals = "";
        if (result.metrics.leadPlacement === "perimeter") {
          const radii = stator.pads.map(pad => Math.hypot(pad.x, pad.y));
          const min = Math.min(...radii).toFixed(2), max = Math.max(...radii).toFixed(2);
          terminals = ` 外圈焊盘中心半径 ${min === max ? min : min + "–" + max} mm。`;
        }
        outerBand.textContent = `浅绿色外环为器件布局区，径向宽 ${Number(band.radialWidth.toFixed(2))} mm。${terminals}`;
      }
    }
    if (!state.stale && result) {
      addMessages(checks, "errors", result.errors);
      addMessages(checks, "warnings", result.warnings);
    }
    const terminals = $("#terminals");
    terminals.replaceChildren();
    if (result?.stator?.pads.length) {
      terminals.append("定子引出端 ");
      for (const pad of result.stator.pads) {
        const node = document.createElement("span");
        node.textContent = pad.label;
        terminals.append(node);
      }
    }
    for (const button of document.querySelectorAll("[data-export]")) button.disabled = !state.checked || state.stale;
  }

  function tracePath(points, close = false) {
    context.beginPath();
    points.forEach(([x, y], index) => {
      if (index === 0) context.moveTo(x, -y);
      else context.lineTo(x, -y);
    });
    if (close) context.closePath();
  }

  function drawCircle(x, y, radius) {
    context.beginPath();
    context.arc(x, -y, radius, 0, Math.PI * 2);
  }

  function boardOutline(board, color, scale, dashed = false) {
    context.strokeStyle = color;
    context.lineWidth = 1.2 / scale;
    if (dashed) context.setLineDash([5 / scale, 3 / scale]);
    if (board.outline?.length) tracePath(board.outline, true);
    else drawCircle(0, 0, board.od / 2);
    context.stroke();
    if (board.id > 0) {
      drawCircle(0, 0, board.id / 2);
      context.stroke();
    }
    for (const hole of board.holes) {
      drawCircle(hole.x, hole.y, hole.diameter / 2);
      context.stroke();
    }
    context.setLineDash([]);
  }

  function drawStator(board, scale) {
    context.lineCap = "round";
    context.lineJoin = "round";
    const coilRadius = state.result.config.od / 2;
    if (state.result.config.statorOutline === "ring" && board.od / 2 > coilRadius) {
      const band = new Path2D();
      band.arc(0, 0, board.od / 2, 0, Math.PI * 2);
      band.moveTo(coilRadius, 0);
      band.arc(0, 0, coilRadius, 0, Math.PI * 2);
      context.fillStyle = "#2f685c70";
      context.save();
      context.clip(band, "evenodd");
      for (const hole of board.holes) {
        const opening = hole.diameter / 2;
        band.moveTo(hole.x + opening, -hole.y);
        band.arc(hole.x, -hole.y, opening, 0, Math.PI * 2);
      }
      context.fill(band, "evenodd");
      context.restore();
      drawCircle(0, 0, coilRadius);
      context.strokeStyle = "#7ba895";
      context.lineWidth = 0.85 / scale;
      context.setLineDash([4 / scale, 3 / scale]);
      context.stroke();
      context.setLineDash([]);
    }
    boardOutline(board, "#889eb3", scale);
    const winding = $("#preview-winding").value;
    const showNet = ({ net }) => winding === "all" || net.toLowerCase().endsWith(winding);
    const tracks = [...board.tracks].sort((a, b) => b.layer - a.layer);
    for (const track of tracks) {
      if (!state.visible.has(track.layer) || !showNet(track)) continue;
      context.strokeStyle = palette[track.layer];
      context.lineWidth = track.width;
      tracePath(track.points);
      context.stroke();
    }
    if (state.visible.size) {
      for (const via of board.vias) {
        if (!showNet(via)) continue;
        drawCircle(via.x, via.y, via.diameter / 2);
        context.fillStyle = "#e4f5e9";
        context.fill();
        drawCircle(via.x, via.y, via.drill / 2);
        context.fillStyle = "#213644";
        context.fill();
      }
    }
    if (state.visible.has(0)) {
      context.font = `${Math.max(11 / scale, 0.53)}px Consolas, monospace`;
      context.textAlign = "left";
      context.textBaseline = "middle";
      for (const pad of board.pads) {
        if (!showNet(pad)) continue;
        if (pad.shape === "roundrect") {
          context.beginPath();
          context.roundRect(pad.x - pad.width / 2, -pad.y - pad.height / 2, pad.width, pad.height,
            pad.cornerRadius ?? Math.min(pad.width, pad.height) * 0.25);
        } else {
          drawCircle(pad.x, pad.y, pad.diameter / 2);
        }
        context.fillStyle = "#f8d178";
        context.fill();
        if (state.view === "stator" && scale > 8) {
          const x = pad.x + pad.diameter / 2 + 0.3;
          const y = -pad.y;
          context.strokeStyle = "#101f2b";
          context.lineWidth = 0.24;
          context.strokeText(pad.label, x, y);
          context.fillStyle = "#eef4fb";
          context.fillText(pad.label, x, y);
        }
      }
    }
  }

  function drawRotor(board, scale, overlay) {
    context.save();
    if (overlay) {
      context.rotate(-state.angle * Math.PI / 180);
      if (board.regions[0]?.layer === 0) context.scale(1, -1);
    }
    boardOutline(board, overlay ? "#e69850" : "#edc093", scale, overlay);
    context.fillStyle = overlay ? "#e88e505c" : "#d89052";
    context.strokeStyle = overlay ? "#ffd19a" : "#ffc797";
    context.lineWidth = 0.75 / scale;
    for (const region of board.regions) {
      tracePath(region.points, true);
      context.fill();
      context.stroke();
    }
    context.restore();
  }

  function extent(board) {
    return Math.max(board.od / 2, board.id / 2, ...(board.outline || []).map(([x, y]) => Math.hypot(x, y)));
  }

  function draw() {
    const mediaScale = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    if (canvas.width !== Math.round(width * mediaScale)) canvas.width = Math.round(width * mediaScale);
    if (canvas.height !== Math.round(height * mediaScale)) canvas.height = Math.round(height * mediaScale);
    context.setTransform(mediaScale, 0, 0, mediaScale, 0, 0);
    context.clearRect(0, 0, width, height);
    const showStator = state.view !== "rotor";
    const showRotor = state.view !== "stator";
    const stator = showStator ? state.result?.stator : null;
    const rotor = showRotor ? state.result?.rotor : null;
    $("#no-preview").hidden = Boolean(stator || rotor);
    $("#preview-layers").hidden = !stator;
    $("#preview-winding").hidden = !stator;
    $("#angle-control").hidden = state.view !== "both";
    $("#drawing-note").textContent = stator || rotor
      ? (state.view === "both" ? "从定子顶面观察。靶板按铜面相对的方向叠放。" : "从 PCB 顶面观察。滚轮缩放，拖动平移。")
      : "";
    if (!stator && !rotor) return;
    const radius = Math.max(stator ? extent(stator) : 0, rotor ? extent(rotor) : 0);
    const scale = Math.min(width - 48, height - 51) / (radius * 2) * state.zoom;
    context.translate(width / 2 + state.pan[0], height / 2 + state.pan[1]);
    context.scale(scale, scale);
    context.strokeStyle = "#2b4050";
    context.lineWidth = 0.75 / scale;
    for (let mm = 10; mm <= radius + 5; mm += 10) {
      drawCircle(0, 0, mm);
      context.stroke();
    }
    tracePath([[-radius - 8, 0], [radius + 8, 0]]);
    context.stroke();
    tracePath([[0, -radius - 8], [0, radius + 8]]);
    context.stroke();
    if (stator) drawStator(stator, scale);
    if (rotor) drawRotor(rotor, scale, state.view === "both");
    context.setTransform(mediaScale, 0, 0, mediaScale, 0, 0);
    context.fillStyle = "#c2d5e2";
    context.font = "12px system-ui";
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
    const bar = scale * 10;
    context.strokeStyle = "#c2d5e2";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(14, height - 15);
    context.lineTo(14 + bar, height - 15);
    context.stroke();
    context.fillText("10 mm", 14, height - 21);
    const centerX = width / 2 + state.pan[0];
    const centerY = height / 2 + state.pan[1];
    const axisDistance = radius * scale + 8;
    context.textBaseline = "middle";
    context.fillText("0°", centerX + axisDistance, centerY);
    context.textAlign = "center";
    context.fillText("90°", centerX, centerY - axisDistance);
    context.textBaseline = "alphabetic";
  }

  async function download(value, name, type) {
    const blob = new Blob([value], { type });
    if (desktopMode && typeof window.showSaveFilePicker === "function") {
      let file;
      try {
        file = await window.showSaveFilePicker({ suggestedName: name });
      } catch (error) {
        if (error.name === "AbortError") return false;
        throw error;
      }
      const stream = await file.createWritable();
      try {
        await stream.write(blob);
        await stream.close();
      } catch (error) {
        await stream.abort().catch(() => {});
        throw error;
      }
      return true;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    return true;
  }

  function setupExports() {
    const formats = [
      ["kicad", "嘉立创 KiCad ZIP", "toKiCadZip", ".zip", "application/zip"],
      ["gerber", "Gerber ZIP", "toGerberZip", "-gerber.zip", "application/zip"],
      ["dxf", "机械 DXF", "toDxf", ".dxf", "application/dxf"],
    ];
    for (const [key, title] of [["stator", "固定线圈板"], ["rotor", "旋转靶板"]]) {
      const group = document.createElement("div");
      group.className = "export-group";
      const name = document.createElement("strong");
      name.textContent = title;
      group.append(name);
      for (const [id, label, method, ext, mime] of formats) {
        if (typeof exporter[method] !== "function") continue;
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.dataset.export = `${key}-${id}`;
        button.disabled = true;
        button.addEventListener("click", async () => {
          if (state.stale || !state.checked) return;
          try {
            const board = state.result[key];
            await download(exporter[method](board), exporter.safeName(board.name) + ext, mime);
          } catch (error) {
            addMessages($("#checks"), "errors", [`导出失败：${error.message}`]);
          }
        });
        group.append(button);
      }
      $("#exports").append(group);
    }
  }

  function setupInteraction() {
    for (const button of document.querySelectorAll("[data-view]")) {
      button.addEventListener("click", () => setView(button.dataset.view));
    }
    function zoomBy(factor) {
      state.zoom = Math.max(0.4, Math.min(8, state.zoom * factor));
      draw();
    }
    $("#zoom-in").addEventListener("click", () => zoomBy(1.25));
    $("#zoom-out").addEventListener("click", () => zoomBy(0.8));
    $("#fit").addEventListener("click", () => {
      state.zoom = 1;
      state.pan = [0, 0];
      draw();
    });
    $("#preview-angle").addEventListener("input", (event) => {
      const angle = Number(event.target.value);
      setPreviewAngle(angle);
      simulation?.setAngle(angle);
    });
    $("#preview-winding").addEventListener("change", draw);
    canvas.addEventListener("wheel", (event) => {
      event.preventDefault();
      zoomBy(event.deltaY < 0 ? 1.12 : 1 / 1.12);
    }, { passive: false });
    let pointer = null;
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      canvas.setPointerCapture(event.pointerId);
      pointer = [event.clientX, event.clientY];
    });
    canvas.addEventListener("pointermove", (event) => {
      if (!pointer) return;
      state.pan[0] += event.clientX - pointer[0];
      state.pan[1] += event.clientY - pointer[1];
      pointer = [event.clientX, event.clientY];
      draw();
    });
    canvas.addEventListener("lostpointercapture", () => { pointer = null; });
    canvas.addEventListener("keydown", (event) => {
      if (event.key === "+" || event.key === "=") zoomBy(1.25);
      else if (event.key === "-") zoomBy(0.8);
    });
    new ResizeObserver(draw).observe(canvas);
  }

  function setView(view) {
    if (state.view === view) return;
    state.view = view;
    for (const button of document.querySelectorAll("[data-view]")) {
      button.setAttribute("aria-pressed", String(button.dataset.view === view));
    }
    draw();
  }

  function setPreviewAngle(angle) {
    state.angle = angle;
    $("#preview-angle").value = String(angle);
    $("#angle-value").textContent = `${Number(angle.toFixed(1))}°`;
    draw();
  }

  if (!geometry || !validation || !exporter) {
    $("#validation-badge").textContent = "启动失败";
    $("#checks").textContent = "请保持软件文件在同一文件夹，再打开 index.html。";
    return;
  }
  createControls();
  setFields(geometry.defaults);
  setupExports();
  setupInteraction();
  simulation = window.mountCoilSimulation?.($("#simulation"), {
    setAngle: setPreviewAngle,
    setOverlay: () => setView("both"),
  });
  $("#config").addEventListener("submit", (event) => { event.preventDefault(); generate(true); });
  $("#config").addEventListener("input", () => {
    updateDependencies();
    generate();
  });
  $("#reset").addEventListener("click", () => {
    setFields(geometry.defaults);
    $("#config-message").textContent = "已恢复默认值。";
    generate(true);
  });
  $("#save-config").addEventListener("click", async () => {
    try {
      const saved = await download(JSON.stringify({ version: 2, config: readFields() }, null, 2), "coil-config.json", "application/json");
      $("#config-message").textContent = saved ? "已导出参数。" : "已取消保存。";
    } catch (error) {
      $("#config-message").textContent = error.message;
    }
  });
  $("#load-config").addEventListener("click", () => $("#config-file").click());
  $("#config-file").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      if (file.size > 200_000) throw new Error("参数文件过大。");
      const data = JSON.parse(await file.text());
      if (![1, 2].includes(data.version) || !data.config || typeof data.config !== "object" || Array.isArray(data.config)) {
        throw new Error("请选择由本软件保存的参数 JSON。");
      }
      for (const [key, entry] of controls) {
        if (data.config[key] === undefined) continue;
        if (entry.numeric ? typeof data.config[key] !== "number" || !Number.isFinite(data.config[key]) : typeof data.config[key] !== "string") {
          throw new Error(`「${entry.labelText}」的数据类型不正确。`);
        }
        if (entry.input.tagName === "SELECT" && ![...entry.input.options].some((option) => option.value === String(data.config[key]))) {
          throw new Error(`「${entry.labelText}」的值不受支持。`);
        }
      }
      const config = data.version === 1 ? { statorOutline: "ears", txStack: "single", ...data.config } : data.config;
      setFields(config);
      $("#config-message").textContent = `已读取 ${file.name}。`;
      generate(true);
    } catch (error) {
      $("#config-message").textContent = `读取失败：${error.message}`;
    } finally {
      event.target.value = "";
    }
  });
  generate(true);
})();
