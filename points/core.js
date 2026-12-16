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

function formatGaussianSum(centers, weights, sigmas, fmt, decimals) {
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
