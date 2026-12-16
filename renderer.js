import {
  buildImageMeshColoringModel,
  createHistory,
  extractMeshCellsFromMask,
  formatMarkdownFormula,
  formatMeshFormula,
  formatMeshFormulaParts,
  transformExtractedCells,
} from "./core.js";

const DEFAULT_CANVAS_W = 10.0;
const DEFAULT_CANVAS_H = 10.0;
const PAINT_BASE_DIM = 320;
const PAINT_MAX_DIM = 512;
const PAINT_MIN_DIM = 32;
const PAINT_PX_PER_UNIT = 32;
const MIN_PIXELS_PER_UNIT = 1e-4;
const MAX_PIXELS_PER_UNIT = 1e7;
const PLOT_PAD = { left: 52, right: 18, top: 18, bottom: 34 };

function clampPixelsPerUnit(ppu) {
  return Math.min(MAX_PIXELS_PER_UNIT, Math.max(MIN_PIXELS_PER_UNIT, ppu));
}

function computePaintPixelSize(frameW, frameH) {
  const w = Math.max(Number(frameW) || DEFAULT_CANVAS_W, 1e-6);
  const h = Math.max(Number(frameH) || DEFAULT_CANVAS_H, 1e-6);
  const maxSpan = Math.max(w, h);
  const targetMax = Math.max(
    PAINT_BASE_DIM,
    Math.min(PAINT_MAX_DIM, Math.round(maxSpan * PAINT_PX_PER_UNIT)),
  );
  const pxPerUnit = targetMax / maxSpan;
  return {
    width: Math.max(PAINT_MIN_DIM, Math.min(PAINT_MAX_DIM, Math.round(w * pxPerUnit))),
    height: Math.max(PAINT_MIN_DIM, Math.min(PAINT_MAX_DIM, Math.round(h * pxPerUnit))),
  };
}

const plotCanvas = document.getElementById("plot-canvas");
const plotCtx = plotCanvas.getContext("2d");
const paintOverlayCanvas = document.getElementById("paint-overlay-canvas");
const paintOverlayCtx = paintOverlayCanvas.getContext("2d");
const canvasWrap = document.getElementById("canvas-wrap");
const brushCursorEl = document.getElementById("brush-cursor");
const dropOverlayEl = document.getElementById("drop-overlay");
const plotLegend = document.getElementById("plot-legend");

const btnOpenImage = document.getElementById("btn-open-image");
const imageFileFallback = document.getElementById("image-file-fallback");
const modeRadios = document.querySelectorAll('input[name="mode"]');
const brushSizeControl = document.getElementById("brush-size-control");
const inputBrushSize = document.getElementById("input-brush-size");
const brushSizeVal = document.getElementById("brush-size-val");
const btnUndo = document.getElementById("btn-undo");
const btnRedo = document.getElementById("btn-redo");
const btnResetView = document.getElementById("btn-reset-view");
const btnClear = document.getElementById("btn-clear");

const sourceBadgeEl = document.getElementById("source-badge");
const sourceNameEl = document.getElementById("source-name");
const sourceMetaEl = document.getElementById("source-meta");
const imageBinaryControls = document.getElementById("image-binary-controls");
const imgThreshold = document.getElementById("img-threshold");
const imgThresholdVal = document.getElementById("img-threshold-val");
const imgInvert = document.getElementById("img-invert");
const imgResolution = document.getElementById("img-resolution");
const imgDetail = document.getElementById("img-detail");
const imgCustomCellsWrap = document.getElementById("img-custom-cells-wrap");
const imgCustomCells = document.getElementById("img-custom-cells");
const inputMinCellPts = document.getElementById("input-min-cell-pts");
const inputPosX = document.getElementById("input-pos-x");
const inputPosY = document.getElementById("input-pos-y");
const chkLockAspect = document.getElementById("chk-lock-aspect");
const inputSizeW = document.getElementById("input-size-w");
const inputSizeH = document.getElementById("input-size-h");
const inputCanvasW = document.getElementById("input-canvas-w");
const inputCanvasH = document.getElementById("input-canvas-h");

const inputK = document.getElementById("input-k");
const chkAutoK = document.getElementById("chk-auto-k");
const inputOmega = document.getElementById("input-omega");
const chkAutoOmega = document.getElementById("chk-auto-omega");
const inputBeta = document.getElementById("input-beta");
const chkAutoBeta = document.getElementById("chk-auto-beta");
const inputY0 = document.getElementById("input-y0");
const selectFormat = document.getElementById("select-format");
const chkHelperFormulas = document.getElementById("chk-helper-formulas");
const btnGenerate = document.getElementById("btn-generate");
const btnCopy = document.getElementById("btn-copy");
const btnDownloadMd = document.getElementById("btn-download-md");

const formulaLabel = document.getElementById("formula-label");
const formulaMeta = document.getElementById("formula-meta");
const formulaOutput = document.getElementById("formula-output");
const formulaPartsList = document.getElementById("formula-parts-list");
const statusBar = document.getElementById("status-bar");

// Offscreen canvases for 60 FPS brush drawing & binary image preview
const paintCanvas = document.createElement("canvas");
paintCanvas.width = PAINT_BASE_DIM;
paintCanvas.height = PAINT_BASE_DIM;
const paintCtx = paintCanvas.getContext("2d", { willReadFrequently: true });

const imageMaskCanvas = document.createElement("canvas");
imageMaskCanvas.width = PAINT_BASE_DIM;
imageMaskCanvas.height = PAINT_BASE_DIM;
const imageMaskCtx = imageMaskCanvas.getContext("2d");

const defaultBounds = (w = DEFAULT_CANVAS_W, h = DEFAULT_CANVAS_H) => {
  const sw = Math.max(Number(w) || DEFAULT_CANVAS_W, 1e-6);
  const sh = Math.max(Number(h) || DEFAULT_CANVAS_H, 1e-6);
  return {
    xMin: -0.5 * sw,
    xMax: 0.5 * sw,
    yMin: -0.5 * sh,
    yMax: 0.5 * sh,
  };
};

const state = {
  mode: "view",
  brushSize: Number(inputBrushSize.value) || 12,
  sourceKind: "none",
  sourceName: "",
  sourceImage: null,
  paintMask: new Uint8Array(PAINT_BASE_DIM * PAINT_BASE_DIM),
  defaultCanvasWidth: DEFAULT_CANVAS_W,
  defaultCanvasHeight: DEFAULT_CANVAS_H,
  paintWidth: PAINT_BASE_DIM,
  paintHeight: PAINT_BASE_DIM,
  paintFrameBounds: defaultBounds(),
  currentMaskBounds: defaultBounds(),
  baseExtracted: null,
  extracted: null,
  placement: null,
  isDirty: false,
  modelResult: null,
  formulaText: "",
  threshold: Number(imgThreshold.value) || 128,
  invert: Boolean(imgInvert.checked),
  imageMaxDim: Number(imgResolution.value) || 640,
  detail: imgDetail.value || "unlimited",
  customCells: Number(imgCustomCells.value) || 500,
  minPointsPerCell: Math.max(2, Math.min(32, Math.floor(Number(inputMinCellPts.value) || 12))),
  y0Value: inputY0.value || "0",
  autoK: chkAutoK.checked,
  kValue: "",
  autoOmega: chkAutoOmega.checked,
  omegaValue: "",
  autoBeta: chkAutoBeta.checked,
  betaValue: "",
  centerX: 0,
  centerY: 0,
  pixelsPerUnit: 25,
  hasInitializedView: false,
  canvasWidth: 800,
  canvasHeight: 500,
  isPainting: false,
  lastPaintPt: null,
  preStrokeSnapshot: null,
  activePointerId: null,
  isPanning: false,
  panStartPx: { x: 0, y: 0 },
  panStartCenter: { x: 0, y: 0 },
  pointerHover: null,
  visibility: {
    fill: true,
    cells: false,
    underlay: true,
    frame: true,
  },
  lastLegendSignature: "",
  renderToken: 0,
  renderRafId: null,
};

const history = createHistory(40);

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

function currentDefaultBounds() {
  return defaultBounds(state.defaultCanvasWidth, state.defaultCanvasHeight);
}

function resizePaintBufferEmpty(pw, ph) {
  state.paintWidth = pw;
  state.paintHeight = ph;
  if (paintCanvas.width !== pw || paintCanvas.height !== ph) {
    paintCanvas.width = pw;
    paintCanvas.height = ph;
  }
  paintCtx.clearRect(0, 0, pw, ph);
  state.paintMask = new Uint8Array(pw * ph);
}

function dataToPaintPx(dx, dy) {
  const b = state.paintFrameBounds || currentDefaultBounds();
  const w = Math.max(b.xMax - b.xMin, 1e-9);
  const h = Math.max(b.yMax - b.yMin, 1e-9);
  return {
    px: ((dx - b.xMin) / w) * Math.max(state.paintWidth - 1, 1),
    py: ((b.yMax - dy) / h) * Math.max(state.paintHeight - 1, 1),
  };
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
  const absVal = Math.abs(val);
  if (absVal >= 1e6 || (absVal > 0 && absVal < 1e-4 && step < 1e-4)) {
    return val.toExponential(2).replace(/\.?0+e/, "e");
  }
  const decimals = Math.max(0, Math.min(10, -Math.floor(Math.log10(step)) + 1));
  return Number(val.toFixed(decimals)).toString();
}

function getMaxCellsForDetail(detail, customVal = state.customCells) {
  if (detail === "light") return 35;
  if (detail === "high") return 120;
  if (detail === "ultra") return 200;
  if (detail === "extreme") return 600;
  if (detail === "max") return 1200;
  if (detail === "unlimited") return Infinity;
  if (detail === "custom") {
    return Math.max(1, Math.min(5000, Math.floor(Number(customVal) || 500)));
  }
  return 75;
}

function buildMaskFromLuminance(lum, threshold, invert) {
  const mask = new Uint8Array(lum.length);
  for (let i = 0; i < lum.length; i++) {
    mask[i] = invert ? (lum[i] >= threshold ? 1 : 0) : (lum[i] < threshold ? 1 : 0);
  }
  return mask;
}

function maskHasInk(mask) {
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) return true;
  }
  return false;
}

function syncMaskToCanvas(mask, w, h, targetCanvas, targetCtx) {
  if (targetCanvas.width !== w || targetCanvas.height !== h) {
    targetCanvas.width = w;
    targetCanvas.height = h;
  }
  const imgData = targetCtx.createImageData(w, h);
  const data = imgData.data;
  for (let i = 0; i < mask.length; i++) {
    const p = i * 4;
    if (mask[i]) {
      data[p] = 24;
      data[p + 1] = 28;
      data[p + 2] = 36;
      data[p + 3] = 255;
    } else {
      data[p + 3] = 0;
    }
  }
  targetCtx.putImageData(imgData, 0, 0);
}

function syncPaintCanvasFromMask(mask, pw = state.paintWidth, ph = state.paintHeight) {
  state.paintWidth = pw;
  state.paintHeight = ph;
  syncMaskToCanvas(mask, pw, ph, paintCanvas, paintCtx);
}

function readMaskFromPaintCanvas() {
  const pw = state.paintWidth;
  const ph = state.paintHeight;
  const rgba = paintCtx.getImageData(0, 0, pw, ph).data;
  const mask = new Uint8Array(pw * ph);
  for (let i = 0; i < mask.length; i++) {
    mask[i] = rgba[i * 4 + 3] >= 128 ? 1 : 0;
  }
  return mask;
}

function syncImageMaskCanvas() {
  if (!state.sourceImage) {
    imageMaskCtx.clearRect(0, 0, imageMaskCanvas.width, imageMaskCanvas.height);
    return;
  }
  const { width, height, luminance } = state.sourceImage;
  const mask = buildMaskFromLuminance(luminance, state.threshold, state.invert);
  syncMaskToCanvas(mask, width, height, imageMaskCanvas, imageMaskCtx);
}

function computeImageMaskBounds(width, height, luminance) {
  const mask = buildMaskFromLuminance(luminance, state.threshold, state.invert);
  let x0 = width;
  let x1 = -1;
  let y0Px = height;
  let y1Px = -1;
  for (let py = 0; py < height; py++) {
    const off = py * width;
    for (let px = 0; px < width; px++) {
      if (mask[off + px]) {
        if (px < x0) x0 = px;
        if (px > x1) x1 = px;
        if (py < y0Px) y0Px = py;
        if (py > y1Px) y1Px = py;
      }
    }
  }
  if (x1 < x0 || y1Px < y0Px) {
    return currentDefaultBounds();
  }
  const bboxW = x1 - x0 + 1;
  const bboxH = y1Px - y0Px + 1;
  const spanPx = Math.max(bboxW, bboxH, 1);
  const cxPx = 0.5 * (x0 + x1);
  const cyPx = 0.5 * (y0Px + y1Px);
  const scale = 10.0 / spanPx;
  return {
    xMin: (0 - cxPx) * scale,
    xMax: (width - 1 - cxPx) * scale,
    yMin: (cyPx - (height - 1)) * scale,
    yMax: (cyPx - 0) * scale,
  };
}

function bakeCurrentImageToBrush() {
  if (state.sourceKind !== "image" || !state.sourceImage) {
    return;
  }
  syncImageMaskCanvas();
  const b = state.currentMaskBounds || currentDefaultBounds();
  const fb = state.paintFrameBounds || { ...b };
  const frameW = Math.max(fb.xMax - fb.xMin, 1e-6);
  const frameH = Math.max(fb.yMax - fb.yMin, 1e-6);
  const { width: pw, height: ph } = computePaintPixelSize(frameW, frameH);
  state.paintFrameBounds = { ...fb };
  resizePaintBufferEmpty(pw, ph);
  const pTL = dataToPaintPx(b.xMin, b.yMax);
  const pBR = dataToPaintPx(b.xMax, b.yMin);
  paintCtx.drawImage(
    imageMaskCanvas,
    pTL.px,
    pTL.py,
    Math.max(1, pBR.px - pTL.px),
    Math.max(1, pBR.py - pTL.py),
  );
  state.paintMask = readMaskFromPaintCanvas();
  state.sourceKind = "brush";
  state.sourceName = `${state.sourceImage.fileName} (編集)`;
  state.sourceImage = null;
  state.currentMaskBounds = { ...state.paintFrameBounds };
  state.placement = null;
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

function syncPlacementInputs() {
  const st = state.extracted?.stats;
  if (!st || state.sourceKind === "none") {
    inputPosX.value = "";
    inputPosY.value = "";
    inputSizeW.value = "";
    inputSizeH.value = "";
    inputPosX.disabled = true;
    inputPosY.disabled = true;
    inputSizeW.disabled = true;
    inputSizeH.disabled = true;
    return;
  }
  const cx = 0.5 * (st.xMin + st.xMax);
  const cy = 0.5 * (st.yMin + st.yMax);
  const w = Math.max(st.xMax - st.xMin, 0);
  const h = Math.max(st.yMax - st.yMin, 0);
  inputPosX.disabled = false;
  inputPosY.disabled = false;
  inputSizeW.disabled = w <= 1e-12;
  inputSizeH.disabled = h <= 1e-12;
  inputPosX.value = formatCompactNumber(cx);
  inputPosY.value = formatCompactNumber(cy);
  inputSizeW.value = formatCompactNumber(w);
  inputSizeH.value = formatCompactNumber(h);
}

function syncCanvasSizeInputs(force = false) {
  const fb = state.paintFrameBounds || currentDefaultBounds();
  const w = Math.max(fb.xMax - fb.xMin, 0.01);
  const h = Math.max(fb.yMax - fb.yMin, 0.01);
  if (force || document.activeElement !== inputCanvasW) {
    inputCanvasW.value = formatCompactNumber(w);
  }
  if (force || document.activeElement !== inputCanvasH) {
    inputCanvasH.value = formatCompactNumber(h);
  }
}

function updateSourceCard() {
  if (state.sourceKind === "image") {
    sourceBadgeEl.textContent = "画像";
    sourceBadgeEl.className = "source-badge is-image";
    sourceNameEl.textContent = state.sourceName || "読み込み画像";
  } else if (state.sourceKind === "brush") {
    sourceBadgeEl.textContent = "手描き";
    sourceBadgeEl.className = "source-badge is-brush";
    sourceNameEl.textContent = state.sourceName || "手描きキャンバス";
  } else {
    sourceBadgeEl.textContent = "未選択";
    sourceBadgeEl.className = "source-badge is-empty";
    sourceNameEl.textContent = "画像または手描き";
    sourceMetaEl.textContent = "画像を開くか、黒ブラシで描いて変換します";
    sourceMetaEl.classList.remove("is-dirty");
    return;
  }

  if (state.isDirty) {
    sourceMetaEl.textContent = "未変換の変更あり（「関数を生成」または Enter で変換）";
    sourceMetaEl.classList.add("is-dirty");
  } else if (state.extracted && state.extracted.stats) {
    const st = state.extracted.stats;
    const drop = st.droppedCells > 0 ? `（微小 ${st.droppedCells} 除外）` : "";
    sourceMetaEl.textContent = `${st.cellCount} セル / ${st.gaussianCount} ガウス項${drop}`;
    sourceMetaEl.classList.remove("is-dirty");
  } else {
    sourceMetaEl.textContent = "変換待機中";
    sourceMetaEl.classList.remove("is-dirty");
  }
}

function syncUIControls() {
  imageBinaryControls.classList.toggle("is-disabled", state.sourceKind !== "image");
  imgCustomCellsWrap.classList.toggle("hidden", state.detail !== "custom");
  imgThresholdVal.textContent = String(state.threshold);
  brushSizeVal.textContent = String(state.brushSize);

  inputK.readOnly = state.autoK;
  inputOmega.readOnly = state.autoOmega;
  inputBeta.readOnly = state.autoBeta;

  plotCanvas.classList.toggle("is-view", state.mode === "view" && !state.isPanning);
  plotCanvas.classList.toggle("is-panning", state.isPanning);
  plotCanvas.classList.toggle("is-brush", state.mode === "draw" || state.mode === "erase");
  brushSizeControl.classList.toggle("is-inactive", state.mode === "view");

  btnUndo.disabled = !history.canUndo();
  btnRedo.disabled = !history.canRedo();
  syncPlacementInputs();
  syncCanvasSizeInputs();
  updateSourceCard();
  updateBrushCursor();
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
      row.classList.toggle("is-hidden", !checkbox.checked);
      state.lastLegendSignature = items
        .map((it) => `${it.key}:${state.visibility[it.key] ? 1 : 0}`)
        .join("|");
      if (item.key === "fill") {
        drawCanvas();
      } else {
        drawOverlayCanvas();
      }
    });

    const symbol = document.createElement("span");
    symbol.className = "legend-symbol";
    if (item.type === "swatch") {
      const sw = document.createElement("span");
      sw.className = "legend-swatch";
      sw.style.color = item.color;
      symbol.appendChild(sw);
    } else if (item.type === "cell-box") {
      const box = document.createElement("span");
      box.className = "legend-cell-box";
      symbol.appendChild(box);
    } else if (item.type === "frame-box") {
      const box = document.createElement("span");
      box.className = "legend-frame-box";
      symbol.appendChild(box);
    } else {
      const line = document.createElement("span");
      line.className = "legend-line";
      line.style.color = item.color;
      symbol.appendChild(line);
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

function syncLegendFromState() {
  const m = state.modelResult;
  const legendItems = [];
  if (m) {
    legendItems.push({ key: "fill", type: "line", color: "#5b4bdb", label: "f(x)" });
    legendItems.push({ key: "cells", type: "cell-box", color: "#2b8a3e", label: "セル（上:赤 / 下:青）" });
  }
  if (state.sourceKind !== "none") {
    legendItems.push({ key: "underlay", type: "swatch", color: "#181c24", label: "下絵" });
  }
  legendItems.push({ key: "frame", type: "frame-box", label: "枠線" });
  updateLegendOverlay(legendItems);
}

function updateBrushCursor() {
  const show =
    (state.mode === "draw" || state.mode === "erase") &&
    state.pointerHover !== null &&
    !state.isPanning;
  if (!show) {
    brushCursorEl.classList.add("hidden");
    return;
  }
  const fb = state.paintFrameBounds || currentDefaultBounds();
  const frameW = Math.max(fb.xMax - fb.xMin, 1e-6);
  const frameH = Math.max(fb.yMax - fb.yMin, 1e-6);
  const diamX = Math.max(
    4,
    state.brushSize * (frameW / Math.max(state.paintWidth - 1, 1)) * state.pixelsPerUnit,
  );
  const diamY = Math.max(
    4,
    state.brushSize * (frameH / Math.max(state.paintHeight - 1, 1)) * state.pixelsPerUnit,
  );
  brushCursorEl.classList.remove("hidden");
  brushCursorEl.classList.toggle("is-eraser", state.mode === "erase");
  brushCursorEl.style.left = `${state.pointerHover.x}px`;
  brushCursorEl.style.top = `${state.pointerHover.y}px`;
  brushCursorEl.style.width = `${diamX}px`;
  brushCursorEl.style.height = `${diamY}px`;
}

function drawOverlayCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const width = state.canvasWidth;
  const height = state.canvasHeight;
  if (
    paintOverlayCanvas.width !== Math.round(width * dpr) ||
    paintOverlayCanvas.height !== Math.round(height * dpr)
  ) {
    paintOverlayCanvas.width = Math.round(width * dpr);
    paintOverlayCanvas.height = Math.round(height * dpr);
  }

  paintOverlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  paintOverlayCtx.clearRect(0, 0, width, height);

  const rect = getPlotRect();
  paintOverlayCtx.save();
  paintOverlayCtx.beginPath();
  paintOverlayCtx.rect(rect.x, rect.y, rect.w, rect.h);
  paintOverlayCtx.clip();

  // Draw the active canvas frame when visible
  if (state.visibility.frame) {
    const fb = state.paintFrameBounds || currentDefaultBounds();
    const tl = dataToScreen(fb.xMin, fb.yMax);
    const br = dataToScreen(fb.xMax, fb.yMin);
    paintOverlayCtx.save();
    if (state.mode !== "view") {
      paintOverlayCtx.strokeStyle = "rgba(76, 70, 216, 0.55)";
    } else if (state.sourceKind === "none") {
      paintOverlayCtx.strokeStyle = "rgba(120, 130, 150, 0.35)";
    } else {
      paintOverlayCtx.strokeStyle = "rgba(120, 130, 150, 0.4)";
    }
    paintOverlayCtx.lineWidth = 1.25;
    paintOverlayCtx.setLineDash([6, 4]);
    paintOverlayCtx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    paintOverlayCtx.restore();
  }

  // Draw crisp raster underlay (image mask or hand-drawn strokes)
  if (state.visibility.underlay && state.sourceKind !== "none") {
    const srcCanvas = state.sourceKind === "brush" ? paintCanvas : imageMaskCanvas;
    const b = state.currentMaskBounds || currentDefaultBounds();
    const tl = dataToScreen(b.xMin, b.yMax);
    const br = dataToScreen(b.xMax, b.yMin);
    const isDrawingNow = state.mode === "draw" || state.mode === "erase";
    const hasGraph = Boolean(state.modelResult && state.visibility.fill);
    const alpha = isDrawingNow || !hasGraph || state.isDirty ? 0.85 : 0.16;

    paintOverlayCtx.save();
    paintOverlayCtx.globalAlpha = alpha;
    paintOverlayCtx.imageSmoothingEnabled = true;
    paintOverlayCtx.drawImage(srcCanvas, tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    paintOverlayCtx.restore();
  }

  // Draw extracted cells with color-coded upper (red) and lower (blue) contours
  const m = state.modelResult;
  if (m && Array.isArray(m.strips) && state.visibility.cells) {
    const { xMin, xMax } = getViewBounds();
    const y0 = m.y0;
    const marginX = 2 / Math.max(state.pixelsPerUnit, 1e-4);

    for (let idx = 0; idx < m.strips.length; idx++) {
      const s = m.strips[idx];
      if (s.b < xMin || s.a > xMax) continue;
      const xStart = Math.max(s.a, xMin - marginX);
      const xEnd = Math.min(s.b, xMax + marginX);
      if (xEnd <= xStart) continue;

      const nPts = Math.max(8, Math.min(240, Math.ceil((xEnd - xStart) * state.pixelsPerUnit * 0.8) + 4));
      const dx = (xEnd - xStart) / (nPts - 1);
      const hue = (idx * 137.508) % 360;

      const upperPts = new Array(nPts);
      const lowerPts = new Array(nPts);
      for (let i = 0; i < nPts; i++) {
        const xv = xStart + i * dx;
        upperPts[i] = dataToScreen(xv, y0 + s.evalUpperRel(xv));
        lowerPts[i] = dataToScreen(xv, y0 + s.evalLowerRel(xv));
      }

      // 1) Translucent cell interior fill
      paintOverlayCtx.beginPath();
      for (let i = 0; i < nPts; i++) {
        if (i === 0) paintOverlayCtx.moveTo(upperPts[i].x, upperPts[i].y);
        else paintOverlayCtx.lineTo(upperPts[i].x, upperPts[i].y);
      }
      for (let i = nPts - 1; i >= 0; i--) {
        paintOverlayCtx.lineTo(lowerPts[i].x, lowerPts[i].y);
      }
      paintOverlayCtx.closePath();
      paintOverlayCtx.fillStyle = `hsla(${hue.toFixed(1)}, 70%, 52%, 0.20)`;
      paintOverlayCtx.fill();

      // 2) Subtle vertical cut walls at [a, b]
      paintOverlayCtx.save();
      paintOverlayCtx.strokeStyle = `hsla(${hue.toFixed(1)}, 45%, 38%, 0.55)`;
      paintOverlayCtx.lineWidth = 1.0;
      paintOverlayCtx.beginPath();
      if (s.a >= xMin - marginX) {
        paintOverlayCtx.moveTo(upperPts[0].x, upperPts[0].y);
        paintOverlayCtx.lineTo(lowerPts[0].x, lowerPts[0].y);
      }
      if (s.b <= xMax + marginX) {
        paintOverlayCtx.moveTo(upperPts[nPts - 1].x, upperPts[nPts - 1].y);
        paintOverlayCtx.lineTo(lowerPts[nPts - 1].x, lowerPts[nPts - 1].y);
      }
      paintOverlayCtx.stroke();
      paintOverlayCtx.restore();

      // 3) Upper contour U_c(x) in red
      paintOverlayCtx.save();
      paintOverlayCtx.strokeStyle = "#d62728";
      paintOverlayCtx.lineWidth = 1.65;
      paintOverlayCtx.globalAlpha = 0.92;
      paintOverlayCtx.lineCap = "round";
      paintOverlayCtx.lineJoin = "round";
      paintOverlayCtx.beginPath();
      for (let i = 0; i < nPts; i++) {
        if (i === 0) paintOverlayCtx.moveTo(upperPts[i].x, upperPts[i].y);
        else paintOverlayCtx.lineTo(upperPts[i].x, upperPts[i].y);
      }
      paintOverlayCtx.stroke();

      // 4) Lower contour L_c(x) in blue
      paintOverlayCtx.strokeStyle = "#1f77b4";
      paintOverlayCtx.beginPath();
      for (let i = 0; i < nPts; i++) {
        if (i === 0) paintOverlayCtx.moveTo(lowerPts[i].x, lowerPts[i].y);
        else paintOverlayCtx.lineTo(lowerPts[i].x, lowerPts[i].y);
      }
      paintOverlayCtx.stroke();
      paintOverlayCtx.restore();
    }
  }

  paintOverlayCtx.restore();
}

function drawCanvas() {
  state.renderToken += 1;
  if (state.renderRafId !== null) {
    cancelAnimationFrame(state.renderRafId);
    state.renderRafId = null;
  }
  const token = state.renderToken;

  const dpr = window.devicePixelRatio || 1;
  const width = state.canvasWidth;
  const height = state.canvasHeight;
  if (plotCanvas.width !== Math.round(width * dpr) || plotCanvas.height !== Math.round(height * dpr)) {
    plotCanvas.width = Math.round(width * dpr);
    plotCanvas.height = Math.round(height * dpr);
  }

  plotCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  plotCtx.clearRect(0, 0, width, height);
  plotCtx.fillStyle = "#ffffff";
  plotCtx.fillRect(0, 0, width, height);

  const rect = getPlotRect();
  const { xMin, xMax, yMin, yMax } = getViewBounds();
  const gridStep = niceStep(75 / state.pixelsPerUnit, 1);
  const xStart = Math.ceil(xMin / gridStep) * gridStep;
  const yStart = Math.ceil(yMin / gridStep) * gridStep;

  // Grid & origin axes inside clip rect
  plotCtx.save();
  plotCtx.beginPath();
  plotCtx.rect(rect.x, rect.y, rect.w, rect.h);
  plotCtx.clip();

  plotCtx.strokeStyle = "#eceff4";
  plotCtx.lineWidth = 1;
  for (let gx = xStart; gx <= xMax + gridStep * 0.5; gx += gridStep) {
    const { x } = dataToScreen(gx, 0);
    plotCtx.beginPath();
    plotCtx.moveTo(x, rect.y);
    plotCtx.lineTo(x, rect.y + rect.h);
    plotCtx.stroke();
  }
  for (let gy = yStart; gy <= yMax + gridStep * 0.5; gy += gridStep) {
    const { y } = dataToScreen(0, gy);
    plotCtx.beginPath();
    plotCtx.moveTo(rect.x, y);
    plotCtx.lineTo(rect.x + rect.w, y);
    plotCtx.stroke();
  }

  plotCtx.strokeStyle = "#9aa3b2";
  plotCtx.lineWidth = 1.2;
  if (xMin <= 0 && xMax >= 0) {
    const { x } = dataToScreen(0, 0);
    plotCtx.beginPath();
    plotCtx.moveTo(x, rect.y);
    plotCtx.lineTo(x, rect.y + rect.h);
    plotCtx.stroke();
  }
  if (yMin <= 0 && yMax >= 0) {
    const { y } = dataToScreen(0, 0);
    plotCtx.beginPath();
    plotCtx.moveTo(rect.x, y);
    plotCtx.lineTo(rect.x + rect.w, y);
    plotCtx.stroke();
  }
  plotCtx.restore();

  // Plot border & axis ticks outside clip rect
  plotCtx.strokeStyle = "#bcc4d0";
  plotCtx.lineWidth = 1;
  plotCtx.strokeRect(rect.x, rect.y, rect.w, rect.h);

  plotCtx.fillStyle = "#5a6375";
  plotCtx.font = "11px Consolas, monospace";
  plotCtx.textAlign = "center";
  plotCtx.textBaseline = "top";
  for (let gx = xStart; gx <= xMax + gridStep * 0.5; gx += gridStep) {
    const { x } = dataToScreen(gx, 0);
    if (x >= rect.x - 2 && x <= rect.x + rect.w + 2) {
      plotCtx.fillText(formatTick(gx, gridStep), x, rect.y + rect.h + 6);
    }
  }

  plotCtx.textAlign = "right";
  plotCtx.textBaseline = "middle";
  for (let gy = yStart; gy <= yMax + gridStep * 0.5; gy += gridStep) {
    const { y } = dataToScreen(0, gy);
    if (y >= rect.y - 2 && y <= rect.y + rect.h + 2) {
      plotCtx.fillText(formatTick(gy, gridStep), rect.x - 6, y);
    }
  }

  const m = state.modelResult;
  syncLegendFromState();
  drawOverlayCanvas();

  if (!m || !state.visibility.fill) {
    return;
  }

  // Full-resolution graph stroke (no sample caps or cycle drops)
  const lineWidth = Math.max(0.45, Math.min(1.4, (state.pixelsPerUnit / 60) * 0.75));
  const strokeAlpha = Math.max(0.65, Math.min(0.92, 0.65 + (state.pixelsPerUnit - 45) / 400));

  let activeLeft = xMin;
  let activeRight = xMax;
  if (m.useWindow && Array.isArray(m.strips) && m.strips.length > 0) {
    let sMin = Infinity;
    let sMax = -Infinity;
    for (const s of m.strips) {
      if (s.a - s.pad < sMin) sMin = s.a - s.pad;
      if (s.b + s.pad > sMax) sMax = s.b + s.pad;
    }
    activeLeft = sMin;
    activeRight = sMax;
  }

  const drawMinX = Math.max(xMin, activeLeft);
  const drawMaxX = Math.min(xMax, activeRight);
  const activeSpan = Math.max(drawMaxX - drawMinX, 0);

  const cyclesK = (m.k * activeSpan) / (2 * Math.PI);
  const samplesFromK = Math.ceil(cyclesK * 24);
  const sweepsOmega = m.omega ? (m.omega * activeSpan) / Math.PI : 0;
  const samplesPerSweep = Math.max(48, Math.min(256, Math.round((m.beta || 20) * 1.5)));
  const samplesFromOmega = Math.ceil(sweepsOmega * samplesPerSweep);
  const samplesFromPixels = Math.max(4000, Math.ceil(rect.w * dpr * 4));
  const OOM_MAX_SAMPLES = 4000000;
  const nActiveSamples =
    activeSpan > 1e-12
      ? Math.min(OOM_MAX_SAMPLES, Math.max(samplesFromK, samplesFromOmega, samplesFromPixels))
      : 0;

  const strokeSegment = (x0, x1, count) => {
    const n = Math.max(2, Math.floor(count));
    const segSpan = Math.max(x1 - x0, 1e-12);
    const dxSeg = segSpan / (n - 1);
    const ys = typeof m.evalColoringRange === "function" ? m.evalColoringRange(x0, x1, n) : null;

    plotCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    plotCtx.save();
    plotCtx.beginPath();
    plotCtx.rect(rect.x, rect.y, rect.w, rect.h);
    plotCtx.clip();
    plotCtx.globalAlpha = strokeAlpha;
    plotCtx.strokeStyle = "#5b4bdb";
    plotCtx.lineWidth = lineWidth;
    plotCtx.lineCap = "butt";
    plotCtx.lineJoin = "bevel";
    plotCtx.beginPath();
    for (let i = 0; i < n; i++) {
      const xv = x0 + i * dxSeg;
      const yv = ys ? ys[i] : m.evalColoring(xv);
      const pt = dataToScreen(xv, yv);
      if (i === 0) plotCtx.moveTo(pt.x, pt.y);
      else plotCtx.lineTo(pt.x, pt.y);
    }
    plotCtx.stroke();
    plotCtx.restore();
  };

  if (nActiveSamples === 0) {
    strokeSegment(xMin, xMax, 64);
    return;
  }

  if (drawMinX > xMin + 1e-12) {
    strokeSegment(xMin, drawMinX, 64);
  }
  if (xMax > drawMaxX + 1e-12) {
    strokeSegment(drawMaxX, xMax, 64);
  }

  const CHUNK_SIZE = 32768;
  const dxActive = activeSpan / (nActiveSamples - 1);

  if (nActiveSamples <= 120000) {
    let chunkStart = 0;
    while (chunkStart < nActiveSamples - 1) {
      const chunkEnd = Math.min(nActiveSamples - 1, chunkStart + CHUNK_SIZE - 1);
      strokeSegment(
        drawMinX + chunkStart * dxActive,
        drawMinX + chunkEnd * dxActive,
        chunkEnd - chunkStart + 1,
      );
      chunkStart = chunkEnd;
    }
    return;
  }

  let chunkStart = 0;
  const renderNextBatch = () => {
    if (token !== state.renderToken) {
      return;
    }
    state.renderRafId = null;
    const t0 = performance.now();
    while (chunkStart < nActiveSamples - 1) {
      const chunkEnd = Math.min(nActiveSamples - 1, chunkStart + CHUNK_SIZE - 1);
      strokeSegment(
        drawMinX + chunkStart * dxActive,
        drawMinX + chunkEnd * dxActive,
        chunkEnd - chunkStart + 1,
      );
      chunkStart = chunkEnd;
      if (performance.now() - t0 >= 24) {
        break;
      }
    }
    if (chunkStart < nActiveSamples - 1) {
      state.renderRafId = requestAnimationFrame(renderNextBatch);
    }
  };
  renderNextBatch();
}

function resetView(redraw = true) {
  const rect = getPlotRect();
  let bounds = null;
  if (state.modelResult) {
    bounds = {
      xMin: state.modelResult.xMin,
      xMax: state.modelResult.xMax,
      yMin: state.modelResult.yBot,
      yMax: state.modelResult.yTop,
    };
  } else if (state.sourceKind === "image" && state.extracted?.stats) {
    bounds = state.extracted.stats;
  } else if (state.sourceKind === "image" && state.currentMaskBounds) {
    bounds = state.currentMaskBounds;
  } else {
    bounds = state.paintFrameBounds || currentDefaultBounds();
  }

  const xSpan = Math.max(bounds.xMax - bounds.xMin, 2);
  const ySpan = Math.max(bounds.yMax - bounds.yMin, 2);
  state.centerX = 0.5 * (bounds.xMin + bounds.xMax);
  state.centerY = 0.5 * (bounds.yMin + bounds.yMax);
  state.pixelsPerUnit = clampPixelsPerUnit(Math.min(rect.w / (xSpan * 1.25), rect.h / (ySpan * 1.25)));
  updateBrushCursor();
  if (redraw) {
    drawCanvas();
  }
}

function renderFormulaParts(parts) {
  if (!formulaPartsList) return;
  if (!parts || parts.length === 0) {
    const empty = document.createElement("div");
    empty.className = "formula-parts-empty";
    empty.textContent = "ここに補助式が1行ずつ表示されます（「関数を生成」を押してください）";
    formulaPartsList.replaceChildren(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const part of parts) {
    const row = document.createElement("div");
    row.className = "formula-part-row";

    const badge = document.createElement("span");
    badge.className = part.isFinal ? "formula-part-badge is-final" : "formula-part-badge";
    badge.textContent = part.label;

    const input = document.createElement("input");
    input.type = "text";
    input.readOnly = true;
    input.spellcheck = false;
    input.className = "formula-part-input";
    input.value = part.formula;
    input.addEventListener("focus", () => input.select());

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "formula-part-copy";
    copyBtn.textContent = "コピー";
    copyBtn.title = `${part.label} をクリップボードにコピー`;
    copyBtn.addEventListener("click", async () => {
      try {
        await writeClipboard(part.formula);
        copyBtn.textContent = "コピー済 ✓";
        copyBtn.classList.add("is-copied");
        setStatus(`${part.label} をコピーしました（${part.formula.length.toLocaleString()}文字）。`);
      } catch (err) {
        setStatus(`クリップボードコピーに失敗しました: ${err.message}`);
      }
    });

    row.appendChild(badge);
    row.appendChild(input);
    row.appendChild(copyBtn);
    frag.appendChild(row);
  }
  formulaPartsList.replaceChildren(frag);
}

function updateDisplayedFormula() {
  const useHelpers = Boolean(chkHelperFormulas?.checked);
  const fmt = selectFormat.value;
  const isMarkdown = fmt === "markdown";
  const showPartsList = useHelpers && !isMarkdown;

  if (btnDownloadMd) {
    btnDownloadMd.classList.toggle("hidden", !isMarkdown);
    btnDownloadMd.disabled = !state.modelResult;
  }
  if (formulaLabel) {
    if (isMarkdown) {
      formulaLabel.textContent = useHelpers
        ? "生成された Markdown (補助式・改行あり):"
        : "生成された Markdown (1本数式・改行あり):";
    } else {
      formulaLabel.textContent = useHelpers
        ? "生成された数式 (補助式あり・軽量):"
        : "生成された数式 (y = f(x)):";
    }
  }
  if (btnCopy) {
    btnCopy.textContent = isMarkdown ? "Markdownをコピー" : useHelpers ? "すべてコピー" : "数式をコピー";
  }

  if (formulaOutput) {
    formulaOutput.classList.toggle("is-markdown", isMarkdown);
  }
  if (!state.modelResult) {
    state.formulaText = "";
    formulaOutput.value = "";
    formulaOutput.scrollTop = 0;
    if (formulaMeta) formulaMeta.textContent = "";
    if (showPartsList) {
      formulaOutput.classList.add("hidden");
      formulaPartsList?.classList.remove("hidden");
      renderFormulaParts([]);
    } else {
      formulaOutput.classList.remove("hidden");
      formulaPartsList?.classList.add("hidden");
    }
    return;
  }

  if (isMarkdown) {
    const rawTitle = state.sourceName ? state.sourceName.replace(/\.[^.]+$/, "") : null;
    state.formulaText = formatMarkdownFormula(state.modelResult, 4, "f", {
      useHelpers,
      title: rawTitle,
    });
    formulaOutput.value = state.formulaText;
    formulaOutput.scrollTop = 0;
    formulaOutput.classList.remove("hidden");
    formulaPartsList?.classList.add("hidden");
    if (formulaMeta) {
      const lineCount = state.formulaText.split("\n").length;
      formulaMeta.textContent = `${lineCount.toLocaleString()}行 / ${state.formulaText.length.toLocaleString()}文字`;
    }
  } else if (showPartsList) {
    const parts = formatMeshFormulaParts(state.modelResult, fmt, 4, "f");
    state.formulaText = parts.map((p) => p.formula).join("\n");
    formulaOutput.value = state.formulaText;
    formulaOutput.scrollTop = 0;
    formulaOutput.classList.add("hidden");
    formulaPartsList?.classList.remove("hidden");
    renderFormulaParts(parts);
    if (formulaMeta) {
      formulaMeta.textContent = `${parts.length}式 / 合計 ${state.formulaText.length.toLocaleString()}文字`;
    }
  } else {
    state.formulaText = formatMeshFormula(state.modelResult, fmt, 4, "f", { useHelpers: false });
    formulaOutput.value = state.formulaText;
    formulaOutput.scrollTop = 0;
    formulaOutput.classList.remove("hidden");
    formulaPartsList?.classList.add("hidden");
    if (formulaMeta) {
      formulaMeta.textContent = `${state.formulaText.length.toLocaleString()}文字`;
    }
  }
}

function readParamOverrides() {
  let kVal = null;
  if (!state.autoK) {
    kVal = Number(inputK.value);
    if (!Number.isFinite(kVal) || kVal <= 0) {
      throw new Error("k（波の細かさ）には正の数値を入力してください。");
    }
  }

  let omegaVal = null;
  if (!state.autoOmega) {
    omegaVal = Number(inputOmega.value);
    if (!Number.isFinite(omegaVal) || omegaVal <= 0) {
      throw new Error("ω（メッシュ切替）には正の数値を入力してください。");
    }
  }

  let betaVal = null;
  if (!state.autoBeta) {
    betaVal = Number(inputBeta.value);
    if (!Number.isFinite(betaVal) || betaVal <= 0) {
      throw new Error("β（切替の鋭さ）には正の数値を入力してください。");
    }
  }

  const y0Val = Number(inputY0.value);
  if (!Number.isFinite(y0Val)) {
    throw new Error("収束値 y₀ には数値を入力してください。");
  }

  return { k: kVal, omega: omegaVal, beta: betaVal, y0: y0Val };
}

function captureSnapshot() {
  return {
    sourceKind: state.sourceKind,
    sourceName: state.sourceName,
    sourceImage: state.sourceImage,
    paintMask: state.sourceKind === "brush" ? new Uint8Array(state.paintMask) : null,
    paintWidth: state.paintWidth,
    paintHeight: state.paintHeight,
    defaultCanvasWidth: state.defaultCanvasWidth,
    defaultCanvasHeight: state.defaultCanvasHeight,
    paintFrameBounds: { ...state.paintFrameBounds },
    currentMaskBounds: { ...state.currentMaskBounds },
    placement: state.placement ? { ...state.placement } : null,
    threshold: state.threshold,
    invert: state.invert,
    imageMaxDim: state.imageMaxDim,
    detail: state.detail,
    customCells: state.customCells,
    minPointsPerCell: state.minPointsPerCell,
    y0Value: state.y0Value,
    autoK: state.autoK,
    kValue: state.kValue,
    autoOmega: state.autoOmega,
    omegaValue: state.omegaValue,
    autoBeta: state.autoBeta,
    betaValue: state.betaValue,
    hasConverted: Boolean(state.modelResult) && !state.isDirty,
    isDirty: state.isDirty,
  };
}

function applySnapshot(snap) {
  state.sourceKind = snap.sourceKind;
  state.sourceName = snap.sourceName;
  state.sourceImage = snap.sourceImage;
  const dw = Number(snap.defaultCanvasWidth) || DEFAULT_CANVAS_W;
  const dh = Number(snap.defaultCanvasHeight) || DEFAULT_CANVAS_H;
  state.defaultCanvasWidth = dw;
  state.defaultCanvasHeight = dh;
  const fallbackPx = computePaintPixelSize(dw, dh);
  const pw = Math.max(1, Math.floor(Number(snap.paintWidth) || fallbackPx.width));
  const ph = Math.max(1, Math.floor(Number(snap.paintHeight) || fallbackPx.height));
  state.paintWidth = pw;
  state.paintHeight = ph;
  state.paintMask = snap.paintMask ? new Uint8Array(snap.paintMask) : new Uint8Array(pw * ph);
  state.paintFrameBounds = snap.paintFrameBounds ? { ...snap.paintFrameBounds } : defaultBounds(dw, dh);
  state.currentMaskBounds = { ...snap.currentMaskBounds };
  state.placement = snap.placement ? { ...snap.placement } : null;

  state.threshold = snap.threshold;
  state.invert = snap.invert;
  state.imageMaxDim = Number(snap.imageMaxDim) || 640;
  state.detail = snap.detail;
  state.customCells = snap.customCells;
  state.minPointsPerCell = Math.max(2, Math.min(32, Math.floor(Number(snap.minPointsPerCell) || 12)));
  state.y0Value = snap.y0Value;
  state.autoK = snap.autoK;
  state.kValue = snap.kValue;
  state.autoOmega = snap.autoOmega;
  state.omegaValue = snap.omegaValue;
  state.autoBeta = snap.autoBeta;
  state.betaValue = snap.betaValue;
  state.isDirty = Boolean(snap.isDirty);

  imgThreshold.value = String(snap.threshold);
  imgInvert.checked = snap.invert;
  imgResolution.value = String(state.imageMaxDim);
  imgDetail.value = snap.detail;
  imgCustomCells.value = String(snap.customCells);
  inputMinCellPts.value = String(state.minPointsPerCell);
  inputY0.value = snap.y0Value;
  chkAutoK.checked = snap.autoK;
  inputK.value = snap.kValue;
  chkAutoOmega.checked = snap.autoOmega;
  inputOmega.value = snap.omegaValue;
  chkAutoBeta.checked = snap.autoBeta;
  inputBeta.value = snap.betaValue;

  if (state.sourceKind === "brush") {
    syncPaintCanvasFromMask(state.paintMask, pw, ph);
    imageMaskCtx.clearRect(0, 0, imageMaskCanvas.width, imageMaskCanvas.height);
  } else if (state.sourceKind === "image") {
    resizePaintBufferEmpty(pw, ph);
    syncImageMaskCanvas();
  } else {
    resizePaintBufferEmpty(pw, ph);
    imageMaskCtx.clearRect(0, 0, imageMaskCanvas.width, imageMaskCanvas.height);
  }

  if (snap.hasConverted && state.sourceKind !== "none") {
    const ok = convertAndGenerate({ pushHistory: false, autoResetView: false });
    if (ok) {
      syncUIControls();
      syncCanvasSizeInputs(true);
      return;
    }
  }

  state.baseExtracted = null;
  state.extracted = null;
  state.modelResult = null;
  updateDisplayedFormula();
  syncUIControls();
  syncCanvasSizeInputs(true);
  drawCanvas();
}

function mapFrameExtracted(rawExtracted, frameBounds) {
  const fb = frameBounds || currentDefaultBounds();
  const st = rawExtracted.stats;
  const rawBounds = st.maskBounds || defaultBounds();
  const rawW = Math.max(rawBounds.xMax - rawBounds.xMin, 1e-6);
  const rawH = Math.max(rawBounds.yMax - rawBounds.yMin, 1e-6);
  const rawCx = 0.5 * (rawBounds.xMin + rawBounds.xMax);
  const rawCy = 0.5 * (rawBounds.yMin + rawBounds.yMax);

  const fbW = Math.max(fb.xMax - fb.xMin, 1e-6);
  const fbH = Math.max(fb.yMax - fb.yMin, 1e-6);
  const fCx = 0.5 * (fb.xMin + fb.xMax);
  const fCy = 0.5 * (fb.yMin + fb.yMax);

  const sx = fbW / rawW;
  const sy = fbH / rawH;
  if (
    Math.abs(sx - 1) < 1e-9 &&
    Math.abs(sy - 1) < 1e-9 &&
    Math.abs(fCx - rawCx) < 1e-9 &&
    Math.abs(fCy - rawCy) < 1e-9
  ) {
    return rawExtracted;
  }
  const origW = Math.max(st.xMax - st.xMin, 0);
  const origH = Math.max(st.yMax - st.yMin, 0);
  const origCx = 0.5 * (st.xMin + st.xMax);
  const origCy = 0.5 * (st.yMin + st.yMax);
  return transformExtractedCells(rawExtracted, {
    centerX: fCx + (origCx - rawCx) * sx,
    centerY: fCy + (origCy - rawCy) * sy,
    width: origW > 1e-12 ? origW * sx : null,
    height: origH > 1e-12 ? origH * sy : null,
    keepAspect: false,
  });
}

function applyModelToState(extracted, params) {
  const model = buildImageMeshColoringModel(extracted.cells, params);
  state.extracted = extracted;
  state.currentMaskBounds = { ...extracted.stats.maskBounds };
  state.modelResult = model;
  state.isDirty = false;

  if (state.autoK) {
    inputK.value = String(model.k);
    state.kValue = inputK.value;
  }
  if (state.autoOmega) {
    inputOmega.value = String(model.omega);
    state.omegaValue = inputOmega.value;
  }
  if (state.autoBeta) {
    inputBeta.value = String(model.beta);
    state.betaValue = inputBeta.value;
  }

  updateDisplayedFormula();
  return model;
}

function getImageExtractOptions(width, height, maxDim) {
  const dim = Math.max(Number(maxDim) || 640, 320);
  const targetCols = dim >= 1024 ? 640 : dim >= 640 ? 420 : 220;
  const minRunPx = Math.max(1, Math.round(Math.max(width, height) * 0.0025));
  return { targetCols, minRunPx };
}

function convertAndGenerate({ pushHistory = true, autoResetView = false } = {}) {
  if (state.sourceKind === "none") {
    setStatus("「画像を開く」または「黒ブラシ」で絵を用意してください。");
    return false;
  }

  let params;
  try {
    params = readParamOverrides();
  } catch (err) {
    setStatus(err.message);
    return false;
  }

  const prev = pushHistory ? captureSnapshot() : null;
  const maxCells = getMaxCellsForDetail(state.detail, state.customCells);

  let applied;
  try {
    if (state.sourceKind === "image" && state.sourceImage) {
      const { width, height, luminance } = state.sourceImage;
      const mask = buildMaskFromLuminance(luminance, state.threshold, state.invert);
      const extractOpts = getImageExtractOptions(width, height, state.imageMaxDim);
      const raw = extractMeshCellsFromMask(mask, width, height, {
        maxCells,
        minPointsPerCell: state.minPointsPerCell,
        preserveFrame: false,
        ...extractOpts,
      });
      state.baseExtracted = raw;
      applied = state.placement
        ? transformExtractedCells(raw, { ...state.placement, keepAspect: false })
        : raw;
      syncImageMaskCanvas();
    } else {
      state.paintMask = readMaskFromPaintCanvas();
      if (!maskHasInk(state.paintMask)) {
        throw new Error("黒ブラシで何か描いてから「関数を生成」を押してください。");
      }
      const raw = extractMeshCellsFromMask(state.paintMask, state.paintWidth, state.paintHeight, {
        maxCells,
        minPointsPerCell: state.minPointsPerCell,
        preserveFrame: true,
      });
      applied = mapFrameExtracted(raw, state.paintFrameBounds);
      state.baseExtracted = applied;
    }
  } catch (err) {
    setStatus(err.message);
    return false;
  }

  let model;
  try {
    model = applyModelToState(applied, params);
  } catch (err) {
    setStatus(err.message);
    return false;
  }

  if (pushHistory && prev) {
    history.push(prev);
  }
  if (autoResetView) {
    resetView(false);
  }

  syncUIControls();
  drawCanvas();

  const st = applied.stats;
  const label = state.sourceKind === "image" ? state.sourceName : "手描き";
  setStatus(
    `${label}: ${st.cellCount} セル / ${st.gaussianCount} ガウス項 → y = f(x) を生成しました（k=${model.k}, ω=${model.omega}, β=${model.beta}）`,
  );
  return true;
}

function applyPlacementTransform(transformOpts, statusMessage) {
  if (!state.extracted?.stats || state.sourceKind === "none") {
    syncPlacementInputs();
    return "unchanged";
  }

  let params;
  try {
    params = readParamOverrides();
  } catch (err) {
    setStatus(err.message);
    syncPlacementInputs();
    return "invalid";
  }

  const prev = captureSnapshot();
  let transformed;
  try {
    transformed = transformExtractedCells(state.extracted, transformOpts);
  } catch (err) {
    setStatus(err.message);
    syncPlacementInputs();
    return "invalid";
  }

  const stOld = state.extracted.stats;
  const origCx = 0.5 * (stOld.xMin + stOld.xMax);
  const origCy = 0.5 * (stOld.yMin + stOld.yMax);

  const stNew = transformed.stats;
  const newW = Math.max(stNew.xMax - stNew.xMin, 0);
  const newH = Math.max(stNew.yMax - stNew.yMin, 0);
  const noChange =
    Math.abs(transformed.scaleX - 1) <= 1e-9 &&
    Math.abs(transformed.scaleY - 1) <= 1e-9 &&
    Math.abs(transformed.centerX - origCx) <= 1e-9 &&
    Math.abs(transformed.centerY - origCy) <= 1e-9;
  if (noChange) {
    syncPlacementInputs();
    return "unchanged";
  }

  let model;
  try {
    model = buildImageMeshColoringModel(transformed.cells, params);
  } catch (err) {
    setStatus(err.message);
    syncPlacementInputs();
    return "invalid";
  }

  if (state.sourceKind === "brush" || state.sourceKind === "image") {
    const fb = state.paintFrameBounds || currentDefaultBounds();
    const tx = (x) => transformed.centerX + (x - origCx) * transformed.scaleX;
    const ty = (y) => transformed.centerY + (y - origCy) * transformed.scaleY;
    state.paintFrameBounds = {
      xMin: tx(fb.xMin),
      xMax: tx(fb.xMax),
      yMin: ty(fb.yMin),
      yMax: ty(fb.yMax),
    };
  }

  state.placement = {
    centerX: transformed.centerX,
    centerY: transformed.centerY,
    width: newW,
    height: newH,
  };
  state.extracted = transformed;
  state.currentMaskBounds = { ...stNew.maskBounds };
  state.modelResult = model;
  state.isDirty = false;

  if (state.autoK) {
    inputK.value = String(model.k);
    state.kValue = inputK.value;
  }
  if (state.autoOmega) {
    inputOmega.value = String(model.omega);
    state.omegaValue = inputOmega.value;
  }
  if (state.autoBeta) {
    inputBeta.value = String(model.beta);
    state.betaValue = inputBeta.value;
  }
  updateDisplayedFormula();

  const bounds = getViewBounds();
  const outOfView =
    stNew.xMax < bounds.xMin ||
    stNew.xMin > bounds.xMax ||
    stNew.yMax < bounds.yMin ||
    stNew.yMin > bounds.yMax;
  if (outOfView) {
    resetView(false);
  }

  history.push(prev);
  syncUIControls();
  drawCanvas();
  setStatus(statusMessage(transformed, newW, newH));
  return "applied";
}

function applyPositionFromInputs() {
  if (!state.extracted?.stats) {
    syncPlacementInputs();
    return "unchanged";
  }
  const rawX = inputPosX.value.trim();
  const rawY = inputPosY.value.trim();
  const tx = Number(rawX);
  const ty = Number(rawY);
  if (rawX === "" || rawY === "" || !Number.isFinite(tx) || !Number.isFinite(ty)) {
    setStatus("位置（中心） (x, y) には数値を入力してください。");
    syncPlacementInputs();
    return "invalid";
  }
  return applyPlacementTransform(
    { centerX: tx, centerY: ty },
    (tr) => `絵の位置（中心）を (${formatCompactNumber(tr.centerX)}, ${formatCompactNumber(tr.centerY)}) に移動しました。`,
  );
}

function applySizeFromInput(axis) {
  if (!state.extracted?.stats) {
    syncPlacementInputs();
    return "unchanged";
  }
  const raw = (axis === "w" ? inputSizeW : inputSizeH).value.trim();
  const val = Number(raw);
  if (raw === "" || !Number.isFinite(val) || val <= 0) {
    setStatus("サイズ（幅・高さ）には 0 より大きい数値を入力してください。");
    syncPlacementInputs();
    return "invalid";
  }
  const keepAspect = chkLockAspect.checked;
  const opts = axis === "w" ? { width: val, keepAspect } : { height: val, keepAspect };
  return applyPlacementTransform(
    opts,
    (_tr, w, h) => `絵のサイズを 幅 ${formatCompactNumber(w)} × 高さ ${formatCompactNumber(h)} に変更しました。`,
  );
}

function applyCanvasSizeFromInputs() {
  const rawW = inputCanvasW.value.trim();
  const rawH = inputCanvasH.value.trim();
  const newW = Number(rawW);
  const newH = Number(rawH);
  if (
    rawW === "" ||
    rawH === "" ||
    !Number.isFinite(newW) ||
    !Number.isFinite(newH) ||
    newW <= 0 ||
    newH <= 0
  ) {
    setStatus("キャンバスサイズ（幅・高さ）には 0 より大きい数値を入力してください。");
    syncCanvasSizeInputs(true);
    return "invalid";
  }

  const oldFb = state.paintFrameBounds || currentDefaultBounds();
  const oldW = Math.max(oldFb.xMax - oldFb.xMin, 1e-6);
  const oldH = Math.max(oldFb.yMax - oldFb.yMin, 1e-6);
  if (Math.abs(newW - oldW) <= 1e-9 && Math.abs(newH - oldH) <= 1e-9) {
    syncCanvasSizeInputs(true);
    return "unchanged";
  }

  const prev = captureSnapshot();
  const cx = 0.5 * (oldFb.xMin + oldFb.xMax);
  const cy = 0.5 * (oldFb.yMin + oldFb.yMax);
  const newFb = {
    xMin: cx - 0.5 * newW,
    xMax: cx + 0.5 * newW,
    yMin: cy - 0.5 * newH,
    yMax: cy + 0.5 * newH,
  };
  const { width: newPW, height: newPH } = computePaintPixelSize(newW, newH);
  state.defaultCanvasWidth = newW;
  state.defaultCanvasHeight = newH;

  if (state.sourceKind === "brush") {
    const tempCanvas = document.createElement("canvas");
    tempCanvas.width = state.paintWidth;
    tempCanvas.height = state.paintHeight;
    const tempCtx = tempCanvas.getContext("2d");
    tempCtx.drawImage(paintCanvas, 0, 0);

    paintCanvas.width = newPW;
    paintCanvas.height = newPH;
    paintCtx.clearRect(0, 0, newPW, newPH);
    paintCtx.save();
    paintCtx.imageSmoothingEnabled = true;
    const dstX0 = ((oldFb.xMin - newFb.xMin) / newW) * newPW;
    const dstY0 = ((newFb.yMax - oldFb.yMax) / newH) * newPH;
    const dstW = (oldW / newW) * newPW;
    const dstH = (oldH / newH) * newPH;
    paintCtx.drawImage(tempCanvas, dstX0, dstY0, dstW, dstH);
    paintCtx.restore();

    state.paintWidth = newPW;
    state.paintHeight = newPH;
    state.paintMask = readMaskFromPaintCanvas();
    syncPaintCanvasFromMask(state.paintMask, newPW, newPH);
    state.paintFrameBounds = newFb;
    state.currentMaskBounds = { ...newFb };
    if ((newW < oldW - 1e-9 || newH < oldH - 1e-9) && state.modelResult) {
      state.isDirty = true;
    }
  } else {
    resizePaintBufferEmpty(newPW, newPH);
    state.paintFrameBounds = newFb;
    if (state.sourceKind === "none") {
      state.currentMaskBounds = { ...newFb };
    }
  }

  {
    const bounds = getViewBounds();
    const overflowsView =
      newFb.xMin < bounds.xMin ||
      newFb.xMax > bounds.xMax ||
      newFb.yMin < bounds.yMin ||
      newFb.yMax > bounds.yMax;
    if (overflowsView || state.sourceKind === "none") {
      resetView(false);
    }
  }

  history.push(prev);
  syncUIControls();
  syncCanvasSizeInputs(true);
  drawCanvas();
  setStatus(
    `手描きキャンバスサイズを 幅 ${formatCompactNumber(newW)} × 高さ ${formatCompactNumber(newH)} に変更しました。`,
  );
  return "applied";
}

function rasterizeImageElement(img, maxDim) {
  const limit = Math.max(Number(maxDim) || 640, 64);
  const scale = Math.min(1.0, limit / Math.max(img.width, img.height, 1));
  const w = Math.max(4, Math.round(img.width * scale));
  const h = Math.max(4, Math.round(img.height * scale));
  const workCanvas = document.createElement("canvas");
  workCanvas.width = w;
  workCanvas.height = h;
  const wCtx = workCanvas.getContext("2d");
  wCtx.fillStyle = "#ffffff";
  wCtx.fillRect(0, 0, w, h);
  wCtx.drawImage(img, 0, 0, w, h);
  const rgba = wCtx.getImageData(0, 0, w, h).data;
  const luminance = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const a = rgba[p + 3] / 255;
    const gray = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
    luminance[i] = Math.round(a * gray + (1 - a) * 255);
  }
  return { width: w, height: h, luminance };
}

function loadImageFromDataUrl(dataUrl, fileName) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const { width: w, height: h, luminance } = rasterizeImageElement(img, state.imageMaxDim);

      const prev = captureSnapshot();
      state.placement = null;
      state.sourceKind = "image";
      state.sourceName = fileName;
      state.sourceImage = { fileName, width: w, height: h, luminance, img };
      state.currentMaskBounds = computeImageMaskBounds(w, h, luminance);
      state.paintFrameBounds = { ...state.currentMaskBounds };
      const { width: pw, height: ph } = computePaintPixelSize(
        state.paintFrameBounds.xMax - state.paintFrameBounds.xMin,
        state.paintFrameBounds.yMax - state.paintFrameBounds.yMin,
      );
      resizePaintBufferEmpty(pw, ph);
      state.isDirty = true;
      state.baseExtracted = null;
      state.extracted = null;
      state.modelResult = null;
      updateDisplayedFormula();
      if (state.autoK) {
        inputK.value = "";
        state.kValue = "";
      }
      if (state.autoOmega) {
        inputOmega.value = "";
        state.omegaValue = "";
      }
      if (state.autoBeta) {
        inputBeta.value = "";
        state.betaValue = "";
      }
      state.visibility.underlay = true;
      state.visibility.fill = true;
      syncImageMaskCanvas();

      // Switch to view mode so imported image underlay is immediately navigable
      if (state.mode !== "view") {
        setMode("view");
      }

      history.push(prev);
      resetView(false);
      syncUIControls();
      drawCanvas();
      setStatus(`「${fileName}」を読み込みました。しきい値や反転を調整し、「関数を生成」(Enter) で数式に変換できます。`);
      resolve();
    };
    img.onerror = () => reject(new Error("画像を読み込めませんでした。"));
    img.src = dataUrl;
  });
}

function openImageFilePicker() {
  if (window.electronAPI && typeof window.electronAPI.openImageFile === "function") {
    window.electronAPI
      .openImageFile()
      .then((res) => {
        if (!res.canceled) {
          return loadImageFromDataUrl(res.dataUrl, res.fileName);
        }
        return undefined;
      })
      .catch((err) => setStatus(err.message));
    return;
  }
  imageFileFallback.value = "";
  imageFileFallback.click();
}

function setMode(newMode) {
  state.mode = newMode;
  for (const radio of modeRadios) {
    radio.checked = radio.value === newMode;
  }
  if ((newMode === "draw" || newMode === "erase") && !state.visibility.underlay) {
    state.visibility.underlay = true;
  }
  syncLegendFromState();
  drawOverlayCanvas();
  syncUIControls();
  if (newMode === "draw") {
    setStatus("黒ブラシ: ドラッグで黒く描き、終了後に「関数を生成」(Enter) を押してください。");
  } else if (newMode === "erase") {
    setStatus("消しゴム: ドラッグで描いた線を消去できます。右ドラッグで画面移動も可能です。");
  } else {
    setStatus("表示・移動: ドラッグで移動、ホイールで拡大・縮小できます。");
  }
}

function paintStrokeSegment(fromPt, toPt, isErase) {
  paintCtx.save();
  paintCtx.globalCompositeOperation = isErase ? "destination-out" : "source-over";
  paintCtx.strokeStyle = "#181c24";
  paintCtx.fillStyle = "#181c24";
  paintCtx.lineWidth = state.brushSize;
  paintCtx.lineCap = "round";
  paintCtx.lineJoin = "round";

  const dx = toPt.px - fromPt.px;
  const dy = toPt.py - fromPt.py;
  if (Math.hypot(dx, dy) < 0.25) {
    paintCtx.beginPath();
    paintCtx.arc(toPt.px, toPt.py, state.brushSize * 0.5, 0, Math.PI * 2);
    paintCtx.fill();
  } else {
    paintCtx.beginPath();
    paintCtx.moveTo(fromPt.px, fromPt.py);
    paintCtx.lineTo(toPt.px, toPt.py);
    paintCtx.stroke();
  }
  paintCtx.restore();
}

function finishBrushStroke() {
  if (!state.isPainting) return;
  state.isPainting = false;
  state.lastPaintPt = null;
  state.paintMask = readMaskFromPaintCanvas();
  state.isDirty = true;
  if (state.preStrokeSnapshot) {
    history.push(state.preStrokeSnapshot);
    state.preStrokeSnapshot = null;
  }
  syncUIControls();
  drawOverlayCanvas();
  setStatus("描画を更新しました。「関数を生成」(Enter) を押すと1本の数式に変換します。");
}

function performUndo() {
  const prev = history.undo(captureSnapshot());
  if (!prev) return;
  applySnapshot(prev);
  setStatus("1つ前の状態に戻しました。");
}

function performRedo() {
  const next = history.redo(captureSnapshot());
  if (!next) return;
  applySnapshot(next);
  setStatus("操作をやり直しました。");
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
      // Fallback to execCommand copy on non-HTTPS origins or restricted contexts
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

function loadImageFile(file, fallbackName = "画像.png") {
  if (!file) return;
  const name = file.name || fallbackName;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      await loadImageFromDataUrl(String(reader.result), name);
    } catch (err) {
      setStatus(err.message);
    }
  };
  reader.onerror = () => setStatus("画像ファイルを読み込めませんでした。");
  reader.readAsDataURL(file);
}

// Toolbar & UI Events
btnOpenImage.addEventListener("click", openImageFilePicker);

imageFileFallback.addEventListener("change", () => {
  const file = imageFileFallback.files?.[0];
  if (!file) return;
  loadImageFile(file);
});

for (const radio of modeRadios) {
  radio.addEventListener("change", () => {
    if (radio.checked) {
      setMode(radio.value);
    }
  });
}

inputBrushSize.addEventListener("input", () => {
  state.brushSize = Number(inputBrushSize.value) || 12;
  brushSizeVal.textContent = String(state.brushSize);
  updateBrushCursor();
});

btnUndo.addEventListener("click", performUndo);
btnRedo.addEventListener("click", performRedo);
btnResetView.addEventListener("click", () => {
  resetView(true);
  setStatus("表示範囲をリセットしました。");
});

btnClear.addEventListener("click", () => {
  if (state.sourceKind === "none" && !state.modelResult) {
    return;
  }
  history.push(captureSnapshot());
  const { width: pw, height: ph } = computePaintPixelSize(
    state.defaultCanvasWidth,
    state.defaultCanvasHeight,
  );
  resizePaintBufferEmpty(pw, ph);
  imageMaskCtx.clearRect(0, 0, imageMaskCanvas.width, imageMaskCanvas.height);
  state.paintFrameBounds = currentDefaultBounds();
  state.sourceKind = "none";
  state.sourceName = "";
  state.sourceImage = null;
  state.currentMaskBounds = currentDefaultBounds();
  state.baseExtracted = null;
  state.extracted = null;
  state.placement = null;
  state.isDirty = false;
  state.modelResult = null;
  updateDisplayedFormula();
  state.visibility.underlay = true;
  state.visibility.fill = true;
  if (state.autoK) {
    inputK.value = "";
    state.kValue = "";
  }
  if (state.autoOmega) {
    inputOmega.value = "";
    state.omegaValue = "";
  }
  if (state.autoBeta) {
    inputBeta.value = "";
    state.betaValue = "";
  }
  syncUIControls();
  drawCanvas();
  setStatus("キャンバスと数式をクリアしました。");
});

// Canvas Drag & Drop for Image Files
let dragDepth = 0;
canvasWrap.addEventListener("dragenter", (e) => {
  if (e.dataTransfer?.types?.includes("Files")) {
    e.preventDefault();
    dragDepth += 1;
    dropOverlayEl.classList.remove("hidden");
  }
});

canvasWrap.addEventListener("dragover", (e) => {
  if (e.dataTransfer?.types?.includes("Files")) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }
});

canvasWrap.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    dropOverlayEl.classList.add("hidden");
  }
});

canvasWrap.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlayEl.classList.add("hidden");
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  if (!file.type.startsWith("image/") && !/\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name)) {
    setStatus("画像ファイル（PNG / JPG / WebP / BMP / GIF）をドロップしてください。");
    return;
  }
  loadImageFile(file);
});

window.addEventListener("paste", (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        e.preventDefault();
        loadImageFile(file, "貼り付け画像.png");
      }
      return;
    }
  }
});

// Canvas Pointer Interaction (Brush / Erase / Pan / Touch Pinch)
const touchPointers = new Map();
let pinchState = null;

function cancelInProgressStroke() {
  state.isPainting = false;
  state.lastPaintPt = null;
  const snap = state.preStrokeSnapshot;
  state.preStrokeSnapshot = null;
  if (!snap) return;
  state.sourceKind = snap.sourceKind;
  state.sourceName = snap.sourceName;
  state.sourceImage = snap.sourceImage;
  state.paintFrameBounds = snap.paintFrameBounds ? { ...snap.paintFrameBounds } : currentDefaultBounds();
  state.currentMaskBounds = snap.currentMaskBounds ? { ...snap.currentMaskBounds } : currentDefaultBounds();
  state.placement = snap.placement ? { ...snap.placement } : null;
  if (snap.sourceKind === "brush" && snap.paintMask) {
    const pw = Math.max(1, Math.floor(Number(snap.paintWidth) || state.paintWidth));
    const ph = Math.max(1, Math.floor(Number(snap.paintHeight) || state.paintHeight));
    state.paintMask = new Uint8Array(snap.paintMask);
    syncPaintCanvasFromMask(state.paintMask, pw, ph);
  } else {
    resizePaintBufferEmpty(state.paintWidth, state.paintHeight);
  }
  syncLegendFromState();
  syncUIControls();
  drawOverlayCanvas();
}

plotCanvas.addEventListener("contextmenu", (e) => e.preventDefault());

plotCanvas.addEventListener("pointerdown", (e) => {
  const cRect = plotCanvas.getBoundingClientRect();
  const sx = e.clientX - cRect.left;
  const sy = e.clientY - cRect.top;
  const isTouch = e.pointerType === "touch";
  state.pointerHover = isTouch ? null : { x: sx, y: sy };

  if (isTouch) {
    touchPointers.set(e.pointerId, { x: sx, y: sy });
    try {
      plotCanvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on unsupported browsers
    }
    if (touchPointers.size === 2) {
      if (state.isPainting) {
        cancelInProgressStroke();
      }
      state.isPanning = false;
      state.activePointerId = null;
      const pts = Array.from(touchPointers.values());
      const midX = 0.5 * (pts[0].x + pts[1].x);
      const midY = 0.5 * (pts[0].y + pts[1].y);
      pinchState = {
        dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
        pixelsPerUnit: state.pixelsPerUnit,
        midData: screenToData(midX, midY),
      };
      syncUIControls();
      return;
    }
    if (touchPointers.size > 2) {
      return;
    }
  }

  if (e.button === 2 || e.button === 1 || (e.button === 0 && state.mode === "view")) {
    state.isPanning = true;
    state.activePointerId = e.pointerId;
    state.panStartPx = { x: sx, y: sy };
    state.panStartCenter = { x: state.centerX, y: state.centerY };
    plotCanvas.setPointerCapture(e.pointerId);
    syncUIControls();
    return;
  }

  if (e.button === 0 && (state.mode === "draw" || state.mode === "erase")) {
    state.preStrokeSnapshot = captureSnapshot();
    if (!state.visibility.underlay) {
      state.visibility.underlay = true;
    }
    if (state.sourceKind === "none") {
      state.sourceKind = "brush";
      state.sourceName = "手描きキャンバス";
      state.paintFrameBounds = state.paintFrameBounds || currentDefaultBounds();
      state.currentMaskBounds = { ...state.paintFrameBounds };
      state.placement = null;
      const fbW = Math.max(state.paintFrameBounds.xMax - state.paintFrameBounds.xMin, 1e-6);
      const fbH = Math.max(state.paintFrameBounds.yMax - state.paintFrameBounds.yMin, 1e-6);
      const { width: pw, height: ph } = computePaintPixelSize(fbW, fbH);
      resizePaintBufferEmpty(pw, ph);
    } else if (state.sourceKind === "image") {
      bakeCurrentImageToBrush();
    }
    syncLegendFromState();

    const dataPt = screenToData(sx, sy);
    const paintPt = dataToPaintPx(dataPt.x, dataPt.y);
    state.isPainting = true;
    state.lastPaintPt = paintPt;
    state.activePointerId = e.pointerId;
    plotCanvas.setPointerCapture(e.pointerId);
    paintStrokeSegment(paintPt, paintPt, state.mode === "erase");
    drawOverlayCanvas();
    updateBrushCursor();
  }
});

plotCanvas.addEventListener("pointermove", (e) => {
  const cRect = plotCanvas.getBoundingClientRect();
  const sx = e.clientX - cRect.left;
  const sy = e.clientY - cRect.top;
  const isTouch = e.pointerType === "touch";
  state.pointerHover = isTouch ? null : { x: sx, y: sy };

  if (isTouch && touchPointers.has(e.pointerId)) {
    touchPointers.set(e.pointerId, { x: sx, y: sy });
    if (touchPointers.size === 2 && pinchState) {
      const pts = Array.from(touchPointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = 0.5 * (pts[0].x + pts[1].x);
      const midY = 0.5 * (pts[0].y + pts[1].y);
      const nextPpu = clampPixelsPerUnit(
        pinchState.pixelsPerUnit * (dist / Math.max(pinchState.dist, 1)),
      );
      state.pixelsPerUnit = nextPpu;
      const plotRect = getPlotRect();
      state.centerX = pinchState.midData.x - (midX - (plotRect.x + plotRect.w * 0.5)) / state.pixelsPerUnit;
      state.centerY = pinchState.midData.y + (midY - (plotRect.y + plotRect.h * 0.5)) / state.pixelsPerUnit;
      drawCanvas();
      updateBrushCursor();
      return;
    }
    if (pinchState) {
      return;
    }
  }

  if (state.isPanning) {
    const dxPx = sx - state.panStartPx.x;
    const dyPx = sy - state.panStartPx.y;
    state.centerX = state.panStartCenter.x - dxPx / state.pixelsPerUnit;
    state.centerY = state.panStartCenter.y + dyPx / state.pixelsPerUnit;
    drawCanvas();
    updateBrushCursor();
    return;
  }

  if (state.isPainting && state.lastPaintPt) {
    const dataPt = screenToData(sx, sy);
    const paintPt = dataToPaintPx(dataPt.x, dataPt.y);
    paintStrokeSegment(state.lastPaintPt, paintPt, state.mode === "erase");
    state.lastPaintPt = paintPt;
    drawOverlayCanvas();
  }

  updateBrushCursor();
});

const handlePointerFinish = (e) => {
  if (touchPointers.has(e.pointerId)) {
    touchPointers.delete(e.pointerId);
  }
  if (plotCanvas.hasPointerCapture && plotCanvas.hasPointerCapture(e.pointerId)) {
    try {
      plotCanvas.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore release errors
    }
  }
  if (state.activePointerId !== null && plotCanvas.hasPointerCapture(state.activePointerId)) {
    try {
      plotCanvas.releasePointerCapture(state.activePointerId);
    } catch {
      // Ignore release errors
    }
  }
  if (touchPointers.size < 2) {
    pinchState = null;
  }
  state.activePointerId = null;

  if (state.isPanning) {
    state.isPanning = false;
    syncUIControls();
    return;
  }
  if (state.isPainting) {
    finishBrushStroke();
  }
};

plotCanvas.addEventListener("pointerup", handlePointerFinish);
plotCanvas.addEventListener("pointercancel", handlePointerFinish);

plotCanvas.addEventListener("pointerleave", () => {
  state.pointerHover = null;
  updateBrushCursor();
});

plotCanvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const cRect = plotCanvas.getBoundingClientRect();
    const sx = e.clientX - cRect.left;
    const sy = e.clientY - cRect.top;
    const before = screenToData(sx, sy);

    const zoomFactor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nextPpu = clampPixelsPerUnit(state.pixelsPerUnit * zoomFactor);
    state.pixelsPerUnit = nextPpu;

    const plotRect = getPlotRect();
    state.centerX = before.x - (sx - (plotRect.x + plotRect.w * 0.5)) / state.pixelsPerUnit;
    state.centerY = before.y + (sy - (plotRect.y + plotRect.h * 0.5)) / state.pixelsPerUnit;
    drawCanvas();
    updateBrushCursor();
  },
  { passive: false },
);

// Side panel controls
let thresholdDragSnapshot = null;

imgThreshold.addEventListener("pointerdown", () => {
  if (!thresholdDragSnapshot) {
    thresholdDragSnapshot = captureSnapshot();
  }
});

imgThreshold.addEventListener("input", () => {
  state.threshold = Number(imgThreshold.value) || 128;
  imgThresholdVal.textContent = String(state.threshold);
  if (state.sourceKind === "image" && state.sourceImage) {
    state.currentMaskBounds = computeImageMaskBounds(
      state.sourceImage.width,
      state.sourceImage.height,
      state.sourceImage.luminance,
    );
    state.paintFrameBounds = { ...state.currentMaskBounds };
    state.isDirty = true;
    syncImageMaskCanvas();
    syncCanvasSizeInputs();
    updateSourceCard();
    drawOverlayCanvas();
  }
});

imgThreshold.addEventListener("change", () => {
  state.threshold = Number(imgThreshold.value) || 128;
  const prev = thresholdDragSnapshot || captureSnapshot();
  thresholdDragSnapshot = null;
  if (state.sourceKind === "image") {
    if (state.modelResult) {
      if (convertAndGenerate({ pushHistory: false, autoResetView: false })) {
        history.push(prev);
        syncUIControls();
      }
    } else {
      history.push(prev);
      syncUIControls();
    }
  }
});

imgInvert.addEventListener("change", () => {
  const prev = captureSnapshot();
  state.invert = Boolean(imgInvert.checked);
  if (state.sourceKind === "image" && state.sourceImage) {
    if (state.modelResult) {
      if (convertAndGenerate({ pushHistory: false, autoResetView: false })) {
        if (state.placement) {
          state.paintFrameBounds = { ...state.currentMaskBounds };
        }
        history.push(prev);
        syncUIControls();
        drawOverlayCanvas();
      } else {
        state.invert = prev.invert;
        imgInvert.checked = prev.invert;
      }
    } else {
      state.currentMaskBounds = computeImageMaskBounds(
        state.sourceImage.width,
        state.sourceImage.height,
        state.sourceImage.luminance,
      );
      state.paintFrameBounds = { ...state.currentMaskBounds };
      state.isDirty = true;
      syncImageMaskCanvas();
      history.push(prev);
      syncUIControls();
      drawCanvas();
    }
  }
});

imgResolution.addEventListener("change", () => {
  const prev = captureSnapshot();
  state.imageMaxDim = Number(imgResolution.value) || 640;
  if (state.sourceKind === "image" && state.sourceImage?.img) {
    const { width: w, height: h, luminance } = rasterizeImageElement(
      state.sourceImage.img,
      state.imageMaxDim,
    );
    state.sourceImage = {
      fileName: state.sourceImage.fileName,
      width: w,
      height: h,
      luminance,
      img: state.sourceImage.img,
    };
    state.currentMaskBounds = computeImageMaskBounds(w, h, luminance);
    state.paintFrameBounds = { ...state.currentMaskBounds };
    syncImageMaskCanvas();

    if (state.modelResult) {
      if (convertAndGenerate({ pushHistory: false, autoResetView: false })) {
        if (state.placement) {
          state.paintFrameBounds = { ...state.currentMaskBounds };
        }
        history.push(prev);
        syncUIControls();
        drawOverlayCanvas();
      } else {
        state.imageMaxDim = prev.imageMaxDim;
        imgResolution.value = String(prev.imageMaxDim);
        state.sourceImage = prev.sourceImage;
        state.currentMaskBounds = { ...prev.currentMaskBounds };
        state.paintFrameBounds = { ...prev.paintFrameBounds };
        syncImageMaskCanvas();
        syncUIControls();
      }
    } else {
      state.isDirty = true;
      history.push(prev);
      syncUIControls();
      drawCanvas();
      setStatus(`読み込み解像度を最大 ${state.imageMaxDim}px（${w}×${h}）に変更しました。`);
    }
  } else {
    setStatus(`読み込み解像度を最大 ${state.imageMaxDim}px に設定しました（次回読み込み時から適用）。`);
  }
});

imgDetail.addEventListener("change", () => {
  const prev = captureSnapshot();
  state.detail = imgDetail.value;
  syncUIControls();
  if (state.modelResult && state.sourceKind !== "none" && (!state.isDirty || state.sourceKind === "image")) {
    if (convertAndGenerate({ pushHistory: false, autoResetView: false })) {
      history.push(prev);
      syncUIControls();
    }
  }
});

imgCustomCells.addEventListener("change", () => {
  const prev = captureSnapshot();
  state.customCells = Math.max(1, Math.min(5000, Math.floor(Number(imgCustomCells.value) || 500)));
  imgCustomCells.value = String(state.customCells);
  if (state.modelResult && state.sourceKind !== "none" && state.detail === "custom" && (!state.isDirty || state.sourceKind === "image")) {
    if (convertAndGenerate({ pushHistory: false, autoResetView: false })) {
      history.push(prev);
      syncUIControls();
    }
  }
});

function normalizeMinCellPtsInput() {
  const nextVal = Math.max(2, Math.min(32, Math.floor(Number(inputMinCellPts.value) || 12)));
  inputMinCellPts.value = String(nextVal);
  return nextVal;
}

inputMinCellPts.addEventListener("change", () => {
  const prev = captureSnapshot();
  const nextVal = normalizeMinCellPtsInput();
  if (nextVal === prev.minPointsPerCell) {
    return;
  }
  state.minPointsPerCell = nextVal;
  if (state.modelResult && state.sourceKind !== "none" && (!state.isDirty || state.sourceKind === "image")) {
    if (convertAndGenerate({ pushHistory: false, autoResetView: false })) {
      history.push(prev);
      syncUIControls();
    }
  } else {
    history.push(prev);
    syncUIControls();
    setStatus(`セルあたりの最小点数を ${nextVal} 点に設定しました。`);
  }
});

function bindAutoParam(chk, input, autoKey, valKey) {
  chk.addEventListener("change", () => {
    const prev = captureSnapshot();
    state[autoKey] = chk.checked;
    syncUIControls();
    if (state.modelResult && state.sourceKind !== "none" && (!state.isDirty || state.sourceKind === "image")) {
      if (convertAndGenerate({ pushHistory: false, autoResetView: false })) {
        history.push(prev);
        syncUIControls();
      }
    }
  });
  input.addEventListener("change", () => {
    state[valKey] = input.value;
    if (!chk.checked && state.modelResult && state.sourceKind !== "none") {
      convertAndGenerate({ pushHistory: true, autoResetView: false });
    }
  });
}

bindAutoParam(chkAutoK, inputK, "autoK", "kValue");
bindAutoParam(chkAutoOmega, inputOmega, "autoOmega", "omegaValue");
bindAutoParam(chkAutoBeta, inputBeta, "autoBeta", "betaValue");

inputY0.addEventListener("change", () => {
  const prev = captureSnapshot();
  state.y0Value = inputY0.value;
  if (state.sourceKind !== "none" && state.modelResult) {
    if (convertAndGenerate({ pushHistory: false, autoResetView: false })) {
      history.push(prev);
      syncUIControls();
    } else {
      state.y0Value = prev.y0Value;
      inputY0.value = prev.y0Value;
    }
  }
});

inputPosX.addEventListener("change", applyPositionFromInputs);
inputPosY.addEventListener("change", applyPositionFromInputs);
inputSizeW.addEventListener("change", () => applySizeFromInput("w"));
inputSizeH.addEventListener("change", () => applySizeFromInput("h"));
inputCanvasW.addEventListener("change", applyCanvasSizeFromInputs);
inputCanvasH.addEventListener("change", applyCanvasSizeFromInputs);

selectFormat.addEventListener("change", updateDisplayedFormula);
chkHelperFormulas.addEventListener("change", () => {
  updateDisplayedFormula();
  if (state.modelResult) {
    const modeLabel = chkHelperFormulas.checked ? "補助式あり（軽量）" : "1本数式";
    setStatus(`${modeLabel}出力に切り替えました（${state.formulaText.length.toLocaleString()}文字）。`);
  }
});

btnGenerate.addEventListener("click", () => {
  convertAndGenerate({ pushHistory: true, autoResetView: false });
});

btnCopy.addEventListener("click", async () => {
  if (!state.formulaText) {
    setStatus("先に数式を生成してください。");
    return;
  }
  try {
    await writeClipboard(state.formulaText);
    const fmtLabel = selectFormat.options[selectFormat.selectedIndex]?.text || "";
    const helperTag = chkHelperFormulas.checked ? "・補助式あり" : "";
    setStatus(`数式 f(x) (${fmtLabel}${helperTag}) をクリップボードにコピーしました。`);
  } catch (err) {
    setStatus(`クリップボードコピーに失敗しました: ${err.message}`);
  }
});

if (btnDownloadMd) {
  btnDownloadMd.addEventListener("click", () => {
    if (!state.modelResult || !state.formulaText) {
      setStatus("先に数式を生成してください。");
      return;
    }
    const rawBase = state.sourceName ? state.sourceName.replace(/\.[^.]+$/, "") : "";
    const safeBase = rawBase.replace(/[\\/:*?"<>|]+/g, "_").trim() || "coloring-formula";
    const fileName = `${safeBase}.md`;
    const blob = new Blob([state.formulaText], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setStatus(`${fileName} を保存しました（${state.formulaText.length.toLocaleString()}文字）。`);
  });
}

// Resize observer for HiDPI canvases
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

// Keyboard shortcuts
window.addEventListener("keydown", (e) => {
  const active = document.activeElement;
  if (e.key === "Enter" && !e.isComposing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
    const tag = active ? active.tagName : "";
    if (tag === "BUTTON" || tag === "SELECT" || tag === "A" || tag === "SUMMARY") {
      return;
    }
    e.preventDefault();
    if (active === inputPosX || active === inputPosY) {
      if (applyPositionFromInputs() === "unchanged") {
        convertAndGenerate({ pushHistory: true, autoResetView: false });
      }
      return;
    }
    if (active === inputSizeW) {
      if (applySizeFromInput("w") === "unchanged") {
        convertAndGenerate({ pushHistory: true, autoResetView: false });
      }
      return;
    }
    if (active === inputSizeH) {
      if (applySizeFromInput("h") === "unchanged") {
        convertAndGenerate({ pushHistory: true, autoResetView: false });
      }
      return;
    }
    if (active === inputCanvasW || active === inputCanvasH) {
      const res = applyCanvasSizeFromInputs();
      if (res === "unchanged" && state.sourceKind !== "none") {
        convertAndGenerate({ pushHistory: true, autoResetView: false });
      }
      return;
    }
    if (active === inputMinCellPts) {
      state.minPointsPerCell = normalizeMinCellPtsInput();
    }
    if (active === inputK) state.kValue = inputK.value;
    if (active === inputOmega) state.omegaValue = inputOmega.value;
    if (active === inputBeta) state.betaValue = inputBeta.value;
    if (active === inputY0) state.y0Value = inputY0.value;
    convertAndGenerate({ pushHistory: true, autoResetView: false });
    return;
  }

  if (
    active &&
    (active.tagName === "INPUT" || active.tagName === "TEXTAREA") &&
    active.type !== "range" &&
    active.type !== "radio" &&
    active.type !== "checkbox" &&
    !active.readOnly &&
    !active.disabled
  ) {
    return;
  }

  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === "[") {
      state.brushSize = Math.max(2, state.brushSize - 2);
      inputBrushSize.value = String(state.brushSize);
      brushSizeVal.textContent = String(state.brushSize);
      updateBrushCursor();
      return;
    }
    if (e.key === "]") {
      state.brushSize = Math.min(36, state.brushSize + 2);
      inputBrushSize.value = String(state.brushSize);
      brushSizeVal.textContent = String(state.brushSize);
      updateBrushCursor();
      return;
    }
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

syncUIControls();
drawCanvas();
