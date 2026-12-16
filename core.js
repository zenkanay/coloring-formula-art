/**
 * Core math, parsing, curve splitting, Gaussian RBF fitting, and formula formatting.
 */

function validatePointsArray(points) {
  if (!Array.isArray(points) || points.length === 0) {
    throw new Error("点データの形式が正しくありません（座標が1点以上必要です）。");
  }
  const validated = [];
  for (const pt of points) {
    if (!Array.isArray(pt) || pt.length < 2) {
      throw new Error("点データの各要素は [x, y] の形式である必要があります。");
    }
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error("座標に NaN または無限大が含まれています。");
    }
    validated.push([x, y]);
  }
  return validated;
}

function extractXYFromMapping(obj) {
  const lowerMap = new Map();
  for (const [key, value] of Object.entries(obj)) {
    lowerMap.set(String(key).toLowerCase(), value);
  }
  if (lowerMap.has("x") && lowerMap.has("y")) {
    const xs = lowerMap.get("x");
    const ys = lowerMap.get("y");
    if (Array.isArray(xs) && Array.isArray(ys) && xs.length === ys.length) {
      const pairs = xs.map((x, idx) => [x, ys[idx]]);
      return validatePointsArray(pairs);
    }
  }
  return null;
}

function tryParseJson(text) {
  const stripped = text.trim();
  if (!stripped || (stripped[0] !== "[" && stripped[0] !== "{")) {
    return null;
  }
  let data;
  try {
    data = JSON.parse(stripped);
  } catch {
    return null;
  }

  if (data && !Array.isArray(data) && typeof data === "object") {
    const res = extractXYFromMapping(data);
    if (res) {
      return res;
    }
    throw new Error("JSONオブジェクトには同じ長さの 'x' と 'y' 配列が必要です。");
  }

  if (Array.isArray(data)) {
    if (data.length === 0) {
      throw new Error("JSON配列が空です。");
    }
    if (data.every((item) => item && !Array.isArray(item) && typeof item === "object")) {
      const rows = data.map((item) => {
        const lowerMap = new Map();
        for (const [k, v] of Object.entries(item)) {
          lowerMap.set(String(k).toLowerCase(), v);
        }
        if (!lowerMap.has("x") || !lowerMap.has("y")) {
          throw new Error("JSONの各要素に 'x' と 'y' が必要です。");
        }
        return [lowerMap.get("x"), lowerMap.get("y")];
      });
      return validatePointsArray(rows);
    }
    if (data.every((item) => Array.isArray(item) && item.length >= 2)) {
      return validatePointsArray(data.map((item) => [item[0], item[1]]));
    }
  }
  return null;
}

function stripPythonComments(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, ""))
    .join("\n");
}

function parsePythonArrayExpr(exprText) {
  let cleaned = exprText.trim().replace(/;+\s*$/, "").trim();
  // Unwrap np.array(...) or numpy.array(...)
  const npMatch = cleaned.match(/^(?:np|numpy)\.array\s*\(([\s\S]*)\)$/);
  if (npMatch) {
    cleaned = npMatch[1].trim();
  }
  // Convert Python tuples (...) to JSON arrays [...]
  cleaned = cleaned.replace(/\(/g, "[").replace(/\)/g, "]");
  // Remove trailing commas before closing brackets
  cleaned = cleaned.replace(/,\s*\]/g, "]");
  if (!cleaned.startsWith("[")) {
    return null;
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

function tryParsePython(text) {
  const noComments = stripPythonComments(text).trim();
  if (!noComments) {
    return null;
  }

  // Pattern 1: single expression [(x, y), ...] or np.array([[x, y], ...])
  if (!noComments.includes("=")) {
    const parsed = parsePythonArrayExpr(noComments);
    if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((p) => Array.isArray(p) && p.length >= 2)) {
      return validatePointsArray(parsed.map((p) => [p[0], p[1]]));
    }
    return null;
  }

  // Pattern 2: variable assignments X = [...], Y = [...], points = [...]
  const assignRegex = /(?:^|\n)\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*/g;
  const matches = [...noComments.matchAll(assignRegex)];
  if (matches.length === 0) {
    return null;
  }

  const vars = new Map();
  for (let i = 0; i < matches.length; i++) {
    const varName = matches[i][1].toLowerCase();
    const startIdx = matches[i].index + matches[i][0].length;
    const endIdx = i + 1 < matches.length ? matches[i + 1].index : noComments.length;
    const expr = noComments.slice(startIdx, endIdx).trim();
    const val = parsePythonArrayExpr(expr);
    if (val !== null) {
      vars.set(varName, val);
    }
  }

  const xVals = vars.has("x") ? vars.get("x") : vars.get("xs");
  const yVals = vars.has("y") ? vars.get("y") : vars.get("ys");
  if (Array.isArray(xVals) && Array.isArray(yVals)) {
    if (xVals.length !== yVals.length) {
      throw new Error("X と Y の配列長が一致していません。");
    }
    return validatePointsArray(xVals.map((x, idx) => [x, yVals[idx]]));
  }

  const ptsVal = vars.has("points") ? vars.get("points") : vars.get("pts");
  if (Array.isArray(ptsVal) && ptsVal.length > 0 && ptsVal.every((p) => Array.isArray(p) && p.length >= 2)) {
    return validatePointsArray(ptsVal.map((p) => [p[0], p[1]]));
  }
  return null;
}

function parseLineNumbers(line) {
  const cleaned = line.replace(/[()[\],;\t]+/g, " ").trim();
  if (!cleaned) {
    return null;
  }
  const parts = cleaned.split(/\s+/);
  const nums = [];
  for (const part of parts) {
    const val = Number(part);
    if (!Number.isFinite(val)) {
      return null;
    }
    nums.push(val);
  }
  return nums;
}

export function parsePointsText(text) {
  if (typeof text !== "string" || !text.trim()) {
    throw new Error("入力テキストが空です。");
  }

  const jsonPts = tryParseJson(text);
  if (jsonPts !== null) {
    return jsonPts;
  }

  const pyPts = tryParsePython(text);
  if (pyPts !== null) {
    return pyPts;
  }

  const rows = [];
  let sawNonEmpty = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const noComment = rawLine.split(/#|\/\//)[0].trim();
    if (!noComment) {
      continue;
    }
    const nums = parseLineNumbers(noComment);
    if (nums === null || nums.length < 2) {
      if (!sawNonEmpty) {
        sawNonEmpty = true;
        continue;
      }
      throw new Error(`座標として解釈できない行があります: ${rawLine.trim()}`);
    }
    sawNonEmpty = true;
    rows.push([nums[0], nums[1]]);
  }

  if (rows.length === 0) {
    throw new Error("有効な座標点が見つかりませんでした。");
  }
  return validatePointsArray(rows);
}

export function findExtremeIndices(points) {
  const pts = validatePointsArray(points);
  if (pts.length < 2) {
    throw new Error("左端と右端を決めるには少なくとも2点必要です。");
  }

  let leftIdx = 0;
  let rightIdx = 0;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i][0] < pts[leftIdx][0]) {
      leftIdx = i;
    }
    if (pts[i][0] > pts[rightIdx][0]) {
      rightIdx = i;
    }
  }

  if (pts[rightIdx][0] - pts[leftIdx][0] <= 1e-12 || leftIdx === rightIdx) {
    throw new Error("すべての点の x 座標がほぼ同じため、左右端を決められません。");
  }
  return { leftIdx, rightIdx };
}

function prepareRawCurve(rawCurve, xLeft, xRight) {
  const xSpan = xRight - xLeft;
  if (xSpan <= 1e-12) {
    throw new Error("左右端点の x 座標の間隔が狭すぎます。");
  }

  let curve = [];
  if (Array.isArray(rawCurve)) {
    curve = rawCurve
      .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
      .map((p) => [Number(p[0]), Number(p[1])]);
  }

  if (curve.length >= 2 && curve[0][0] > curve[curve.length - 1][0]) {
    curve.reverse();
  }
  return { curve, tol: xSpan * 1e-4 };
}

function mergeSortedCurvePoints(sortedPts, tol) {
  if (sortedPts.length === 0) {
    return { xs: [], ys: [] };
  }
  const mergedX = [];
  const mergedY = [];
  let sumX = sortedPts[0][0];
  let sumY = sortedPts[0][1];
  let count = 1;
  let anchorX = sortedPts[0][0];

  for (let i = 1; i < sortedPts.length; i++) {
    const [px, py] = sortedPts[i];
    if (px - anchorX < tol) {
      sumX += px;
      sumY += py;
      count += 1;
      anchorX = px;
    } else {
      mergedX.push(sumX / count);
      mergedY.push(sumY / count);
      sumX = px;
      sumY = py;
      count = 1;
      anchorX = px;
    }
  }
  mergedX.push(sumX / count);
  mergedY.push(sumY / count);
  return { xs: mergedX, ys: mergedY };
}

export function normalizeSeparatorCurve(rawCurve, leftPt, rightPt) {
  const xLeft = Number(leftPt[0]);
  const yLeft = Number(leftPt[1]);
  const xRight = Number(rightPt[0]);
  const yRight = Number(rightPt[1]);
  const { curve, tol } = prepareRawCurve(rawCurve, xLeft, xRight);

  const interior = curve
    .filter(([px]) => px > xLeft + tol && px < xRight - tol)
    .sort((a, b) => a[0] - b[0]);

  if (interior.length === 0) {
    return { curveX: [xLeft, xRight], curveY: [yLeft, yRight] };
  }

  const { xs: mergedX, ys: mergedY } = mergeSortedCurvePoints(interior, tol);
  return {
    curveX: [xLeft, ...mergedX, xRight],
    curveY: [yLeft, ...mergedY, yRight],
  };
}

export function normalizeFreeSeparatorCurve(rawCurve, xMin, xMax) {
  const xLeft = Number(xMin);
  const xRight = Number(xMax);
  const { curve, tol } = prepareRawCurve(rawCurve, xLeft, xRight);
  if (curve.length === 0) {
    throw new Error("仕切り曲線を描いてください。");
  }

  const sortedAll = [...curve].sort((a, b) => a[0] - b[0]);
  const { xs: allX, ys: allY } = mergeSortedCurvePoints(sortedAll, tol);
  const yAtLeft = interp1D(xLeft, allX, allY);
  const yAtRight = interp1D(xRight, allX, allY);

  const interiorX = [];
  const interiorY = [];
  for (let i = 0; i < allX.length; i++) {
    if (allX[i] > xLeft + tol && allX[i] < xRight - tol) {
      interiorX.push(allX[i]);
      interiorY.push(allY[i]);
    }
  }

  return {
    curveX: [xLeft, ...interiorX, xRight],
    curveY: [yAtLeft, ...interiorY, yAtRight],
  };
}

export function interp1D(x, xs, ys) {
  if (xs.length === 0) {
    return 0;
  }
  if (x <= xs[0]) {
    return ys[0];
  }
  const last = xs.length - 1;
  if (x >= xs[last]) {
    return ys[last];
  }
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const dx = xs[hi] - xs[lo];
  if (dx <= 0) {
    return ys[lo];
  }
  const t = (x - xs[lo]) / dx;
  return ys[lo] + t * (ys[hi] - ys[lo]);
}

export function splitPointsByCurve(points, rawCurve, options = {}) {
  const { endpointMode = "both" } = options;
  if (endpointMode !== "both" && endpointMode !== "split") {
    throw new Error(`未対応の端点モードです: ${endpointMode}`);
  }

  const pts = validatePointsArray(points);
  if (pts.length < 3) {
    throw new Error("上側と下側に分けるには少なくとも3点必要です。");
  }

  const { leftIdx, rightIdx } = findExtremeIndices(pts);
  const leftPt = pts[leftIdx];
  const rightPt = pts[rightIdx];

  const { curveX, curveY } =
    endpointMode === "both"
      ? normalizeSeparatorCurve(rawCurve, leftPt, rightPt)
      : normalizeFreeSeparatorCurve(rawCurve, leftPt[0], rightPt[0]);

  const upperIndices = [];
  const lowerIndices = [];
  for (let i = 0; i < pts.length; i++) {
    if (endpointMode === "both" && (i === leftIdx || i === rightIdx)) {
      continue;
    }
    const [px, py] = pts[i];
    const sepY = interp1D(px, curveX, curveY);
    if (py >= sepY) {
      upperIndices.push(i);
    } else {
      lowerIndices.push(i);
    }
  }

  if (endpointMode === "split" && (upperIndices.length === 0 || lowerIndices.length === 0)) {
    throw new Error("上側と下側の両方に少なくとも1点ずつ含まれるように仕切り線を引いてください。");
  }

  const upperPoints =
    endpointMode === "both"
      ? [leftPt, ...upperIndices.map((i) => pts[i]), rightPt]
      : upperIndices.map((i) => pts[i]);
  const lowerPoints =
    endpointMode === "both"
      ? [leftPt, ...lowerIndices.map((i) => pts[i]), rightPt]
      : lowerIndices.map((i) => pts[i]);

  return {
    endpointMode,
    leftIdx,
    rightIdx,
    curveX,
    curveY,
    upperPoints,
    lowerPoints,
    upperIndices,
    lowerIndices,
  };
}

export function cleanXPoints(pts, mode, xSpan) {
  if (mode !== "upper" && mode !== "lower") {
    throw new Error("mode は 'upper' または 'lower' を指定してください。");
  }
  const arr = validatePointsArray(pts);
  const sorted = [...arr].sort((a, b) => a[0] - b[0]);
  if (sorted.length <= 2) {
    return {
      xs: sorted.map((p) => p[0]),
      ys: sorted.map((p) => p[1]),
    };
  }

  const leftPt = sorted[0];
  const rightPt = sorted[sorted.length - 1];
  const tol = Math.max(Number(xSpan) * 1e-4, 1e-9);
  const interior = sorted.slice(1, -1).filter(([px]) => px > leftPt[0] + tol && px < rightPt[0] - tol);

  const xsOut = [leftPt[0]];
  const ysOut = [leftPt[1]];

  if (interior.length > 0) {
    let cxSum = interior[0][0];
    let cCount = 1;
    let cAnchor = interior[0][0];
    let cyBest = interior[0][1];

    for (let i = 1; i < interior.length; i++) {
      const [px, py] = interior[i];
      if (px - cAnchor < tol) {
        cxSum += px;
        cCount += 1;
        cAnchor = px;
        cyBest = mode === "upper" ? Math.max(cyBest, py) : Math.min(cyBest, py);
      } else {
        xsOut.push(cxSum / cCount);
        ysOut.push(cyBest);
        cxSum = px;
        cCount = 1;
        cAnchor = px;
        cyBest = py;
      }
    }
    xsOut.push(cxSum / cCount);
    ysOut.push(cyBest);
  }

  xsOut.push(rightPt[0]);
  ysOut.push(rightPt[1]);
  return { xs: xsOut, ys: ysOut };
}

export function estimateSigma(split) {
  const xMin = split.curveX[0];
  const xMax = split.curveX[split.curveX.length - 1];
  const xSpan = xMax - xMin;
  const { xs: ux } = cleanXPoints(split.upperPoints, "upper", xSpan);
  const { xs: lx } = cleanXPoints(split.lowerPoints, "lower", xSpan);

  const diffs = [];
  for (const xs of [ux, lx]) {
    for (let i = 1; i < xs.length; i++) {
      const d = xs[i] - xs[i - 1];
      if (d > 1e-9) {
        diffs.push(d);
      }
    }
  }

  if (diffs.length > 0) {
    diffs.sort((a, b) => a - b);
    const mid = diffs.length >> 1;
    const medDx = diffs.length % 2 === 1 ? diffs[mid] : 0.5 * (diffs[mid - 1] + diffs[mid]);
    return Math.max(Number((1.5 * medDx).toFixed(4)), 1e-3);
  }
  return Math.max(Number((xSpan / 6.0).toFixed(4)), 1e-3);
}

export function estimateK(xMin, xMax, cycles = 45.0) {
  const xSpan = Number(xMax) - Number(xMin);
  if (xSpan <= 1e-12) {
    return 10.0;
  }
  const kVal = (2.0 * Math.PI * cycles) / xSpan;
  return Math.max(Number(kVal.toFixed(2)), 1.0);
}

export function solveLinearSystem(A, b) {
  const n = b.length;
  if (n === 0) {
    return [];
  }
  const M = A.map((row, idx) => [...row, b[idx]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }

    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    if (Math.abs(M[col][col]) < 1e-12) {
      M[col][col] = M[col][col] >= 0 ? 1e-12 : -1e-12;
    }

    const pivot = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / pivot;
      if (factor === 0) {
        continue;
      }
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r][n];
    for (let c = r + 1; c < n; c++) {
      sum -= M[r][c] * x[c];
    }
    x[r] = sum / M[r][r];
  }
  return x;
}

function stableSigmoid(z) {
  if (z >= 0) {
    return 1.0 / (1.0 + Math.exp(-z));
  }
  const ez = Math.exp(z);
  return ez / (1.0 + ez);
}

export function computeAdaptiveSigmas(xs, xSpan, mult = 0.95) {
  if (xs.length <= 1) {
    return [Math.max(xSpan / 6.0, 1e-3)];
  }
  const minSigma = Math.max(xSpan * 1e-4, 1e-4);
  return xs.map((x, j) => {
    const dl = j > 0 ? x - xs[j - 1] : xs[1] - xs[0];
    const dr = j < xs.length - 1 ? xs[j + 1] - x : xs[xs.length - 1] - xs[xs.length - 2];
    return Math.max(mult * 0.5 * (dl + dr), minSigma);
  });
}

export function fitGaussianRBF(xs, ys, y0, sigmas, ridge = 1e-9, windowFn = null) {
  const n = xs.length;
  if (n === 0) {
    return [];
  }
  const sigmaArr = Array.isArray(sigmas) ? sigmas.map(Number) : xs.map(() => Number(sigmas));
  if (sigmaArr.length !== n || sigmaArr.some((s) => !Number.isFinite(s) || s <= 0)) {
    throw new Error("σ (sigma) は 0 より大きい値にしてください。");
  }
  const kernel = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (__, j) => {
      const dx = xs[i] - xs[j];
      const sj = sigmaArr[j];
      const base = Math.exp(-(dx * dx) / (2.0 * sj * sj));
      return i === j ? base + ridge : base;
    }),
  );
  const rhs = xs.map((x, i) => {
    const diff = ys[i] - y0;
    if (!windowFn) {
      return diff;
    }
    const w = Math.max(windowFn(x), 1e-4);
    return diff / w;
  });
  return solveLinearSystem(kernel, rhs);
}

export function buildColoringModel(split, options = {}) {
  const { sigma = null, k = null, y0 = 0, useWindow = true, ridge = undefined } = options;
  const xMin = split.curveX[0];
  const xMax = split.curveX[split.curveX.length - 1];
  const xSpan = xMax - xMin;

  const { xs: upperX, ys: upperY } = cleanXPoints(split.upperPoints, "upper", xSpan);
  const { xs: lowerX, ys: lowerY } = cleanXPoints(split.lowerPoints, "lower", xSpan);

  const y0Val = Number(y0);
  if (!Number.isFinite(y0Val)) {
    throw new Error("収束値 y₀ には数値を入力してください。");
  }
  const isAutoSigma = sigma === null || sigma === undefined;

  let adaptiveSigma;
  let upperSigmas;
  let lowerSigmas;
  let sigmaVal;
  let ridgeVal;

  if (isAutoSigma) {
    adaptiveSigma = true;
    upperSigmas = computeAdaptiveSigmas(upperX, xSpan);
    lowerSigmas = computeAdaptiveSigmas(lowerX, xSpan);
    const allSigmas = [...upperSigmas, ...lowerSigmas].sort((a, b) => a - b);
    const mid = allSigmas.length >> 1;
    const medSigma =
      allSigmas.length % 2 === 1 ? allSigmas[mid] : 0.5 * (allSigmas[mid - 1] + allSigmas[mid]);
    sigmaVal = Math.max(Number(medSigma.toFixed(4)), 1e-4);
    ridgeVal = ridge !== undefined ? Number(ridge) : 1e-9;
  } else {
    adaptiveSigma = false;
    sigmaVal = Number(sigma);
    if (!Number.isFinite(sigmaVal) || sigmaVal <= 0) {
      throw new Error("σ (sigma) は正の数値である必要があります。");
    }
    upperSigmas = upperX.map(() => sigmaVal);
    lowerSigmas = lowerX.map(() => sigmaVal);
    ridgeVal = ridge !== undefined ? Number(ridge) : 1e-7;
  }

  const kVal = k === null ? estimateK(xMin, xMax) : Number(k);
  if (!Number.isFinite(kVal) || kVal <= 0) {
    throw new Error("k は正の数値である必要があります。");
  }

  const delta = 0.03 * xSpan;
  const winA = xMin - delta;
  const winB = xMax + delta;
  const winAlpha = 40.0 / xSpan;

  const evalWindow = (x) => {
    if (!useWindow) {
      return 1.0;
    }
    return stableSigmoid(winAlpha * (x - winA)) * stableSigmoid(-winAlpha * (x - winB));
  };

  const upperWeights = fitGaussianRBF(
    upperX,
    upperY,
    y0Val,
    upperSigmas,
    ridgeVal,
    useWindow ? evalWindow : null,
  );
  const lowerWeights = fitGaussianRBF(
    lowerX,
    lowerY,
    y0Val,
    lowerSigmas,
    ridgeVal,
    useWindow ? evalWindow : null,
  );

  const evalSum = (x, centers, weights, sigmas) => {
    let total = 0.0;
    for (let i = 0; i < centers.length; i++) {
      const dx = x - centers[i];
      const si = sigmas[i];
      total += weights[i] * Math.exp(-(dx * dx) / (2.0 * si * si));
    }
    return total;
  };

  return {
    y0: y0Val,
    sigma: sigmaVal,
    adaptiveSigma,
    upperSigmas,
    lowerSigmas,
    k: kVal,
    useWindow: Boolean(useWindow),
    winA,
    winB,
    winAlpha,
    upperX,
    upperWeights,
    lowerX,
    lowerWeights,
    xMin,
    xMax,
    evalWindow,
    evalUpper(x) {
      return y0Val + evalWindow(x) * evalSum(x, upperX, upperWeights, upperSigmas);
    },
    evalLower(x) {
      return y0Val + evalWindow(x) * evalSum(x, lowerX, lowerWeights, lowerSigmas);
    },
    evalColoring(x) {
      const uSum = evalSum(x, upperX, upperWeights, upperSigmas);
      const lSum = evalSum(x, lowerX, lowerWeights, lowerSigmas);
      const osc = 0.5 * (1.0 + Math.sin(kVal * x)) * uSum + 0.5 * (1.0 - Math.sin(kVal * x)) * lSum;
      return y0Val + evalWindow(x) * osc;
    },
  };
}

function fmtNum(val, decimals) {
  const factor = 10 ** decimals;
  const rounded = Math.round(Number(val) * factor) / factor;
  if (Math.abs(rounded) < 0.5 * (10 ** -decimals)) {
    return "0";
  }
  const str = rounded.toFixed(decimals).replace(/\.?0+$/, "");
  return str === "" || str === "-0" ? "0" : str;
}

function formatLinearShift(varName, shiftVal, decimals) {
  const factor = 10 ** decimals;
  const rounded = Math.round(Number(shiftVal) * factor) / factor;
  if (Math.abs(rounded) < 0.5 * (10 ** -decimals)) {
    return varName;
  }
  if (rounded > 0) {
    return `${varName}-${fmtNum(rounded, decimals)}`;
  }
  return `${varName}+${fmtNum(Math.abs(rounded), decimals)}`;
}

function fmtPositiveDenom(val, baseDecimals) {
  const dec = val >= 0.1 ? baseDecimals : val >= 0.001 ? Math.max(baseDecimals, 6) : Math.max(baseDecimals, 8);
  const str = fmtNum(val, dec);
  if (str !== "0") {
    return str;
  }
  return val.toFixed(12).replace(/\.?0+$/, "") || "0.000000000001";
}

function formatGaussianTerms(centers, weights, sigmas, fmt, decimals) {
  const terms = [];
  const factor = 10 ** decimals;
  for (let i = 0; i < centers.length; i++) {
    const wi = Number(weights[i]);
    if (Math.abs(wi) < 1e-7) {
      continue;
    }
    const wRounded = Math.round(wi * factor) / factor;
    if (Math.abs(wRounded) < 0.5 * (10 ** -decimals)) {
      continue;
    }
    const isNeg = wRounded < 0;
    const absWStr = fmtNum(Math.abs(wRounded), decimals);
    const coeffPrefix = absWStr === "1" ? "" : absWStr;

    const si = Number(sigmas[i]);
    const denomStr = fmtPositiveDenom(2.0 * si * si, decimals);

    const xi = Number(centers[i]);
    const xiRounded = Math.round(xi * factor) / factor;
    let sqLatex;
    let sqText;
    let sqPy;
    if (Math.abs(xiRounded) < 0.5 * (10 ** -decimals)) {
      sqLatex = "x^2";
      sqText = "x^2";
      sqPy = "x**2";
    } else if (xiRounded > 0) {
      const xiStr = fmtNum(xiRounded, decimals);
      sqLatex = `(x-${xiStr})^2`;
      sqText = `(x-${xiStr})^2`;
      sqPy = `(x-${xiStr})**2`;
    } else {
      const xiStr = fmtNum(Math.abs(xiRounded), decimals);
      sqLatex = `(x+${xiStr})^2`;
      sqText = `(x+${xiStr})^2`;
      sqPy = `(x+${xiStr})**2`;
    }

    let body;
    if (fmt === "desmos") {
      body = `${coeffPrefix}e^{-\\frac{${sqLatex}}{${denomStr}}}`;
    } else if (fmt === "text") {
      const mul = coeffPrefix ? `${coeffPrefix}*` : "";
      body = `${mul}e^((-${sqText})/${denomStr})`;
    } else if (fmt === "python") {
      const mul = coeffPrefix ? `${coeffPrefix}*` : "";
      body = `${mul}np.exp(-(${sqPy})/${denomStr})`;
    } else {
      throw new Error(`未対応の出力形式です: ${fmt}`);
    }
    terms.push({ isNeg, body });
  }
  return terms;
}

function formatGaussianSum(centers, weights, sigmas, fmt, decimals) {
  const terms = formatGaussianTerms(centers, weights, sigmas, fmt, decimals);
  if (terms.length === 0) {
    return "0";
  }

  return terms
    .map((t, idx) => {
      if (idx === 0) {
        return t.isNeg ? `-${t.body}` : t.body;
      }
      return t.isNeg ? ` - ${t.body}` : ` + ${t.body}`;
    })
    .join("");
}

export function formatFormula(model, fmt = "desmos", decimals = 4, target = "f") {
  if (target !== "f" && target !== "u" && target !== "l") {
    throw new Error(`未対応の対象関数です: ${target}`);
  }
  const upperSigmas = model.upperSigmas || model.upperX.map(() => model.sigma);
  const lowerSigmas = model.lowerSigmas || model.lowerX.map(() => model.sigma);
  const uSum = formatGaussianSum(model.upperX, model.upperWeights, upperSigmas, fmt, decimals);
  const lSum = formatGaussianSum(model.lowerX, model.lowerWeights, lowerSigmas, fmt, decimals);
  const kStr = fmtNum(model.k, decimals);

  const factor = 10 ** decimals;
  const y0Rounded = Math.round(Number(model.y0) * factor) / factor;
  const includeY0 = Math.abs(y0Rounded) >= 10 ** -decimals;
  const y0Str = fmtNum(y0Rounded, decimals);

  let bodyExpr;
  if (target === "u") {
    bodyExpr = uSum;
  } else if (target === "l") {
    bodyExpr = lSum;
  } else if (fmt === "desmos") {
    bodyExpr = `\\frac{1+\\sin(${kStr}x)}{2}\\left(${uSum}\\right) + \\frac{1-\\sin(${kStr}x)}{2}\\left(${lSum}\\right)`;
  } else if (fmt === "text") {
    bodyExpr = `((1+sin(${kStr}*x))/2)*(${uSum}) + ((1-sin(${kStr}*x))/2)*(${lSum})`;
  } else if (fmt === "python") {
    bodyExpr = `((1 + np.sin(${kStr}*x))/2) * (${uSum}) + ((1 - np.sin(${kStr}*x))/2) * (${lSum})`;
  } else {
    throw new Error(`未対応の出力形式です: ${fmt}`);
  }

  if (fmt !== "desmos" && fmt !== "text" && fmt !== "python") {
    throw new Error(`未対応の出力形式です: ${fmt}`);
  }

  if (target !== "f" && bodyExpr === "0") {
    return `y = ${includeY0 ? y0Str : "0"}`;
  }

  if (!model.useWindow) {
    if (!includeY0) {
      return `y = ${bodyExpr}`;
    }
    if (bodyExpr.startsWith("-")) {
      return `y = ${y0Str} - ${bodyExpr.slice(1)}`;
    }
    return `y = ${y0Str} + ${bodyExpr}`;
  }

  const y0Prefix = includeY0 ? `${y0Str} + ` : "";
  const alphaStr = fmtNum(model.winAlpha, decimals);
  const shiftA = formatLinearShift("x", model.winA, decimals);
  const shiftB = formatLinearShift("x", model.winB, decimals);
  const argA = shiftA === "x" ? "x" : `(${shiftA})`;
  const argB = shiftB === "x" ? "x" : `(${shiftB})`;

  if (fmt === "desmos") {
    return `y = ${y0Prefix}\\frac{1}{\\left(1+e^{-${alphaStr}${argA}}\\right)\\left(1+e^{${alphaStr}${argB}}\\right)}\\left(${bodyExpr}\\right)`;
  }
  if (fmt === "text") {
    return `y = ${y0Prefix}(1/((1+e^(-${alphaStr}*${argA}))*(1+e^(${alphaStr}*${argB}))))*(${bodyExpr})`;
  }
  return `y = ${y0Prefix}(1 / ((1 + np.exp(-${alphaStr}*${argA})) * (1 + np.exp(${alphaStr}*${argB})))) * (${bodyExpr})`;
}

export function createHistory(limit = 100) {
  const maxEntries = Math.max(1, Number(limit) || 100);
  const undoStack = [];
  const redoStack = [];

  return {
    push(snapshot) {
      undoStack.push(snapshot);
      if (undoStack.length > maxEntries) {
        undoStack.shift();
      }
      redoStack.length = 0;
    },
    undo(currentSnapshot) {
      if (undoStack.length === 0) {
        return null;
      }
      redoStack.push(currentSnapshot);
      return undoStack.pop();
    },
    redo(currentSnapshot) {
      if (redoStack.length === 0) {
        return null;
      }
      undoStack.push(currentSnapshot);
      return redoStack.pop();
    },
    canUndo() {
      return undoStack.length > 0;
    },
    canRedo() {
      return redoStack.length > 0;
    },
    size() {
      return undoStack.length;
    },
  };
}

export function shiftPoints(points, dx, dy) {
  if (!Array.isArray(points) || points.length === 0) {
    return [];
  }
  const ox = Number(dx) || 0;
  const oy = Number(dy) || 0;
  return points.map(([x, y]) => [Number(x) + ox, Number(y) + oy]);
}

export function alignExtremesToY0(points) {
  if (!Array.isArray(points) || points.length < 2) {
    return {
      points: Array.isArray(points) ? points.map(([x, y]) => [Number(x), Number(y)]) : [],
      shiftY: 0,
    };
  }
  let leftIdx;
  let rightIdx;
  try {
    ({ leftIdx, rightIdx } = findExtremeIndices(points));
  } catch {
    return {
      points: points.map(([x, y]) => [Number(x), Number(y)]),
      shiftY: 0,
    };
  }
  const avgY = 0.5 * (Number(points[leftIdx][1]) + Number(points[rightIdx][1]));
  const shiftY = -avgY;
  return {
    points: shiftPoints(points, 0, shiftY),
    shiftY,
  };
}

export function getPointsCenter(points) {
  if (!Array.isArray(points) || points.length === 0) {
    return null;
  }
  if (points.length === 1) {
    return {
      x: Number(points[0][0]),
      y: Number(points[0][1]),
    };
  }
  try {
    const { leftIdx, rightIdx } = findExtremeIndices(points);
    return {
      x: 0.5 * (Number(points[leftIdx][0]) + Number(points[rightIdx][0])),
      y: 0.5 * (Number(points[leftIdx][1]) + Number(points[rightIdx][1])),
    };
  } catch {
    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const [x, y] of points) {
      const nx = Number(x);
      const ny = Number(y);
      if (nx < xMin) xMin = nx;
      if (nx > xMax) xMax = nx;
      if (ny < yMin) yMin = ny;
      if (ny > yMax) yMax = ny;
    }
    return {
      x: 0.5 * (xMin + xMax),
      y: 0.5 * (yMin + yMax),
    };
  }
}

export function movePointsCenterTo(points, targetX, targetY) {
  const center = getPointsCenter(points);
  if (!center) {
    return { points: [], dx: 0, dy: 0 };
  }
  const tx = Number(targetX);
  const ty = Number(targetY);
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) {
    throw new Error("絵の位置 (x, y) には数値を入力してください。");
  }
  const dx = tx - center.x;
  const dy = ty - center.y;
  return {
    points: shiftPoints(points, dx, dy),
    dx,
    dy,
  };
}

export function getPointsSize(points) {
  if (!Array.isArray(points) || points.length === 0) {
    return null;
  }
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const [x, y] of points) {
    const nx = Number(x);
    const ny = Number(y);
    if (nx < xMin) xMin = nx;
    if (nx > xMax) xMax = nx;
    if (ny < yMin) yMin = ny;
    if (ny > yMax) yMax = ny;
  }
  return {
    width: xMax - xMin,
    height: yMax - yMin,
    xMin,
    xMax,
    yMin,
    yMax,
  };
}

export function scalePoints(points, scaleX, scaleY, originX = 0, originY = 0) {
  if (!Array.isArray(points) || points.length === 0) {
    return [];
  }
  const sx = Number(scaleX);
  const sy = Number(scaleY);
  const ox = Number(originX) || 0;
  const oy = Number(originY) || 0;
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0) {
    throw new Error("拡大率には 0 より大きい数値を入力してください。");
  }
  return points.map(([x, y]) => [ox + (Number(x) - ox) * sx, oy + (Number(y) - oy) * sy]);
}

export function resizePointsTo(points, options = {}) {
  const { width = null, height = null, keepAspect = true } = options;
  const size = getPointsSize(points);
  const center = getPointsCenter(points);
  if (!size || !center || points.length < 2) {
    return {
      points: Array.isArray(points) ? points.map(([x, y]) => [Number(x), Number(y)]) : [],
      scaleX: 1,
      scaleY: 1,
      origin: center,
    };
  }

  const hasW = width !== null && width !== undefined;
  const hasH = height !== null && height !== undefined;
  const targetW = hasW ? Number(width) : null;
  const targetH = hasH ? Number(height) : null;
  if ((hasW && (!Number.isFinite(targetW) || targetW <= 0)) || (hasH && (!Number.isFinite(targetH) || targetH <= 0))) {
    throw new Error("絵のサイズ（幅・高さ）には 0 より大きい数値を入力してください。");
  }

  let scaleX = 1;
  let scaleY = 1;
  if (hasW && hasH) {
    if (size.width <= 1e-12) {
      throw new Error("現在の幅が 0 のため幅を変更できません。");
    }
    if (size.height <= 1e-12) {
      throw new Error("現在の高さが 0 のため高さを変更できません。");
    }
    scaleX = targetW / size.width;
    scaleY = targetH / size.height;
  } else if (hasW) {
    if (size.width <= 1e-12) {
      throw new Error("現在の幅が 0 のため幅を変更できません。");
    }
    scaleX = targetW / size.width;
    scaleY = keepAspect ? scaleX : 1;
  } else if (hasH) {
    if (size.height <= 1e-12) {
      throw new Error("現在の高さが 0 のため高さを変更できません。");
    }
    scaleY = targetH / size.height;
    scaleX = keepAspect ? scaleY : 1;
  }

  return {
    points: scalePoints(points, scaleX, scaleY, center.x, center.y),
    scaleX,
    scaleY,
    origin: center,
  };
}

export const DEFAULT_MESH_BETA = 20;

const HEIGHT_SCAN_POWER = 3;
const HEIGHT_SCAN_PURITY_POWER = 6;
const HEIGHT_SCAN_DELTA = 1e-10;
const HEIGHT_SCAN_DELTA_STR = "0.0000000001";

export function estimateOmega(refSpan, xSpan, targetSlices = 12) {
  const span = Math.max(Number(refSpan) || 0, (Number(xSpan) || 1) * 0.08, 1e-4);
  return Math.max(Number(((Math.PI * targetSlices) / span).toFixed(2)), 0.5);
}

function makeRegionWindow(xMin, xMax, alphaScale = 35.0, minAlpha = 0) {
  const span = Math.max(xMax - xMin, 1e-4);
  const winA = xMin;
  const winB = xMax;
  const winAlpha = Math.max(alphaScale / span, minAlpha);
  return {
    winA,
    winB,
    winAlpha,
    eval(x) {
      return stableSigmoid(winAlpha * (x - winA)) * stableSigmoid(-winAlpha * (x - winB));
    },
  };
}

function evalGaussianSum(x, centers, weights, sigmas) {
  let total = 0.0;
  for (let i = 0; i < centers.length; i++) {
    const dx = x - centers[i];
    const si = sigmas[i];
    total += weights[i] * Math.exp(-(dx * dx) / (2.0 * si * si));
  }
  return total;
}

function medianValue(arr, fallback = 1.0) {
  if (!arr || arr.length === 0) {
    return fallback;
  }
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function holesOverlapInX(holeModels) {
  for (let i = 0; i < holeModels.length; i++) {
    const a1 = holeModels[i].model.xMin;
    const b1 = holeModels[i].model.xMax;
    for (let j = i + 1; j < holeModels.length; j++) {
      const a2 = holeModels[j].model.xMin;
      const b2 = holeModels[j].model.xMax;
      if (Math.max(a1, a2) < Math.min(b1, b2) - 1e-6) {
        return true;
      }
    }
  }
  return false;
}

function estimateStripsVerticalBounds(strips, y0Val) {
  let yBot = Infinity;
  let yTop = -Infinity;
  const nPts = 14;
  for (const s of strips) {
    const span = Math.max(s.b - s.a, 1e-6);
    for (let i = 0; i <= nPts; i++) {
      const x = s.a + (span * i) / nPts;
      const u = y0Val + s.evalUpperRel(x);
      const l = y0Val + s.evalLowerRel(x);
      if (Number.isFinite(u) && u > yTop) yTop = u;
      if (Number.isFinite(l) && l < yBot) yBot = l;
    }
  }
  if (!Number.isFinite(yBot) || !Number.isFinite(yTop) || yTop <= yBot) {
    return { yBot: y0Val - 1, yTop: y0Val + 1 };
  }
  const margin = Math.max((yTop - yBot) * 0.02, 0.05);
  return { yBot: yBot - margin, yTop: yTop + margin };
}

function percentileLower(sortedArr, p) {
  if (!sortedArr || sortedArr.length === 0) {
    return null;
  }
  const idx = Math.max(0, Math.min(sortedArr.length - 1, Math.floor((sortedArr.length - 1) * p)));
  return sortedArr[idx];
}

function analyzeStripGeometry(strips, xMin, xMax, y0Val, sampleSteps = 220) {
  const xSpan = Math.max(xMax - xMin, 1e-6);
  const { yBot, yTop } = estimateStripsVerticalBounds(strips, y0Val);
  const ySpan = Math.max(yTop - yBot, 1e-4);

  if (!strips || strips.length === 0) {
    return {
      xSpan,
      ySpan,
      hasStack: false,
      maxStack: 1,
      effStack: 1,
      narrowWidth: null,
      tightGapFrac: null,
    };
  }

  const stripMeta = strips.map((s) => {
    const w = Math.max(s.b - s.a, 0);
    let hSum = 0;
    const nPts = 5;
    for (let j = 0; j < nPts; j++) {
      const x = nPts === 1 ? s.a : s.a + (w * j) / (nPts - 1);
      hSum += Math.max(s.evalUpperRel(x) - s.evalLowerRel(x), 0);
    }
    return {
      w,
      area: (hSum / nPts) * w,
      stackedCols: 0,
    };
  });

  const dxSample = xSpan / sampleSteps;
  const stackedDepths = [];
  const gapFracs = [];

  for (let i = 0; i <= sampleSteps; i++) {
    const x = xMin + (xSpan * i) / sampleSteps;
    const active = [];
    for (let sIdx = 0; sIdx < strips.length; sIdx++) {
      const s = strips[sIdx];
      if (x >= s.a && x <= s.b) {
        active.push(sIdx);
      }
    }
    if (active.length >= 2) {
      stackedDepths.push(active.length);
      const ycs = [];
      for (const sIdx of active) {
        stripMeta[sIdx].stackedCols += 1;
        const s = strips[sIdx];
        ycs.push(0.5 * (s.evalUpperRel(x) + s.evalLowerRel(x)));
      }
      ycs.sort((a, b) => a - b);
      for (let j = 0; j < ycs.length - 1; j++) {
        const gapFrac = (ycs[j + 1] - ycs[j]) / ySpan;
        if (gapFrac > 1e-5) {
          gapFracs.push(gapFrac);
        }
      }
    }
  }

  const hasStack = stackedDepths.length > 0;
  let maxStack = 1;
  let effStack = 1;
  if (hasStack) {
    stackedDepths.sort((a, b) => a - b);
    maxStack = stackedDepths[stackedDepths.length - 1];
    effStack = percentileLower(stackedDepths, 0.9);
  }

  let narrowWidth = null;
  if (hasStack) {
    const stackedEntries = [];
    let totalStackedArea = 0;
    for (const meta of stripMeta) {
      if (meta.stackedCols > 0) {
        const effW = Math.min(meta.w, Math.max(meta.stackedCols * dxSample, dxSample));
        stackedEntries.push({ area: meta.area, effW });
        totalStackedArea += meta.area;
      }
    }
    if (stackedEntries.length > 0) {
      const filtered = stackedEntries.filter(
        (e) => e.area >= totalStackedArea * 0.002 && e.effW >= xSpan * 0.006,
      );
      const candidates = filtered.length > 0 ? filtered : stackedEntries;
      const widths = candidates.map((e) => e.effW).sort((a, b) => a - b);
      narrowWidth = percentileLower(widths, 0.2);
    }
  }

  let tightGapFrac = null;
  if (gapFracs.length > 0) {
    gapFracs.sort((a, b) => a - b);
    tightGapFrac = percentileLower(gapFracs, 0.15);
  }

  return {
    xSpan,
    ySpan,
    hasStack,
    maxStack,
    effStack,
    narrowWidth,
    tightGapFrac,
  };
}

function computeAutoHeightScanBeta(geom) {
  if (!geom.hasStack) {
    return DEFAULT_MESH_BETA;
  }
  const betaFromGap = geom.tightGapFrac
    ? Math.round(5.0 / Math.max(geom.tightGapFrac, 0.02))
    : DEFAULT_MESH_BETA;
  return Math.min(120, Math.max(DEFAULT_MESH_BETA, Math.round(geom.effStack * 4.5), betaFromGap));
}

function buildHeightScanEngine(strips, config) {
  const {
    y0Val,
    omegaVal,
    betaVal,
    kVal,
    xMin,
    xMax,
    useWindow = true,
    isImageMesh = false,
    fillModels = [],
    holeModels = [],
    sigma = 1.0,
    adaptiveSigma = true,
  } = config;

  const xSpan = Math.max(xMax - xMin, 1e-6);
  const { yBot, yTop } = estimateStripsVerticalBounds(strips, y0Val);
  const yBotRel = yBot - y0Val;
  const yTopRel = yTop - y0Val;
  const ySpan = Math.max(yTop - yBot, 1e-4);
  const scaleCs = betaVal / ySpan;
  const minPad = Math.max(0.35 * (xSpan / 10.0), 1e-3);

  const worstQ = (1.0 + betaVal * betaVal) ** -HEIGHT_SCAN_POWER;
  const targetDelta = Math.min(HEIGHT_SCAN_DELTA, worstQ * 0.01);
  const exp10 = Math.max(-18, Math.min(-10, Math.floor(Math.log10(Math.max(targetDelta, 1e-18)))));
  const deltaVal = 10 ** exp10;
  const deltaStr = `0.${"0".repeat(Math.max(0, -exp10 - 1))}1`;
  const wcCutoff = Math.min(1e-15, deltaVal * 1e-3);
  const padFactor = Math.max(34.0, -Math.log(Math.max(wcCutoff, 1e-30)));

  const preparedStrips = strips.map((s) => ({
    ...s,
    pad: Math.max(minPad, padFactor / Math.max(s.winAlpha, 1e-4)),
  }));

  const evalScanRel = (x) => {
    const wave = 0.5 * (1.0 - Math.cos(omegaVal * x));
    return yTopRel - ySpan * wave;
  };

  const mhBuf = [0.0, 0.0];

  const evalEnvelopeAt = (x) => {
    const yScanRel = evalScanRel(x);
    let qSum = deltaVal;
    let q2Sum = 0.0;
    let uNum = 0.0;
    let lNum = 0.0;
    for (let idx = 0; idx < preparedStrips.length; idx++) {
      const s = preparedStrips[idx];
      if (x < s.a - s.pad || x > s.b + s.pad) {
        continue;
      }
      const wc = s.evalWin(x);
      if (wc <= wcCutoff) {
        continue;
      }
      let uRel;
      let lRel;
      let ycRel;
      if (typeof s.evalCenterHalfInto === "function") {
        s.evalCenterHalfInto(x, mhBuf);
        ycRel = mhBuf[0];
        const h = mhBuf[1];
        uRel = ycRel + h;
        lRel = ycRel - h;
      } else {
        uRel = s.evalUpperRel(x);
        lRel = s.evalLowerRel(x);
        ycRel = 0.5 * (uRel + lRel);
      }
      const d = scaleCs * (ycRel - yScanRel);
      const inv = 1.0 / (1.0 + d * d);
      const qc = wc * inv * inv * inv;
      qSum += qc;
      q2Sum += qc * qc;
      uNum += qc * uRel;
      lNum += qc * lRel;
    }
    const invQ = 1.0 / qSum;
    return {
      u: y0Val + uNum * invQ,
      l: y0Val + lNum * invQ,
      purity: q2Sum * invQ * invQ,
    };
  };

  const evalUpper = (x) => evalEnvelopeAt(x).u;
  const evalLower = (x) => evalEnvelopeAt(x).l;
  const evalColoring = (x) => {
    const { u, l, purity } = evalEnvelopeAt(x);
    const p2 = purity * purity;
    const damp = p2 * p2 * p2;
    return 0.5 * (u + l) + 0.5 * (u - l) * damp * Math.sin(kVal * x);
  };

  const evalColoringRange = (xMinView, xMaxView, nSamples) => {
    const count = Math.max(2, Math.floor(nSamples));
    const yOut = new Float64Array(count);
    const qSum = new Float64Array(count);
    const q2Sum = new Float64Array(count);
    const mNum = new Float64Array(count);
    const aNum = new Float64Array(count);
    const yScanArr = new Float64Array(count);
    const viewSpan = Math.max(xMaxView - xMinView, 1e-9);
    const dx = viewSpan / (count - 1);

    for (let i = 0; i < count; i++) {
      qSum[i] = deltaVal;
      yScanArr[i] = evalScanRel(xMinView + i * dx);
    }

    for (let sIdx = 0; sIdx < preparedStrips.length; sIdx++) {
      const s = preparedStrips[sIdx];
      const left = s.a - s.pad;
      const right = s.b + s.pad;
      if (right < xMinView || left > xMaxView) {
        continue;
      }
      const hasFastMH = typeof s.evalCenterHalfInto === "function";
      const iStart = Math.max(0, Math.floor((left - xMinView) / dx));
      const iEnd = Math.min(count - 1, Math.ceil((right - xMinView) / dx));
      for (let i = iStart; i <= iEnd; i++) {
        const xv = xMinView + i * dx;
        const wc = s.evalWin(xv);
        if (wc <= wcCutoff) {
          continue;
        }
        let ycRel;
        let halfH;
        if (hasFastMH) {
          s.evalCenterHalfInto(xv, mhBuf);
          ycRel = mhBuf[0];
          halfH = mhBuf[1];
        } else {
          const uRel = s.evalUpperRel(xv);
          const lRel = s.evalLowerRel(xv);
          ycRel = 0.5 * (uRel + lRel);
          halfH = 0.5 * (uRel - lRel);
        }
        const d = scaleCs * (ycRel - yScanArr[i]);
        const inv = 1.0 / (1.0 + d * d);
        const qc = wc * inv * inv * inv;
        qSum[i] += qc;
        q2Sum[i] += qc * qc;
        mNum[i] += qc * ycRel;
        aNum[i] += qc * halfH;
      }
    }

    for (let i = 0; i < count; i++) {
      const invQ = 1.0 / qSum[i];
      const xv = xMinView + i * dx;
      const purity = q2Sum[i] * invQ * invQ;
      const p2 = purity * purity;
      const damp = p2 * p2 * p2;
      yOut[i] = y0Val + (mNum[i] + aNum[i] * damp * Math.sin(kVal * xv)) * invQ;
    }
    return yOut;
  };

  return {
    isMesh: true,
    isImageMesh,
    meshMode: "height-scan",
    stripCount: preparedStrips.length,
    y0: y0Val,
    sigma,
    adaptiveSigma,
    k: kVal,
    omega: omegaVal,
    beta: betaVal,
    useWindow: Boolean(useWindow),
    xMin,
    xMax,
    yBot,
    yTop,
    yBotRel,
    yTopRel,
    ySpan,
    scaleCs,
    power: HEIGHT_SCAN_POWER,
    purityPower: HEIGHT_SCAN_PURITY_POWER,
    delta: deltaVal,
    deltaStr,
    fillModels,
    holeModels,
    strips: preparedStrips,
    evalUpper,
    evalLower,
    evalColoring,
    evalColoringRange,
  };
}

function buildFillStripsWithHoles(fillModels, holeModels, xSpan, y0Val) {
  // Assign each hole to its overlapping/nearest fill region
  for (const hm of holeModels) {
    const hMid = 0.5 * (hm.model.xMin + hm.model.xMax);
    let bestFill = fillModels[0];
    let bestDist = Infinity;
    for (const fm of fillModels) {
      if (hMid >= fm.model.xMin && hMid <= fm.model.xMax) {
        bestFill = fm;
        bestDist = 0;
        break;
      }
      const dist = hMid < fm.model.xMin ? fm.model.xMin - hMid : hMid - fm.model.xMax;
      if (dist < bestDist) {
        bestDist = dist;
        bestFill = fm;
      }
    }
    bestFill.assignedHoles.push(hm);
  }

  const tol = Math.max(xSpan * 1e-4, 1e-5);
  const minWinAlpha = 60.0 / Math.max(xSpan / 10.0, 1e-4);
  const strips = [];

  for (const fm of fillModels) {
    const fMin = fm.model.xMin;
    const fMax = fm.model.xMax;
    const holes = fm.assignedHoles || [];

    if (holes.length === 0) {
      const win = makeRegionWindow(fMin, fMax, 35.0, minWinAlpha);
      strips.push({
        a: fMin,
        b: fMax,
        winAlpha: win.winAlpha,
        evalWin: (x) => win.eval(x),
        evalUpperRel: (x) => fm.model.evalUpper(x) - y0Val,
        evalLowerRel: (x) => fm.model.evalLower(x) - y0Val,
        formatUpperRel: (fmt, dec) => formatContourExpr(fm.model, "u", fmt, dec, false),
        formatLowerRel: (fmt, dec) => formatContourExpr(fm.model, "l", fmt, dec, false),
      });
      continue;
    }

    const rawBreaks = [fMin, fMax];
    for (const hm of holes) {
      const ha = Math.max(fMin, Math.min(fMax, hm.model.xMin));
      const hb = Math.max(fMin, Math.min(fMax, hm.model.xMax));
      rawBreaks.push(ha, hb);
    }
    rawBreaks.sort((a, b) => a - b);
    const breaks = [rawBreaks[0]];
    for (let i = 1; i < rawBreaks.length; i++) {
      if (rawBreaks[i] - breaks[breaks.length - 1] > tol) {
        breaks.push(rawBreaks[i]);
      }
    }
    if (breaks[breaks.length - 1] < fMax - tol * 0.1) {
      breaks[breaks.length - 1] = fMax;
    }

    for (let i = 0; i < breaks.length - 1; i++) {
      const a = breaks[i];
      const b = breaks[i + 1];
      if (b - a <= tol) {
        continue;
      }
      const xMid = 0.5 * (a + b);
      const activeHoles = holes
        .filter((hm) => hm.model.xMin - tol <= xMid && xMid <= hm.model.xMax + tol)
        .sort((h1, h2) => {
          const y1 = 0.5 * (h1.model.evalUpper(xMid) + h1.model.evalLower(xMid));
          const y2 = 0.5 * (h2.model.evalUpper(xMid) + h2.model.evalLower(xMid));
          return y2 - y1;
        });

      const win = makeRegionWindow(a, b, 35.0, minWinAlpha);
      if (activeHoles.length === 0) {
        strips.push({
          a,
          b,
          winAlpha: win.winAlpha,
          evalWin: (x) => win.eval(x),
          evalUpperRel: (x) => fm.model.evalUpper(x) - y0Val,
          evalLowerRel: (x) => fm.model.evalLower(x) - y0Val,
          formatUpperRel: (fmt, dec) => formatContourExpr(fm.model, "u", fmt, dec, false),
          formatLowerRel: (fmt, dec) => formatContourExpr(fm.model, "l", fmt, dec, false),
        });
        continue;
      }

      const candPairs = [];
      candPairs.push({ uSrc: { model: fm.model, which: "u" }, lSrc: { model: activeHoles[0].model, which: "u" } });
      for (let j = 0; j < activeHoles.length - 1; j++) {
        candPairs.push({
          uSrc: { model: activeHoles[j].model, which: "l" },
          lSrc: { model: activeHoles[j + 1].model, which: "u" },
        });
      }
      candPairs.push({
        uSrc: { model: activeHoles[activeHoles.length - 1].model, which: "l" },
        lSrc: { model: fm.model, which: "l" },
      });

      for (const pair of candPairs) {
        const evalU =
          pair.uSrc.which === "u"
            ? (x) => pair.uSrc.model.evalUpper(x) - y0Val
            : (x) => pair.uSrc.model.evalLower(x) - y0Val;
        const evalL =
          pair.lSrc.which === "u"
            ? (x) => pair.lSrc.model.evalUpper(x) - y0Val
            : (x) => pair.lSrc.model.evalLower(x) - y0Val;
        if (evalU(xMid) <= evalL(xMid) + 1e-6) {
          continue;
        }
        strips.push({
          a,
          b,
          winAlpha: win.winAlpha,
          evalWin: (x) => win.eval(x),
          evalUpperRel: evalU,
          evalLowerRel: evalL,
          formatUpperRel: (fmt, dec) => formatContourExpr(pair.uSrc.model, pair.uSrc.which, fmt, dec, false),
          formatLowerRel: (fmt, dec) => formatContourExpr(pair.lSrc.model, pair.lSrc.which, fmt, dec, false),
        });
      }
    }
  }

  return strips;
}

export function buildMeshColoringModel(regionEntries, options = {}) {
  if (!Array.isArray(regionEntries)) {
    throw new Error("パーツ配列が不正です。");
  }
  const fills = regionEntries.filter((r) => r && r.kind !== "hole" && r.split);
  const holes = regionEntries.filter((r) => r && r.kind === "hole" && r.split);
  if (fills.length === 0) {
    throw new Error("少なくとも1つの「塗り」パーツに仕切り線を引いてください。");
  }

  const {
    sigma = null,
    k = null,
    y0 = 0,
    useWindow = true,
    omega = null,
    beta = null,
    ridge = undefined,
  } = options;

  if (fills.length === 1 && holes.length === 0) {
    const base = buildColoringModel(fills[0].split, { sigma, k, y0, useWindow, ridge });
    return {
      ...base,
      isMesh: false,
      isImageMesh: false,
      meshMode: "single",
      omega: null,
      beta: null,
      fillModels: [{ id: fills[0].id ?? 1, name: fills[0].name ?? "塗り 1", kind: "fill", model: base }],
      holeModels: [],
    };
  }

  const y0Val = Number(y0);
  if (!Number.isFinite(y0Val)) {
    throw new Error("収束値 y₀ には数値を入力してください。");
  }

  let xMin = Infinity;
  let xMax = -Infinity;
  for (const r of [...fills, ...holes]) {
    const rxMin = r.split.curveX[0];
    const rxMax = r.split.curveX[r.split.curveX.length - 1];
    if (rxMin < xMin) xMin = rxMin;
    if (rxMax > xMax) xMax = rxMax;
  }
  const xSpan = Math.max(xMax - xMin, 1e-6);

  let refSpan = xSpan;
  if (holes.length > 0) {
    const holeWidths = holes
      .map((h) => Math.max(h.split.curveX[h.split.curveX.length - 1] - h.split.curveX[0], 1e-4))
      .sort((a, b) => a - b);
    const mid = holeWidths.length >> 1;
    refSpan = holeWidths.length % 2 === 1 ? holeWidths[mid] : 0.5 * (holeWidths[mid - 1] + holeWidths[mid]);
  } else {
    const overlaps = [];
    for (let i = 0; i < fills.length; i++) {
      const a1 = fills[i].split.curveX[0];
      const b1 = fills[i].split.curveX[fills[i].split.curveX.length - 1];
      for (let j = i + 1; j < fills.length; j++) {
        const a2 = fills[j].split.curveX[0];
        const b2 = fills[j].split.curveX[fills[j].split.curveX.length - 1];
        const ov = Math.min(b1, b2) - Math.max(a1, a2);
        if (ov > 1e-4) {
          overlaps.push(ov);
        }
      }
    }
    if (overlaps.length > 0) {
      refSpan = Math.max(...overlaps);
    }
  }

  const prelimK = k === null || k === undefined ? estimateK(xMin, xMax) : Number(k);
  if (!Number.isFinite(prelimK) || prelimK <= 0) {
    throw new Error("k は正の数値である必要があります。");
  }

  const betaVal = beta === null || beta === undefined ? DEFAULT_MESH_BETA : Number(beta);
  if (!Number.isFinite(betaVal) || betaVal <= 0) {
    throw new Error("β（切替の鋭さ）には正の数値を入力してください。");
  }

  const forceFillWindow = fills.length >= 2 || holes.length > 0 ? true : Boolean(useWindow);
  const fillModels = fills.map((f, idx) => {
    const m = buildColoringModel(f.split, {
      sigma,
      k: prelimK,
      y0: y0Val,
      useWindow: forceFillWindow,
      ridge,
    });
    const regWin = makeRegionWindow(m.xMin, m.xMax, 35.0);
    return {
      id: f.id ?? idx + 1,
      name: f.name ?? `塗り ${idx + 1}`,
      kind: "fill",
      model: m,
      regWin,
      assignedHoles: [],
    };
  });

  const holeModels = holes.map((h, idx) => {
    const m = buildColoringModel(h.split, {
      sigma,
      k: prelimK,
      y0: y0Val,
      useWindow: true,
      ridge,
    });
    const holeWin = makeRegionWindow(m.xMin, m.xMax, 35.0);
    return {
      id: h.id ?? `hole-${idx + 1}`,
      name: h.name ?? `穴 ${idx + 1}`,
      kind: "hole",
      model: m,
      holeWin,
    };
  });

  // 1 fill + x-disjoint holes -> compact 2-state tanh mesh
  if (fillModels.length === 1 && !holesOverlapInX(holeModels)) {
    const omegaVal = omega === null || omega === undefined ? estimateOmega(refSpan, xSpan, 12) : Number(omega);
    if (!Number.isFinite(omegaVal) || omegaVal <= 0) {
      throw new Error("ω（メッシュ切替）には正の数値を入力してください。");
    }
    const kVal =
      k === null || k === undefined
        ? Math.max(Number((12.0 * omegaVal).toFixed(2)), prelimK)
        : prelimK;
    const outer = fillModels[0].model;
    const evalSwitch = (x) => 0.5 * (1.0 + Math.tanh(betaVal * Math.sin(omegaVal * x)));

    const evalUpper = (x) => {
      const uOut = outer.evalUpper(x);
      let u = uOut;
      const s = evalSwitch(x);
      for (const hm of holeModels) {
        const H = hm.holeWin.eval(x);
        u -= H * (1.0 - s) * (uOut - hm.model.evalLower(x));
      }
      return u;
    };
    const evalLower = (x) => {
      const lOut = outer.evalLower(x);
      let l = lOut;
      const s = evalSwitch(x);
      for (const hm of holeModels) {
        const H = hm.holeWin.eval(x);
        l += H * s * (hm.model.evalUpper(x) - lOut);
      }
      return l;
    };
    const evalColoring = (x) => {
      const u = evalUpper(x);
      const l = evalLower(x);
      return 0.5 * (u + l) + 0.5 * (u - l) * Math.sin(kVal * x);
    };

    return {
      isMesh: true,
      isImageMesh: false,
      meshMode: "holes",
      y0: y0Val,
      sigma: outer.sigma,
      adaptiveSigma: outer.adaptiveSigma,
      k: kVal,
      omega: omegaVal,
      beta: betaVal,
      useWindow: Boolean(useWindow),
      xMin,
      xMax,
      fillModels,
      holeModels,
      evalUpper,
      evalLower,
      evalColoring,
    };
  }

  // Height-guided triangle-wave scanline for stacked holes and/or multi-fill meshes
  const strips = buildFillStripsWithHoles(fillModels, holeModels, xSpan, y0Val);
  if (strips.length === 0) {
    throw new Error("有効な塗り領域を構成できませんでした。パーツの配置を確認してください。");
  }

  const geom = analyzeStripGeometry(strips, xMin, xMax, y0Val, 200);
  const heightScanBeta =
    beta === null || beta === undefined ? computeAutoHeightScanBeta(geom) : betaVal;

  let omegaVal;
  if (omega === null || omega === undefined) {
    const targetSlices = geom.effStack <= 2 ? 12 : Math.min(48, Math.max(18, geom.effStack * 8));
    const omegaBase = estimateOmega(refSpan, xSpan, targetSlices);
    const omegaDetail = geom.narrowWidth ? (Math.PI * 3.5) / geom.narrowWidth : omegaBase;
    const omegaCap = (Math.PI * 240.0) / xSpan;
    omegaVal = Number(Math.min(omegaCap, Math.max(omegaBase, omegaDetail)).toFixed(2));
  } else {
    omegaVal = Number(omega);
  }
  if (!Number.isFinite(omegaVal) || omegaVal <= 0) {
    throw new Error("ω（メッシュ切替）には正の数値を入力してください。");
  }

  let kVal;
  if (k === null || k === undefined) {
    const kMult = geom.hasStack ? Math.max(14.0, Math.round(geom.effStack * 10.0)) : 14.0;
    kVal = Math.max(Number((kMult * omegaVal).toFixed(2)), prelimK);
  } else {
    kVal = prelimK;
  }

  return buildHeightScanEngine(strips, {
    y0Val,
    omegaVal,
    betaVal: heightScanBeta,
    kVal,
    xMin,
    xMax,
    useWindow,
    isImageMesh: false,
    fillModels,
    holeModels,
    sigma: fillModels[0].model.sigma,
    adaptiveSigma: fillModels[0].model.adaptiveSigma,
  });
}

function computeStableSigmas(dXs, cSpan, minS) {
  const n = dXs.length;
  if (n === 0) return [];
  if (n === 1) return [Math.max(cSpan * 0.5, minS)];
  const sig = new Array(n);
  for (let j = 0; j < n; j++) {
    const dl = j > 0 ? dXs[j] - dXs[j - 1] : dXs[1] - dXs[0];
    const dr = j < n - 1 ? dXs[j + 1] - dXs[j] : dXs[n - 1] - dXs[n - 2];
    sig[j] = Math.max(0.9 * Math.sqrt(Math.max(dl * dr, 1e-12)), minS);
  }
  // Smooth neighbor sigma ratios so wide basis functions cannot invade dense clusters
  for (let pass = 0; pass < 3; pass++) {
    for (let j = 1; j < n; j++) {
      if (sig[j] > sig[j - 1] * 1.6) sig[j] = sig[j - 1] * 1.6;
    }
    for (let j = n - 2; j >= 0; j--) {
      if (sig[j] > sig[j + 1] * 1.6) sig[j] = sig[j + 1] * 1.6;
    }
  }
  return sig;
}

function fitCellRbfDense(
  rawXs,
  rawYs,
  dXs,
  baseY,
  sigmas,
  baseRidge = 1e-4,
  targetW = 10.0,
  aBound = null,
  bBound = null,
) {
  const n = dXs.length;
  const mRaw = rawXs.length;
  if (n === 0 || mRaw === 0) return new Array(n).fill(0);

  const sXs = [];
  const sYs = [];
  const sWs = [];
  if (aBound !== null && aBound !== undefined && aBound < rawXs[0] - 1e-9) {
    sXs.push(aBound);
    sYs.push(rawYs[0] - baseY);
    sWs.push(1.0);
  }
  for (let i = 0; i < mRaw; i++) {
    sXs.push(rawXs[i]);
    sYs.push(rawYs[i] - baseY);
    sWs.push(i === 0 || i === mRaw - 1 ? 1.5 : 1.0);
    if (i < mRaw - 1) {
      sXs.push(0.5 * (rawXs[i] + rawXs[i + 1]));
      sYs.push(0.5 * (rawYs[i] + rawYs[i + 1]) - baseY);
      sWs.push(0.75);
    }
  }
  if (bBound !== null && bBound !== undefined && bBound > rawXs[mRaw - 1] + 1e-9) {
    sXs.push(bBound);
    sYs.push(rawYs[mRaw - 1] - baseY);
    sWs.push(1.0);
  }

  let maxAbsRel = 0;
  for (let i = 0; i < sYs.length; i++) {
    const a = Math.abs(sYs[i]);
    if (a > maxAbsRel) maxAbsRel = a;
  }
  if (maxAbsRel <= 1e-12) {
    return new Array(n).fill(0);
  }

  const M = sXs.length;
  const inv2SigSq = sigmas.map((s) => 1.0 / (2.0 * s * s));
  const Phi = Array.from({ length: M }, (_, i) => {
    const row = new Float64Array(n);
    const x = sXs[i];
    for (let j = 0; j < n; j++) {
      const dx = x - dXs[j];
      row[j] = Math.exp(-(dx * dx) * inv2SigSq[j]);
    }
    return row;
  });

  const AtA0 = Array.from({ length: n }, () => new Array(n).fill(0));
  const Atb = new Array(n).fill(0);
  let wSum = 0;
  for (let i = 0; i < M; i++) {
    const row = Phi[i];
    const wi = sWs[i];
    wSum += wi;
    const wy = wi * sYs[i];
    for (let j = 0; j < n; j++) {
      const rj = row[j];
      Atb[j] += rj * wy;
      const wrj = wi * rj;
      for (let k = j; k < n; k++) {
        AtA0[j][k] += wrj * row[k];
      }
    }
  }
  for (let j = 0; j < n; j++) {
    for (let k = 0; k < j; k++) {
      AtA0[j][k] = AtA0[k][j];
    }
  }

  // Local raw-pixel envelope around each dense sample to detect Gibbs overshoot
  const locMin = new Float64Array(M);
  const locMax = new Float64Array(M);
  let kPtr = 0;
  let rLeft = 0;
  let rRight = 0;
  for (let i = 0; i < M; i++) {
    const x = sXs[i];
    while (kPtr < n - 1 && Math.abs(dXs[kPtr + 1] - x) <= Math.abs(dXs[kPtr] - x)) {
      kPtr++;
    }
    const rad = Math.max(2.0 * sigmas[kPtr], 1e-6);
    while (rLeft > 0 && rawXs[rLeft - 1] >= x - rad) rLeft--;
    while (rLeft < mRaw - 1 && rawXs[rLeft] < x - rad) rLeft++;
    if (rRight < rLeft) rRight = rLeft;
    while (rRight < mRaw - 1 && rawXs[rRight + 1] <= x + rad) rRight++;
    const loIdx = Math.max(0, rLeft - 1);
    const hiIdx = Math.min(mRaw - 1, rRight + 1);
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = loIdx; k <= hiIdx; k++) {
      const y = rawYs[k];
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
    locMin[i] = lo;
    locMax[i] = hi;
  }

  const ovTol = Math.max(targetW * 0.012, 0.035);
  const scaleLam = Math.max(wSum / n, 1.0);
  let bestW = null;
  let bestOv = Infinity;
  let lam = Math.max(Number(baseRidge) || 1e-4, 1e-3);
  for (let attempt = 0; attempt < 6; attempt++) {
    const A = AtA0.map((row, j) => {
      const copy = row.slice();
      copy[j] += lam * scaleLam;
      return copy;
    });
    const w = solveLinearSystem(A, Atb);
    let maxOv = 0;
    for (let i = 0; i < M; i++) {
      const row = Phi[i];
      let pred = baseY;
      for (let j = 0; j < n; j++) {
        pred += w[j] * row[j];
      }
      const ov = Math.max(0, pred - locMax[i], locMin[i] - pred);
      if (ov > maxOv) maxOv = ov;
    }
    if (maxOv < bestOv) {
      bestOv = maxOv;
      bestW = w;
    }
    if (maxOv <= ovTol) break;
    lam *= 4.0;
  }
  return bestW || new Array(n).fill(0);
}

function alignTouchingCellBounds(validCells, touchTol) {
  for (const c of validCells) {
    c.aBound = null;
    c.bBound = null;
  }
  for (let i = 0; i < validCells.length; i++) {
    const ci = validCells[i];
    for (let j = 0; j < validCells.length; j++) {
      if (i === j) continue;
      const cj = validCells[j];
      if (ci.colEnd + 1 !== cj.colStart) continue;
      const ov = Math.min(ci.lastU, cj.us[0]) - Math.max(ci.lastL, cj.ls[0]);
      if (ov >= -touchTol) {
        const midX = 0.5 * (ci.xs[ci.xs.length - 1] + cj.xs[0]);
        ci.bBound = midX;
        cj.aBound = midX;
      }
    }
  }
}

export function extractMeshCellsFromMask(mask, width, height, options = {}) {
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(height));
  if (!mask || w <= 0 || h <= 0 || mask.length < w * h) {
    throw new Error("画像マスクデータが不正です。");
  }

  let x0 = w;
  let x1 = -1;
  let y0Px = h;
  let y1Px = -1;
  for (let py = 0; py < h; py++) {
    const rowOff = py * w;
    for (let px = 0; px < w; px++) {
      if (mask[rowOff + px]) {
        if (px < x0) x0 = px;
        if (px > x1) x1 = px;
        if (py < y0Px) y0Px = py;
        if (py > y1Px) y1Px = py;
      }
    }
  }
  if (x1 < x0 || y1Px < y0Px) {
    throw new Error("塗られる領域が検出できませんでした。しきい値や白黒反転を調整してください。");
  }

  const {
    targetWidth = 10.0,
    colStep = null,
    targetCols = 220,
    minRunPx = null,
    minPointsPerCell = 12,
    maxPointsPerCell = null,
    maxCells = Infinity,
    ridge = 1e-4,
    preserveFrame = false,
  } = options;

  const bboxW = x1 - x0 + 1;
  const bboxH = y1Px - y0Px + 1;
  const spanPx = preserveFrame ? Math.max(w - 1, h - 1, 1) : Math.max(bboxW, bboxH, 1);
  const cxPx = preserveFrame ? 0.5 * (w - 1) : 0.5 * (x0 + x1);
  const cyPx = preserveFrame ? 0.5 * (h - 1) : 0.5 * (y0Px + y1Px);

  const targetW = Math.max(Number(targetWidth) || 10.0, 0.1);
  const scale = targetW / spanPx;
  const effectiveSpan = preserveFrame ? Math.max(Math.max(bboxW, bboxH) * scale, 0.2) : targetW;
  const colsLimit = Math.max(16, Number(targetCols) || 220);
  const step = Math.max(1, Math.floor(colStep ?? Math.round(bboxW / colsLimit)));
  const minRun = Math.max(1, Math.floor(minRunPx ?? Math.round(spanPx * 0.004)));
  const maxPts =
    maxPointsPerCell === null || maxPointsPerCell === undefined
      ? 32
      : Math.max(2, Math.floor(Number(maxPointsPerCell)));
  const minPts = Math.max(2, Math.min(maxPts, Math.floor(Number(minPointsPerCell) || 12)));
  const cellLimit =
    maxCells === null || maxCells === Infinity || Number(maxCells) <= 0
      ? Infinity
      : Math.max(1, Math.floor(Number(maxCells)));

  const cols = [];
  for (let px = x0; px <= x1; px += step) {
    cols.push(px);
  }
  if (cols[cols.length - 1] !== x1) {
    cols.push(x1);
  }

  const jumpTol = effectiveSpan * 0.16;
  const touchTol = scale * Math.max(1.5, step * 1.1);
  const minWidthMath = effectiveSpan * 0.0025;
  let active = [];
  const finished = [];

  for (let colIdx = 0; colIdx < cols.length; colIdx++) {
    const px = cols[colIdx];
    const xVal = (px - cxPx) * scale;
    const runs = [];
    let py = y0Px;
    while (py <= y1Px) {
      while (py <= y1Px && !mask[py * w + px]) {
        py++;
      }
      if (py > y1Px) break;
      const runStart = py;
      while (py <= y1Px && mask[py * w + px]) {
        py++;
      }
      const runEnd = py;
      if (runEnd - runStart >= minRun) {
        const uVal = (cyPx - runStart) * scale;
        const lVal = (cyPx - (runEnd - 1)) * scale;
        runs.push([lVal, uVal]);
      }
    }

    const nA = active.length;
    const nR = runs.length;
    const strictLinks = Array.from({ length: nA }, () => new Array(nR).fill(false));
    const cellHasStrict = new Array(nA).fill(false);
    const runHasStrict = new Array(nR).fill(false);
    const overlaps = Array.from({ length: nA }, () => new Float64Array(nR));

    for (let ci = 0; ci < nA; ci++) {
      const cl = active[ci].lastL;
      const cu = active[ci].lastU;
      for (let ri = 0; ri < nR; ri++) {
        const [rl, ru] = runs[ri];
        const ov = Math.min(cu, ru) - Math.max(cl, rl);
        overlaps[ci][ri] = ov;
        if (ov > 0) {
          strictLinks[ci][ri] = true;
          cellHasStrict[ci] = true;
          runHasStrict[ri] = true;
        }
      }
    }

    const edges = Array.from({ length: nA }, () => new Array(nR).fill(false));
    const cellDegree = new Int32Array(nA);
    const runDegree = new Int32Array(nR);
    for (let ci = 0; ci < nA; ci++) {
      for (let ri = 0; ri < nR; ri++) {
        const connected =
          strictLinks[ci][ri] ||
          (!cellHasStrict[ci] && !runHasStrict[ri] && overlaps[ci][ri] >= -touchTol);
        if (connected) {
          edges[ci][ri] = true;
          cellDegree[ci] += 1;
          runDegree[ri] += 1;
        }
      }
    }

    const usedR = new Set();
    const cToR = new Map();
    for (let ci = 0; ci < nA; ci++) {
      if (cellDegree[ci] !== 1) continue;
      for (let ri = 0; ri < nR; ri++) {
        if (!edges[ci][ri] || runDegree[ri] !== 1) continue;
        const cl = active[ci].lastL;
        const cu = active[ci].lastU;
        const [rl, ru] = runs[ri];
        if (Math.abs(cu - ru) < jumpTol && Math.abs(cl - rl) < jumpTol) {
          cToR.set(ci, ri);
          usedR.add(ri);
        }
        break;
      }
    }

    const nextActive = [];
    for (let ci = 0; ci < nA; ci++) {
      const cell = active[ci];
      if (cToR.has(ci)) {
        const [rl, ru] = runs[cToR.get(ci)];
        cell.xs.push(xVal);
        cell.ls.push(rl);
        cell.us.push(ru);
        cell.lastL = rl;
        cell.lastU = ru;
        cell.colEnd = colIdx;
        nextActive.push(cell);
      } else {
        finished.push(cell);
      }
    }

    for (let ri = 0; ri < nR; ri++) {
      if (!usedR.has(ri)) {
        const [rl, ru] = runs[ri];
        nextActive.push({
          xs: [xVal],
          ls: [rl],
          us: [ru],
          lastL: rl,
          lastU: ru,
          colStart: colIdx,
          colEnd: colIdx,
        });
      }
    }
    active = nextActive;
  }
  finished.push(...active);

  let valid = finished.filter((c) => c.xs.length >= 2 && c.xs[c.xs.length - 1] - c.xs[0] >= minWidthMath);
  valid = stitchAdjacentCells(valid, cols, mask, w, h, cyPx, scale, touchTol, jumpTol);
  if (valid.length === 0) {
    throw new Error("有効な塗り領域が抽出できませんでした。しきい値を調整してください。");
  }

  let droppedCells = 0;
  if (valid.length > cellLimit) {
    droppedCells = valid.length - cellLimit;
    valid = valid
      .map((c) => ({ cell: c, area: computeCellArea(c) }))
      .sort((a, b) => b.area - a.area)
      .slice(0, cellLimit)
      .map((item) => item.cell);
  }

  alignTouchingCellBounds(valid, touchTol);
  const fitted = fitExtractedCells(valid, maxPts, effectiveSpan, ridge, null, minPts);
  return {
    cells: fitted.cells,
    stats: {
      ...fitted.stats,
      droppedCells,
      maskBounds: {
        xMin: (0 - cxPx) * scale,
        xMax: (w - 1 - cxPx) * scale,
        yMin: (cyPx - (h - 1)) * scale,
        yMax: (cyPx - 0) * scale,
      },
    },
  };
}

function stitchAdjacentCells(validCells, cols, mask, w, h, cyPx, scale, touchTol, jumpTol) {
  if (validCells.length <= 1) {
    return validCells;
  }

  const colInkInRange = (px, yMinMath, yMaxMath) => {
    const pyTop = Math.max(0, Math.floor(cyPx - yMaxMath / scale) - 1);
    const pyBot = Math.min(h - 1, Math.ceil(cyPx - yMinMath / scale) + 1);
    for (let py = pyTop; py <= pyBot; py++) {
      if (mask[py * w + px]) return true;
    }
    return false;
  };

  const canPair = (a, b) => {
    const diff = b.colStart - a.colEnd;
    if (diff < 1 || diff > 2) return false;
    const bl = b.ls[0];
    const bu = b.us[0];
    const ov = Math.min(a.lastU, bu) - Math.max(a.lastL, bl);
    if (ov < -touchTol) return false;
    if (Math.abs(a.lastU - bu) >= jumpTol || Math.abs(a.lastL - bl) >= jumpTol) {
      return false;
    }
    if (diff === 2) {
      const midPx = cols[a.colEnd + 1];
      if (!colInkInRange(midPx, Math.min(a.lastL, bl), Math.max(a.lastU, bu))) {
        return false;
      }
    }
    return true;
  };

  const cells = validCells.slice();
  let merged = true;
  while (merged) {
    merged = false;
    const outPartners = new Map();
    const inPartners = new Map();
    for (let i = 0; i < cells.length; i++) {
      for (let j = 0; j < cells.length; j++) {
        if (i === j) continue;
        if (canPair(cells[i], cells[j])) {
          if (!outPartners.has(i)) outPartners.set(i, []);
          outPartners.get(i).push(j);
          if (!inPartners.has(j)) inPartners.set(j, []);
          inPartners.get(j).push(i);
        }
      }
    }

    for (const [i, outs] of outPartners.entries()) {
      if (outs.length !== 1) continue;
      const j = outs[0];
      const ins = inPartners.get(j);
      if (!ins || ins.length !== 1) continue;

      const a = cells[i];
      const b = cells[j];
      const vMin = Math.min(a.lastL, b.ls[0]);
      const vMax = Math.max(a.lastU, b.us[0]);
      let blocked = false;
      for (let k = 0; k < cells.length; k++) {
        if (k === i || k === j) continue;
        const c = cells[k];
        if (c.colStart <= b.colStart && c.colEnd >= a.colEnd) {
          const kA = Math.max(0, Math.min(c.xs.length - 1, a.colEnd - c.colStart));
          const kB = Math.max(0, Math.min(c.xs.length - 1, b.colStart - c.colStart));
          const cMin = Math.min(c.ls[kA], c.ls[kB]);
          const cMax = Math.max(c.us[kA], c.us[kB]);
          if (Math.min(vMax, cMax) - Math.max(vMin, cMin) >= -touchTol) {
            blocked = true;
            break;
          }
        }
      }
      if (blocked) continue;

      a.xs.push(...b.xs);
      a.ls.push(...b.ls);
      a.us.push(...b.us);
      a.lastL = b.lastL;
      a.lastU = b.lastU;
      a.colEnd = b.colEnd;
      cells.splice(j, 1);
      merged = true;
      break;
    }
  }
  return cells;
}

function computeCellArea(c) {
  let area = 0;
  for (let i = 0; i < c.xs.length - 1; i++) {
    const h0 = Math.max(c.us[i] - c.ls[i], 0);
    const h1 = Math.max(c.us[i + 1] - c.ls[i + 1], 0);
    area += 0.5 * (h0 + h1) * (c.xs[i + 1] - c.xs[i]);
  }
  return area;
}

function selectAdaptiveCellIndices(xs, us, ls, targetW, maxPtsCap, minPtsBase = 12) {
  const m = xs.length;
  const limit = Math.min(m, Math.max(2, Math.floor(maxPtsCap)));
  if (m <= 2) {
    return m === 2 ? [0, 1] : [0];
  }
  const minBase = Math.min(Math.max(2, Math.floor(Number(minPtsBase) || 12)), limit);
  if (m <= minBase) {
    const all = [];
    for (let i = 0; i < m; i++) all.push(i);
    return all;
  }

  const selected = [];
  const seen = new Set();
  for (let kIdx = 0; kIdx < minBase; kIdx++) {
    const idx = Math.round((kIdx * (m - 1)) / (minBase - 1));
    if (!seen.has(idx)) {
      seen.add(idx);
      selected.push(idx);
    }
  }

  let uMin = Infinity;
  let uMax = -Infinity;
  let lMin = Infinity;
  let lMax = -Infinity;
  for (let i = 0; i < m; i++) {
    if (us[i] < uMin) uMin = us[i];
    if (us[i] > uMax) uMax = us[i];
    if (ls[i] < lMin) lMin = ls[i];
    if (ls[i] > lMax) lMax = ls[i];
  }

  const yRange = Math.max(uMax - uMin, lMax - lMin);
  const errTol = Math.max(targetW * 0.0045, 0.012);
  if (yRange <= errTol * 0.6) {
    return selected;
  }

  // 1) Curvature / RDP greedy pass: subdivide intervals exceeding errTol
  while (selected.length < limit) {
    let bestErr = -1;
    let bestIdx = -1;
    let bestInsertAfter = -1;

    for (let s = 0; s < selected.length - 1; s++) {
      const i0 = selected[s];
      const i1 = selected[s + 1];
      if (i1 - i0 <= 1) continue;
      const x0 = xs[i0];
      const dx = xs[i1] - x0;
      const u0 = us[i0];
      const du = us[i1] - u0;
      const l0 = ls[i0];
      const dl = ls[i1] - l0;

      for (let i = i0 + 1; i < i1; i++) {
        const t = dx > 1e-12 ? (xs[i] - x0) / dx : (i - i0) / (i1 - i0);
        const uErr = Math.abs(us[i] - (u0 + du * t));
        const lErr = Math.abs(ls[i] - (l0 + dl * t));
        const err = Math.max(uErr, lErr);
        if (err > bestErr) {
          bestErr = err;
          bestIdx = i;
          bestInsertAfter = s;
        }
      }
    }

    if (bestErr <= errTol || bestIdx < 0) {
      break;
    }
    selected.splice(bestInsertAfter + 1, 0, bestIdx);
  }

  // 2) Slope / RBF anti-sag pass: subdivide long steep monotonic ramps
  const maxStepRise = Math.max(targetW * 0.04, 0.08);
  while (selected.length < limit) {
    let bestRise = -1;
    let bestInsertAfter = -1;
    let bestMidIdx = -1;

    for (let s = 0; s < selected.length - 1; s++) {
      const i0 = selected[s];
      const i1 = selected[s + 1];
      if (i1 - i0 <= 1) continue;
      const rise = Math.max(Math.abs(us[i1] - us[i0]), Math.abs(ls[i1] - ls[i0]));
      if (rise > bestRise) {
        bestRise = rise;
        bestInsertAfter = s;
        const targetX = 0.5 * (xs[i0] + xs[i1]);
        let midIdx = i0 + 1;
        let midDist = Infinity;
        for (let i = i0 + 1; i < i1; i++) {
          const dist = Math.abs(xs[i] - targetX);
          if (dist < midDist) {
            midDist = dist;
            midIdx = i;
          }
        }
        bestMidIdx = midIdx;
      }
    }

    if (bestRise <= maxStepRise || bestMidIdx < 0) {
      break;
    }
    selected.splice(bestInsertAfter + 1, 0, bestMidIdx);
  }

  return selected;
}

function fitExtractedCells(validCells, maxPts, targetW, ridge, extraMapper = null, minPts = 12) {
  validCells.sort((a, b) => a.xs[0] - b.xs[0]);

  const alphaScale = 10.0 / targetW;
  const minSigmaFloor = 0.015 * (targetW / 10.0);
  let totalGaussians = 0;
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;

  const cells = validCells.map((c) => {
    const indices = selectAdaptiveCellIndices(c.xs, c.us, c.ls, targetW, maxPts, minPts);

    const dXs = indices.map((i) => c.xs[i]);
    const a = c.aBound !== null && c.aBound !== undefined ? c.aBound : dXs[0];
    const b = c.bBound !== null && c.bBound !== undefined ? c.bBound : dXs[dXs.length - 1];
    const cSpan = Math.max(b - a, 0.02 * (targetW / 10.0));
    const minS = Math.max(cSpan * 0.015, minSigmaFloor);
    const sigmas = computeStableSigmas(dXs, cSpan, minS);

    const u0 = c.us.reduce((acc, v) => acc + v, 0) / c.us.length;
    const l0 = c.ls.reduce((acc, v) => acc + v, 0) / c.ls.length;
    const wu = fitCellRbfDense(
      c.xs,
      c.us,
      dXs,
      u0,
      sigmas,
      ridge,
      targetW,
      c.aBound ?? null,
      c.bBound ?? null,
    );
    const wl = fitCellRbfDense(
      c.xs,
      c.ls,
      dXs,
      l0,
      sigmas,
      ridge,
      targetW,
      c.aBound ?? null,
      c.bBound ?? null,
    );
    const winAlpha = Math.max(
      200.0 * alphaScale,
      Math.min(340.0 * alphaScale, 28.0 / Math.max(cSpan, 0.04 * (targetW / 10.0))),
    );

    if (a < xMin) xMin = a;
    if (b > xMax) xMax = b;
    for (const v of c.ls) if (v < yMin) yMin = v;
    for (const v of c.us) if (v > yMax) yMax = v;
    totalGaussians += 2 * dXs.length;

    const base = {
      a,
      b,
      winAlpha,
      u0,
      l0,
      xs: dXs,
      sigmas,
      wu,
      wl,
    };
    return extraMapper ? extraMapper(base, c) : base;
  });

  return {
    cells,
    stats: {
      cellCount: cells.length,
      gaussianCount: totalGaussians,
      xMin,
      xMax,
      yMin,
      yMax,
    },
  };
}

export function transformExtractedCells(extracted, options = {}) {
  if (!extracted || !Array.isArray(extracted.cells) || !extracted.stats) {
    throw new Error("変換対象のセルデータが不正です。");
  }

  const st = extracted.stats;
  const origW = Math.max(Number(st.xMax) - Number(st.xMin), 0);
  const origH = Math.max(Number(st.yMax) - Number(st.yMin), 0);
  const origCx = 0.5 * (Number(st.xMin) + Number(st.xMax));
  const origCy = 0.5 * (Number(st.yMin) + Number(st.yMax));

  const {
    centerX = null,
    centerY = null,
    width = null,
    height = null,
    keepAspect = true,
  } = options;

  const hasW = width !== null && width !== undefined;
  const hasH = height !== null && height !== undefined;
  const reqW = hasW ? Number(width) : null;
  const reqH = hasH ? Number(height) : null;
  if ((hasW && (!Number.isFinite(reqW) || reqW <= 0)) || (hasH && (!Number.isFinite(reqH) || reqH <= 0))) {
    throw new Error("サイズ（幅・高さ）には 0 より大きい数値を入力してください。");
  }

  let scaleX = 1;
  let scaleY = 1;
  if (hasW && hasH) {
    scaleX = origW > 1e-12 ? reqW / origW : 1;
    scaleY = origH > 1e-12 ? reqH / origH : 1;
  } else if (hasW) {
    scaleX = origW > 1e-12 ? reqW / origW : 1;
    scaleY = keepAspect ? scaleX : 1;
  } else if (hasH) {
    scaleY = origH > 1e-12 ? reqH / origH : 1;
    scaleX = keepAspect ? scaleY : 1;
  }

  const targetCx = centerX !== null && centerX !== undefined ? Number(centerX) : origCx;
  const targetCy = centerY !== null && centerY !== undefined ? Number(centerY) : origCy;
  if (!Number.isFinite(targetCx) || !Number.isFinite(targetCy)) {
    throw new Error("位置（x, y）には数値を入力してください。");
  }

  const tx = (x) => targetCx + (x - origCx) * scaleX;
  const ty = (y) => targetCy + (y - origCy) * scaleY;

  const cells = extracted.cells.map((c) => ({
    ...c,
    a: tx(c.a),
    b: tx(c.b),
    winAlpha: c.winAlpha / scaleX,
    u0: ty(c.u0),
    l0: ty(c.l0),
    xs: c.xs.map(tx),
    sigmas: c.sigmas.map((s) => s * scaleX),
    wu: c.wu.map((w) => w * scaleY),
    wl: c.wl.map((w) => w * scaleY),
  }));

  const stats = {
    ...st,
    xMin: tx(st.xMin),
    xMax: tx(st.xMax),
    yMin: ty(st.yMin),
    yMax: ty(st.yMax),
  };
  if (st.maskBounds) {
    stats.maskBounds = {
      xMin: tx(st.maskBounds.xMin),
      xMax: tx(st.maskBounds.xMax),
      yMin: ty(st.maskBounds.yMin),
      yMax: ty(st.maskBounds.yMax),
    };
  }

  return {
    cells,
    stats,
    scaleX,
    scaleY,
    centerX: targetCx,
    centerY: targetCy,
  };
}

function formatImageContourTerms(xs, weights, sigmas, offsetRel, decimals) {
  const gaussianTerms = formatGaussianTerms(xs, weights, sigmas, "desmos", decimals);
  const factor = 10 ** decimals;
  const offRounded = Math.round(Number(offsetRel) * factor) / factor;
  const includeOff = Math.abs(offRounded) >= 0.5 * (10 ** -decimals);
  const terms = [];
  if (includeOff) {
    terms.push({
      isNeg: offRounded < 0,
      text: fmtNum(Math.abs(offRounded), decimals),
    });
  }
  for (const t of gaussianTerms) {
    terms.push({ isNeg: t.isNeg, text: t.body });
  }
  return terms;
}

function formatImageContourRel(xs, weights, sigmas, offsetRel, fmt, decimals) {
  const sumExpr = formatGaussianSum(xs, weights, sigmas, fmt, decimals);
  const factor = 10 ** decimals;
  const offRounded = Math.round(Number(offsetRel) * factor) / factor;
  const includeOff = Math.abs(offRounded) >= 0.5 * (10 ** -decimals);
  const offStr = fmtNum(offRounded, decimals);

  if (sumExpr === "0") {
    return includeOff ? offStr : "0";
  }
  if (!includeOff) {
    return sumExpr;
  }
  if (sumExpr.startsWith("-")) {
    return `${offStr} - ${sumExpr.slice(1)}`;
  }
  return `${offStr} + ${sumExpr}`;
}

export function buildImageMeshColoringModel(cells, options = {}) {
  if (!Array.isArray(cells) || cells.length === 0) {
    throw new Error("画像セルデータが空です。");
  }

  const { k = null, y0 = 0, omega = null, beta = null } = options;
  const y0Val = Number(y0);
  if (!Number.isFinite(y0Val)) {
    throw new Error("収束値 y₀ には数値を入力してください。");
  }

  let xMin = Infinity;
  let xMax = -Infinity;
  const allSigmas = [];
  const strips = cells.map((c) => {
    if (c.a < xMin) xMin = c.a;
    if (c.b > xMax) xMax = c.b;
    for (const s of c.sigmas) allSigmas.push(s);
    const u0Rel = c.u0 - y0Val;
    const l0Rel = c.l0 - y0Val;
    const m0Rel = 0.5 * (u0Rel + l0Rel);
    const h0 = 0.5 * (u0Rel - l0Rel);
    const wm = c.wu.map((w, j) => 0.5 * (w + c.wl[j]));
    const wh = c.wu.map((w, j) => 0.5 * (w - c.wl[j]));
    const inv2SigSq = c.sigmas.map((si) => 1.0 / (2.0 * si * si));
    const xs = c.xs;
    const winA = c.a;
    const winB = c.b;
    const winAlpha = c.winAlpha;
    return {
      a: winA,
      b: winB,
      winAlpha,
      evalWin: (x) => stableSigmoid(winAlpha * (x - winA)) * stableSigmoid(-winAlpha * (x - winB)),
      evalUpperRel: (x) => u0Rel + evalGaussianSum(x, xs, c.wu, c.sigmas),
      evalLowerRel: (x) => l0Rel + evalGaussianSum(x, xs, c.wl, c.sigmas),
      evalCenterHalfInto: (x, out) => {
        let mSum = m0Rel;
        let hSum = h0;
        for (let j = 0; j < xs.length; j++) {
          const dx = x - xs[j];
          const g = Math.exp(-(dx * dx) * inv2SigSq[j]);
          mSum += wm[j] * g;
          hSum += wh[j] * g;
        }
        out[0] = mSum;
        out[1] = hSum;
      },
      formatUpperRel: (fmt, dec) => formatImageContourRel(xs, c.wu, c.sigmas, u0Rel, fmt, dec),
      formatLowerRel: (fmt, dec) => formatImageContourRel(xs, c.wl, c.sigmas, l0Rel, fmt, dec),
      formatCenterRel: (fmt, dec) => formatImageContourRel(xs, wm, c.sigmas, m0Rel, fmt, dec),
      formatHalfAmp: (fmt, dec) => formatImageContourRel(xs, wh, c.sigmas, h0, fmt, dec),
      formatUpperRelTerms: (dec) => formatImageContourTerms(xs, c.wu, c.sigmas, u0Rel, dec),
      formatLowerRelTerms: (dec) => formatImageContourTerms(xs, c.wl, c.sigmas, l0Rel, dec),
      formatCenterRelTerms: (dec) => formatImageContourTerms(xs, wm, c.sigmas, m0Rel, dec),
      formatHalfAmpTerms: (dec) => formatImageContourTerms(xs, wh, c.sigmas, h0, dec),
    };
  });

  const xSpan = Math.max(xMax - xMin, 1e-6);
  const geom = analyzeStripGeometry(strips, xMin, xMax, y0Val, 240);

  let betaVal;
  if (beta === null || beta === undefined) {
    betaVal = computeAutoHeightScanBeta(geom);
  } else {
    betaVal = Number(beta);
    if (!Number.isFinite(betaVal) || betaVal <= 0) {
      throw new Error("β（切替の鋭さ）には正の数値を入力してください。");
    }
  }

  let omegaVal;
  if (omega === null || omega === undefined) {
    const omegaMin = (Math.PI * 36.0) / xSpan;
    const omegaMax = (Math.PI * 320.0) / xSpan;
    if (!geom.hasStack) {
      omegaVal = Number(Math.max(4.0, Math.min(24.0, omegaMin)).toFixed(2));
    } else {
      const omegaGlobal = (Math.PI * Math.max(42.0, geom.effStack * 12.0)) / xSpan;
      const omegaDetail = geom.narrowWidth ? (Math.PI * 4.0) / geom.narrowWidth : omegaGlobal;
      const autoOmega = Math.max(omegaMin, Math.min(omegaMax, Math.max(omegaGlobal, omegaDetail)));
      omegaVal = Number(autoOmega.toFixed(2));
    }
  } else {
    omegaVal = Number(omega);
    if (!Number.isFinite(omegaVal) || omegaVal <= 0) {
      throw new Error("ω（メッシュ切替）には正の数値を入力してください。");
    }
  }

  let kVal;
  if (k === null || k === undefined) {
    const kMult = geom.hasStack ? Math.max(16.0, Math.round(geom.effStack * 10.0)) : 16.0;
    const cycles = Math.max(180.0, Math.min(20000.0, omegaVal * kMult));
    kVal = Number(cycles.toFixed(1));
  } else {
    kVal = Number(k);
    if (!Number.isFinite(kVal) || kVal <= 0) {
      throw new Error("k は正の数値である必要があります。");
    }
  }

  return buildHeightScanEngine(strips, {
    y0Val,
    omegaVal,
    betaVal,
    kVal,
    xMin,
    xMax,
    useWindow: true,
    isImageMesh: true,
    fillModels: [],
    holeModels: [],
    sigma: Number(medianValue(allSigmas, 0.25).toFixed(4)),
    adaptiveSigma: true,
  });
}

function formatWindowDenomLatex(winA, winB, winAlpha, decimals) {
  const alphaStr = fmtPositiveDenom(winAlpha, decimals);
  const shiftA = formatLinearShift("x", winA, decimals);
  const shiftB = formatLinearShift("x", winB, decimals);
  const argA = shiftA === "x" ? "x" : `(${shiftA})`;
  const argB = shiftB === "x" ? "x" : `(${shiftB})`;
  return `\\left(1+e^{-${alphaStr}${argA}}\\right)\\left(1+e^{${alphaStr}${argB}}\\right)`;
}

function formatWindowExpr(winA, winB, winAlpha, fmt, decimals) {
  if (fmt === "desmos") {
    return `\\frac{1}{${formatWindowDenomLatex(winA, winB, winAlpha, decimals)}}`;
  }
  const alphaStr = fmtPositiveDenom(winAlpha, decimals);
  const shiftA = formatLinearShift("x", winA, decimals);
  const shiftB = formatLinearShift("x", winB, decimals);
  const argA = shiftA === "x" ? "x" : `(${shiftA})`;
  const argB = shiftB === "x" ? "x" : `(${shiftB})`;

  if (fmt === "text") {
    return `(1/((1+e^(-${alphaStr}*${argA}))*(1+e^(${alphaStr}*${argB}))))`;
  }
  return `(1 / ((1 + np.exp(-${alphaStr}*${argA})) * (1 + np.exp(${alphaStr}*${argB}))))`;
}

function formatContourExpr(subModel, which, fmt, decimals, includeY0Outside = true) {
  const sigmas =
    which === "u"
      ? subModel.upperSigmas || subModel.upperX.map(() => subModel.sigma)
      : subModel.lowerSigmas || subModel.lowerX.map(() => subModel.sigma);
  const xs = which === "u" ? subModel.upperX : subModel.lowerX;
  const weights = which === "u" ? subModel.upperWeights : subModel.lowerWeights;
  const sumExpr = formatGaussianSum(xs, weights, sigmas, fmt, decimals);

  const factor = 10 ** decimals;
  const y0Rounded = Math.round(Number(subModel.y0) * factor) / factor;
  const includeY0 = includeY0Outside && Math.abs(y0Rounded) >= 10 ** -decimals;
  const y0Str = fmtNum(y0Rounded, decimals);

  if (sumExpr === "0") {
    return includeY0 ? y0Str : "0";
  }

  let body = sumExpr;
  if (subModel.useWindow) {
    const winExpr = formatWindowExpr(subModel.winA, subModel.winB, subModel.winAlpha, fmt, decimals);
    if (fmt === "desmos") {
      body = `${winExpr}\\left(${sumExpr}\\right)`;
    } else if (fmt === "text") {
      body = `${winExpr}*(${sumExpr})`;
    } else {
      body = `${winExpr} * (${sumExpr})`;
    }
  }

  if (!includeY0) {
    return body;
  }
  if (body.startsWith("-")) {
    return `${y0Str} - ${body.slice(1)}`;
  }
  return `${y0Str} + ${body}`;
}

function formatSwitchExpr(omega, beta, fmt, decimals) {
  const wStr = fmtNum(omega, decimals);
  const bStr = fmtNum(beta, decimals);
  if (fmt === "desmos") {
    return `\\frac{1+\\tanh(${bStr}\\sin(${wStr}x))}{2}`;
  }
  if (fmt === "text") {
    return `((1+tanh(${bStr}*sin(${wStr}*x)))/2)`;
  }
  return `((1 + np.tanh(${bStr}*np.sin(${wStr}*x)))/2)`;
}

function formatMulExpr(a, b, fmt) {
  if (fmt === "desmos") {
    return `${a}${b}`;
  }
  if (fmt === "text") {
    return `${a}*${b}`;
  }
  return `${a} * ${b}`;
}

function wrapParens(expr, fmt) {
  return fmt === "desmos" ? `\\left(${expr}\\right)` : `(${expr})`;
}

function formatSubSumExpr(terms, fmt) {
  if (terms.length === 1) {
    return terms[0];
  }
  return terms.join(fmt === "text" ? "+" : " + ");
}

function formatEffectiveFillExprs(fm, assignedHoles, switchExpr, fmt, decimals, includeY0) {
  const uOut = formatContourExpr(fm.model, "u", fmt, decimals, includeY0);
  const lOut = formatContourExpr(fm.model, "l", fmt, decimals, includeY0);
  if (assignedHoles.length === 0) {
    return { uExpr: uOut, lExpr: lOut };
  }

  const oneMinusS = wrapParens(`1-${switchExpr}`, fmt);
  const sParen = switchExpr;
  const uDiffTerms = [];
  const lDiffTerms = [];

  for (const hm of assignedHoles) {
    const hwExpr = formatWindowExpr(hm.holeWin.winA, hm.holeWin.winB, hm.holeWin.winAlpha, fmt, decimals);
    const lHole = formatContourExpr(hm.model, "l", fmt, decimals, includeY0);
    const uHole = formatContourExpr(hm.model, "u", fmt, decimals, includeY0);

    const uDiff = wrapParens(`${uOut} - ${wrapParens(lHole, fmt)}`, fmt);
    const lDiff = wrapParens(`${uHole} - ${wrapParens(lOut, fmt)}`, fmt);

    uDiffTerms.push(formatMulExpr(formatMulExpr(hwExpr, oneMinusS, fmt), uDiff, fmt));
    lDiffTerms.push(formatMulExpr(formatMulExpr(hwExpr, sParen, fmt), lDiff, fmt));
  }

  const uExpr = `${uOut} - ${formatSubSumExpr(uDiffTerms, fmt)}`;
  const lExpr = `${lOut} + ${formatSubSumExpr(lDiffTerms, fmt)}`;
  return { uExpr, lExpr };
}

function buildHeightScanMeta(model, fmt, decimals) {
  const factor = 10 ** decimals;
  const wStr = fmtNum(model.omega, decimals);
  const yTopRelRounded = Math.round(Number(model.yTopRel) * factor) / factor;
  const yTopRelStr = fmtNum(yTopRelRounded, decimals);
  const ySpanStr = fmtPositiveDenom(model.ySpan, decimals);
  const csStr = fmtPositiveDenom(model.scaleCs, decimals);

  let scanExpr;
  if (fmt === "desmos") {
    scanExpr = `\\frac{1-\\cos\\left(${wStr}x\\right)}{2}`;
  } else if (fmt === "text") {
    scanExpr = `((1-cos(${wStr}*x))/2)`;
  } else {
    scanExpr = `((1 - np.cos(${wStr}*x))/2)`;
  }

  const spanTerm = ySpanStr === "1" ? scanExpr : formatMulExpr(ySpanStr, scanExpr, fmt);
  const yScanExpr =
    Math.abs(yTopRelRounded) < 0.5 * (10 ** -decimals) ? `-${spanTerm}` : `${yTopRelStr} - ${spanTerm}`;
  const y0Rounded = Math.round(Number(model.y0) * factor) / factor;
  const includeY0 = Math.abs(y0Rounded) >= 10 ** -decimals;
  const y0Prefix = includeY0 ? `${fmtNum(y0Rounded, decimals)} + ` : "";

  return {
    csStr,
    yScanExpr,
    y0Prefix,
    deltaStr: model.deltaStr || HEIGHT_SCAN_DELTA_STR,
    joiner: fmt === "text" ? "+" : " + ",
  };
}

function resolveStripCenterHalfExpr(s, fmt, decimals) {
  const uRelExpr = s.formatUpperRel(fmt, decimals);
  const lRelExpr = s.formatLowerRel(fmt, decimals);
  if (typeof s.formatCenterRel === "function" && typeof s.formatHalfAmp === "function") {
    return {
      ycRelExpr: s.formatCenterRel(fmt, decimals),
      halfAmpExpr: s.formatHalfAmp(fmt, decimals),
      uRelExpr,
      lRelExpr,
    };
  }
  if (uRelExpr === "0" && lRelExpr === "0") {
    return { ycRelExpr: "0", halfAmpExpr: "0", uRelExpr, lRelExpr };
  }
  const lRelSafe = lRelExpr.startsWith("-") ? wrapParens(lRelExpr, fmt) : lRelExpr;
  const lRelSubParen = wrapParens(lRelExpr, fmt);
  if (fmt === "desmos") {
    return {
      ycRelExpr: `0.5\\left(${uRelExpr} + ${lRelSafe}\\right)`,
      halfAmpExpr: `0.5\\left(${uRelExpr} - ${lRelSubParen}\\right)`,
      uRelExpr,
      lRelExpr,
    };
  }
  return {
    ycRelExpr: `0.5*(${uRelExpr} + ${lRelSafe})`,
    halfAmpExpr: `0.5*(${uRelExpr} - ${lRelSubParen})`,
    uRelExpr,
    lRelExpr,
  };
}

export function formatMeshFormulaParts(model, fmt = "desmos", decimals = 4, target = "f") {
  if (fmt !== "desmos" && fmt !== "text" && fmt !== "python") {
    throw new Error(`未対応の出力形式です: ${fmt}`);
  }
  if (target !== "f" && target !== "u" && target !== "l") {
    throw new Error(`未対応の対象関数です: ${target}`);
  }
  if (!model || !model.isMesh || model.meshMode !== "height-scan" || target !== "f") {
    return [
      {
        id: target,
        label: target === "f" ? "y = f(x)" : `${target.toUpperCase()}(x)`,
        formula: formatMeshFormula(model, fmt, decimals, target, { useHelpers: false }),
        isFinal: true,
      },
    ];
  }

  const { csStr, yScanExpr, y0Prefix, deltaStr, joiner } = buildHeightScanMeta(model, fmt, decimals);
  const parts = [];
  const qHelperNames = [];
  const qSqHelperNames = [];
  const mProdHelperNames = [];
  const aProdHelperNames = [];

  parts.push({
    id: "s",
    label: fmt === "desmos" ? "s(x,u)" : fmt === "python" ? "s" : "s(x)",
    formula:
      fmt === "desmos"
        ? `s\\left(x,u\\right) = ${yScanExpr}`
        : fmt === "text"
          ? `s(x) = ${yScanExpr}`
          : `s = ${yScanExpr}`,
    isFinal: false,
  });

  for (let sIdx = 0; sIdx < model.strips.length; sIdx++) {
    const s = model.strips[sIdx];
    const cellNum = sIdx + 1;
    const winExpr = formatWindowExpr(s.a, s.b, s.winAlpha, fmt, decimals);
    const { ycRelExpr, halfAmpExpr } = resolveStripCenterHalfExpr(s, fmt, decimals);

    if (fmt === "desmos") {
      parts.push({
        id: `m${cellNum}`,
        label: `m${cellNum}(x,u)`,
        formula: `m_{${cellNum}}\\left(x,u\\right) = ${ycRelExpr}`,
        isFinal: false,
      });
      parts.push({
        id: `h${cellNum}`,
        label: `h${cellNum}(x,u)`,
        formula: `h_{${cellNum}}\\left(x,u\\right) = ${halfAmpExpr}`,
        isFinal: false,
      });
      const dHelp = formatMulExpr(
        csStr,
        `\\left(m_{${cellNum}}\\left(x,u\\right) - s\\left(x,u\\right)\\right)`,
        fmt,
      );
      parts.push({
        id: `q${cellNum}`,
        label: `q${cellNum}(x,u)`,
        formula: `q_{${cellNum}}\\left(x,u\\right) = \\frac{${winExpr}}{\\left(1+\\left(${dHelp}\\right)^{2}\\right)^{${HEIGHT_SCAN_POWER}}}`,
        isFinal: false,
      });
      const qRef = `q_{${cellNum}}\\left(x,u\\right)`;
      qHelperNames.push(qRef);
      qSqHelperNames.push(`${qRef}^{2}`);
      mProdHelperNames.push(`${qRef}m_{${cellNum}}\\left(x,u\\right)`);
      aProdHelperNames.push(`${qRef}h_{${cellNum}}\\left(x,u\\right)`);
    } else if (fmt === "text") {
      parts.push({
        id: `m${cellNum}`,
        label: `m${cellNum}(x)`,
        formula: `m${cellNum}(x) = ${ycRelExpr}`,
        isFinal: false,
      });
      parts.push({
        id: `h${cellNum}`,
        label: `h${cellNum}(x)`,
        formula: `h${cellNum}(x) = ${halfAmpExpr}`,
        isFinal: false,
      });
      const dHelp = `${csStr}*(m${cellNum}(x) - s(x))`;
      parts.push({
        id: `q${cellNum}`,
        label: `q${cellNum}(x)`,
        formula: `q${cellNum}(x) = ${winExpr}/((1+(${dHelp})^2)^${HEIGHT_SCAN_POWER})`,
        isFinal: false,
      });
      const qRef = `q${cellNum}(x)`;
      qHelperNames.push(qRef);
      qSqHelperNames.push(`(${qRef}^2)`);
      mProdHelperNames.push(`${qRef}*m${cellNum}(x)`);
      aProdHelperNames.push(`${qRef}*h${cellNum}(x)`);
    } else {
      parts.push({
        id: `m${cellNum}`,
        label: `m${cellNum}`,
        formula: `m${cellNum} = ${ycRelExpr}`,
        isFinal: false,
      });
      parts.push({
        id: `h${cellNum}`,
        label: `h${cellNum}`,
        formula: `h${cellNum} = ${halfAmpExpr}`,
        isFinal: false,
      });
      const dHelp = `${csStr} * (m${cellNum} - s)`;
      parts.push({
        id: `q${cellNum}`,
        label: `q${cellNum}`,
        formula: `q${cellNum} = ${winExpr} / ((1 + (${dHelp})**2)**${HEIGHT_SCAN_POWER})`,
        isFinal: false,
      });
      const qRef = `q${cellNum}`;
      qHelperNames.push(qRef);
      qSqHelperNames.push(`(${qRef}**2)`);
      mProdHelperNames.push(`${qRef} * m${cellNum}`);
      aProdHelperNames.push(`${qRef} * h${cellNum}`);
    }
  }

  const pPow = model.purityPower || HEIGHT_SCAN_PURITY_POWER;
  const kStr = fmtNum(model.k, decimals);
  if (fmt === "desmos") {
    parts.push({
      id: "Q",
      label: "Q(x,u)",
      formula: `Q\\left(x,u\\right) = ${qHelperNames.join(joiner)} + ${deltaStr}`,
      isFinal: false,
    });
    parts.push({
      id: "M",
      label: "M(x,u)",
      formula: `M\\left(x,u\\right) = ${mProdHelperNames.join(joiner)}`,
      isFinal: false,
    });
    parts.push({
      id: "A",
      label: "A(x,u)",
      formula: `A\\left(x,u\\right) = ${aProdHelperNames.join(joiner)}`,
      isFinal: false,
    });
    parts.push({
      id: "P",
      label: "P(x,u)",
      formula: `P\\left(x,u\\right) = \\left(\\frac{${qSqHelperNames.join(joiner)}}{Q\\left(x,u\\right)^{2}}\\right)^{${pPow}}`,
      isFinal: false,
    });
    parts.push({
      id: "y",
      label: "y = f(x)",
      formula: `y = ${y0Prefix}\\frac{M\\left(x,0\\right) + A\\left(x,0\\right)P\\left(x,0\\right)\\sin\\left(${kStr}x\\right)}{Q\\left(x,0\\right)}`,
      isFinal: true,
    });
  } else if (fmt === "text") {
    parts.push({
      id: "Q",
      label: "Q(x)",
      formula: `Q(x) = ${qHelperNames.join(joiner)}+${deltaStr}`,
      isFinal: false,
    });
    parts.push({
      id: "M",
      label: "M(x)",
      formula: `M(x) = ${mProdHelperNames.join(joiner)}`,
      isFinal: false,
    });
    parts.push({
      id: "A",
      label: "A(x)",
      formula: `A(x) = ${aProdHelperNames.join(joiner)}`,
      isFinal: false,
    });
    parts.push({
      id: "P",
      label: "P(x)",
      formula: `P(x) = ((${qSqHelperNames.join(joiner)})/(Q(x)^2))^${pPow}`,
      isFinal: false,
    });
    parts.push({
      id: "y",
      label: "y = f(x)",
      formula: `y = ${y0Prefix}(M(x) + A(x)*P(x)*sin(${kStr}*x))/Q(x)`,
      isFinal: true,
    });
  } else {
    parts.push({
      id: "Q",
      label: "Q",
      formula: `Q = ${qHelperNames.join(joiner)} + ${deltaStr}`,
      isFinal: false,
    });
    parts.push({
      id: "M",
      label: "M",
      formula: `M = ${mProdHelperNames.join(joiner)}`,
      isFinal: false,
    });
    parts.push({
      id: "A",
      label: "A",
      formula: `A = ${aProdHelperNames.join(joiner)}`,
      isFinal: false,
    });
    parts.push({
      id: "P",
      label: "P",
      formula: `P = ((${qSqHelperNames.join(joiner)}) / (Q**2))**${pPow}`,
      isFinal: false,
    });
    parts.push({
      id: "y",
      label: "y",
      formula: `y = ${y0Prefix}(M + A * P * np.sin(${kStr}*x)) / Q`,
      isFinal: true,
    });
  }
  return parts;
}

function splitTopLevelLatexSum(expr) {
  const s = String(expr || "").trim();
  if (!s || s === "0") return [];
  const terms = [];
  let depthBrace = 0;
  let depthParen = 0;
  let termStart = 0;
  let currentNeg = false;
  let i = 0;

  if (s[0] === "-") {
    currentNeg = true;
    i = 1;
    while (i < s.length && s[i] === " ") i++;
    termStart = i;
  } else if (s[0] === "+") {
    i = 1;
    while (i < s.length && s[i] === " ") i++;
    termStart = i;
  }

  for (; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && (s.startsWith("\\left", i) || s.startsWith("\\right", i))) {
      if (s.startsWith("\\left", i)) {
        i += 4;
      } else {
        i += 5;
      }
      continue;
    }
    if (ch === "{") depthBrace++;
    else if (ch === "}") depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === "(") depthParen++;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (depthBrace === 0 && depthParen === 0 && (ch === "+" || ch === "-")) {
      const part = s.slice(termStart, i).trim();
      if (part) terms.push({ isNeg: currentNeg, text: part });
      currentNeg = ch === "-";
      let next = i + 1;
      while (next < s.length && s[next] === " ") next++;
      termStart = next;
      i = next - 1;
    }
  }
  const tail = s.slice(termStart).trim();
  if (tail) terms.push({ isNeg: currentNeg, text: tail });
  return terms;
}

function formatSignedLatexTermsAligned(terms, termsPerLine = 3, contIndent = "  &\\quad ") {
  if (!terms || terms.length === 0) {
    return "0";
  }
  const perLine = Math.max(1, Math.floor(termsPerLine));
  const lines = [];
  for (let start = 0; start < terms.length; start += perLine) {
    const slice = terms.slice(start, start + perLine);
    if (start === 0) {
      lines.push(
        slice
          .map((t, idx) =>
            idx === 0 ? (t.isNeg ? `-${t.text}` : t.text) : t.isNeg ? ` - ${t.text}` : ` + ${t.text}`,
          )
          .join(""),
      );
    } else {
      lines.push(
        contIndent + slice.map((t) => (t.isNeg ? `- ${t.text}` : `+ ${t.text}`)).join(" "),
      );
    }
  }
  return lines.join(" \\\\\n");
}

function formatLatexItemsAligned(items, itemsPerLine = 3, contIndent = "  &\\quad ", firstIndent = "") {
  if (!items || items.length === 0) {
    return "0";
  }
  const perLine = Math.max(1, Math.floor(itemsPerLine));
  const lines = [];
  for (let start = 0; start < items.length; start += perLine) {
    const slice = items.slice(start, start + perLine);
    if (start === 0) {
      lines.push(`${firstIndent}${slice.join(" + ")}`);
    } else {
      lines.push(`${contIndent}+ ${slice.join(" + ")}`);
    }
  }
  return lines.join(" \\\\\n");
}

function resolveMarkdownStripTerms(strip, which, decimals) {
  if (which === "yc" && typeof strip.formatCenterRelTerms === "function") {
    return strip.formatCenterRelTerms(decimals);
  }
  if (which === "half" && typeof strip.formatHalfAmpTerms === "function") {
    return strip.formatHalfAmpTerms(decimals);
  }
  if (which === "u" && typeof strip.formatUpperRelTerms === "function") {
    return strip.formatUpperRelTerms(decimals);
  }
  if (which === "l" && typeof strip.formatLowerRelTerms === "function") {
    return strip.formatLowerRelTerms(decimals);
  }
  if (which === "yc" || which === "half") {
    const { ycRelExpr, halfAmpExpr } = resolveStripCenterHalfExpr(strip, "desmos", decimals);
    return splitTopLevelLatexSum(which === "yc" ? ycRelExpr : halfAmpExpr);
  }
  const raw = which === "u" ? strip.formatUpperRel("desmos", decimals) : strip.formatLowerRel("desmos", decimals);
  return splitTopLevelLatexSum(raw);
}

function wrapMarkdownParenBlock(innerAligned) {
  if (!innerAligned.includes("\n")) {
    return `\\bigl(${innerAligned}\\bigr)`;
  }
  return `\\bigl(\n    ${innerAligned.replace(/\n/g, "\n    ")}\n  \\bigr)`;
}

export function formatMarkdownFormula(model, decimals = 4, target = "f", options = {}) {
  const { useHelpers = false, title = null, termsPerLine = 3 } = options || {};
  if (target !== "f" && target !== "u" && target !== "l") {
    throw new Error(`未対応の対象関数です: ${target}`);
  }

  const targetSym = target === "f" ? "f(x)" : `${target.toUpperCase()}(x)`;
  const heading = title ? `# ${title}（ $y = ${targetSym}$ ）` : `# 塗り絵関数 $y = ${targetSym}$`;
  const lines = [heading, ""];

  const kStr = fmtNum(model.k, decimals);
  const y0Factor = 10 ** decimals;
  const y0Rounded = Math.round(Number(model.y0) * y0Factor) / y0Factor;
  const y0Str = fmtNum(y0Rounded, decimals);
  const includeY0 = Math.abs(y0Rounded) >= 10 ** -decimals;
  const y0Prefix = includeY0 ? `${y0Str} + ` : "";

  if (!model || !model.isMesh) {
    lines.push(`- 出力方式: 単一セル 1 本数式`);
    lines.push(`- パラメータ: $k = ${kStr}$ , $y_0 = ${y0Str}$`);
    lines.push("");

    const upperSigmas = model.upperSigmas || model.upperX.map(() => model.sigma);
    const lowerSigmas = model.lowerSigmas || model.lowerX.map(() => model.sigma);
    const uTerms = formatGaussianTerms(model.upperX, model.upperWeights, upperSigmas, "desmos", decimals).map(
      (t) => ({ isNeg: t.isNeg, text: t.body }),
    );
    const lTerms = formatGaussianTerms(model.lowerX, model.lowerWeights, lowerSigmas, "desmos", decimals).map(
      (t) => ({ isNeg: t.isNeg, text: t.body }),
    );
    const uAligned = formatSignedLatexTermsAligned(uTerms, termsPerLine, "    &\\qquad ");
    const lAligned = formatSignedLatexTermsAligned(lTerms, termsPerLine, "    &\\qquad ");

    let bodyAligned;
    if (target === "u") {
      bodyAligned = uAligned;
    } else if (target === "l") {
      bodyAligned = lAligned;
    } else {
      bodyAligned = [
        `\\frac{1+\\sin(${kStr}x)}{2}\\Bigl(`,
        `    ${uAligned} \\\\`,
        `  &\\quad \\Bigr) + \\frac{1-\\sin(${kStr}x)}{2}\\Bigl(`,
        `    ${lAligned}`,
        `  \\Bigr)`,
      ].join("\n");
    }

    if (!model.useWindow) {
      if (!includeY0) {
        lines.push("$$", "\\begin{aligned}", `y &= ${bodyAligned}`, "\\end{aligned}", "$$");
      } else {
        lines.push(
          "$$",
          "\\begin{aligned}",
          `y &= ${y0Str} + \\Bigl[`,
          `    ${bodyAligned}`,
          "  \\Bigr]",
          "\\end{aligned}",
          "$$",
        );
      }
      return lines.join("\n");
    }

    const winDenom = formatWindowDenomLatex(model.winA, model.winB, model.winAlpha, decimals);
    lines.push(
      "$$",
      "\\begin{aligned}",
      `y &= ${y0Prefix}\\frac{1}{${winDenom}} \\Bigl[`,
      `    ${bodyAligned}`,
      "  \\Bigr]",
      "\\end{aligned}",
      "$$",
    );
    return lines.join("\n");
  }

  if (model.meshMode === "height-scan") {
    const wStr = fmtNum(model.omega, decimals);
    const bStr = fmtNum(model.beta, decimals);
    lines.push(
      `- 出力方式: ${useHelpers && target === "f" ? "補助式あり（軽量・段階表記）" : "1 本数式（改行整形）"}`,
    );
    lines.push(`- セル数: ${model.stripCount}`);
    lines.push(
      `- パラメータ: $k = ${kStr}$ , $\\omega = ${wStr}$ , $\\beta = ${bStr}$ , $y_0 = ${y0Str}$`,
    );
    lines.push("");

    const { csStr, yScanExpr, deltaStr } = buildHeightScanMeta(model, "desmos", decimals);

    if (useHelpers && target === "f") {
      lines.push("## 1. 縦スキャン関数", "");
      lines.push("$$", `s(x) = ${yScanExpr}`, "$$", "");
      lines.push("## 2. 各セルの輪郭・重み", "");

      const qNames = [];
      const qSqNames = [];
      const mProdNames = [];
      const aProdNames = [];

      for (let sIdx = 0; sIdx < model.strips.length; sIdx++) {
        const s = model.strips[sIdx];
        const cellNum = sIdx + 1;
        const aStr = fmtNum(s.a, decimals);
        const bStrCell = fmtNum(s.b, decimals);
        const winDenom = formatWindowDenomLatex(s.a, s.b, s.winAlpha, decimals);
        const mTerms = resolveMarkdownStripTerms(s, "yc", decimals);
        const hTerms = resolveMarkdownStripTerms(s, "half", decimals);
        const mAligned = formatSignedLatexTermsAligned(mTerms, termsPerLine, "  &\\quad ");
        const hAligned = formatSignedLatexTermsAligned(hTerms, termsPerLine, "  &\\quad ");

        lines.push(`### セル ${cellNum}（ $x \\in [${aStr}, ${bStrCell}]$ ）`, "");
        lines.push(
          "$$",
          "\\begin{aligned}",
          `m_{${cellNum}}(x) &= ${mAligned} \\\\`,
          `h_{${cellNum}}(x) &= ${hAligned} \\\\`,
          `q_{${cellNum}}(x) &= \\frac{1}{${winDenom}\\left(1+\\left(${csStr}\\left(m_{${cellNum}}(x)-s(x)\\right)\\right)^{2}\\right)^{${HEIGHT_SCAN_POWER}}}`,
          "\\end{aligned}",
          "$$",
          "",
        );

        const qRef = `q_{${cellNum}}(x)`;
        qNames.push(qRef);
        qSqNames.push(`${qRef}^{2}`);
        mProdNames.push(`${qRef} m_{${cellNum}}(x)`);
        aProdNames.push(`${qRef} h_{${cellNum}}(x)`);
      }

      const pPow = model.purityPower || HEIGHT_SCAN_PURITY_POWER;
      const qAligned = formatLatexItemsAligned(qNames, 4, "  &\\quad ");
      const mSumAligned = formatLatexItemsAligned(mProdNames, 3, "  &\\quad ");
      const aSumAligned = formatLatexItemsAligned(aProdNames, 3, "  &\\quad ");
      const pAligned =
        qSqNames.length <= 4
          ? `\\left(\\frac{${qSqNames.join(" + ")}}{Q(x)^{2}}\\right)^{${pPow}}`
          : `\\frac{1}{Q(x)^{${2 * pPow}}} \\Bigl(\n${formatLatexItemsAligned(qSqNames, 4, "    &\\qquad ", "    ")}\n  \\Bigr)^{${pPow}}`;

      lines.push("## 3. 合成関数と最終式", "");
      lines.push(
        "$$",
        "\\begin{aligned}",
        `Q(x) &= ${qAligned} + ${deltaStr} \\\\`,
        `M(x) &= ${mSumAligned} \\\\`,
        `A(x) &= ${aSumAligned} \\\\`,
        `P(x) &= ${pAligned} \\\\`,
        `y &= ${y0Prefix}\\frac{M(x) + A(x) P(x) \\sin\\left(${kStr}x\\right)}{Q(x)}`,
        "\\end{aligned}",
        "$$",
      );
      return lines.join("\n");
    }

    // 1-formula mode (height-scan without helper definitions)
    const headingTitle = target === "f" ? "## 1 本数式" : `## ${target.toUpperCase()}(x) の式`;
    lines.push(headingTitle, "");

    const qInlineTerms = [];
    const q2InlineTerms = [];
    const mProdInlineTerms = [];
    const aProdInlineTerms = [];
    const uProdInlineTerms = [];
    const lProdInlineTerms = [];

    for (let sIdx = 0; sIdx < model.strips.length; sIdx++) {
      const s = model.strips[sIdx];
      const winDenom = formatWindowDenomLatex(s.a, s.b, s.winAlpha, decimals);
      const mTerms = resolveMarkdownStripTerms(s, "yc", decimals);
      const mAligned = formatSignedLatexTermsAligned(mTerms, termsPerLine, "  &\\qquad ");
      const mWrapped = wrapMarkdownParenBlock(mAligned);
      const cauchyFactor = `\\Bigl(1 + \\bigl(${csStr} \\cdot \\bigl(${mWrapped} - \\bigl(${yScanExpr}\\bigr)\\bigr)\\bigr)^{2}\\Bigr)^{-${HEIGHT_SCAN_POWER}}`;
      const qInline = `\\frac{1}{${winDenom}} ${cauchyFactor}`;

      qInlineTerms.push(qInline);
      q2InlineTerms.push(`\\Bigl(${qInline}\\Bigr)^{2}`);

      if (target === "f") {
        const hTerms = resolveMarkdownStripTerms(s, "half", decimals);
        const hAligned = formatSignedLatexTermsAligned(hTerms, termsPerLine, "  &\\qquad ");
        const hWrapped = wrapMarkdownParenBlock(hAligned);
        mProdInlineTerms.push(`${qInline} \\cdot ${mWrapped}`);
        aProdInlineTerms.push(`${qInline} \\cdot ${hWrapped}`);
      } else if (target === "u") {
        const uTerms = resolveMarkdownStripTerms(s, "u", decimals);
        const uAligned = formatSignedLatexTermsAligned(uTerms, termsPerLine, "  &\\qquad ");
        uProdInlineTerms.push(`${qInline} \\cdot ${wrapMarkdownParenBlock(uAligned)}`);
      } else {
        const lTerms = resolveMarkdownStripTerms(s, "l", decimals);
        const lAligned = formatSignedLatexTermsAligned(lTerms, termsPerLine, "  &\\qquad ");
        lProdInlineTerms.push(`${qInline} \\cdot ${wrapMarkdownParenBlock(lAligned)}`);
      }
    }

    const qDenomBlock = [
      "\\Bigl[",
      `    ${qInlineTerms.join(" \\\\\n    &\\qquad + ")} + ${deltaStr}`,
      "  \\Bigr]",
    ].join("\n");

    if (target === "u" || target === "l") {
      const numTerms = target === "u" ? uProdInlineTerms : lProdInlineTerms;
      lines.push(
        "$$",
        "\\begin{aligned}",
        `y &= ${y0Prefix}\\Bigl[`,
        `    ${numTerms.join(" \\\\\n    &\\qquad + ")}`,
        `  \\Bigr] \\cdot ${qDenomBlock}^{-1}`,
        "\\end{aligned}",
        "$$",
      );
      return lines.join("\n");
    }

    const pPow = model.purityPower || HEIGHT_SCAN_PURITY_POWER;
    lines.push(
      "$$",
      "\\begin{aligned}",
      `y &= ${y0Prefix}\\Bigl[`,
      `    ${mProdInlineTerms.join(" \\\\\n    &\\qquad + ")} \\\\`,
      `  &\\quad + \\Bigl(`,
      `    ${aProdInlineTerms.join(" \\\\\n    &\\qquad + ")}`,
      `  \\Bigr) \\\\`,
      `  &\\quad \\cdot \\Bigl(`,
      `    ${q2InlineTerms.join(" \\\\\n    &\\qquad + ")}`,
      `  \\Bigr)^{${pPow}} ${qDenomBlock}^{-${2 * pPow}} \\sin\\left(${kStr}x\\right)`,
      `  \\Bigr] \\cdot ${qDenomBlock}^{-1}`,
      "\\end{aligned}",
      "$$",
    );
    return lines.join("\n");
  }

  // Fallback for "holes" meshMode
  const wStr = fmtNum(model.omega, decimals);
  const bStr = fmtNum(model.beta, decimals);
  lines.push(`- 出力方式: 穴切り抜き 1 本数式（改行整形）`);
  lines.push(`- パラメータ: $k = ${kStr}$ , $\\omega = ${wStr}$ , $\\beta = ${bStr}$ , $y_0 = ${y0Str}$`);
  lines.push("");

  const switchExpr = formatSwitchExpr(model.omega, model.beta, "desmos", decimals);
  const { uExpr, lExpr } = formatEffectiveFillExprs(
    model.fillModels[0],
    model.holeModels,
    switchExpr,
    "desmos",
    decimals,
    true,
  );
  const uAligned = formatSignedLatexTermsAligned(splitTopLevelLatexSum(uExpr), termsPerLine, "    &\\qquad ");
  const lAligned = formatSignedLatexTermsAligned(splitTopLevelLatexSum(lExpr), termsPerLine, "    &\\qquad ");

  if (target === "u" || target === "l") {
    lines.push(
      "$$",
      "\\begin{aligned}",
      `y &= ${target === "u" ? uAligned : lAligned}`,
      "\\end{aligned}",
      "$$",
    );
    return lines.join("\n");
  }

  lines.push(
    "$$",
    "\\begin{aligned}",
    `y &= \\frac{1+\\sin(${kStr}x)}{2}\\Bigl(`,
    `    ${uAligned} \\\\`,
    `  &\\quad \\Bigr) + \\frac{1-\\sin(${kStr}x)}{2}\\Bigl(`,
    `    ${lAligned}`,
    `  \\Bigr)`,
    "\\end{aligned}",
    "$$",
  );
  return lines.join("\n");
}

export function formatMeshFormula(model, fmt = "desmos", decimals = 4, target = "f", options = {}) {
  const { useHelpers = false } = options || {};
  if (fmt === "markdown") {
    return formatMarkdownFormula(model, decimals, target, options);
  }
  if (fmt !== "desmos" && fmt !== "text" && fmt !== "python") {
    throw new Error(`未対応の出力形式です: ${fmt}`);
  }
  if (target !== "f" && target !== "u" && target !== "l") {
    throw new Error(`未対応の対象関数です: ${target}`);
  }
  if (!model || !model.isMesh) {
    return formatFormula(model, fmt, decimals, target);
  }

  let uEffExpr;
  let lEffExpr;

  if (model.meshMode === "holes") {
    const switchExpr = formatSwitchExpr(model.omega, model.beta, fmt, decimals);
    ({ uExpr: uEffExpr, lExpr: lEffExpr } = formatEffectiveFillExprs(
      model.fillModels[0],
      model.holeModels,
      switchExpr,
      fmt,
      decimals,
      true,
    ));
  } else if (model.meshMode === "height-scan") {
    if (target === "f" && useHelpers) {
      return formatMeshFormulaParts(model, fmt, decimals, target)
        .map((part) => part.formula)
        .join("\n");
    }

    const { csStr, yScanExpr, y0Prefix, deltaStr, joiner } = buildHeightScanMeta(model, fmt, decimals);
    const yScanParen = wrapParens(yScanExpr, fmt);

    const qTerms = [];
    const q2Terms = [];
    const uNumTerms = [];
    const lNumTerms = [];
    const mNumTerms = [];
    const aNumTerms = [];

    for (let sIdx = 0; sIdx < model.strips.length; sIdx++) {
      const s = model.strips[sIdx];
      const winExpr = formatWindowExpr(s.a, s.b, s.winAlpha, fmt, decimals);
      const { ycRelExpr, halfAmpExpr, uRelExpr, lRelExpr } = resolveStripCenterHalfExpr(s, fmt, decimals);

      const dExpr = formatMulExpr(csStr, wrapParens(`${ycRelExpr} - ${yScanParen}`, fmt), fmt);
      let qExpr;
      let q2Expr;
      if (fmt === "desmos") {
        qExpr = `\\frac{${winExpr}}{\\left(1+\\left(${dExpr}\\right)^{2}\\right)^{${HEIGHT_SCAN_POWER}}}`;
        q2Expr = `\\left(${qExpr}\\right)^{2}`;
      } else if (fmt === "text") {
        qExpr = `(${winExpr}/((1+(${dExpr})^2)^${HEIGHT_SCAN_POWER}))`;
        q2Expr = `(${qExpr})^2`;
      } else {
        qExpr = `(${winExpr}/((1+(${dExpr})**2)**${HEIGHT_SCAN_POWER}))`;
        q2Expr = `(${qExpr})**2`;
      }

      qTerms.push(qExpr);
      q2Terms.push(q2Expr);
      uNumTerms.push(formatMulExpr(qExpr, wrapParens(uRelExpr, fmt), fmt));
      lNumTerms.push(formatMulExpr(qExpr, wrapParens(lRelExpr, fmt), fmt));
      mNumTerms.push(formatMulExpr(qExpr, wrapParens(ycRelExpr, fmt), fmt));
      aNumTerms.push(formatMulExpr(qExpr, wrapParens(halfAmpExpr, fmt), fmt));
    }

    const qDenom = `${qTerms.join(joiner)} + ${deltaStr}`;

    const uNum = uNumTerms.join(joiner);
    const lNum = lNumTerms.join(joiner);

    if (fmt === "desmos") {
      uEffExpr = `${y0Prefix}\\frac{${uNum}}{${qDenom}}`;
      lEffExpr = `${y0Prefix}\\frac{${lNum}}{${qDenom}}`;
    } else {
      uEffExpr = `${y0Prefix}(${uNum})/(${qDenom})`;
      lEffExpr = `${y0Prefix}(${lNum})/(${qDenom})`;
    }

    if (target === "f") {
      const mNum = mNumTerms.join(joiner);
      const aNum = aNumTerms.join(joiner);
      const q2Sum = q2Terms.join(joiner);
      const pPow = model.purityPower || HEIGHT_SCAN_PURITY_POWER;
      const kStr = fmtNum(model.k, decimals);

      let purityDampExpr;
      if (fmt === "desmos") {
        purityDampExpr = `\\left(\\frac{${q2Sum}}{\\left(${qDenom}\\right)^{2}}\\right)^{${pPow}}`;
        return `y = ${y0Prefix}\\frac{${mNum} + \\left(${aNum}\\right)${purityDampExpr}\\sin(${kStr}x)}{${qDenom}}`;
      }
      if (fmt === "text") {
        purityDampExpr = `(((${q2Sum})/((${qDenom})^2))^${pPow})`;
        return `y = ${y0Prefix}((${mNum}) + (${aNum})*${purityDampExpr}*sin(${kStr}*x))/(${qDenom})`;
      }
      purityDampExpr = `(((${q2Sum})/((${qDenom})**2))**${pPow})`;
      return `y = ${y0Prefix}((${mNum}) + (${aNum}) * ${purityDampExpr} * np.sin(${kStr}*x)) / (${qDenom})`;
    }
  } else {
    throw new Error(`未対応のメッシュモードです: ${model.meshMode}`);
  }

  if (target === "u") {
    return `y = ${uEffExpr}`;
  }
  if (target === "l") {
    return `y = ${lEffExpr}`;
  }

  const kStr = fmtNum(model.k, decimals);
  if (fmt === "desmos") {
    return `y = \\frac{1+\\sin(${kStr}x)}{2}\\left(${uEffExpr}\\right) + \\frac{1-\\sin(${kStr}x)}{2}\\left(${lEffExpr}\\right)`;
  }
  if (fmt === "text") {
    return `y = ((1+sin(${kStr}*x))/2)*(${uEffExpr}) + ((1-sin(${kStr}*x))/2)*(${lEffExpr})`;
  }
  return `y = ((1 + np.sin(${kStr}*x))/2) * (${uEffExpr}) + ((1 - np.sin(${kStr}*x))/2) * (${lEffExpr})`;
}
