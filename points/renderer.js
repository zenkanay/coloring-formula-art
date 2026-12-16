import {
  buildColoringModel,
  createHistory,
  estimateK,
  findExtremeIndices,
  formatFormula,
  getPointsCenter,
  getPointsSize,
  movePointsCenterTo,
  parsePointsText,
  resizePointsTo,
  scalePoints,
  shiftPoints,
  splitPointsByCurve,
} from "./core.js";

const canvas = document.getElementById("plot-canvas");
const canvasWrap = document.getElementById("canvas-wrap");
const plotLegend = document.getElementById("plot-legend");
const ctx = canvas.getContext("2d");

const modeRadios = document.querySelectorAll('input[name="mode"]');
const btnImport = document.getElementById("btn-import");
const btnUndo = document.getElementById("btn-undo");
const btnRedo = document.getElementById("btn-redo");
const btnResetView = document.getElementById("btn-reset-view");
const btnClear = document.getElementById("btn-clear");

const inputSigma = document.getElementById("input-sigma");
const chkAutoSigma = document.getElementById("chk-auto-sigma");
const inputK = document.getElementById("input-k");
const chkAutoK = document.getElementById("chk-auto-k");
const inputY0 = document.getElementById("input-y0");
const btnY0ExtremeAvg = document.getElementById("btn-y0-extreme-avg");
const chkWindow = document.getElementById("chk-window");
const selectEndpointMode = document.getElementById("select-endpoint-mode");
const inputCenterX = document.getElementById("input-center-x");
const inputCenterY = document.getElementById("input-center-y");
const inputSizeW = document.getElementById("input-size-w");
const inputSizeH = document.getElementById("input-size-h");
const chkLockAspect = document.getElementById("chk-lock-aspect");
const selectFormat = document.getElementById("select-format");
const btnGenerate = document.getElementById("btn-generate");
const btnCopy = document.getElementById("btn-copy");

const formulaOutput = document.getElementById("formula-output");
const formulaTabs = document.querySelectorAll(".formula-tab");
const statusBar = document.getElementById("status-bar");

// Import modal elements
const importModal = document.getElementById("import-modal");
const btnModalClose = document.getElementById("btn-modal-close");
const btnOpenFile = document.getElementById("btn-open-file");
const fileInputFallback = document.getElementById("file-input-fallback");
const importTextarea = document.getElementById("import-textarea");
const importError = document.getElementById("import-error");
const btnImportCancel = document.getElementById("btn-import-cancel");
const btnImportSubmit = document.getElementById("btn-import-submit");

const state = {
  points: [],
  splitResult: null,
  modelResult: null,
  lastRawCurve: null,
  formulaTarget: "f",
  formulaText: "",
  mode: "add",
  endpointMode: selectEndpointMode.value,
  useWindow: chkWindow.checked,
  y0Value: inputY0.value,
  centerX: 0,
  centerY: 0,
  pixelsPerUnit: 25,
  hasInitializedView: false,
  canvasWidth: 800,
  canvasHeight: 500,
  isDraggingCurve: false,
  dragPoints: [],
  isMovingPoints: false,
  moveStartData: { x: 0, y: 0 },
  moveDelta: { dx: 0, dy: 0 },
  isPanning: false,
  panMoved: false,
  panStartPx: { x: 0, y: 0 },
  panStartCenter: { x: 0, y: 0 },
  panStartScreen: { x: 0, y: 0 },
  visibility: {
    fill: true,
    upperCurve: true,
    lowerCurve: true,
    separator: true,
    upperPoints: true,
    lowerPoints: true,
    points: true,
    extremes: true,
  },
  lastLegendSignature: "",
};

const PLOT_PAD = { left: 52, right: 18, top: 18, bottom: 34 };

function setStatus(message) {
  statusBar.textContent = message;
}

function getPlotRect() {
  const w = Math.max(state.canvasWidth - PLOT_PAD.left - PLOT_PAD.right, 40);
  const h = Math.max(state.canvasHeight - PLOT_PAD.top - PLOT_PAD.bottom, 40);
  return { x: PLOT_PAD.left, y: PLOT_PAD.top, w, h };
}

function getViewBounds() {
  const rect = getPlotRect();
  const halfW = (rect.w * 0.5) / state.pixelsPerUnit;
  const halfH = (rect.h * 0.5) / state.pixelsPerUnit;
  return {
    xMin: state.centerX - halfW,
    xMax: state.centerX + halfW,
    yMin: state.centerY - halfH,
    yMax: state.centerY + halfH,
  };
}

function dataToScreen(dx, dy) {
  const rect = getPlotRect();
  const sx = rect.x + rect.w * 0.5 + (dx - state.centerX) * state.pixelsPerUnit;
  const sy = rect.y + rect.h * 0.5 - (dy - state.centerY) * state.pixelsPerUnit;
  return { x: sx, y: sy };
}

function screenToData(sx, sy) {
  const rect = getPlotRect();
  const dx = state.centerX + (sx - (rect.x + rect.w * 0.5)) / state.pixelsPerUnit;
  const dy = state.centerY - (sy - (rect.y + rect.h * 0.5)) / state.pixelsPerUnit;
  return { x: dx, y: dy };
}

function niceStep(span, targetTicks = 8) {
  if (!Number.isFinite(span) || span <= 0) {
    return 1;
  }
  const rough = span / targetTicks;
  const pow10 = 10 ** Math.floor(Math.log10(rough));
  const frac = rough / pow10;
  if (frac < 1.5) return 1 * pow10;
  if (frac < 3.5) return 2 * pow10;
  if (frac < 7.5) return 5 * pow10;
  return 10 * pow10;
}

function formatTick(val, step) {
  if (Math.abs(val) < step * 1e-6) {
    return "0";
  }
  const decimals = Math.max(0, Math.min(6, -Math.floor(Math.log10(step)) + 1));
  return Number(val.toFixed(decimals)).toString();
}

function drawStar(cx, cy, outerR, innerR, fillColor, strokeColor) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = strokeColor;
  ctx.stroke();
}

function updateLegendOverlay(items) {
  if (items.length === 0) {
    if (state.lastLegendSignature !== "") {
      state.lastLegendSignature = "";
      plotLegend.innerHTML = "";
    }
    plotLegend.classList.add("hidden");
    return;
  }

  const signature = items.map((item) => `${item.key}:${state.visibility[item.key] ? 1 : 0}`).join("|");
  plotLegend.classList.remove("hidden");
  if (signature === state.lastLegendSignature) {
    return;
  }
  state.lastLegendSignature = signature;

  const frag = document.createDocumentFragment();
  for (const item of items) {
    const visible = Boolean(state.visibility[item.key]);
    const row = document.createElement("label");
    row.className = visible ? "legend-item" : "legend-item is-hidden";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = visible;
    checkbox.addEventListener("change", () => {
      state.visibility[item.key] = checkbox.checked;
      drawCanvas();
    });

    const symbol = document.createElement("span");
    symbol.className = "legend-symbol";
    if (item.type === "line") {
      const line = document.createElement("span");
      line.className = item.dashed ? "legend-line dashed" : "legend-line";
      line.style.color = item.color;
      symbol.appendChild(line);
    } else if (item.type === "star") {
      symbol.innerHTML = `<svg class="legend-star" viewBox="0 0 24 24" aria-hidden="true"><polygon points="12,2 14.9,8.6 22,9.3 16.6,14 18.2,21 12,17.3 5.8,21 7.4,14 2,9.3 9.1,8.6" fill="${item.color}"/></svg>`;
    } else {
      const dot = document.createElement("span");
      dot.className = "legend-dot";
      dot.style.color = item.color;
      symbol.appendChild(dot);
    }

    const label = document.createElement("span");
    label.className = "legend-label";
    label.textContent = item.label;

    row.appendChild(checkbox);
    row.appendChild(symbol);
    row.appendChild(label);
    frag.appendChild(row);
  }
  plotLegend.replaceChildren(frag);
}

function drawCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const width = state.canvasWidth;
  const height = state.canvasHeight;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  const rect = getPlotRect();
  const { xMin, xMax, yMin, yMax } = getViewBounds();
  const xSpan = xMax - xMin;
  const gridStep = niceStep(75 / state.pixelsPerUnit, 1);

  // Grid lines
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();

  ctx.strokeStyle = "#eceff4";
  ctx.lineWidth = 1;
  const xStart = Math.ceil(xMin / gridStep) * gridStep;
  for (let gx = xStart; gx <= xMax + gridStep * 0.5; gx += gridStep) {
    const { x } = dataToScreen(gx, 0);
    ctx.beginPath();
    ctx.moveTo(x, rect.y);
    ctx.lineTo(x, rect.y + rect.h);
    ctx.stroke();
  }
  const yStart = Math.ceil(yMin / gridStep) * gridStep;
  for (let gy = yStart; gy <= yMax + gridStep * 0.5; gy += gridStep) {
    const { y } = dataToScreen(0, gy);
    ctx.beginPath();
    ctx.moveTo(rect.x, y);
    ctx.lineTo(rect.x + rect.w, y);
    ctx.stroke();
  }

  // Origin axes
  ctx.strokeStyle = "#9aa3b2";
  ctx.lineWidth = 1.2;
  if (xMin <= 0 && xMax >= 0) {
    const { x } = dataToScreen(0, 0);
    ctx.beginPath();
    ctx.moveTo(x, rect.y);
    ctx.lineTo(x, rect.y + rect.h);
    ctx.stroke();
  }
  if (yMin <= 0 && yMax >= 0) {
    const { y } = dataToScreen(0, 0);
    ctx.beginPath();
    ctx.moveTo(rect.x, y);
    ctx.lineTo(rect.x + rect.w, y);
    ctx.stroke();
  }

  const legendItems = [];
  const mdx = state.isMovingPoints ? state.moveDelta.dx : 0;
  const mdy = state.isMovingPoints ? state.moveDelta.dy : 0;

  // Fitted model curves across the entire visible x range
  if (state.modelResult) {
    const m = state.modelResult;
    const cyclesInView = (m.k * Math.max(xSpan, 1e-9)) / (2 * Math.PI);
    const nSamples = Math.min(8000, Math.max(2500, Math.round(cyclesInView * 16)));
    const dx = xSpan / (nSamples - 1);

    const drawCurve = (evalFn, color, lineWidth, alpha) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      for (let i = 0; i < nSamples; i++) {
        const xv = xMin + i * dx;
        const yv = evalFn(xv - mdx) + mdy;
        const pt = dataToScreen(xv, yv);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
      ctx.restore();
    };

    if (state.visibility.fill) {
      drawCurve((x) => m.evalColoring(x), "#5b4bdb", 1.2, 0.88);
    }
    if (state.visibility.upperCurve) {
      drawCurve((x) => m.evalUpper(x), "#d62728", 1.3, 0.7);
    }
    if (state.visibility.lowerCurve) {
      drawCurve((x) => m.evalLower(x), "#1f77b4", 1.3, 0.7);
    }

    legendItems.push({ key: "fill", type: "line", color: "#5b4bdb", label: "f(x)" });
    legendItems.push({ key: "upperCurve", type: "line", color: "#d62728", label: "U(x)" });
    legendItems.push({ key: "lowerCurve", type: "line", color: "#1f77b4", label: "L(x)" });
  }

  // Separator curve
  if (state.splitResult) {
    if (state.visibility.separator) {
      const { curveX, curveY } = state.splitResult;
      ctx.save();
      ctx.strokeStyle = "#2e8b57";
      ctx.lineWidth = 1.9;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      for (let i = 0; i < curveX.length; i++) {
        const pt = dataToScreen(curveX[i] + mdx, curveY[i] + mdy);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    legendItems.push({ key: "separator", type: "line", color: "#2e8b57", dashed: true, label: "仕切り曲線" });
  }

  // Active drag preview line
  if (state.isDraggingCurve && state.dragPoints.length > 0) {
    ctx.save();
    ctx.strokeStyle = "#2e8b57";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    state.dragPoints.forEach(([px, py], idx) => {
      const pt = dataToScreen(px, py);
      if (idx === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Points
  if (state.points.length > 0) {
    const drawDots = (indices, color) => {
      ctx.fillStyle = color;
      for (const idx of indices) {
        const [px, py] = state.points[idx];
        const pt = dataToScreen(px + mdx, py + mdy);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    if (state.splitResult) {
      if (state.visibility.upperPoints) {
        drawDots(state.splitResult.upperIndices, "#d62728");
      }
      if (state.visibility.lowerPoints) {
        drawDots(state.splitResult.lowerIndices, "#1f77b4");
      }
      legendItems.push({ key: "upperPoints", type: "dot", color: "#d62728", label: "上側 (U)" });
      legendItems.push({ key: "lowerPoints", type: "dot", color: "#1f77b4", label: "下側 (L)" });
    } else {
      if (state.visibility.points) {
        drawDots(state.points.map((_, idx) => idx), "#2d333f");
      }
      legendItems.push({ key: "points", type: "dot", color: "#2d333f", label: "点群" });
    }

    if ((state.mode === "split" || state.mode === "move" || state.splitResult) && state.points.length >= 2) {
      try {
        const { leftIdx, rightIdx } = findExtremeIndices(state.points);
        if (state.visibility.extremes) {
          const isSplitMode = state.splitResult && state.splitResult.endpointMode === "split";
          const upperSet = isSplitMode ? new Set(state.splitResult.upperIndices) : null;
          for (const idx of [leftIdx, rightIdx]) {
            const [px, py] = state.points[idx];
            const pt = dataToScreen(px + mdx, py + mdy);
            const starColor = isSplitMode ? (upperSet.has(idx) ? "#d62728" : "#1f77b4") : "#2e8b57";
            drawStar(pt.x, pt.y, 9, 4.2, starColor, "#ffffff");
          }
        }
        legendItems.push({ key: "extremes", type: "star", color: "#2e8b57", label: "左端・右端" });
      } catch {
        // Ignore if x values collapse
      }
    }
  }

  ctx.restore();

  // Plot border
  ctx.strokeStyle = "#bcc4d0";
  ctx.lineWidth = 1;
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);

  // Axis tick labels
  ctx.fillStyle = "#5a6375";
  ctx.font = "11px Consolas, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let gx = xStart; gx <= xMax + gridStep * 0.5; gx += gridStep) {
    const { x } = dataToScreen(gx, 0);
    if (x >= rect.x - 2 && x <= rect.x + rect.w + 2) {
      ctx.fillText(formatTick(gx, gridStep), x, rect.y + rect.h + 6);
    }
  }

  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let gy = yStart; gy <= yMax + gridStep * 0.5; gy += gridStep) {
    const { y } = dataToScreen(0, gy);
    if (y >= rect.y - 2 && y <= rect.y + rect.h + 2) {
      ctx.fillText(formatTick(gy, gridStep), rect.x - 6, y);
    }
  }

  updateLegendOverlay(legendItems);
}

function syncParamEntryStates() {
  inputSigma.readOnly = chkAutoSigma.checked;
  inputK.readOnly = chkAutoK.checked;
}

function invalidateFit() {
  state.splitResult = null;
  state.modelResult = null;
  state.lastRawCurve = null;
  state.formulaText = "";
  formulaOutput.value = "";
}

function resetView(redraw = true) {
  const rect = getPlotRect();
  if (state.points.length === 0) {
    state.centerX = 0;
    state.centerY = 0;
    state.pixelsPerUnit = Math.max(Math.min(rect.w, rect.h) / 20, 1e-4);
  } else {
    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const [x, y] of state.points) {
      if (x < xMin) xMin = x;
      if (x > xMax) xMax = x;
      if (y < yMin) yMin = y;
      if (y > yMax) yMax = y;
    }
    const xSpan = Math.max(xMax - xMin, 2);
    const ySpan = Math.max(yMax - yMin, 2);
    state.centerX = 0.5 * (xMin + xMax);
    state.centerY = 0.5 * (yMin + yMax);
    state.pixelsPerUnit = Math.max(Math.min(rect.w / (xSpan * 1.3), rect.h / (ySpan * 1.3)), 1e-4);
  }
  if (redraw) {
    drawCanvas();
  }
}

function getIdleCursor(mode) {
  if (mode === "add") return "crosshair";
  if (mode === "move") return "grab";
  return "default";
}

function setMode(mode) {
  state.mode = mode;
  for (const radio of modeRadios) {
    radio.checked = radio.value === mode;
  }
  canvas.style.cursor = getIdleCursor(mode);
  if (mode === "add") {
    setStatus("「点を打つ」モード: 左クリックで追加、右クリックで近くの点を削除します。");
  } else if (mode === "move") {
    setStatus("「点を移動」モード: 左ドラッグで点全体を上下左右に移動します（Shiftを押しながらで縦・横のみに移動）。");
  } else if (state.points.length < 3) {
    setStatus("「曲線で分ける」モード: まず点を3つ以上用意してください。");
  } else if (selectEndpointMode.value === "split") {
    setStatus("「曲線で分ける」モード: 上側と下側を分けるようにマウスドラッグで仕切り線を引いてください。");
  } else {
    setStatus("「曲線で分ける」モード: 緑の左端★から右端★へマウスをドラッグして仕切り線を引いてください。");
  }
  drawCanvas();
}

async function writeClipboard(text) {
  if (window.electronAPI && typeof window.electronAPI.copyToClipboard === "function") {
    await window.electronAPI.copyToClipboard(text);
    return;
  }
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fallback below for non-HTTPS or restricted contexts
    }
  }
  const ta = document.createElement("textarea");
  ta.value = String(text ?? "");
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  ta.style.top = "0";
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, ta.value.length);
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } finally {
    document.body.removeChild(ta);
  }
  if (copied) {
    return;
  }
  throw new Error("クリップボードAPIが利用できません。");
}

function readParamOverrides(split) {
  let sigmaVal = null;
  if (!chkAutoSigma.checked) {
    sigmaVal = Number(inputSigma.value);
    if (!Number.isFinite(sigmaVal) || sigmaVal <= 0) {
      throw new Error("σ には正の数値を入力してください。");
    }
  }

  let kVal;
  if (chkAutoK.checked) {
    kVal = estimateK(split.curveX[0], split.curveX[split.curveX.length - 1]);
    inputK.value = String(kVal);
  } else {
    kVal = Number(inputK.value);
    if (!Number.isFinite(kVal) || kVal <= 0) {
      throw new Error("k には正の数値を入力してください。");
    }
  }

  const rawY0 = inputY0.value.trim();
  const y0Val = Number(rawY0);
  if (rawY0 === "" || !Number.isFinite(y0Val)) {
    throw new Error("収束値 y₀ には数値を入力してください。");
  }

  return { sigmaVal, kVal, y0Val };
}

const TARGET_LABELS = { f: "f(x)", u: "U(x)", l: "L(x)" };
const history = createHistory(100);

function updateUndoButtonState() {
  btnUndo.disabled = !history.canUndo();
  btnRedo.disabled = !history.canRedo();
}

function syncCenterInputs(offsetDx = 0, offsetDy = 0) {
  const center = getPointsCenter(state.points);
  if (!center) {
    inputCenterX.value = "";
    inputCenterY.value = "";
    inputCenterX.disabled = true;
    inputCenterY.disabled = true;
    return;
  }
  inputCenterX.disabled = false;
  inputCenterY.disabled = false;
  inputCenterX.value = String(Number((center.x + offsetDx).toFixed(3)));
  inputCenterY.value = String(Number((center.y + offsetDy).toFixed(3)));
}

function formatCompactNumber(val) {
  if (Math.abs(val) < 1e-12) {
    return "0";
  }
  if (Math.abs(val) >= 0.01) {
    return String(Number(val.toFixed(3)));
  }
  return String(Number(val.toPrecision(4)));
}

function syncSizeInputs() {
  const size = getPointsSize(state.points);
  if (!size || state.points.length < 2) {
    inputSizeW.value = "";
    inputSizeH.value = "";
    inputSizeW.disabled = true;
    inputSizeH.disabled = true;
    return;
  }
  inputSizeW.disabled = size.width <= 1e-12;
  inputSizeH.disabled = size.height <= 1e-12;
  inputSizeW.value = formatCompactNumber(size.width);
  inputSizeH.value = formatCompactNumber(size.height);
}

function captureSnapshot() {
  return {
    points: state.points.map(([x, y]) => [x, y]),
    lastRawCurve: state.lastRawCurve ? state.lastRawCurve.map(([x, y]) => [x, y]) : null,
    hasSplit: Boolean(state.splitResult),
    mode: state.mode,
    endpointMode: state.endpointMode,
    useWindow: state.useWindow,
    y0Value: state.y0Value,
    autoSigma: chkAutoSigma.checked,
    sigmaValue: inputSigma.value,
    autoK: chkAutoK.checked,
    kValue: inputK.value,
    centerX: state.centerX,
    centerY: state.centerY,
    pixelsPerUnit: state.pixelsPerUnit,
  };
}

function restoreSnapshot(snap) {
  state.points = snap.points.map(([x, y]) => [x, y]);
  state.lastRawCurve = snap.lastRawCurve ? snap.lastRawCurve.map(([x, y]) => [x, y]) : null;
  state.mode = snap.mode;
  for (const radio of modeRadios) {
    radio.checked = radio.value === snap.mode;
  }
  canvas.style.cursor = getIdleCursor(snap.mode);

  state.endpointMode = snap.endpointMode;
  selectEndpointMode.value = snap.endpointMode;
  state.useWindow = snap.useWindow;
  chkWindow.checked = snap.useWindow;
  state.y0Value = snap.y0Value ?? "0";
  inputY0.value = state.y0Value;

  chkAutoSigma.checked = snap.autoSigma;
  inputSigma.value = snap.sigmaValue;
  chkAutoK.checked = snap.autoK;
  inputK.value = snap.kValue;
  syncParamEntryStates();

  state.centerX = snap.centerX;
  state.centerY = snap.centerY;
  state.pixelsPerUnit = snap.pixelsPerUnit;

  if (snap.hasSplit && state.lastRawCurve && state.points.length >= 3) {
    try {
      state.splitResult = splitPointsByCurve(state.points, state.lastRawCurve, {
        endpointMode: state.endpointMode,
      });
      if (!generateFormula()) {
        state.splitResult = null;
        state.modelResult = null;
        refreshFormulaOutput();
      }
    } catch {
      state.splitResult = null;
      state.modelResult = null;
      refreshFormulaOutput();
    }
  } else {
    state.splitResult = null;
    state.modelResult = null;
    refreshFormulaOutput();
  }

  syncCenterInputs();
  syncSizeInputs();
  drawCanvas();
  updateUndoButtonState();
}

function performUndo() {
  const prev = history.undo(captureSnapshot());
  if (!prev) {
    setStatus("これ以上戻せる操作がありません。");
    updateUndoButtonState();
    return;
  }
  restoreSnapshot(prev);
  setStatus(`1つ前の状態に戻しました（残り ${state.points.length} 点）。`);
}

function performRedo() {
  const next = history.redo(captureSnapshot());
  if (!next) {
    setStatus("やり直せる操作がありません。");
    updateUndoButtonState();
    return;
  }
  restoreSnapshot(next);
  setStatus(`操作をやり直しました（合計 ${state.points.length} 点）。`);
}

function refreshFormulaOutput() {
  if (!state.modelResult) {
    state.formulaText = "";
    formulaOutput.value = "";
    return;
  }
  state.formulaText = formatFormula(state.modelResult, selectFormat.value, 4, state.formulaTarget);
  formulaOutput.value = state.formulaText;
}

function generateFormula() {
  if (!state.splitResult) {
    setStatus("先に「曲線で分ける」モードで左端と右端を結んでください。");
    return false;
  }

  let model;
  try {
    const { sigmaVal, kVal, y0Val } = readParamOverrides(state.splitResult);
    model = buildColoringModel(state.splitResult, {
      sigma: sigmaVal,
      k: kVal,
      y0: y0Val,
      useWindow: chkWindow.checked,
    });
    state.y0Value = String(model.y0);
    if (chkAutoSigma.checked) {
      inputSigma.value = String(model.sigma);
    }
    state.modelResult = model;
    refreshFormulaOutput();
  } catch (err) {
    setStatus(`生成エラー: ${err.message}`);
    return false;
  }

  drawCanvas();

  const uCount = state.splitResult.upperIndices.length;
  const lCount = state.splitResult.lowerIndices.length;
  const winTag = model.useWindow ? "窓関数ON" : "窓関数OFF";
  const sigmaTag = model.adaptiveSigma ? `σ=自動(適応, 中央値${model.sigma})` : `σ=${model.sigma}`;
  const endTag = state.splitResult.endpointMode === "split" ? "端点は片側" : "+両端2点";
  setStatus(`生成完了: U(x)=${uCount}点 / L(x)=${lCount}点 (${endTag}), ${sigmaTag}, k=${model.k}, y₀=${model.y0}, ${winTag}`);
  return true;
}

function applySeparatorCurve(rawCurve, prevSnapshot = null) {
  const prev = prevSnapshot ?? captureSnapshot();
  const oldSplit = state.splitResult;
  const oldRaw = state.lastRawCurve;

  try {
    state.splitResult = splitPointsByCurve(state.points, rawCurve, {
      endpointMode: selectEndpointMode.value,
    });
    state.lastRawCurve = rawCurve.map(([x, y]) => [x, y]);
  } catch (err) {
    state.splitResult = oldSplit;
    state.lastRawCurve = oldRaw;
    setStatus(`分割エラー: ${err.message}`);
    drawCanvas();
    return false;
  }
  if (!generateFormula()) {
    state.splitResult = oldSplit;
    state.lastRawCurve = oldRaw;
    drawCanvas();
    return false;
  }
  history.push(prev);
  updateUndoButtonState();
  return true;
}

function loadPoints(pts) {
  history.push(captureSnapshot());
  state.points = pts.map(([x, y]) => [x, y]);
  invalidateFit();
  syncCenterInputs();
  syncSizeInputs();
  resetView(false);
  if (state.points.length >= 3) {
    setMode("split");
    if (selectEndpointMode.value === "split") {
      setStatus(`${state.points.length} 点を読み込みました。上側と下側を分けるようにマウスドラッグで仕切り線を引いてください。`);
    } else {
      setStatus(`${state.points.length} 点を読み込みました。左端★と右端★をマウスドラッグで結んでください。`);
    }
  } else {
    setMode("add");
    setStatus(`${state.points.length} 点を読み込みました。あと ${Math.max(0, 3 - state.points.length)} 点以上追加してください。`);
  }
  updateUndoButtonState();
}

function zoomAt(cx, cy, scale) {
  const rect = getPlotRect();
  const newPpu = state.pixelsPerUnit / scale;
  const newW = rect.w / newPpu;
  const newH = rect.h / newPpu;
  if (!Number.isFinite(newPpu) || newW < 1e-6 || newW > 1e8 || newH < 1e-6 || newH > 1e8) {
    return;
  }
  const ratio = state.pixelsPerUnit / newPpu;
  state.centerX = cx - (cx - state.centerX) * ratio;
  state.centerY = cy - (cy - state.centerY) * ratio;
  state.pixelsPerUnit = newPpu;
  drawCanvas();
}

function deleteNearestPoint(sx, sy) {
  if (state.points.length === 0) return;
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < state.points.length; i++) {
    const pt = dataToScreen(state.points[i][0], state.points[i][1]);
    const dist = Math.hypot(pt.x - sx, pt.y - sy);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  if (bestIdx !== -1 && bestDist <= 14) {
    history.push(captureSnapshot());
    state.points.splice(bestIdx, 1);
    invalidateFit();
    syncCenterInputs();
    syncSizeInputs();
    setStatus(`近くの点を削除しました（残り ${state.points.length} 点）。`);
    drawCanvas();
    updateUndoButtonState();
  }
}

function getCanvasCoords(event) {
  const bounds = canvas.getBoundingClientRect();
  return { sx: event.clientX - bounds.left, sy: event.clientY - bounds.top };
}

function isInsidePlot(sx, sy) {
  const rect = getPlotRect();
  return sx >= rect.x && sx <= rect.x + rect.w && sy >= rect.y && sy <= rect.y + rect.h;
}

// Canvas mouse events
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

canvas.addEventListener("mousedown", (e) => {
  const { sx, sy } = getCanvasCoords(e);
  if (!isInsidePlot(sx, sy)) return;
  const dataPt = screenToData(sx, sy);

  if (e.button === 2) {
    state.isPanning = true;
    state.panMoved = false;
    state.panStartPx = { x: sx, y: sy };
    state.panStartCenter = { x: state.centerX, y: state.centerY };
    state.panStartScreen = { x: sx, y: sy };
    return;
  }

  if (e.button !== 0) return;

  if (state.mode === "add") {
    history.push(captureSnapshot());
    state.points.push([dataPt.x, dataPt.y]);
    invalidateFit();
    syncCenterInputs();
    syncSizeInputs();
    setStatus(`点を追加しました（合計 ${state.points.length} 点）。`);
    drawCanvas();
    updateUndoButtonState();
  } else if (state.mode === "move") {
    if (state.points.length === 0) {
      setStatus("移動する点がまだありません。");
      return;
    }
    state.isMovingPoints = true;
    state.moveStartData = dataPt;
    state.moveDelta = { dx: 0, dy: 0 };
    canvas.style.cursor = "grabbing";
  } else if (state.mode === "split") {
    if (state.points.length < 3) {
      setStatus("仕切り線を引くには点が3つ以上必要です。");
      return;
    }
    state.isDraggingCurve = true;
    state.dragPoints = [[dataPt.x, dataPt.y]];
    drawCanvas();
  }
});

window.addEventListener("mousemove", (e) => {
  const { sx, sy } = getCanvasCoords(e);

  if (state.isPanning) {
    const dxPx = sx - state.panStartPx.x;
    const dyPx = sy - state.panStartPx.y;
    if (!state.panMoved && dxPx * dxPx + dyPx * dyPx >= 16) {
      state.panMoved = true;
      canvas.style.cursor = "grabbing";
    }
    if (state.panMoved) {
      state.centerX = state.panStartCenter.x - dxPx / state.pixelsPerUnit;
      state.centerY = state.panStartCenter.y + dyPx / state.pixelsPerUnit;
      drawCanvas();
    }
    return;
  }

  if (state.isMovingPoints) {
    const dataPt = screenToData(sx, sy);
    let dx = dataPt.x - state.moveStartData.x;
    let dy = dataPt.y - state.moveStartData.y;
    if (e.shiftKey) {
      if (Math.abs(dx) >= Math.abs(dy)) {
        dy = 0;
      } else {
        dx = 0;
      }
    }
    state.moveDelta = { dx, dy };
    syncCenterInputs(dx, dy);
    drawCanvas();
    return;
  }

  if (state.isDraggingCurve) {
    const dataPt = screenToData(sx, sy);
    state.dragPoints.push([dataPt.x, dataPt.y]);
    drawCanvas();
  }
});

window.addEventListener("mouseup", (e) => {
  if (e.button === 2 && state.isPanning) {
    const wasMoved = state.panMoved;
    state.isPanning = false;
    state.panMoved = false;
    canvas.style.cursor = getIdleCursor(state.mode);
    if (!wasMoved && state.mode === "add") {
      deleteNearestPoint(state.panStartScreen.x, state.panStartScreen.y);
    }
    return;
  }

  if (e.button === 0 && state.isMovingPoints) {
    const { dx, dy } = state.moveDelta;
    state.isMovingPoints = false;
    state.moveDelta = { dx: 0, dy: 0 };
    canvas.style.cursor = getIdleCursor(state.mode);

    if (Math.hypot(dx, dy) > 1e-9) {
      const prev = captureSnapshot();
      state.points = shiftPoints(state.points, dx, dy);
      if (state.lastRawCurve) {
        state.lastRawCurve = shiftPoints(state.lastRawCurve, dx, dy);
      }

      if (state.splitResult && state.lastRawCurve) {
        try {
          state.splitResult = splitPointsByCurve(state.points, state.lastRawCurve, {
            endpointMode: selectEndpointMode.value,
          });
          generateFormula();
        } catch {
          invalidateFit();
        }
      }

      history.push(prev);
      updateUndoButtonState();
      syncCenterInputs();
      drawCanvas();

      if (!state.splitResult) {
        setStatus(`点全体を (${dx.toFixed(2)}, ${dy.toFixed(2)}) 移動しました。`);
      }
    } else {
      syncCenterInputs();
      drawCanvas();
    }
    return;
  }

  if (e.button === 0 && state.isDraggingCurve) {
    const { sx, sy } = getCanvasCoords(e);
    if (isInsidePlot(sx, sy)) {
      const dataPt = screenToData(sx, sy);
      state.dragPoints.push([dataPt.x, dataPt.y]);
    }
    const rawCurve = state.dragPoints;
    state.isDraggingCurve = false;
    state.dragPoints = [];
    applySeparatorCurve(rawCurve);
  }
});

canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const { sx, sy } = getCanvasCoords(e);
    if (!isInsidePlot(sx, sy)) return;
    const dataPt = screenToData(sx, sy);
    const scale = e.deltaY < 0 ? 0.85 : 1 / 0.85;
    zoomAt(dataPt.x, dataPt.y, scale);
  },
  { passive: false },
);

// Toolbar & side controls
for (const radio of modeRadios) {
  radio.addEventListener("change", () => {
    if (radio.checked) {
      setMode(radio.value);
    }
  });
}

btnUndo.addEventListener("click", performUndo);
btnRedo.addEventListener("click", performRedo);

btnResetView.addEventListener("click", () => resetView(true));

plotLegend.addEventListener("mousedown", (e) => e.stopPropagation());
plotLegend.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });

btnClear.addEventListener("click", () => {
  const hasContent = state.points.length > 0 || state.lastRawCurve !== null || state.modelResult !== null;
  if (hasContent) {
    history.push(captureSnapshot());
  }
  state.points = [];
  state.isDraggingCurve = false;
  state.dragPoints = [];
  state.isMovingPoints = false;
  state.moveDelta = { dx: 0, dy: 0 };
  state.isPanning = false;
  state.panMoved = false;
  for (const key of Object.keys(state.visibility)) {
    state.visibility[key] = true;
  }
  invalidateFit();
  syncCenterInputs();
  syncSizeInputs();
  resetView(false);
  setMode("add");
  setStatus("すべてクリアしました。点を打つかインポートしてください。");
  updateUndoButtonState();
});

chkAutoSigma.addEventListener("change", syncParamEntryStates);
chkAutoK.addEventListener("change", syncParamEntryStates);

function applyY0FromInput() {
  const raw = inputY0.value.trim();
  const val = Number(raw);
  if (raw === "" || !Number.isFinite(val)) {
    setStatus("収束値 y₀ には数値を入力してください。");
    inputY0.value = state.y0Value;
    return "invalid";
  }
  if (
    state.y0Value !== "" &&
    Number.isFinite(Number(state.y0Value)) &&
    Math.abs(val - Number(state.y0Value)) <= 1e-12
  ) {
    return "unchanged";
  }

  const prev = captureSnapshot();
  state.y0Value = String(val);
  if (state.splitResult) {
    if (generateFormula()) {
      history.push(prev);
      updateUndoButtonState();
      return "applied";
    }
    state.y0Value = prev.y0Value;
    inputY0.value = prev.y0Value;
    return "invalid";
  }
  history.push(prev);
  updateUndoButtonState();
  setStatus(`収束値 y₀ を ${val} に設定しました。`);
  return "applied";
}

inputY0.addEventListener("change", applyY0FromInput);

btnY0ExtremeAvg.addEventListener("click", () => {
  if (state.points.length < 2) {
    setStatus("★の平均を計算するには点が2つ以上必要です。");
    return;
  }
  let leftIdx;
  let rightIdx;
  try {
    ({ leftIdx, rightIdx } = findExtremeIndices(state.points));
  } catch (err) {
    setStatus(err.message);
    return;
  }

  const prev = captureSnapshot();
  const avgY = Number((0.5 * (state.points[leftIdx][1] + state.points[rightIdx][1])).toFixed(4));
  inputY0.value = String(avgY);
  state.y0Value = inputY0.value;

  if (state.splitResult) {
    if (generateFormula()) {
      history.push(prev);
      updateUndoButtonState();
    } else {
      state.y0Value = prev.y0Value;
      inputY0.value = prev.y0Value;
    }
    return;
  }

  history.push(prev);
  updateUndoButtonState();
  setStatus(`収束値 y₀ を★の平均 (${avgY}) に設定しました。`);
});
chkWindow.addEventListener("change", () => {
  const prev = captureSnapshot();
  state.useWindow = chkWindow.checked;
  if (state.splitResult) {
    if (generateFormula()) {
      history.push(prev);
      updateUndoButtonState();
    } else {
      state.useWindow = prev.useWindow;
      chkWindow.checked = prev.useWindow;
    }
  } else {
    history.push(prev);
    updateUndoButtonState();
  }
});

selectEndpointMode.addEventListener("change", () => {
  const prev = captureSnapshot();
  state.endpointMode = selectEndpointMode.value;
  if (state.lastRawCurve && state.points.length >= 3) {
    if (!applySeparatorCurve(state.lastRawCurve, prev)) {
      state.endpointMode = prev.endpointMode;
      selectEndpointMode.value = prev.endpointMode;
    }
    return;
  }
  history.push(prev);
  updateUndoButtonState();
  if (selectEndpointMode.value === "split") {
    setStatus("★の点も仕切り線の上下で U / L の一方に振り分けます。★の上または下を通るようにドラッグしてください。");
  } else {
    setStatus("★の点は U / L の両方に含めて左右の端を閉じます。");
  }
});

function applyCenterFromInputs() {
  if (state.points.length === 0) {
    syncCenterInputs();
    return "unchanged";
  }
  const rawX = inputCenterX.value.trim();
  const rawY = inputCenterY.value.trim();
  const tx = Number(rawX);
  const ty = Number(rawY);
  if (rawX === "" || rawY === "" || !Number.isFinite(tx) || !Number.isFinite(ty)) {
    setStatus("絵の位置（★の中点） (x, y) には数値を入力してください。");
    syncCenterInputs();
    return "invalid";
  }

  const prev = captureSnapshot();
  const { points: moved, dx, dy } = movePointsCenterTo(state.points, tx, ty);
  if (Math.hypot(dx, dy) <= 1e-9) {
    syncCenterInputs();
    return "unchanged";
  }

  state.points = moved;
  if (state.lastRawCurve) {
    state.lastRawCurve = shiftPoints(state.lastRawCurve, dx, dy);
  }

  const bounds = getViewBounds();
  const outOfView = state.points.some(
    ([px, py]) => px < bounds.xMin || px > bounds.xMax || py < bounds.yMin || py > bounds.yMax,
  );
  if (outOfView) {
    resetView(false);
  }

  if (state.splitResult && state.lastRawCurve) {
    try {
      state.splitResult = splitPointsByCurve(state.points, state.lastRawCurve, {
        endpointMode: selectEndpointMode.value,
      });
      generateFormula();
    } catch {
      invalidateFit();
    }
  }

  history.push(prev);
  updateUndoButtonState();
  syncCenterInputs();
  syncSizeInputs();
  drawCanvas();
  if (!state.splitResult) {
    setStatus(`絵の位置（★の中点）を (${tx}, ${ty}) に移動しました。`);
  }
  return "applied";
}

inputCenterX.addEventListener("change", applyCenterFromInputs);
inputCenterY.addEventListener("change", applyCenterFromInputs);

function applySizeFromInput(axis) {
  if (state.points.length < 2) {
    syncSizeInputs();
    return "unchanged";
  }
  const raw = (axis === "w" ? inputSizeW : inputSizeH).value.trim();
  const val = Number(raw);
  if (raw === "" || !Number.isFinite(val) || val <= 0) {
    setStatus("絵のサイズ（幅・高さ）には 0 より大きい数値を入力してください。");
    syncSizeInputs();
    return "invalid";
  }

  const keepAspect = chkLockAspect.checked;
  let resized;
  let scaleX;
  let scaleY;
  let origin;
  try {
    ({ points: resized, scaleX, scaleY, origin } = resizePointsTo(
      state.points,
      axis === "w" ? { width: val, keepAspect } : { height: val, keepAspect },
    ));
  } catch (err) {
    setStatus(err.message);
    syncSizeInputs();
    return "invalid";
  }

  if (Math.abs(scaleX - 1) <= 1e-9 && Math.abs(scaleY - 1) <= 1e-9) {
    syncSizeInputs();
    return "unchanged";
  }

  const prev = captureSnapshot();
  state.points = resized;
  if (state.lastRawCurve && origin) {
    state.lastRawCurve = scalePoints(state.lastRawCurve, scaleX, scaleY, origin.x, origin.y);
  }

  const bounds = getViewBounds();
  const outOfView = state.points.some(
    ([px, py]) => px < bounds.xMin || px > bounds.xMax || py < bounds.yMin || py > bounds.yMax,
  );
  if (outOfView) {
    resetView(false);
  }

  if (state.splitResult && state.lastRawCurve) {
    try {
      state.splitResult = splitPointsByCurve(state.points, state.lastRawCurve, {
        endpointMode: selectEndpointMode.value,
      });
      generateFormula();
    } catch {
      invalidateFit();
    }
  }

  history.push(prev);
  updateUndoButtonState();
  syncCenterInputs();
  syncSizeInputs();
  drawCanvas();
  if (!state.splitResult) {
    const newSize = getPointsSize(state.points);
    setStatus(
      `絵のサイズを 幅 ${formatCompactNumber(newSize.width)} × 高さ ${formatCompactNumber(newSize.height)} に変更しました。`,
    );
  }
  return "applied";
}

inputSizeW.addEventListener("change", () => applySizeFromInput("w"));
inputSizeH.addEventListener("change", () => applySizeFromInput("h"));

for (const tab of formulaTabs) {
  tab.addEventListener("click", () => {
    const nextTarget = tab.dataset.target;
    if (!nextTarget || nextTarget === state.formulaTarget) return;
    state.formulaTarget = nextTarget;
    for (const t of formulaTabs) {
      t.classList.toggle("active", t.dataset.target === nextTarget);
    }
    if (state.modelResult) {
      refreshFormulaOutput();
      setStatus(`表示中の数式を ${TARGET_LABELS[nextTarget]} に切り替えました。`);
    }
  });
}

selectFormat.addEventListener("change", () => {
  if (!state.modelResult) return;
  refreshFormulaOutput();
  setStatus(`出力形式を「${selectFormat.options[selectFormat.selectedIndex].text}」に切り替えました。`);
});

function triggerGenerateFormula() {
  if (!state.splitResult) {
    setStatus("先に「曲線で分ける」モードで左端と右端を結んでください。");
    return false;
  }
  const prev = captureSnapshot();
  if (generateFormula()) {
    history.push(prev);
    updateUndoButtonState();
    return true;
  }
  return false;
}

btnGenerate.addEventListener("click", triggerGenerateFormula);

btnCopy.addEventListener("click", async () => {
  if (!state.formulaText) {
    setStatus("コピーする数式がまだありません。");
    return;
  }
  try {
    await writeClipboard(state.formulaText);
    setStatus(`${TARGET_LABELS[state.formulaTarget]} の数式をクリップボードにコピーしました。`);
  } catch (err) {
    setStatus(`コピー失敗: ${err.message}`);
  }
});

// Import Modal
function showImportError(message) {
  if (!message) {
    importError.textContent = "";
    importError.classList.add("hidden");
  } else {
    importError.textContent = message;
    importError.classList.remove("hidden");
  }
}

function openImportModal() {
  showImportError("");
  importModal.classList.remove("hidden");
  importTextarea.focus();
}

function closeImportModal() {
  importModal.classList.add("hidden");
}

function submitImportText() {
  try {
    const pts = parsePointsText(importTextarea.value);
    closeImportModal();
    loadPoints(pts);
  } catch (err) {
    showImportError(err.message);
  }
}

btnImport.addEventListener("click", openImportModal);
btnModalClose.addEventListener("click", closeImportModal);
btnImportCancel.addEventListener("click", closeImportModal);
btnImportSubmit.addEventListener("click", submitImportText);

importModal.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeImportModal();
  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    submitImportText();
  }
});

btnOpenFile.addEventListener("click", async () => {
  showImportError("");
  if (window.electronAPI && typeof window.electronAPI.openPointsFile === "function") {
    try {
      const res = await window.electronAPI.openPointsFile();
      if (res.canceled) return;
      const pts = parsePointsText(res.content);
      importTextarea.value = pts.map(([x, y]) => `${x}, ${y}`).join("\n");
      closeImportModal();
      loadPoints(pts);
    } catch (err) {
      showImportError(err.message);
    }
    return;
  }
  fileInputFallback.value = "";
  fileInputFallback.click();
});

fileInputFallback.addEventListener("change", async () => {
  const file = fileInputFallback.files?.[0];
  if (!file) return;
  try {
    const content = await file.text();
    const pts = parsePointsText(content);
    importTextarea.value = pts.map(([x, y]) => `${x}, ${y}`).join("\n");
    closeImportModal();
    loadPoints(pts);
  } catch (err) {
    showImportError(err.message);
  }
});

// Resize observer for HiDPI canvas
const observer = new ResizeObserver((entries) => {
  for (const entry of entries) {
    state.canvasWidth = Math.max(entry.contentRect.width, 100);
    state.canvasHeight = Math.max(entry.contentRect.height, 100);
  }
  if (!state.hasInitializedView) {
    state.hasInitializedView = true;
    resetView(false);
  }
  drawCanvas();
});
observer.observe(canvasWrap);

window.addEventListener("keydown", (e) => {
  if (!importModal.classList.contains("hidden")) {
    return;
  }
  const active = document.activeElement;
  if (e.key === "Enter" && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
    const tag = active ? active.tagName : "";
    const isNativeActionControl =
      tag === "BUTTON" ||
      tag === "SELECT" ||
      tag === "A" ||
      (tag === "TEXTAREA" && active && !active.readOnly);
    if (isNativeActionControl) {
      return;
    }
    e.preventDefault();
    if (active === inputY0) {
      if (applyY0FromInput() === "unchanged") {
        triggerGenerateFormula();
      }
      return;
    }
    if (active === inputCenterX || active === inputCenterY) {
      if (applyCenterFromInputs() === "unchanged") {
        triggerGenerateFormula();
      }
      return;
    }
    if (active === inputSizeW) {
      if (applySizeFromInput("w") === "unchanged") {
        triggerGenerateFormula();
      }
      return;
    }
    if (active === inputSizeH) {
      if (applySizeFromInput("h") === "unchanged") {
        triggerGenerateFormula();
      }
      return;
    }
    triggerGenerateFormula();
    return;
  }
  if (
    active &&
    (active.tagName === "INPUT" || active.tagName === "TEXTAREA") &&
    !active.readOnly &&
    !active.disabled
  ) {
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const key = e.key.toLowerCase();
    if (key === "z" && !e.shiftKey) {
      e.preventDefault();
      performUndo();
    } else if ((key === "z" && e.shiftKey) || key === "y") {
      e.preventDefault();
      performRedo();
    }
  }
});

syncParamEntryStates();
syncCenterInputs();
syncSizeInputs();
updateUndoButtonState();
drawCanvas();
