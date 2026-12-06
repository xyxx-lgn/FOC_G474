(function () {
  "use strict";

  const SIGNAL_COLORS = [["#6ee5cf", "#ffac7a"], ["#9caeff", "#f3a5d3"]];
  const ERROR_COLOR = "#ffc466";
  const MARKUP = `
    <div class="section-head">
      <div><h2 id="sim-heading">角度与波形仿真</h2><p class="muted">LDC5071 · 解调后 SIN/COS</p></div>
    </div>
    <div class="sim-config">
      <label class="field">信号模型
        <select id="sim-mode">
          <option value="ideal">理想正交信号</option><option value="geometry">靶铜几何估算</option>
        </select>
      </label>
      <label class="field">极对数来源
        <select id="sim-layout">
          <option value="board">跟随 PCB 参数</option><option value="single">自定义单环</option><option value="dual">自定义双环</option>
        </select>
      </label>
      <label class="field" id="sim-inner-field" hidden><span id="sim-inner-label">内环极对数</span>
        <input type="number" id="sim-poles-inner" min="1" max="64" step="1" value="1">
      </label>
      <label class="field" id="sim-outer-field" hidden>外环极对数
        <input type="number" id="sim-poles-outer" min="1" max="64" step="1" value="8">
      </label>
    </div>
    <p id="sim-model-note" class="muted sim-note"></p>
    <div class="sim-motion">
      <label class="field">靶板转角
        <input type="range" id="sim-angle" min="0" max="360" step="0.05" value="0">
      </label>
      <label class="field">机械角（°）
        <input type="number" id="sim-angle-number" min="0" max="360" step="0.05" value="0">
      </label>
      <label class="field">转速（RPM）
        <input type="number" id="sim-rpm" min="0.1" max="120" step="0.1" value="6">
      </label>
      <label class="field">旋转方向
        <select id="sim-direction"><option value="1">逆时针 ↶</option><option value="-1">顺时针 ↷</option></select>
      </label>
    </div>
    <div class="sim-actions">
      <button id="sim-play" type="button" aria-pressed="false">播放</button>
      <button id="sim-step" type="button">单步 1°</button>
      <button id="sim-reset" type="button">转角归零</button>
    </div>
    <details>
      <summary>注入信号误差</summary>
      <div class="sim-injection">
        <label class="field">SIN 相对增益（%）<input type="number" id="sim-gain" min="-90" max="100" step="0.1" value="0"></label>
        <label class="field">SIN 零偏（%）<input type="number" id="sim-sin-offset" min="-100" max="100" step="0.1" value="0"></label>
        <label class="field">COS 零偏（%）<input type="number" id="sim-cos-offset" min="-100" max="100" step="0.1" value="0"></label>
        <label class="field">正交相位误差（°电角度）<input type="number" id="sim-phase" min="-89" max="89" step="0.1" value="0"></label>
        <label class="field">三次谐波（%）<input type="number" id="sim-harmonic" min="0" max="100" step="0.1" value="0"></label>
        <label class="field">噪声（%）<input type="number" id="sim-noise" min="0" max="100" step="0.1" value="0"></label>
      </div>
      <p class="muted sim-note">百分比按归一化参考幅值计算。双环同时应用设置。</p>
    </details>
    <dl class="sim-metrics">
      <div><dt>机械真值</dt><dd id="sim-true">0.00°</dd></div>
      <div><dt>解算绝对角</dt><dd id="sim-decoded">—</dd></div>
      <div><dt>机械角误差</dt><dd id="sim-error">—</dd></div>
      <div><dt>双环电角度拟合残差</dt><dd id="sim-residual">—</dd></div>
    </dl>
    <div class="sim-charts">
      <div class="sim-chart">
        <div class="sim-chart-head"><h3>一圈波形 · 归一化幅值</h3></div>
        <div id="sim-wave-legend" class="sim-legend"></div>
        <canvas id="sim-wave" aria-label="一圈内 SIN/COS 波形和当前角度游标"></canvas>
      </div>
      <div class="sim-chart">
        <div class="sim-chart-head">
          <h3 id="sim-detail-title">XY 轨迹</h3>
          <div><button id="sim-xy" type="button" aria-pressed="true">XY</button> <button id="sim-error-plot" type="button" aria-pressed="false">角误差</button></div>
        </div>
        <div id="sim-detail-legend" class="sim-legend"></div>
        <canvas id="sim-detail" aria-label="正余弦 XY 轨迹或机械角误差"></canvas>
      </div>
    </div>
    <table class="sim-readings" aria-label="当前接收信号">
      <thead><tr><th scope="col">环 / 极对数</th><th scope="col">SIN</th><th scope="col">COS</th><th scope="col">电角度</th></tr></thead>
      <tbody id="sim-readings"></tbody>
    </table>
    <p id="sim-status" class="muted sim-note" role="status"></p>
    <p id="sim-hardware-note" class="muted sim-note" hidden>双环有两对 SIN/COS。单颗 LDC5071 只能同时解调其中一对，整套双环需要额外的采集方案。</p>
    <p id="sim-model-warning" class="warnings sim-note"></p>`;

  const wrapped = angle => ((angle % 360) + 360) % 360;
  const degree = (angle, digits = 2) => Number.isFinite(angle) ? `${angle.toFixed(digits)}°` : "—";
  const number = value => Number.isFinite(value) ? value.toFixed(3) : "—";

  function graph(canvas) {
    const background = document.createElement("canvas");
    let bounds = null;
    let anchors = null;
    let rectangles = null;

    return {
      invalidate() { bounds = null; },
      scrubAngle(clientX) {
        if (!rectangles) return null;
        const x = clientX - canvas.getBoundingClientRect().left;
        if (x < rectangles.x || x > rectangles.x + rectangles.w) return null;
        return (x - rectangles.x) * 360 / rectangles.w;
      },
      draw(type, dataset, current) {
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        const density = Math.min(window.devicePixelRatio || 1, 2);
        if (!width || !height) return;
        const w = Math.round(width * density), h = Math.round(height * density);
        if (!bounds || bounds.w !== w || bounds.h !== h) {
          bounds = { w, h };
          canvas.width = background.width = w;
          canvas.height = background.height = h;
          const ctx = background.getContext("2d");
          ctx.setTransform(density, 0, 0, density, 0, 0);
          const box = { x: 38, y: 9, w: Math.max(1, width - 55), h: Math.max(1, height - 32) };
          if (type === "xy") {
            const square = Math.min(box.w, box.h);
            box.x += (box.w - square) / 2;
            box.y += (box.h - square) / 2;
            box.w = box.h = square;
          }
          rectangles = box;
          const radius = type === "error" ? dataset.errorScale : dataset.signalScale;
          const xForAngle = angle => box.x + box.w * angle / 360;
          const xForSignal = value => box.x + box.w / 2 * (1 + value / radius);
          const yFor = value => box.y + box.h / 2 * (1 - value / radius);
          anchors = { xForAngle, xForSignal, yFor };
          drawGrid(ctx, box, width, type, radius);
          ctx.save();
          ctx.beginPath();
          ctx.rect(box.x, box.y, box.w, box.h);
          ctx.clip();
          drawSignals(ctx, type, dataset, anchors);
          ctx.restore();
        }
        const ctx = canvas.getContext("2d");
        ctx.setTransform(density, 0, 0, density, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(background, 0, 0, w, h, 0, 0, width, height);
        if (!current || !current.channels.length) return;
        const box = rectangles;
        const { xForAngle, xForSignal, yFor } = anchors;
        const cursorX = xForAngle(current.previewAngle);
        ctx.save();
        ctx.beginPath();
        ctx.rect(box.x, box.y, box.w, box.h);
        ctx.clip();
        if (type !== "xy") {
          ctx.strokeStyle = "#b7d5d2";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cursorX, box.y);
          ctx.lineTo(cursorX, box.y + box.h);
          ctx.stroke();
        }
        if (type === "error") {
          dot(ctx, cursorX, yFor(current.error), ERROR_COLOR);
        } else {
          current.channels.forEach((channel, i) => {
            if (type === "xy") dot(ctx, xForSignal(channel.cos), yFor(channel.sin), SIGNAL_COLORS[i][0]);
            else {
              dot(ctx, cursorX, yFor(channel.sin), SIGNAL_COLORS[i][0]);
              dot(ctx, cursorX, yFor(channel.cos), SIGNAL_COLORS[i][1]);
            }
          });
        }
        ctx.restore();
      }
    };
  }

  function drawGrid(ctx, box, width, type, radius) {
    const { x, y, w, h } = box;
    const isXY = type === "xy";
    ctx.fillStyle = "#bad1d6";
    ctx.font = "10px system-ui, sans-serif";
    function gridLine(x1, y1, x2, y2, center) {
      ctx.strokeStyle = center ? "#567482" : "#304956";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let j = 0; j < 5; j++) {
      const at = y + h * j / 4;
      gridLine(x, at, x + w, at, j === 2);
      if (!isXY) {
        const value = radius * (1 - j / 2);
        const label = j === 2 ? "0" : value.toFixed(type === "error" && radius < 1 ? 2 : 1);
        ctx.fillText(type === "error" ? `${label}°` : label, x - 5, at);
      }
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let j = 0; j < 5; j++) {
      const at = x + w * j / 4;
      gridLine(at, y, at, y + h, j === 2);
      if (!isXY && (width > 240 || j % 2 === 0)) ctx.fillText(`${j * 90}°`, at, y + h + 5);
    }
    if (isXY) {
      ctx.fillText((-radius).toFixed(1), x, y + h + 5);
      ctx.fillText("COS", x + w / 2, y + h + 5);
      ctx.fillText(radius.toFixed(1), x + w, y + h + 5);
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText("SIN", x - 4, y + h / 2);
    }
  }

  function drawSignals(ctx, type, dataset, anchors) {
    const { xForAngle, xForSignal, yFor } = anchors;
    function trace(color, getPoint, checkWrap = false) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let penDown = false;
      let lastError;
      for (const sample of dataset.samples) {
        const [x, y] = getPoint(sample);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          penDown = false;
          continue;
        }
        if (penDown && (!checkWrap || Math.abs(sample.error - lastError) <= 180)) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        penDown = true;
        lastError = sample.error;
      }
      ctx.stroke();
    }
    if (type === "error") {
      trace(ERROR_COLOR, sample => [xForAngle(sample.previewAngle), yFor(sample.error)], true);
      return;
    }
    dataset.periods.forEach((_, i) => {
      if (type === "xy") {
        trace(SIGNAL_COLORS[i][0], sample => [xForSignal(sample.channels[i]?.cos), yFor(sample.channels[i]?.sin)]);
        return;
      }
      for (const [j, name] of ["sin", "cos"].entries()) {
        trace(SIGNAL_COLORS[i][j], sample => [xForAngle(sample.previewAngle), yFor(sample.channels[i]?.[name])]);
      }
    });
  }

  function dot(ctx, x, y, color) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    ctx.beginPath();
    ctx.arc(x, y, 3.25, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = "#122633";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  window.mountCoilSimulation = function mountCoilSimulation(container, callbacks) {
    const math = window.CoilSimulation;
    if (!container || !math) return null;
    container.classList.add("coil-simulation");
    container.setAttribute("aria-labelledby", "sim-heading");
    container.innerHTML = MARKUP;
    const field = id => container.querySelector(`#sim-${id}`);
    const mode = field("mode"), layout = field("layout"), angleInput = field("angle"), numericAngle = field("angle-number");
    const rpmInput = field("rpm"), direction = field("direction"), playButton = field("play");
    const wave = graph(field("wave")), detail = graph(field("detail"));
    const tuningControls = ["gain", "sin-offset", "cos-offset", "phase", "harmonic", "noise"].map(field);
    const measurements = field("readings");
    const cells = [];
    let design = null, model = null, modelKey = "", geometryDesign = null, geometryModel = null;
    let angle = 0, playing = false, frame = 0, lastTime = 0, rebuildTimer = 0;
    let detailType = "xy";
    let idealLayout = layout.value;
    let tuning = {};
    let dataset = { periods: [], samples: [], signalScale: 1.2, errorScale: .1 };

    function setText(element, value) {
      if (element.textContent !== value) element.textContent = value;
    }

    function readNumber(control, fallback = 0) {
      return control.validity.valid && Number.isFinite(control.valueAsNumber) ? control.valueAsNumber : fallback;
    }

    function readTuning() {
      const [gain, sinOffset, cosOffset, phase, harmonic, noise] = tuningControls.map(control => readNumber(control));
      return { gainMismatch: gain / 100, sinOffset: sinOffset / 100, cosOffset: cosOffset / 100, phaseErrorDeg: phase, harmonic: harmonic / 100, noise: noise / 100 };
    }

    function simulationSample(at) {
      const value = math.sample(model, at, tuning);
      const decoded = value.decoded?.angleDeg;
      return {
        ...value,
        previewAngle: at,
        error: Number.isFinite(decoded) ? math.signedAngleDeg(decoded - at) : undefined
      };
    }

    function dataForChart() {
      if (!model?.periods.length) return { periods: [], samples: [], signalScale: 1.2, errorScale: .1 };
      const count = Math.max(360, Math.max(...model.periods) * 24);
      const samples = [];
      let signalMax = 1.1, errorMax = .1;
      for (let i = 0; i <= count; i++) {
        const sample = simulationSample(i * 360 / count);
        samples.push(sample);
        for (const { sin, cos } of sample.channels) signalMax = Math.max(signalMax, Math.abs(sin), Math.abs(cos));
        if (Number.isFinite(sample.error)) errorMax = Math.max(errorMax, Math.abs(sample.error));
      }
      return {
        periods: model.periods,
        samples,
        signalScale: Math.ceil(signalMax * 10 + 1) / 10,
        errorScale: Math.ceil(errorMax / (errorMax <= 2 ? .1 : 1)) * (errorMax <= 2 ? .1 : 1)
      };
    }

    function ringName(index, count) {
      if (count === 2) return index === 0 ? "内环" : "外环";
      if (layout.value === "board" || mode.value === "geometry") {
        if (design?.config?.rxBand === "inner") return "内环";
        if (design?.config?.rxBand === "outer") return "外环";
      }
      return "单环";
    }

    function renderRows() {
      measurements.replaceChildren();
      cells.length = 0;
      dataset.periods.forEach((n, index) => {
        const row = measurements.insertRow();
        const name = document.createElement("th");
        name.scope = "row";
        name.textContent = `${ringName(index, dataset.periods.length)} · ${n}`;
        row.appendChild(name);
        cells.push([row.insertCell(), row.insertCell(), row.insertCell()]);
      });
    }

    function legend(element, entries) {
      element.replaceChildren();
      for (const [label, color] of entries) {
        const item = document.createElement("span");
        const dot = document.createElement("i");
        dot.style.background = color;
        item.append(dot, document.createTextNode(label));
        element.appendChild(item);
      }
    }

    function updateLegends() {
      const periods = dataset.periods;
      legend(field("wave-legend"), periods.flatMap((_, i) => {
        const prefix = periods.length === 1 ? "" : `${ringName(i, periods.length)} `;
        return [[`${prefix}SIN`, SIGNAL_COLORS[i][0]], [`${prefix}COS`, SIGNAL_COLORS[i][1]]];
      }));
      const detailEntries = detailType === "xy"
        ? periods.map((_, i) => [ringName(i, periods.length), SIGNAL_COLORS[i][0]])
        : [["解算角 − 真值（±180°）", ERROR_COLOR]];
      legend(field("detail-legend"), detailEntries);
    }

    function renderSample() {
      const sample = model?.periods.length ? simulationSample(angle) : null;
      const decoded = sample?.decoded;
      setText(field("true"), degree(angle));
      setText(field("decoded"), degree(decoded?.angleDeg));
      setText(field("error"), degree(sample?.error));
      setText(field("residual"), degree(sample?.channels.length === 2 ? decoded?.residualDeg : null));
      cells.forEach((row, index) => {
        const channel = sample?.channels[index];
        setText(row[0], number(channel?.sin));
        setText(row[1], number(channel?.cos));
        setText(row[2], degree(channel?.electricalDeg, 1));
      });
      let status = "";
      if (decoded?.ambiguity > 1) {
        status = `这组极对数有 ${decoded.ambiguity} 个等价机械角，相隔 ${degree(decoded.periodDeg)}，无法独立判定全圈绝对位置。`;
      } else if (sample && !decoded?.valid) {
        status = "当前信号无法可靠判定角度，请查看波形和误差设置。";
      }
      setText(field("status"), status);
      wave.draw("wave", dataset, sample);
      detail.draw(detailType, dataset, sample);
    }

    function rebuild() {
      clearTimeout(rebuildTimer);
      rebuildTimer = 0;
      const geometryMode = mode.value === "geometry";
      const settings = layout.value;
      const followsBoard = geometryMode || settings === "board";
      layout.disabled = geometryMode;
      field("inner-field").hidden = followsBoard;
      field("outer-field").hidden = followsBoard || settings !== "dual";
      field("inner-label").textContent = settings === "dual" ? "内环极对数" : "单环极对数";
      field("model-note").textContent = geometryMode
        ? "使用当前 PCB 的靶铜和接收区，根据转角估算相对波形。"
        : followsBoard
          ? "按当前 PCB 的极对数产生理想解调信号。"
          : "可设 1–64 极对，仅影响仿真波形和解算。上方靶板仍显示当前 PCB 设计。";
      const periods = followsBoard ? (design?.metrics?.rx || []).map(ring => ring.periods) : [readNumber(field("poles-inner"), NaN)];
      if (!followsBoard && settings === "dual") periods.push(readNumber(field("poles-outer"), NaN));
      let warning = "";
      if (geometryMode) {
        if (geometryModel === null || geometryDesign !== design) {
          geometryDesign = design;
          geometryModel = math.buildModel(design, { mode: "geometry" });
        }
        model = geometryModel;
        modelKey = "";
      } else if (periods.length && periods.every(n => Number.isInteger(n) && n >= 1 && n <= 64)) {
        const key = periods.join(",");
        if (!model || model.mode !== "ideal" || modelKey !== key) model = math.buildModel(design, { mode: "ideal", periods });
        modelKey = key;
      } else {
        model = null;
        modelKey = "";
        warning = followsBoard ? "当前 PCB 无可用的接收环。请检查设计参数或选择自定义极对数。" : "每组极对数请输入 1–64 内的整数。";
      }
      const available = Boolean(model?.periods.length);
      if (!available) pause();
      playButton.disabled = field("step").disabled = !available;
      field("hardware-note").hidden = model?.periods.length !== 2;
      const geometryWarning = available && geometryMode ? "幅值为相对量。实际电压、层间距和气隙影响需用样板或电磁场模型验证。" : "";
      if (!available && geometryMode) warning = "请先生成并通过检查的定子与靶板，再查看几何估算。";
      setText(field("model-warning"), warning || geometryWarning);
      tuning = readTuning();
      dataset = dataForChart();
      wave.invalidate();
      detail.invalidate();
      renderRows();
      updateLegends();
      renderSample();
    }

    function queueRebuild(delay = 65) {
      clearTimeout(rebuildTimer);
      rebuildTimer = window.setTimeout(rebuild, delay);
    }

    function setAngle(value, { emit = false, overlay = false, keepSliderEnd = false } = {}) {
      if (!Number.isFinite(value)) return;
      angle = keepSliderEnd && value === 360 ? 360 : wrapped(value);
      angleInput.value = String(angle);
      if (document.activeElement !== numericAngle || !emit || overlay) numericAngle.value = String(Number(angle.toFixed(2)));
      renderSample();
      if (overlay) callbacks?.setOverlay?.();
      if (emit) callbacks?.setAngle?.(angle);
    }

    function pause() {
      playing = false;
      lastTime = 0;
      cancelAnimationFrame(frame);
      playButton.setAttribute("aria-pressed", "false");
      playButton.textContent = "播放";
    }

    function animate(now) {
      if (!playing) return;
      if (!lastTime) lastTime = now;
      const elapsed = now - lastTime;
      if (elapsed >= 30) {
        const rpm = readNumber(rpmInput, 6);
        setAngle(angle + Number(direction.value) * 6 * rpm * Math.min(elapsed, 100) / 1000, { emit: true });
        lastTime = now;
      }
      frame = requestAnimationFrame(animate);
    }

    playButton.addEventListener("click", () => {
      if (playing) { pause(); return; }
      callbacks?.setOverlay?.();
      playing = true;
      playButton.setAttribute("aria-pressed", "true");
      playButton.textContent = "暂停";
      frame = requestAnimationFrame(animate);
    });
    field("step").addEventListener("click", () => {
      pause();
      setAngle(angle + Number(direction.value), { emit: true, overlay: true });
    });
    field("reset").addEventListener("click", () => {
      pause();
      setAngle(0, { emit: true, overlay: true });
    });
    angleInput.addEventListener("input", () => {
      pause();
      setAngle(angleInput.valueAsNumber, { emit: true, overlay: true, keepSliderEnd: true });
    });
    numericAngle.addEventListener("input", () => {
      pause();
      const proposed = numericAngle.valueAsNumber;
      if (proposed >= 0 && proposed <= 360) {
        setAngle(proposed, { emit: true, keepSliderEnd: true });
        callbacks?.setOverlay?.();
      }
    });
    numericAngle.addEventListener("blur", () => { numericAngle.value = String(Number(angle.toFixed(2))); });
    field("wave").addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      const proposed = wave.scrubAngle(event.clientX);
      if (proposed === null) return;
      pause();
      setAngle(proposed, { emit: true, overlay: true, keepSliderEnd: true });
    });
    mode.addEventListener("change", () => {
      layout.value = mode.value === "geometry" ? "board" : idealLayout;
      rebuild();
    });
    layout.addEventListener("change", () => {
      idealLayout = layout.value;
      rebuild();
    });
    [field("poles-inner"), field("poles-outer"), ...tuningControls].forEach(control => control.addEventListener("input", () => queueRebuild()));
    for (const [id, type] of [["xy", "xy"], ["error-plot", "error"]]) {
      field(id).addEventListener("click", () => {
        detailType = type;
        field("xy").setAttribute("aria-pressed", String(type === "xy"));
        field("error-plot").setAttribute("aria-pressed", String(type === "error"));
        setText(field("detail-title"), type === "xy" ? "XY 轨迹" : "机械角误差");
        detail.invalidate();
        updateLegends();
        renderSample();
      });
    }
    if (window.ResizeObserver) new ResizeObserver(renderSample).observe(field("wave"));
    else window.addEventListener("resize", renderSample);
    rebuild();

    return {
      setModel(next) {
        if (design === next) return;
        design = next;
        if (mode.value === "geometry" || layout.value === "board") queueRebuild();
      },
      setAngle(next) {
        pause();
        setAngle(next, { keepSliderEnd: true });
      }
    };
  };
}());
