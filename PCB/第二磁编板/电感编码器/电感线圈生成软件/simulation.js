(function (root) {
  "use strict";

  const DEG = Math.PI / 180;
  const MAX_PERIODS = 64;
  const FIT_EPS = 1e-7;
  const MIN_RADIUS = 1e-8;

  function wrap(value, span = 360) {
    const reduced = value % span;
    if (reduced === 0) return 0;
    const positive = reduced < 0 ? reduced + span : reduced;
    return positive === span ? 0 : positive;
  }

  function signedAngleDeg(angle) {
    return wrap(angle + 180) - 180;
  }

  function periodCount(value) {
    return Number.isInteger(value) && value >= 1 && value <= MAX_PERIODS;
  }

  function gcd(a, b) {
    while (b) [a, b] = [b, a % b];
    return a;
  }

  function decode(channels) {
    const supported = Array.isArray(channels) && channels.length >= 1 && channels.length <= 2
      && channels.every(channel => periodCount(channel?.periods));
    const ambiguity = supported ? channels.map(channel => channel.periods).reduce(gcd) : 0;
    const periodDeg = ambiguity ? 360 / ambiguity : null;
    const unavailable = {
      angleDeg: null, angleWithinPeriodDeg: null, ambiguity, periodDeg,
      candidatesDeg: [], residualDeg: null, marginDeg: null, valid: false
    };
    if (!supported || channels.some(({ sin, cos }) => !(Number.isFinite(sin) && Number.isFinite(cos))
      || Math.hypot(sin, cos) <= MIN_RADIUS)) return unavailable;

    // Divide out the shared periodicity, then solve a wrapped least-squares fit
    // in one repeating mechanical sector. The simulated truth is not an input.
    const readings = channels.map(({ periods, sin, cos }) => ({
      coefficient: periods / ambiguity,
      phase: wrap(Math.atan2(sin, cos) / DEG)
    })).sort((a, b) => b.coefficient - a.coefficient);
    const first = readings[0];
    let best = { sectorAngle: first.phase, residualDeg: 0 };
    let alternative = null;
    if (readings.length === 2) {
      const second = readings[1];
      const a = first.coefficient;
      const b = second.coefficient;
      const denominator = a * a + b * b;
      best = null;
      for (let branch = 0; branch < a; branch++) {
        const phaseA = first.phase + branch * 360;
        const nearest = Math.round((b * phaseA / a - second.phase) / 360);
        // a >= b, so a valid solution is at most one wrap away from the
        // branch nearest the first channel's angle.
        for (let shift = nearest - 1; shift <= nearest + 1; shift++) {
          const phaseB = second.phase + shift * 360;
          const theta = (a * phaseA + b * phaseB) / denominator;
          const errorA = a * theta - phaseA;
          const errorB = b * theta - phaseB;
          if (Math.abs(errorA) > 180 + FIT_EPS || Math.abs(errorB) > 180 + FIT_EPS) continue;
          const sectorAngle = wrap(theta);
          const residualDeg = Math.hypot(errorA, errorB) / Math.SQRT2;
          const candidate = { sectorAngle, residualDeg };
          if (!best || residualDeg < best.residualDeg) {
            alternative = best;
            best = candidate;
          } else if (!alternative || residualDeg < alternative.residualDeg) {
            alternative = candidate;
          }
        }
      }
    }

    if (!best) return unavailable;
    const marginDeg = alternative ? Math.max(0, alternative.residualDeg - best.residualDeg) : null;
    if (marginDeg !== null && marginDeg <= FIT_EPS) {
      return { ...unavailable, residualDeg: best.residualDeg, marginDeg };
    }
    const angleWithinPeriodDeg = best.sectorAngle / ambiguity;
    const candidatesDeg = Array.from({ length: ambiguity }, (_, index) => angleWithinPeriodDeg + index * periodDeg);
    return {
      angleDeg: ambiguity === 1 ? angleWithinPeriodDeg : null,
      angleWithinPeriodDeg, ambiguity, periodDeg, candidatesDeg,
      residualDeg: best.residualDeg, marginDeg, valid: true
    };
  }

  function rotorSlices(rotor, sampleCount) {
    // Match the assembled preview: looking from the stator reverses the
    // top copper side of the rotor, while positive rotation is CCW.
    const reflect = rotor.regions[0]?.layer === 0 ? -1 : 1;
    const polygons = rotor.regions.map(region => region.points.map(([x, y]) => [x, y * reflect]));
    return Array.from({ length: sampleCount }, (_, column) => {
      const angle = column * 2 * Math.PI / sampleCount;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      const occupied = [];
      for (const polygon of polygons) {
        const hits = [];
        let previous = polygon.at(-1);
        let previousSide = dx * previous[1] - dy * previous[0];
        for (const point of polygon) {
          const side = dx * point[1] - dy * point[0];
          if ((previousSide > 0) !== (side > 0)) {
            const fraction = previousSide / (previousSide - side);
            const x = previous[0] + fraction * (point[0] - previous[0]);
            const y = previous[1] + fraction * (point[1] - previous[1]);
            hits.push(dx * x + dy * y);
          }
          previous = point;
          previousSide = side;
        }
        hits.sort((a, b) => a - b);
        for (let index = 0; index + 1 < hits.length; index += 2) {
          if (hits[index + 1] <= 0) continue;
          occupied.push([Math.max(0, hits[index]) ** 2, hits[index + 1] ** 2]);
        }
      }
      occupied.sort((a, b) => a[0] - b[0]);
      const intervals = [];
      for (const [low, high] of occupied) {
        const last = intervals.at(-1);
        if (last && low <= last[1]) last[1] = Math.max(high, last[1]);
        else intervals.push([low, high]);
      }
      return intervals.flat();
    });
  }

  function rxKernel(ring, channel, cfg, sampleCount) {
    const phase = channel === "cos" ? 0 : Math.PI / 2;
    const seam = ring[channel]?.seamAngle;
    // These halves follow the clear gaps used to start/end the two RX paths.
    const slitHalf = ring.routing === "matched"
      ? ring[channel].seamWidthDeg * DEG / 2
      : ring.routing === "balanced"
        ? (cfg.viaDiameter + cfg.spacing + 0.20) / ring.minR
        : (cfg.padDiameter + cfg.viaDiameter + 2 * cfg.spacing + 0.42) / (2 * ring.minR);
    return Array.from({ length: sampleCount }, (_, column) => {
      const angleDeg = column * 360 / sampleCount;
      const offset = ring.amplitude * Math.cos(angleDeg * DEG * ring.periods - phase);
      const masked = Number.isFinite(seam) && Math.abs(signedAngleDeg(angleDeg - seam)) * DEG <= slitHalf;
      const width = Math.abs(offset);
      const low = (ring.radius - width) ** 2;
      const high = (ring.radius + width) ** 2;
      // Radial integration uses r² differences in both numerator and reference,
      // so the factor (angular step)/2 cancels.
      return { low, high, weight: masked ? 0 : Math.sign(offset), area: high - low };
    });
  }

  function convolve(kernel, slices, reference) {
    const count = kernel.length;
    return Float64Array.from({ length: count }, (_, rotation) => {
      let covered = 0;
      let index = (count - rotation) % count;
      for (let column = 0; column < count; column++) {
        const { low, high, weight } = kernel[column];
        const occupied = slices[index];
        if (weight) {
          for (let i = 0; i < occupied.length; i += 2) {
            const overlap = Math.min(high, occupied[i + 1]) - Math.max(low, occupied[i]);
            if (overlap > 0) covered += weight * overlap;
          }
        }
        index++;
        if (index === count) index = 0;
      }
      return covered / reference;
    });
  }

  function geometryTables(design, rings) {
    const sampleCount = Math.max(...rings.map(ring => ring.periods)) > 8 ? 2048 : 1024;
    const slices = rotorSlices(design.rotor, sampleCount);
    return rings.map(ring => {
      const cosKernel = rxKernel(ring, "cos", design.config, sampleCount);
      const sinKernel = rxKernel(ring, "sin", design.config, sampleCount);
      // Full lobe area before seam cuts. Both channels share this scale so
      // normalization retains differences in offsets and in amplitude.
      const reference = cosKernel.reduce((sum, term) => sum + term.area, 0) / 2;
      return { cos: convolve(cosKernel, slices, reference), sin: convolve(sinKernel, slices, reference) };
    });
  }

  function buildModel(design, { mode = "ideal", periods } = {}) {
    const warnings = [];
    const rings = design?.metrics?.rx || [];
    if (mode === "geometry") {
      warnings.push("几何耦合估算以带符号的 RX 感应面积为基础，幅值为相对量。实际气隙、叠层、高频场和电压需另行评估。");
      if (design?.errors?.length || !design?.rotor?.regions?.length || !rings.length
        || rings.length > 2 || rings.some(ring => !(ring.cos && ring.sin))) {
        warnings.push("请先生成可用的线圈和靶铜，再进行几何估算。");
        return { mode, periods: [], warnings, valid: false };
      }
      periods = rings.map(ring => ring.periods);
    } else if (mode === "ideal") {
      periods ??= rings.length ? rings.map(ring => ring.periods) : [1];
    } else {
      throw new RangeError("未知的仿真模式。");
    }
    if (!Array.isArray(periods) || !periods.length || periods.length > 2 || !periods.every(periodCount)) {
      throw new RangeError(`请选择一组或两组 1–${MAX_PERIODS} 的整数极对数。`);
    }

    const ambiguity = periods.reduce(gcd);
    if (ambiguity > 1) warnings.push(`每圈有 ${ambiguity} 个等价位置，真实信号只能确定其中一个重复区间内的角度。`);
    if (periods.length === 2) warnings.push("每个环各需一对 SIN/COS。单颗 LDC5071 可读取其中一对，双环需另外配置第二对的采集。");
    return {
      mode, periods: [...periods], warnings, valid: true,
      tables: mode === "geometry" ? geometryTables(design, rings) : null
    };
  }

  function interpolate(table, angleDeg) {
    const fractional = wrap(angleDeg) * table.length / 360;
    const index = Math.floor(fractional);
    const fraction = fractional - index;
    const previous = table[index];
    return previous + (table[(index + 1) % table.length] - previous) * fraction;
  }

  function normalizedNoise(angleDeg, seed, channel) {
    let hash = (Math.floor(angleDeg * 1e6) ^ Math.trunc(seed) ^ Math.imul(channel + 1, 0x9e3779b9)) >>> 0;
    hash = Math.imul(hash ^ (hash >>> 16), 0x21f0aaad);
    hash = Math.imul(hash ^ (hash >>> 15), 0x735a2d97);
    return ((hash ^ (hash >>> 15)) >>> 0) / 0xffffffff * 2 - 1;
  }

  function sample(model, mechanicalDeg, {
    gainMismatch = 0, cosOffset = 0, sinOffset = 0, phaseErrorDeg = 0, harmonic = 0, noise = 0, seed = 0
  } = {}) {
    const angle = wrap(mechanicalDeg);
    const channels = !model.valid || !Number.isFinite(angle) ? [] : model.periods.map((periods, index) => {
      const phase = angle * periods * DEG;
      const offsetPhase = phase + phaseErrorDeg * DEG;
      const table = model.tables?.[index];
      const cosRaw = table ? interpolate(table.cos, angle) : Math.cos(phase);
      const sinRaw = table ? interpolate(table.sin, angle + phaseErrorDeg / periods) : Math.sin(offsetPhase);
      const sin = sinRaw * (1 + gainMismatch) + sinOffset + harmonic * Math.sin(3 * offsetPhase)
        + (noise ? noise * normalizedNoise(angle, seed, index * 2) : 0);
      const cos = cosRaw + cosOffset + harmonic * Math.cos(3 * phase)
        + (noise ? noise * normalizedNoise(angle, seed, index * 2 + 1) : 0);
      const radius = Math.hypot(sin, cos);
      const electricalDeg = radius > MIN_RADIUS ? wrap(Math.atan2(sin, cos) / DEG) : null;
      return { periods, sin, cos, electricalDeg, radius };
    });
    return { mechanicalDeg: angle, channels, decoded: decode(channels) };
  }

  const api = { buildModel, sample, decode, signedAngleDeg, MAX_PERIODS };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CoilSimulation = api;
})(typeof globalThis === "object" ? globalThis : this);
