(function (root) {
  "use strict";

  function boardDiameter(config, errors) {
    if (config.statorOutline === "ears") return config.od;
    if (config.statorBoardOD < config.od) {
      errors.push("定子板框外径不能小于线圈区外径。请增大板框外径或缩小线圈区。");
      return config.od;
    }
    return config.statorBoardOD;
  }

  function bandMetrics(stator, config) {
    if (config.statorOutline !== "ring" || stator.od <= config.od) return null;
    const innerRadius = config.od / 2;
    const outerRadius = stator.od / 2;
    const radialWidth = outerRadius - innerRadius;
    let firstHoleEdge = outerRadius;
    for (const hole of stator.holes) {
      const radius = Math.hypot(hole.x, hole.y);
      const holeRadius = hole.diameter / 2;
      if (radius + holeRadius > innerRadius) {
        firstHoleEdge = Math.min(firstHoleEdge, radius - holeRadius);
      }
    }
    return {
      innerRadius,
      outerRadius,
      radialWidth,
      grossArea: Math.PI * (outerRadius ** 2 - innerRadius ** 2),
      continuousWidth: Math.max(0, firstHoleEdge - innerRadius)
    };
  }

  const api = { boardDiameter, bandMetrics };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CoilOutline = api;
})(typeof globalThis === "object" ? globalThis : this);
