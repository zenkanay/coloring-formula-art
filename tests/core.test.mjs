import assert from "node:assert/strict";
import test from "node:test";

import {
  alignExtremesToY0,
  buildColoringModel,
  buildImageMeshColoringModel,
  buildMeshColoringModel,
  createHistory,
  DEFAULT_MESH_BETA,
  extractMeshCellsFromMask,
  formatFormula,
  formatMarkdownFormula,
  formatMeshFormula,
  formatMeshFormulaParts,
  getPointsCenter,
  getPointsSize,
  movePointsCenterTo,
  parsePointsText,
  resizePointsTo,
  scalePoints,
  shiftPoints,
  splitPointsByCurve,
  transformExtractedCells,
} from "../src/core.js";

function evalPythonFormulaAt(formulaStr, x) {
  const lines = String(formulaStr)
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  assert.ok(lines.length >= 1 && lines[lines.length - 1].startsWith("y = "));
  const bodyLines = lines.map((line) => {
    const jsLine = line
      .replace(/\bnp\.arccos\(/g, "Math.acos(")
      .replace(/\bnp\.sin\(/g, "Math.sin(")
      .replace(/\bnp\.cos\(/g, "Math.cos(")
      .replace(/\bnp\.tanh\(/g, "Math.tanh(")
      .replace(/\bnp\.exp\(/g, "Math.exp(")
      .replace(/\bnp\.pi\b/g, "Math.PI");
    return jsLine.startsWith("y = ") ? `return ${jsLine.slice(4)};` : `const ${jsLine};`;
  });
  const fn = new Function("x", bodyLines.join("\n"));
  return fn(x);
}

test("parsePointsText: CSV with header and comments", () => {
  const text = `
    # sample coordinates
    x, y
    -2.0, 1.5
    0.0, 3.0 // peak
    2.0, 1.0
  `;
  const pts = parsePointsText(text);
  assert.deepEqual(pts, [
    [-2.0, 1.5],
    [0.0, 3.0],
    [2.0, 1.0],
  ]);
});

test("parsePointsText: space, tab, and parentheses", () => {
  const text = "(1.0, 2.5)\n3.0\t4.5\n5.0 6.5\n";
  const pts = parsePointsText(text);
  assert.deepEqual(pts, [
    [1.0, 2.5],
    [3.0, 4.5],
    [5.0, 6.5],
  ]);
});

test("parsePointsText: JSON variants", () => {
  const expected = [
    [-1, 2],
    [0, 3],
    [1, 2],
  ];
  assert.deepEqual(parsePointsText("[[-1, 2], [0, 3], [1, 2]]"), expected);
  assert.deepEqual(parsePointsText('{"x": [-1, 0, 1], "y": [2, 3, 2]}'), expected);
  assert.deepEqual(
    parsePointsText('[{"X": -1, "Y": 2}, {"X": 0, "Y": 3}, {"X": 1, "Y": 2}]'),
    expected,
  );
});

test("parsePointsText: Python arrays, np.array, and tuples", () => {
  const expected = [
    [-3, 1],
    [0, 4],
    [3, 1],
  ];
  assert.deepEqual(parsePointsText("X = np.array([-3, 0, 3])\nY = [1.0, 4.0, 1.0]"), expected);
  assert.deepEqual(parsePointsText("[(-3, 1), (0, 4), (3, 1)]"), expected);
});

test("parsePointsText: rejects empty or invalid inputs", () => {
  for (const bad of ["", "   \n ", "x, y\nabc, def", '{"x": [1, 2], "y": [1]}', "1, NaN"]) {
    assert.throws(() => parsePointsText(bad));
  }
});

function makeSBandPoints() {
  const n = 17;
  const pts = [
    [-4.2, 1.5 * Math.sin(0.7 * -4.2)],
    [4.2, 1.5 * Math.sin(0.7 * 4.2)],
  ];
  for (let i = 0; i < n; i++) {
    const x = -4.0 + (8.0 * i) / (n - 1);
    const center = 1.5 * Math.sin(0.7 * x);
    pts.push([x, center + 1.2]);
    pts.push([x, center - 1.2]);
  }
  // Deterministic shuffle
  const shuffled = [...pts].reverse();
  const curve = [];
  for (let i = 0; i < 30; i++) {
    const cx = -4.0 + (8.0 * i) / 29;
    curve.push([cx, 1.5 * Math.sin(0.7 * cx)]);
  }
  return { pts: shuffled, curve };
}

test("splitPointsByCurve: S-band reverse drag with hand tremor", () => {
  const { pts, curve } = makeSBandPoints();
  const tremor = curve.map((p) => [...p]);
  tremor[10][0] -= 0.08;
  tremor.reverse();

  const split = splitPointsByCurve(pts, tremor);
  assert.equal(split.upperIndices.length, 17);
  assert.equal(split.lowerIndices.length, 17);
  for (let i = 1; i < split.curveX.length; i++) {
    assert.ok(split.curveX[i] > split.curveX[i - 1]);
  }
  assert.ok(Math.abs(split.curveX[0] - -4.2) < 1e-9);
  assert.ok(Math.abs(split.curveX[split.curveX.length - 1] - 4.2) < 1e-9);

  for (const idx of split.upperIndices) {
    const [x, y] = pts[idx];
    assert.ok(y > 1.5 * Math.sin(0.7 * x));
  }
  for (const idx of split.lowerIndices) {
    const [x, y] = pts[idx];
    assert.ok(y < 1.5 * Math.sin(0.7 * x));
  }
});

test("buildColoringModel: fits contours and closes endpoints (window OFF & ON)", () => {
  const { pts, curve } = makeSBandPoints();
  const split = splitPointsByCurve(pts, curve);

  for (const useWindow of [false, true]) {
    const model = buildColoringModel(split, { useWindow });
    for (const [ux, uy] of split.upperPoints) {
      assert.ok(Math.abs(model.evalUpper(ux) - uy) < 0.05, `Upper mismatch at x=${ux}`);
    }
    for (const [lx, ly] of split.lowerPoints) {
      assert.ok(Math.abs(model.evalLower(lx) - ly) < 0.05, `Lower mismatch at x=${lx}`);
    }
    for (const xEnd of [model.xMin, model.xMax]) {
      const uEnd = model.evalUpper(xEnd);
      const lEnd = model.evalLower(xEnd);
      const fEnd = model.evalColoring(xEnd);
      assert.ok(Math.abs(uEnd - lEnd) < 0.05);
      assert.ok(Math.abs(fEnd - uEnd) < 0.05);
    }
  }
});

test("buildColoringModel: handles duplicate x and large y offset", () => {
  const pts = [
    [-2.0, 105.0],
    [0.0, 108.0],
    [0.0, 109.0],
    [0.0, 102.0],
    [2.0, 105.0],
  ];
  const curve = [
    [-2.0, 105.0],
    [0.0, 105.0],
    [2.0, 105.0],
  ];
  const split = splitPointsByCurve(pts, curve);
  const model = buildColoringModel(split, { sigma: 1.5, k: 20.0, useWindow: true });
  assert.ok(Math.abs(model.evalUpper(0.0) - 109.0) < 0.05);
  assert.ok(Math.abs(model.evalLower(0.0) - 102.0) < 0.05);
  assert.ok(Math.abs(model.evalUpper(-2.0) - 105.0) < 0.05);
  assert.ok(Math.abs(model.evalLower(2.0) - 105.0) < 0.05);
});

test("buildColoringModel: adaptive sigma passes through dense uneven cat silhouette accurately", () => {
  // Dense cat-like silhouette with sharp ears and steep ends (~48 points)
  const pts = [
    [-5.0, 0.0], [-4.95, 0.5], [-4.8, 1.2], [-4.5, 1.8], [-4.2, 2.0], [-3.8, 1.6], [-3.4, 0.9], [-3.0, 0.5],
    [-2.5, 0.3], [-2.0, 0.4], [-1.5, 0.6], [-1.0, 0.8], [-0.5, 0.9], [0.0, 0.95], [0.5, 0.9], [1.0, 0.75],
    [1.5, 0.8], [2.0, 1.1], [2.4, 1.6], [2.7, 2.5], [2.9, 2.9], [3.1, 2.4], [3.4, 1.9], [3.7, 2.0],
    [4.0, 2.6], [4.2, 2.9], [4.4, 2.2], [4.65, 1.5], [4.85, 0.8], [5.0, 0.0],
    [-4.8, -0.4], [-4.4, -0.8], [-3.8, -1.1], [-3.0, -1.3], [-2.3, -1.5], [-1.9, -2.0], [-1.5, -1.9],
    [-1.0, -1.5], [-0.3, -1.4], [0.5, -1.4], [1.2, -1.4], [1.9, -1.5], [2.4, -2.0], [2.8, -1.9],
    [3.3, -1.4], [4.0, -1.1], [4.6, -0.7], [4.9, -0.3],
  ];
  const curve = [
    [-5.0, 0.0],
    [0.0, 0.0],
    [5.0, 0.0],
  ];
  const split = splitPointsByCurve(pts, curve);

  for (const useWindow of [false, true]) {
    const model = buildColoringModel(split, { useWindow });
    assert.equal(model.adaptiveSigma, true);

    for (const [ux, uy] of split.upperPoints) {
      assert.ok(Math.abs(model.evalUpper(ux) - uy) < 1e-3, `Upper miss at x=${ux} (win=${useWindow})`);
    }
    for (const [lx, ly] of split.lowerPoints) {
      assert.ok(Math.abs(model.evalLower(lx) - ly) < 1e-3, `Lower miss at x=${lx} (win=${useWindow})`);
    }
    for (const xEnd of [model.xMin, model.xMax]) {
      assert.ok(Math.abs(model.evalUpper(xEnd) - model.evalLower(xEnd)) < 1e-3);
    }

    const desmos = formatFormula(model, "desmos");
    assert.ok(!/\de[+-]\d/i.test(desmos), "Desmos formula must not contain scientific notation");

    const py = formatFormula(model, "python");
    for (let i = 0; i <= 40; i++) {
      const x = -5.5 + (11.0 * i) / 40;
      const yEval = evalPythonFormulaAt(py, x);
      const yModel = model.evalColoring(x);
      assert.ok(
        Math.abs(yEval - yModel) < 1e-2,
        `Cat formula mismatch at x=${x} (win=${useWindow}): ${yEval} vs ${yModel}`,
      );
    }
  }

  const windowed = buildColoringModel(split, { useWindow: true });
  const span = windowed.xMax - windowed.xMin;
  assert.ok(Math.abs(windowed.evalColoring(windowed.xMin - 0.25 * span) - windowed.y0) < 0.05);
  assert.ok(Math.abs(windowed.evalColoring(windowed.xMax + 0.25 * span) - windowed.y0) < 0.05);
});

test("formatFormula: clean signs and evaluated Python formula matches model", () => {
  const pts = [
    [-3.0, 0.0],
    [-2.0, 2.2],
    [-1.0, 2.8],
    [0.0, 2.2],
    [1.0, 2.8],
    [2.0, 2.2],
    [3.0, 0.0],
    [-2.0, -2.0],
    [0.0, -2.8],
    [2.0, -2.0],
  ];
  const curve = [
    [-3.0, 0.0],
    [0.0, 0.0],
    [3.0, 0.0],
  ];
  const split = splitPointsByCurve(pts, curve);

  for (const useWindow of [false, true]) {
    const model = buildColoringModel(split, { sigma: 1.5, k: 25.0, useWindow });
    const desmos = formatFormula(model, "desmos");
    const text = formatFormula(model, "text");
    const py = formatFormula(model, "python");

    assert.ok(desmos.includes("\\frac{1+\\sin("));
    assert.ok(desmos.includes("e^{-\\frac{"));
    for (const s of [desmos, text, py]) {
      assert.ok(!s.includes("+-"), `Unexpected +- in ${s}`);
      assert.ok(!s.includes("-+"), `Unexpected -+ in ${s}`);
      assert.ok(!s.includes("(x--"), `Unexpected (x-- in ${s}`);
    }

    for (let i = 0; i <= 40; i++) {
      const x = model.xMin - 1.0 + (8.0 * i) / 40;
      const yEval = evalPythonFormulaAt(py, x);
      const yModel = model.evalColoring(x);
      assert.ok(
        Math.abs(yEval - yModel) < 1e-2,
        `Formula eval mismatch at x=${x} (useWindow=${useWindow}): ${yEval} vs ${yModel}`,
      );
    }
  }
});

test("splitPointsByCurve & buildColoringModel: endpointMode='split' assigns extreme points to one side only", () => {
  const pts = [
    [-4.0, 2.0], // leftmost: sits above separator y=0 -> Upper only
    [-2.0, 2.5],
    [0.0, 2.2],
    [2.0, 1.8],
    [-2.0, -1.8],
    [0.0, -2.2],
    [2.0, -2.5],
    [4.0, -2.0], // rightmost: sits below separator y=0 -> Lower only
  ];
  const curve = [
    [-4.5, 0.0],
    [4.5, 0.0],
  ];
  const split = splitPointsByCurve(pts, curve, { endpointMode: "split" });

  assert.equal(split.endpointMode, "split");
  assert.ok(split.upperIndices.includes(split.leftIdx));
  assert.ok(!split.lowerIndices.includes(split.leftIdx));
  assert.ok(split.lowerIndices.includes(split.rightIdx));
  assert.ok(!split.upperIndices.includes(split.rightIdx));
  assert.equal(split.upperPoints.length + split.lowerPoints.length, pts.length);

  const model = buildColoringModel(split, { useWindow: true });
  for (const [ux, uy] of split.upperPoints) {
    assert.ok(Math.abs(model.evalUpper(ux) - uy) < 1e-3);
  }
  for (const [lx, ly] of split.lowerPoints) {
    assert.ok(Math.abs(model.evalLower(lx) - ly) < 1e-3);
  }

  // Separator that puts all points on one side should fail
  assert.throws(() =>
    splitPointsByCurve(pts, [[-4.0, 5.0], [4.0, 5.0]], { endpointMode: "split" }),
  );
});

test("formatFormula: supports U(x) and L(x) targets with clean signs and accurate evaluation", () => {
  const pts = [
    [-3.0, 3.0],
    [-2.0, 5.2],
    [0.0, 5.5],
    [2.0, 5.2],
    [3.0, 3.0],
    [-2.0, 1.0],
    [0.0, 0.2],
    [2.0, 1.0],
  ];
  const split = splitPointsByCurve(pts, [[-3.0, 3.0], [3.0, 3.0]]);

  for (const [useWindow, y0] of [
    [false, 3.0],
    [false, -2.5],
    [true, 3.0],
    [true, -2.5],
  ]) {
    const model = buildColoringModel(split, { useWindow, y0 });
    for (const [target, evalRef] of [
      ["u", (x) => model.evalUpper(x)],
      ["l", (x) => model.evalLower(x)],
    ]) {
      const desmos = formatFormula(model, "desmos", 4, target);
      const text = formatFormula(model, "text", 4, target);
      const py = formatFormula(model, "python", 4, target);

      for (const s of [desmos, text, py]) {
        assert.ok(!s.includes("+-"), `Unexpected +- in ${s}`);
        assert.ok(!s.includes("-+"), `Unexpected -+ in ${s}`);
        assert.ok(!s.includes("+ -"), `Unexpected + - in ${s}`);
        assert.ok(!s.includes("(x--"), `Unexpected (x-- in ${s}`);
      }

      for (let i = 0; i <= 30; i++) {
        const x = -4.0 + (8.0 * i) / 30;
        const yEval = evalPythonFormulaAt(py, x);
        const yModel = evalRef(x);
        assert.ok(
          Math.abs(yEval - yModel) < 1e-2,
          `Target ${target} mismatch at x=${x} (win=${useWindow}, y0=${y0}): ${yEval} vs ${yModel}`,
        );
      }
    }
  }
});

test("createHistory: supports push, undo, redo, branch clearing, and limit", () => {
  const h = createHistory(3);
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), false);
  assert.equal(h.undo({ step: 0 }), null);

  h.push({ step: 0 });
  h.push({ step: 1 });
  assert.equal(h.canUndo(), true);
  assert.equal(h.size(), 2);

  // Undo step 2 -> 1 -> 0
  assert.deepEqual(h.undo({ step: 2 }), { step: 1 });
  assert.equal(h.canRedo(), true);
  assert.deepEqual(h.undo({ step: 1 }), { step: 0 });
  assert.equal(h.canUndo(), false);

  // Redo step 0 -> 1
  assert.deepEqual(h.redo({ step: 0 }), { step: 1 });
  assert.equal(h.canRedo(), true);

  // Pushing new state clears redo stack
  h.push({ step: 1 });
  assert.equal(h.canRedo(), false);
  assert.equal(h.redo({ step: 99 }), null);

  // Respects max limit (3)
  h.push({ step: 2 });
  h.push({ step: 3 });
  assert.equal(h.size(), 3);
  assert.deepEqual(h.undo({ step: 4 }), { step: 3 });
  assert.deepEqual(h.undo({ step: 3 }), { step: 2 });
  assert.deepEqual(h.undo({ step: 2 }), { step: 1 });
  assert.equal(h.undo({ step: 1 }), null);
});

test("shiftPoints & alignExtremesToY0: shifts points and centers extreme points around y=0", () => {
  const pts = [
    [-4.0, 7.0], // leftmost
    [-2.0, 9.0],
    [0.0, 9.5],
    [2.0, 8.5],
    [4.0, 5.0], // rightmost -> extreme avg y = 6.0
    [-1.0, 4.0],
    [1.0, 4.0],
  ];

  const shifted = shiftPoints(pts, 1.5, -2.0);
  assert.deepEqual(shifted[0], [-2.5, 5.0]);
  assert.deepEqual(shifted[4], [5.5, 3.0]);

  const { points: aligned, shiftY } = alignExtremesToY0(pts);
  assert.equal(shiftY, -6.0);
  const avgAfter = 0.5 * (aligned[0][1] + aligned[4][1]);
  assert.ok(Math.abs(avgAfter) < 1e-12);
  // Relative vertical distances preserved
  assert.ok(Math.abs((aligned[1][1] - aligned[0][1]) - (pts[1][1] - pts[0][1])) < 1e-12);

  // When split with separator through aligned extremes, model.y0 defaults to 0
  const split = splitPointsByCurve(aligned, [[-4.0, 1.0], [4.0, -1.0]], { endpointMode: "both" });
  const model = buildColoringModel(split, { useWindow: true });
  assert.ok(Math.abs(model.y0) < 1e-12);
});

test("buildColoringModel: converges to configurable y0 (default 0 or custom value)", () => {
  const pts = [
    [-3.0, 5.0],
    [-1.5, 7.0],
    [0.0, 7.5],
    [1.5, 7.0],
    [3.0, 5.0],
    [-1.5, 3.0],
    [0.0, 2.5],
    [1.5, 3.0],
  ];
  const split = splitPointsByCurve(pts, [[-3.0, 5.0], [3.0, 5.0]]);

  // Default y0 = 0
  const m0 = buildColoringModel(split, { useWindow: true });
  assert.equal(m0.y0, 0);
  assert.ok(Math.abs(m0.evalColoring(-20.0)) < 1e-6);
  assert.ok(Math.abs(m0.evalColoring(20.0)) < 1e-6);
  assert.ok(Math.abs(m0.evalUpper(0.0) - 7.5) < 1e-3);
  assert.ok(Math.abs(m0.evalLower(0.0) - 2.5) < 1e-3);

  // Custom y0 = -2.5
  const mCustom = buildColoringModel(split, { y0: -2.5, useWindow: true });
  assert.equal(mCustom.y0, -2.5);
  assert.ok(Math.abs(mCustom.evalColoring(-20.0) - -2.5) < 1e-6);
  assert.ok(Math.abs(mCustom.evalColoring(20.0) - -2.5) < 1e-6);
  assert.ok(Math.abs(mCustom.evalUpper(0.0) - 7.5) < 1e-3);
  assert.ok(Math.abs(mCustom.evalLower(0.0) - 2.5) < 1e-3);
});

test("getPointsCenter & movePointsCenterTo: computes extreme-point midpoint and repositions points", () => {
  assert.equal(getPointsCenter([]), null);
  assert.deepEqual(getPointsCenter([[3.0, -2.0]]), { x: 3.0, y: -2.0 });

  const pts = [
    [-2.0, 4.0],
    [0.0, 9.0],
    [1.0, 0.0],
    [4.0, 2.0],
  ];
  const center = getPointsCenter(pts);
  // extremes: (-2.0, 4.0) and (4.0, 2.0) -> midpoint (1.0, 3.0)
  // (bounding-box y center would be 4.5, so this verifies ★ midpoint is used)
  assert.deepEqual(center, { x: 1.0, y: 3.0 });

  const { points: moved, dx, dy } = movePointsCenterTo(pts, 10.0, 0.0);
  assert.equal(dx, 9.0);
  assert.equal(dy, -3.0);
  const newCenter = getPointsCenter(moved);
  assert.ok(Math.abs(newCenter.x - 10.0) < 1e-12);
  assert.ok(Math.abs(newCenter.y - 0.0) < 1e-12);
  // Relative distances preserved
  assert.ok(Math.abs((moved[1][1] - moved[2][1]) - (pts[1][1] - pts[2][1])) < 1e-12);
});

test("getPointsSize, scalePoints & resizePointsTo: scales around ★ midpoint with aspect lock and free stretch", () => {
  assert.equal(getPointsSize([]), null);
  assert.deepEqual(getPointsSize([[1.0, 2.0]]), {
    width: 0,
    height: 0,
    xMin: 1.0,
    xMax: 1.0,
    yMin: 2.0,
    yMax: 2.0,
  });

  const pts = [
    [-2.0, 4.0],
    [0.0, 9.0],
    [1.0, 0.0],
    [4.0, 2.0],
  ];
  // width = 6, height = 9, ★ midpoint = (1, 3)
  const initialSize = getPointsSize(pts);
  assert.equal(initialSize.width, 6.0);
  assert.equal(initialSize.height, 9.0);

  // Aspect locked: double width -> double height, anchor stays (1, 3)
  const lockRes = resizePointsTo(pts, { width: 12.0, keepAspect: true });
  assert.equal(lockRes.scaleX, 2.0);
  assert.equal(lockRes.scaleY, 2.0);
  const lockSize = getPointsSize(lockRes.points);
  assert.ok(Math.abs(lockSize.width - 12.0) < 1e-12);
  assert.ok(Math.abs(lockSize.height - 18.0) < 1e-12);
  const lockCenter = getPointsCenter(lockRes.points);
  assert.ok(Math.abs(lockCenter.x - 1.0) < 1e-12);
  assert.ok(Math.abs(lockCenter.y - 3.0) < 1e-12);

  // Aspect unlocked: halve height only -> width unchanged, anchor stays (1, 3)
  const freeRes = resizePointsTo(pts, { height: 4.5, keepAspect: false });
  assert.equal(freeRes.scaleX, 1.0);
  assert.equal(freeRes.scaleY, 0.5);
  const freeSize = getPointsSize(freeRes.points);
  assert.ok(Math.abs(freeSize.width - 6.0) < 1e-12);
  assert.ok(Math.abs(freeSize.height - 4.5) < 1e-12);
  const freeCenter = getPointsCenter(freeRes.points);
  assert.ok(Math.abs(freeCenter.x - 1.0) < 1e-12);
  assert.ok(Math.abs(freeCenter.y - 3.0) < 1e-12);

  // Invalid sizes rejected
  assert.throws(() => resizePointsTo(pts, { width: 0 }), Error);
  assert.throws(() => resizePointsTo(pts, { height: -2 }), Error);

  // Scaling separator curve alongside points keeps split indices identical
  const curve = [
    [-2.0, 3.0],
    [1.0, 3.0],
    [4.0, 3.0],
  ];
  const origSplit = splitPointsByCurve(pts, curve, { endpointMode: "split" });
  const scaledCurve = scalePoints(curve, lockRes.scaleX, lockRes.scaleY, lockRes.origin.x, lockRes.origin.y);
  const scaledSplit = splitPointsByCurve(lockRes.points, scaledCurve, { endpointMode: "split" });
  assert.deepEqual(scaledSplit.upperIndices, origSplit.upperIndices);
  assert.deepEqual(scaledSplit.lowerIndices, origSplit.lowerIndices);
});

function makeCirclePoints(radius, count = 24, cx = 0, cy = 0) {
  const pts = [];
  for (let i = 0; i < count; i++) {
    const theta = (2 * Math.PI * i) / count;
    pts.push([cx + radius * Math.cos(theta), cy + radius * Math.sin(theta)]);
  }
  return pts;
}

test("buildMeshColoringModel & formatMeshFormula: donut (1 fill + 1 hole) has uniform density k, continuous finite output, and accurate Python formula", () => {
  const outerPts = makeCirclePoints(5.0, 28);
  const holePts = makeCirclePoints(2.4, 20);
  const outerSplit = splitPointsByCurve(outerPts, [[-5, 0], [5, 0]]);
  const holeSplit = splitPointsByCurve(holePts, [[-2.4, 0], [2.4, 0]]);

  const model = buildMeshColoringModel(
    [
      { id: 1, name: "外輪", kind: "fill", split: outerSplit },
      { id: 2, name: "穴", kind: "hole", split: holeSplit },
    ],
    { y0: 0, useWindow: true },
  );

  assert.equal(model.isMesh, true);
  assert.equal(model.meshMode, "holes");
  assert.ok(model.omega > 0);
  assert.equal(model.beta, DEFAULT_MESH_BETA);
  assert.ok(model.k >= model.omega * 6);

  // Continuous and finite everywhere (zero NaN pen-lifts)
  for (let x = -8.0; x <= 8.0; x += 0.13) {
    assert.ok(Number.isFinite(model.evalColoring(x)));
  }

  // Left/right wings outside hole stay full outer height
  assert.ok(model.evalUpper(-3.8) > 2.5);
  assert.ok(model.evalLower(-3.8) < -2.5);
  assert.ok(model.evalUpper(3.8) > 2.5);
  assert.ok(model.evalLower(3.8) < -2.5);

  // Inside hole: upper slice covers [U_hole, U_outer], lower slice covers [L_outer, L_hole]
  const xTop = (0.5 * Math.PI) / model.omega;
  const xBot = (1.5 * Math.PI) / model.omega;
  assert.ok(Math.abs(xTop) < 1.5 && Math.abs(xBot) < 1.5);
  assert.ok(model.evalUpper(xTop) > 4.0);
  assert.ok(model.evalLower(xTop) > 1.8);
  assert.ok(model.evalUpper(xBot) < -1.8);
  assert.ok(model.evalLower(xBot) < -4.0);

  // Outside donut converges to y0 = 0
  assert.ok(Math.abs(model.evalColoring(-10.0)) < 1e-4);
  assert.ok(Math.abs(model.evalColoring(10.0)) < 1e-4);

  const desmosStr = formatMeshFormula(model, "desmos", 4, "f");
  const textStr = formatMeshFormula(model, "text", 4, "f");
  const pythonStr = formatMeshFormula(model, "python", 4, "f");
  assert.ok(desmosStr.startsWith("y = "));
  assert.ok(textStr.startsWith("y = "));
  assert.ok(pythonStr.startsWith("y = "));
  assert.ok(!desmosStr.includes("1e-"));

  for (const x of [-10.0, -3.8, xTop, xBot, 3.8, 10.0]) {
    const pyVal = evalPythonFormulaAt(pythonStr, x);
    const modVal = model.evalColoring(x);
    assert.ok(Math.abs(pyVal - modVal) < 1e-2, `Mismatch at x=${x}: py=${pyVal}, mod=${modVal}`);
  }
});

test("buildMeshColoringModel & formatMeshFormula: multi-fill (2 and 3 regions) switches cleanly and matches Python formula", () => {
  const upperBandPts = [
    [-4, 3.5], [-2, 4.8], [0, 5.0], [2, 4.8], [4, 3.5],
    [2, 2.2], [0, 2.0], [-2, 2.2],
  ];
  const lowerBandPts = [
    [-4, -3.5], [-2, -2.2], [0, -2.0], [2, -2.2], [4, -3.5],
    [2, -4.8], [0, -5.0], [-2, -4.8],
  ];
  const upperSplit = splitPointsByCurve(upperBandPts, [[-4, 3.5], [4, 3.5]]);
  const lowerSplit = splitPointsByCurve(lowerBandPts, [[-4, -3.5], [4, -3.5]]);

  const m2 = buildMeshColoringModel(
    [
      { id: 1, name: "上帯", kind: "fill", split: upperSplit },
      { id: 2, name: "下帯", kind: "fill", split: lowerSplit },
    ],
    { y0: 0 },
  );
  assert.equal(m2.isMesh, true);
  assert.equal(m2.meshMode, "height-scan");

  // Height-guided triangle-wave scanline:
  // x = 0 -> cos = 1 -> tri = 0 -> yScan = yTop -> upper band
  // x = PI / omega -> cos = -1 -> tri = 1 -> yScan = yBot -> lower band
  const xTop2 = 0.0;
  const xBot2 = Math.PI / m2.omega;
  assert.ok(m2.evalUpper(xTop2) > 4.0 && m2.evalLower(xTop2) > 1.5);
  assert.ok(m2.evalUpper(xBot2) < -1.5 && m2.evalLower(xBot2) < -4.0);
  assert.ok(Math.abs(m2.evalColoring(-8.0)) < 1e-4);
  assert.ok(Math.abs(m2.evalColoring(8.0)) < 1e-4);

  const desmos2 = formatMeshFormula(m2, "desmos", 4, "f");
  const py2 = formatMeshFormula(m2, "python", 4, "f");
  assert.ok(!desmos2.includes("1e-"));
  for (const x of [-8.0, xTop2, xBot2, 8.0]) {
    assert.ok(Math.abs(evalPythonFormulaAt(py2, x) - m2.evalColoring(x)) < 1e-2);
  }

  // 3-region mesh
  const midPts = [
    [-3, 0.0], [-1.5, 0.8], [0, 0.9], [1.5, 0.8], [3, 0.0],
    [1.5, -0.8], [0, -0.9], [-1.5, -0.8],
  ];
  const midSplit = splitPointsByCurve(midPts, [[-3, 0], [3, 0]]);
  const m3 = buildMeshColoringModel(
    [
      { id: 1, name: "上帯", kind: "fill", split: upperSplit },
      { id: 2, name: "中帯", kind: "fill", split: midSplit },
      { id: 3, name: "下帯", kind: "fill", split: lowerSplit },
    ],
    { y0: 0 },
  );
  assert.equal(m3.meshMode, "height-scan");
  // Check top, middle (tri=0.5 -> yScan=0), bottom phases
  const xMid3 = (0.5 * Math.PI) / m3.omega;
  assert.ok(m3.evalUpper(0) > 4.0 && m3.evalLower(0) > 1.5);
  assert.ok(m3.evalUpper(xMid3) < 1.3 && m3.evalLower(xMid3) > -1.3);
  assert.ok(m3.evalUpper(Math.PI / m3.omega) < -1.5 && m3.evalLower(Math.PI / m3.omega) < -4.0);

  const desmos3 = formatMeshFormula(m3, "desmos", 4, "f");
  const py3 = formatMeshFormula(m3, "python", 4, "f");
  assert.ok(!desmos3.includes("1e-"));
  for (let x = -5.0; x <= 5.0; x += 0.37) {
    const val = m3.evalColoring(x);
    assert.ok(Number.isFinite(val));
    assert.ok(Math.abs(evalPythonFormulaAt(py3, x) - val) < 1e-2);
  }
});

test("buildMeshColoringModel & formatMeshFormula: 2 vertically stacked holes (digit 8) carves both holes continuously", () => {
  const outerPts = [
    [-5, 0], [-4, 4.5], [-2, 6.2], [0, 6.5], [2, 6.2], [4, 4.5], [5, 0],
    [4, -4.5], [2, -6.2], [0, -6.5], [-2, -6.2], [-4, -4.5],
  ];
  const topHolePts = makeCirclePoints(1.6, 18, 0, 3.0);
  const botHolePts = makeCirclePoints(1.6, 18, 0, -3.0);

  const outerSplit = splitPointsByCurve(outerPts, [[-5, 0], [5, 0]]);
  const topHoleSplit = splitPointsByCurve(topHolePts, [[-1.6, 3.0], [1.6, 3.0]]);
  const botHoleSplit = splitPointsByCurve(botHolePts, [[-1.6, -3.0], [1.6, -3.0]]);

  const model = buildMeshColoringModel(
    [
      { id: 1, name: "外輪", kind: "fill", split: outerSplit },
      { id: 2, name: "上の穴", kind: "hole", split: topHoleSplit },
      { id: 3, name: "下の穴", kind: "hole", split: botHoleSplit },
    ],
    { y0: 0, useWindow: true },
  );

  assert.equal(model.isMesh, true);
  assert.equal(model.meshMode, "height-scan");
  assert.ok(model.stripCount >= 5);

  // Wings stay full outer height
  assert.ok(model.evalUpper(-3.4) > 3.5 && model.evalLower(-3.4) < -3.5);
  assert.ok(model.evalUpper(3.4) > 3.5 && model.evalLower(3.4) < -3.5);

  // At x=0..PI/omega, visits top strip (>4.3), middle bridge (-1.5..1.5), and bottom strip (<-4.3)
  const xTop = 0.0;
  const xMid = (0.5 * Math.PI) / model.omega;
  const xBot = Math.PI / model.omega;
  assert.ok(model.evalUpper(xTop) > 5.5 && model.evalLower(xTop) > 4.0);
  assert.ok(model.evalUpper(xMid) < 2.0 && model.evalLower(xMid) > -2.0);
  assert.ok(model.evalUpper(xBot) < -4.0 && model.evalLower(xBot) < -5.5);

  // Batch evaluator matches scalar evalColoring
  const batch = model.evalColoringRange(-7.0, 7.0, 29);
  assert.equal(batch.length, 29);
  for (let i = 0; i < 29; i++) {
    const xv = -7.0 + (14.0 * i) / 28;
    assert.ok(Number.isFinite(batch[i]));
    assert.ok(Math.abs(batch[i] - model.evalColoring(xv)) < 1e-12);
  }

  const desmosStr = formatMeshFormula(model, "desmos", 4, "f");
  const textStr = formatMeshFormula(model, "text", 4, "f");
  const pythonStr = formatMeshFormula(model, "python", 4, "f");
  assert.ok(!desmosStr.includes("1e-"));
  assert.ok(!desmosStr.includes("arccos"));
  assert.ok(!textStr.includes("arccos"));
  assert.ok(textStr.includes("((1-cos("));

  // Verify C-infinity smoothness (no kink at scan turnarounds x = 0 and x = pi/omega)
  const hDiff = 1e-6;
  for (const xTurn of [0.0, Math.PI / model.omega]) {
    const dLeft = (model.evalColoring(xTurn) - model.evalColoring(xTurn - hDiff)) / hDiff;
    const dRight = (model.evalColoring(xTurn + hDiff) - model.evalColoring(xTurn)) / hDiff;
    assert.ok(
      Math.abs(dLeft - dRight) < 1e-3,
      `Expected smooth derivative across x=${xTurn}: dLeft=${dLeft}, dRight=${dRight}`,
    );
  }

  for (const x of [-8.0, -3.4, xTop, xMid, xBot, 3.4, 8.0]) {
    const pyVal = evalPythonFormulaAt(pythonStr, x);
    const modVal = model.evalColoring(x);
    assert.ok(Math.abs(pyVal - modVal) < 1e-2, `8-hole mismatch at x=${x}: py=${pyVal}, mod=${modVal}`);
  }
});

test("extractMeshCellsFromMask & buildImageMeshColoringModel: extracts donut and 2-hole masks and builds accurate continuous model", () => {
  // 1) Donut mask (80x80)
  const w1 = 80;
  const h1 = 80;
  const donutMask = new Uint8Array(w1 * h1);
  for (let y = 0; y < h1; y++) {
    for (let x = 0; x < w1; x++) {
      const r = Math.hypot(x - 40, y - 40);
      if (r <= 30 && r >= 12) {
        donutMask[y * w1 + x] = 1;
      }
    }
  }
  const ex1 = extractMeshCellsFromMask(donutMask, w1, h1, { colStep: 1, minRunPx: 2 });
  assert.ok(ex1.cells.length >= 3, `Expected >=3 donut cells, got ${ex1.cells.length}`);
  const m1 = buildImageMeshColoringModel(ex1.cells, { y0: 0 });
  assert.equal(m1.isImageMesh, true);
  assert.equal(m1.meshMode, "height-scan");

  // Inside hole x near 0 visits upper ring and lower ring
  assert.ok(m1.evalUpper(0) > 1.8 && m1.evalLower(0) > 1.2);
  const xBot = Math.PI / m1.omega;
  assert.ok(m1.evalUpper(xBot) < -1.2 && m1.evalLower(xBot) < -1.8);
  assert.ok(Math.abs(m1.evalColoring(-9.0)) < 1e-5);
  assert.ok(Math.abs(m1.evalColoring(9.0)) < 1e-5);

  const range1 = m1.evalColoringRange(-6.0, 6.0, 25);
  for (let i = 0; i < 25; i++) {
    const xv = -6.0 + (12.0 * i) / 24;
    assert.ok(Math.abs(range1[i] - m1.evalColoring(xv)) < 1e-12);
  }

  const latex1 = formatMeshFormula(m1, "desmos", 4, "f");
  const py1 = formatMeshFormula(m1, "python", 4, "f");
  assert.ok(!latex1.includes("1e-"));
  for (const xv of [-9.0, -3.5, 0, xBot, 3.5, 9.0]) {
    assert.ok(Math.abs(evalPythonFormulaAt(py1, xv) - m1.evalColoring(xv)) < 1e-2);
  }

  // 2) Two vertically stacked holes mask (80x100)
  const w2 = 80;
  const h2 = 100;
  const eightMask = new Uint8Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      const inOuter = ((x - 40) / 30) ** 2 + ((y - 50) / 42) ** 2 <= 1.0;
      const inTopHole = ((x - 40) / 11) ** 2 + ((y - 32) / 11) ** 2 <= 1.0;
      const inBotHole = ((x - 40) / 11) ** 2 + ((y - 68) / 11) ** 2 <= 1.0;
      if (inOuter && !inTopHole && !inBotHole) {
        eightMask[y * w2 + x] = 1;
      }
    }
  }
  const ex2 = extractMeshCellsFromMask(eightMask, w2, h2, { colStep: 1, minRunPx: 2 });
  assert.ok(ex2.cells.length >= 5, `Expected >=5 cells for 2-hole mask, got ${ex2.cells.length}`);
  const m2 = buildImageMeshColoringModel(ex2.cells, { y0: 0 });
  for (let x = -7; x <= 7; x += 0.25) {
    assert.ok(Number.isFinite(m2.evalColoring(x)));
  }
  // Middle bridge near y=0 visited cleanly at tri=0.5
  const xMid2 = (0.5 * Math.PI) / m2.omega;
  assert.ok(Math.abs(m2.evalUpper(xMid2)) < 2.2 && Math.abs(m2.evalLower(xMid2)) < 2.2);

  // Unlimited maxCells keeps all extracted cells with droppedCells === 0
  const exUnlim = extractMeshCellsFromMask(eightMask, w2, h2, { colStep: 1, minRunPx: 2, maxCells: Infinity });
  assert.equal(exUnlim.stats.droppedCells, 0);
  assert.equal(exUnlim.cells.length, ex2.cells.length);

  // High manual beta = 200 does not collapse isolated regions to y0 and keeps Python parity
  const mBeta200 = buildImageMeshColoringModel(ex2.cells, { y0: 0, beta: 200 });
  assert.ok(mBeta200.delta <= 1e-14);
  assert.ok(Math.abs(mBeta200.evalUpper(-2.0) - mBeta200.evalLower(-2.0)) > 1.0);
  const pyBeta200 = formatMeshFormula(mBeta200, "python", 4, "f");
  const latexBeta200 = formatMeshFormula(mBeta200, "desmos", 4, "f");
  assert.ok(!latexBeta200.includes("1e-"));
  for (const xv of [-6.0, -2.0, 0.0, Math.PI / mBeta200.omega, 2.0, 6.0]) {
    assert.ok(Math.abs(evalPythonFormulaAt(pyBeta200, xv) - mBeta200.evalColoring(xv)) < 1e-2);
  }
});

test("buildImageMeshColoringModel: auto omega, beta, k adapt to narrow stacked features, tight vertical gaps, specks, and non-overlapping cells", () => {
  // Reference wide donut
  const wDonut = 120;
  const hDonut = 120;
  const donutMask = new Uint8Array(wDonut * hDonut);
  for (let y = 0; y < hDonut; y++) {
    for (let x = 0; x < wDonut; x++) {
      const r = Math.hypot(x - 60, y - 60);
      if (r <= 46 && r >= 18) {
        donutMask[y * wDonut + x] = 1;
      }
    }
  }
  const exDonut = extractMeshCellsFromMask(donutMask, wDonut, hDonut, { colStep: 1, minRunPx: 2 });
  const mDonut = buildImageMeshColoringModel(exDonut.cells, { y0: 0 });

  // 1) Wide top bar + narrow stacked vertical fence posts underneath (width ~4px out of 120px)
  const wFence = 120;
  const hFence = 100;
  const fenceMask = new Uint8Array(wFence * hFence);
  for (let y = 10; y <= 25; y++) {
    for (let x = 5; x <= 114; x++) {
      fenceMask[y * wFence + x] = 1;
    }
  }
  const postXs = [20, 42, 64, 86, 104];
  for (const px0 of postXs) {
    for (let y = 45; y <= 85; y++) {
      for (let dx = 0; dx < 4; dx++) {
        fenceMask[y * wFence + (px0 + dx)] = 1;
      }
    }
  }
  const exFence = extractMeshCellsFromMask(fenceMask, wFence, hFence, { colStep: 1, minRunPx: 2 });
  const mFence = buildImageMeshColoringModel(exFence.cells, { y0: 0 });
  assert.ok(
    mFence.omega > mDonut.omega * 1.5,
    `Expected fence auto omega (${mFence.omega}) > 1.5 * donut omega (${mDonut.omega})`,
  );
  const narrowPostWidthMath = (3 / 109) * 10.0;
  assert.ok(
    (mFence.omega * narrowPostWidthMath) / Math.PI >= 2.5,
    `Expected >= 2.5 sweeps per narrow post, got ${(mFence.omega * narrowPostWidthMath) / Math.PI}`,
  );
  const pyFence = formatMeshFormula(mFence, "python", 4, "f");
  const latexFence = formatMeshFormula(mFence, "desmos", 4, "f");
  assert.ok(!latexFence.includes("1e-"));
  for (const xv of [-4.5, -1.5, 0.0, 2.0, 4.5]) {
    assert.ok(Math.abs(evalPythonFormulaAt(pyFence, xv) - mFence.evalColoring(xv)) < 1e-2);
  }

  // 2) Tight vertically adjacent parallel bands raise auto beta above DEFAULT_MESH_BETA
  const wGap = 100;
  const hGap = 120;
  const gapMask = new Uint8Array(wGap * hGap);
  const fillBand = (yStart, yEnd) => {
    for (let y = yStart; y <= yEnd; y++) {
      for (let x = 10; x <= 89; x++) {
        gapMask[y * wGap + x] = 1;
      }
    }
  };
  fillBand(10, 14);
  fillBand(19, 23); // ~5px center-to-center / ~100px span => tightGapFrac ~ 0.08
  fillBand(98, 108); // anchors ySpan
  const exGap = extractMeshCellsFromMask(gapMask, wGap, hGap, { colStep: 1, minRunPx: 2 });
  const mGap = buildImageMeshColoringModel(exGap.cells, { y0: 0 });
  assert.ok(mGap.beta > DEFAULT_MESH_BETA, `Expected tight vertical gap to raise beta > ${DEFAULT_MESH_BETA}, got ${mGap.beta}`);
  assert.ok(mGap.evalUpper(0) > 2.5 && mGap.evalLower(0) > 2.5);

  // 3) Single tiny noisy column (1px speck column) does not blow up auto omega/k
  const noisyDonutMask = new Uint8Array(donutMask);
  for (let kIdx = 0; kIdx < 6; kIdx++) {
    const sy = 5 + kIdx * 4;
    noisyDonutMask[sy * wDonut + 10] = 1;
    noisyDonutMask[(sy + 1) * wDonut + 10] = 1;
    noisyDonutMask[sy * wDonut + 11] = 1;
    noisyDonutMask[(sy + 1) * wDonut + 11] = 1;
  }
  const exNoisy = extractMeshCellsFromMask(noisyDonutMask, wDonut, hDonut, { colStep: 1, minRunPx: 2 });
  const mNoisy = buildImageMeshColoringModel(exNoisy.cells, { y0: 0 });
  assert.ok(
    mNoisy.omega <= mDonut.omega * 1.5,
    `Tiny noisy column blew up omega from ${mDonut.omega} to ${mNoisy.omega}`,
  );

  // 4) Non-overlapping side-by-side cells (maxStack === 1) keep gentle beta and moderate omega
  const wSide = 100;
  const hSide = 60;
  const sideMask = new Uint8Array(wSide * hSide);
  for (let y = 15; y <= 45; y++) {
    for (let x = 5; x <= 30; x++) sideMask[y * wSide + x] = 1;
    for (let x = 65; x <= 90; x++) sideMask[y * wSide + x] = 1;
  }
  const exSide = extractMeshCellsFromMask(sideMask, wSide, hSide, { colStep: 1, minRunPx: 2 });
  const mSide = buildImageMeshColoringModel(exSide.cells, { y0: 0 });
  assert.equal(mSide.beta, DEFAULT_MESH_BETA);
  assert.ok(mSide.omega >= 4 && mSide.omega <= 24, `Unexpected omega for non-overlapping cells: ${mSide.omega}`);
  assert.ok(mSide.evalUpper(-3.0) > 1.0 && mSide.evalLower(-3.0) < -1.0);
  assert.ok(mSide.evalUpper(3.0) > 1.0 && mSide.evalLower(3.0) < -1.0);
  assert.ok(Math.abs(mSide.evalColoring(0)) < 1e-4);
});

test("buildImageMeshColoringModel & formatMeshFormula: purity damping suppresses oscillation at white-gap transitions while preserving band fill and Python parity", () => {
  const w = 100;
  const h = 100;
  const mask = new Uint8Array(w * h);
  for (let x = 10; x < 90; x++) {
    for (let y = 5; y < 25; y++) mask[y * w + x] = 1; // top band: y in [2.5, 4.5]
    for (let y = 75; y < 95; y++) mask[y * w + x] = 1; // bottom band: y in [-4.5, -2.5]
  }
  const ex = extractMeshCellsFromMask(mask, w, h, { colStep: 1, minRunPx: 2 });
  assert.equal(ex.cells.length, 2);

  const model = buildImageMeshColoringModel(ex.cells, { y0: 0, omega: 20, k: 1200 });
  assert.equal(model.purityPower, 6);

  // At transition midpoint xMid where yScan = 0 (midway between the two bands),
  // purity <= 0.5 -> damp = purity^6 <= 1/64, suppressing backtracking oscillation
  const xMid = (0.5 * Math.PI) / model.omega;
  const uMid = model.evalUpper(xMid);
  const lMid = model.evalLower(xMid);
  const midCenter = 0.5 * (uMid + lMid);
  const midHalf = Math.max(0.5 * (uMid - lMid), 1e-6);
  for (let dx = -0.002; dx <= 0.002; dx += 0.0005) {
    const xv = xMid + dx;
    const dev = Math.abs(model.evalColoring(xv) - 0.5 * (model.evalUpper(xv) + model.evalLower(xv)));
    const halfSpan = Math.max(0.5 * (model.evalUpper(xv) - model.evalLower(xv)), 1e-6);
    if (Math.abs(dx) < 1e-9) {
      assert.ok(dev < 0.05 * halfSpan, `Expected strong damping at midpoint xMid, dev=${dev}, halfSpan=${halfSpan}`);
    }
    assert.ok(Number.isFinite(model.evalColoring(xv)));
  }
  assert.ok(Math.abs(model.evalColoring(xMid) - midCenter) < 0.05 * midHalf);

  // Inside the top band (xTop = 0), oscillation spans > 95% of [evalLower(xTop), evalUpper(xTop)]
  const xTop = 0.0;
  const uTop = model.evalUpper(xTop);
  const lTop = model.evalLower(xTop);
  let yMinSeen = Infinity;
  let yMaxSeen = -Infinity;
  for (let i = 0; i <= 40; i++) {
    const xv = xTop + (2 * Math.PI * i) / (40 * model.k);
    const yv = model.evalColoring(xv);
    if (yv < yMinSeen) yMinSeen = yv;
    if (yv > yMaxSeen) yMaxSeen = yv;
  }
  assert.ok(
    yMaxSeen - yMinSeen > 0.95 * (uTop - lTop),
    `Expected full fill span inside band: got ${yMaxSeen - yMinSeen} vs ${uTop - lTop}`,
  );

  // Batch evaluator matches scalar evalColoring
  const batch = model.evalColoringRange(-5.0, 5.0, 31);
  const batchDx = 10.0 / 30;
  for (let i = 0; i < 31; i++) {
    const xv = -5.0 + i * batchDx;
    assert.ok(Math.abs(batch[i] - model.evalColoring(xv)) < 1e-12);
  }

  // Formula output parity (desmos without 1e-, python matches inside bands and at xMid)
  const latexStr = formatMeshFormula(model, "desmos", 4, "f");
  const textStr = formatMeshFormula(model, "text", 4, "f");
  const pyStr = formatMeshFormula(model, "python", 4, "f");
  assert.ok(!latexStr.includes("1e-"));
  assert.ok(textStr.includes("^6"));

  for (const xv of [-4.0, xTop, xMid, Math.PI / model.omega, 4.0, 7.0]) {
    const pyVal = evalPythonFormulaAt(pyStr, xv);
    const modVal = model.evalColoring(xv);
    assert.ok(Math.abs(pyVal - modVal) < 1e-2, `Purity formula mismatch at x=${xv}: py=${pyVal}, mod=${modVal}`);
  }
});

test("extractMeshCellsFromMask: preserveFrame keeps off-center brush strokes at exact frame coordinates with accurate maskBounds", () => {
  const size = 120;
  const mask = new Uint8Array(size * size);
  // Draw an off-center donut centered at px=(85, 35) in 120x120 -> math center approx (+2.14, +2.06)
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const r = Math.hypot(px - 85, py - 35);
      if (r <= 20 && r >= 8) {
        mask[py * size + px] = 1;
      }
    }
  }

  const ex = extractMeshCellsFromMask(mask, size, size, {
    colStep: 1,
    minRunPx: 2,
    preserveFrame: true,
  });

  // maskBounds spans full [-5, 5] x [-5, 5] frame
  assert.ok(Math.abs(ex.stats.maskBounds.xMin - -5.0) < 1e-9);
  assert.ok(Math.abs(ex.stats.maskBounds.xMax - 5.0) < 1e-9);
  assert.ok(Math.abs(ex.stats.maskBounds.yMin - -5.0) < 1e-9);
  assert.ok(Math.abs(ex.stats.maskBounds.yMax - 5.0) < 1e-9);

  // Extracted cells remain off-center in the first quadrant (not recentered around 0,0)
  assert.ok(ex.stats.xMin > 0.3, `Expected xMin > 0.3, got ${ex.stats.xMin}`);
  assert.ok(ex.stats.yMin > 0.2, `Expected yMin > 0.2, got ${ex.stats.yMin}`);

  const model = buildImageMeshColoringModel(ex.cells, { y0: 0 });
  for (let x = -6; x <= 6; x += 0.25) {
    assert.ok(Number.isFinite(model.evalColoring(x)));
  }

  // Far left empty canvas stays at y0 = 0
  assert.ok(Math.abs(model.evalColoring(-3.0)) < 1e-4);

  // Inside off-center donut around x = 2.14, visits upper and lower arches cleanly
  const xMid = 2.14;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let dx = -0.35; dx <= 0.35; dx += 0.02) {
    const y = model.evalColoring(xMid + dx);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  assert.ok(maxY > 3.0 && minY > 0.4, `Expected off-center donut above x-axis, got [${minY}, ${maxY}]`);

  const latex = formatMeshFormula(model, "desmos", 4, "f");
  const py = formatMeshFormula(model, "python", 4, "f");
  assert.ok(!latex.includes("1e-"));
  for (const xv of [-3.0, 1.2, 2.14, 3.2, 6.0]) {
    assert.ok(Math.abs(evalPythonFormulaAt(py, xv) - model.evalColoring(xv)) < 1e-2);
  }
});

test("extractMeshCellsFromMask: adaptive per-cell point count uses minimal points on flat cells and high point count on wavy cells", () => {
  // 1) Flat straight horizontal bar -> 2 control points
  const fw = 120;
  const fh = 60;
  const flatMask = new Uint8Array(fw * fh);
  for (let py = 20; py <= 40; py++) {
    for (let px = 15; px < 105; px++) {
      flatMask[py * fw + px] = 1;
    }
  }
  const exFlat = extractMeshCellsFromMask(flatMask, fw, fh, { colStep: 1, minRunPx: 2 });
  assert.equal(exFlat.cells.length, 1);
  assert.equal(exFlat.cells[0].xs.length, 12, `Expected baseline 12 points for flat bar, got ${exFlat.cells[0].xs.length}`);

  // 2) Long wavy band (4 sine cycles on upper contour, 190px wide) -> > 12 points up to 32
  const ww = 220;
  const wh = 100;
  const wavyMask = new Uint8Array(ww * wh);
  for (let px = 15; px < 205; px++) {
    const t = (px - 15) / 189;
    const topPy = Math.round(32 - 14 * Math.sin(4 * 2 * Math.PI * t));
    const botPy = 82;
    for (let py = topPy; py <= botPy; py++) {
      wavyMask[py * ww + px] = 1;
    }
  }
  const exWavy = extractMeshCellsFromMask(wavyMask, ww, wh, { colStep: 1, minRunPx: 2 });
  assert.equal(exWavy.cells.length, 1);
  const nPts = exWavy.cells[0].xs.length;
  assert.ok(nPts > 12 && nPts <= 32, `Expected 13..32 adaptive points for wavy band, got ${nPts}`);

  const mWavy = buildImageMeshColoringModel(exWavy.cells, { y0: 0 });
  const spanPx = Math.max(190, 82 - (32 - 14) + 1);
  const scale = 10.0 / spanPx;
  const cxPx = 0.5 * (15 + 204);
  const cyPx = 0.5 * (18 + 82);
  let maxErr = 0;
  for (let px = 20; px <= 200; px += 5) {
    const t = (px - 15) / 189;
    const topPy = Math.round(32 - 14 * Math.sin(4 * 2 * Math.PI * t));
    const xMath = (px - cxPx) * scale;
    const uExpected = (cyPx - topPy) * scale;
    const err = Math.abs(mWavy.evalUpper(xMath) - uExpected);
    if (err > maxErr) maxErr = err;
  }
  assert.ok(maxErr < 0.15, `Expected tight adaptive contour fit on wavy band, maxErr=${maxErr}`);
});

test("transformExtractedCells: repositions and resizes extracted cells accurately with Python formula parity", () => {
  const size = 100;
  const mask = new Uint8Array(size * size);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const r = Math.hypot(px - 50, py - 50);
      if (r <= 36 && r >= 14) {
        mask[py * size + px] = 1;
      }
    }
  }
  const base = extractMeshCellsFromMask(mask, size, size, { colStep: 1, minRunPx: 2 });

  // Proportional scale + move
  const trProp = transformExtractedCells(base, {
    centerX: 6.0,
    centerY: -3.0,
    width: 20.0,
    keepAspect: true,
  });
  const origW = base.stats.xMax - base.stats.xMin;
  const origH = base.stats.yMax - base.stats.yMin;
  const wProp = trProp.stats.xMax - trProp.stats.xMin;
  const hProp = trProp.stats.yMax - trProp.stats.yMin;
  assert.ok(Math.abs(trProp.scaleX - trProp.scaleY) < 1e-12);
  assert.ok(Math.abs(wProp - 20.0) < 1e-9);
  assert.ok(Math.abs(hProp - origH * (20.0 / origW)) < 1e-9);
  assert.ok(Math.abs(0.5 * (trProp.stats.xMin + trProp.stats.xMax) - 6.0) < 1e-9);
  assert.ok(Math.abs(0.5 * (trProp.stats.yMin + trProp.stats.yMax) - -3.0) < 1e-9);
  assert.ok(Math.abs(0.5 * (trProp.stats.maskBounds.xMin + trProp.stats.maskBounds.xMax) - 6.0) < 0.2);

  // Non-proportional stretch
  const trStretch = transformExtractedCells(base, {
    centerX: 6.0,
    centerY: -3.0,
    width: 16.0,
    height: 6.0,
    keepAspect: false,
  });
  assert.ok(Math.abs((trStretch.stats.xMax - trStretch.stats.xMin) - 16.0) < 1e-9);
  assert.ok(Math.abs((trStretch.stats.yMax - trStretch.stats.yMin) - 6.0) < 1e-9);

  const model = buildImageMeshColoringModel(trProp.cells, { y0: 0 });
  assert.ok(Math.abs(model.evalColoring(-10.0)) < 1e-4);
  assert.ok(model.evalUpper(0.0) > 2.5);
  assert.ok(model.evalLower(Math.PI / model.omega) < -8.0 || model.evalLower(6.0 + Math.PI / model.omega) < -8.0);

  const latex = formatMeshFormula(model, "desmos", 4, "f");
  const py = formatMeshFormula(model, "python", 4, "f");
  assert.ok(!latex.includes("1e-"));
  for (const xv of [-10.0, -2.0, 6.0, 6.0 + Math.PI / model.omega, 14.0, 22.0]) {
    assert.ok(Math.abs(evalPythonFormulaAt(py, xv) - model.evalColoring(xv)) < 1e-2);
  }
});

test("extractMeshCellsFromMask: rectangular preserveFrame keeps 2:1 aspect ratio and accurate relative geometry", () => {
  const w = 240;
  const h = 120;
  const mask = new Uint8Array(w * h);
  // Draw a rectangle in the right half of a 2:1 frame: px in [150..209], py in [30..89]
  for (let py = 30; py <= 89; py++) {
    for (let px = 150; px <= 209; px++) {
      mask[py * w + px] = 1;
    }
  }
  const ex = extractMeshCellsFromMask(mask, w, h, { colStep: 1, minRunPx: 2, preserveFrame: true });
  const mb = ex.stats.maskBounds;
  const mbW = mb.xMax - mb.xMin;
  const mbH = mb.yMax - mb.yMin;
  const ratio = mbW / mbH;
  assert.ok(Math.abs(ratio - (w - 1) / (h - 1)) < 1e-9, `Expected maskBounds ratio ~2:1, got ${ratio}`);
  assert.ok(Math.abs(mb.xMin + mb.xMax) < 1e-9, "maskBounds should be centered horizontally");
  assert.ok(Math.abs(mb.yMin + mb.yMax) < 1e-9, "maskBounds should be centered vertically");

  // Map 2:1 raw bounds to a 20 x 10 world canvas and verify relative position of the rectangle
  const origCx = 0.5 * (ex.stats.xMin + ex.stats.xMax);
  const origCy = 0.5 * (ex.stats.yMin + ex.stats.yMax);
  const sx = 20 / mbW;
  const sy = 10 / mbH;
  const mapped = transformExtractedCells(ex, {
    centerX: origCx * sx,
    centerY: origCy * sy,
    width: (ex.stats.xMax - ex.stats.xMin) * sx,
    height: (ex.stats.yMax - ex.stats.yMin) * sy,
    keepAspect: false,
  });
  const cx = 0.5 * (mapped.stats.xMin + mapped.stats.xMax);
  const cy = 0.5 * (mapped.stats.yMin + mapped.stats.yMax);
  const expectedCx = ((179.5 - 0.5 * (w - 1)) / (w - 1)) * 20;
  const expectedCy = ((0.5 * (h - 1) - 59.5) / (h - 1)) * 10;
  assert.ok(Math.abs(cx - expectedCx) < 0.05, `Expected cx ~${expectedCx}, got ${cx}`);
  assert.ok(Math.abs(cy - expectedCy) < 0.05, `Expected cy ~${expectedCy}, got ${cy}`);
});

test("extractMeshCellsFromMask: targetCols controls horizontal scan step for fine thin strokes", () => {
  // 640px wide canvas with a thin 2px-wide vertical notch/gap inside a horizontal band
  const w = 640;
  const h = 120;
  const mask = new Uint8Array(w * h);
  for (let py = 20; py <= 100; py++) {
    for (let px = 0; px < w; px++) {
      // Leave a 2px-wide vertical white slit at px = 319, 320
      if (px === 319 || px === 320) continue;
      mask[py * w + px] = 1;
    }
  }

  // With coarse default targetCols=220 (step=3), the 2px slit can be skipped -> 1 cell
  const exCoarse = extractMeshCellsFromMask(mask, w, h, { targetCols: 220, minRunPx: 2 });
  // With fine targetCols=420 (step=2) or targetCols=640 (step=1), the slit splits cleanly -> 2 cells
  const exFine = extractMeshCellsFromMask(mask, w, h, { targetCols: 640, minRunPx: 2 });
  assert.equal(exCoarse.cells.length, 1);
  assert.equal(exFine.cells.length, 2);
});

test("extractMeshCellsFromMask: configurable minPointsPerCell=2 keeps flat cells at 2 points while adapting wavy cells up to 32", () => {
  const fw = 120;
  const fh = 60;
  const flatMask = new Uint8Array(fw * fh);
  for (let py = 20; py <= 40; py++) {
    for (let px = 15; px < 105; px++) {
      flatMask[py * fw + px] = 1;
    }
  }
  const exFlat2 = extractMeshCellsFromMask(flatMask, fw, fh, {
    colStep: 1,
    minRunPx: 2,
    minPointsPerCell: 2,
  });
  assert.equal(exFlat2.cells.length, 1);
  assert.equal(exFlat2.cells[0].xs.length, 2);
  const mFlat2 = buildImageMeshColoringModel(exFlat2.cells, { y0: 0 });
  assert.ok(Number.isFinite(mFlat2.evalColoring(0)));

  const ww = 220;
  const wh = 100;
  const wavyMask = new Uint8Array(ww * wh);
  for (let px = 15; px < 205; px++) {
    const t = (px - 15) / 189;
    const topPy = Math.round(32 - 14 * Math.sin(4 * 2 * Math.PI * t));
    for (let py = topPy; py <= 82; py++) {
      wavyMask[py * ww + px] = 1;
    }
  }
  const exWavy2 = extractMeshCellsFromMask(wavyMask, ww, wh, {
    colStep: 1,
    minRunPx: 2,
    minPointsPerCell: 2,
  });
  assert.equal(exWavy2.cells.length, 1);
  assert.ok(
    exWavy2.cells[0].xs.length >= 13 && exWavy2.cells[0].xs.length <= 32,
    `Expected wavy cell with minPointsPerCell=2 to adapt between 13..32 pts, got ${exWavy2.cells[0].xs.length}`,
  );
});

test("buildImageMeshColoringModel & formatMeshFormula: pre-combined (m_i, h_i) and useHelpers mode are much shorter with exact parity", () => {
  // Vertically symmetric horizontal band -> (w_u + w_l)/2 cancels Gaussians in m_i(x)
  const w = 100;
  const h = 80;
  const symMask = new Uint8Array(w * h);
  for (let py = 20; py <= 59; py++) {
    for (let px = 10; px < 90; px++) {
      symMask[py * w + px] = 1;
    }
  }
  const exSym = extractMeshCellsFromMask(symMask, w, h, { colStep: 1, minRunPx: 2 });
  const mSym = buildImageMeshColoringModel(exSym.cells, { y0: 0 });
  const singleSym = formatMeshFormula(mSym, "desmos", 4, "f");
  assert.ok(!singleSym.includes("0.5\\left("), "Should emit pre-combined m_i/h_i without 0.5*(U+L) expansion");

  // Multi-cell donut mask to test helper mode across all 3 formats + fast evalColoringRange parity
  const dSize = 80;
  const donutMask = new Uint8Array(dSize * dSize);
  for (let py = 0; py < dSize; py++) {
    for (let px = 0; px < dSize; px++) {
      const r = Math.hypot(px - 40, py - 40);
      if (r <= 30 && r >= 12) donutMask[py * dSize + px] = 1;
    }
  }
  const exDonut = extractMeshCellsFromMask(donutMask, dSize, dSize, { colStep: 2, minRunPx: 2 });
  const mDonut = buildImageMeshColoringModel(exDonut.cells, { y0: 1.5 });

  // Verify fast evalCenterHalfInto range evaluation matches scalar evalColoring exactly
  const batch = mDonut.evalColoringRange(-5.0, 5.0, 41);
  for (let i = 0; i < 41; i++) {
    const xv = -5.0 + (10.0 * i) / 40;
    assert.ok(Math.abs(batch[i] - mDonut.evalColoring(xv)) < 1e-12);
  }

  const singleLatex = formatMeshFormula(mDonut, "desmos", 4, "f", { useHelpers: false });
  const helperLatex = formatMeshFormula(mDonut, "desmos", 4, "f", { useHelpers: true });
  const helperText = formatMeshFormula(mDonut, "text", 4, "f", { useHelpers: true });
  const helperPy = formatMeshFormula(mDonut, "python", 4, "f", { useHelpers: true });

  assert.ok(
    helperLatex.length < singleLatex.length * 0.45,
    `Expected helper LaTeX (${helperLatex.length}) to be < 45% of single (${singleLatex.length})`,
  );
  assert.ok(helperLatex.includes("s\\left(x,u\\right) ="));
  assert.ok(helperLatex.includes("m_{1}\\left(x,u\\right) ="));
  assert.ok(helperLatex.includes("Q\\left(x,u\\right) ="));
  assert.ok(helperLatex.includes("M\\left(x,0\\right)") && helperLatex.includes("Q\\left(x,0\\right)"));
  assert.ok(!helperLatex.includes("s\\left(x\\right) =") && !helperLatex.includes("Q\\left(x\\right) ="));
  assert.ok(helperText.includes("s(x) =") && helperText.includes("Q(x) ="));

  for (const xv of [-6.0, -3.5, -1.2, 0.0, 0.05, 1.5, 3.5, 6.0]) {
    const pyVal = evalPythonFormulaAt(helperPy, xv);
    const modVal = mDonut.evalColoring(xv);
    assert.ok(Math.abs(pyVal - modVal) < 1e-2, `Helper Python mismatch at x=${xv}: py=${pyVal}, mod=${modVal}`);
  }

  // Structured parts API matches joined helper output across all formats
  const partsLatex = formatMeshFormulaParts(mDonut, "desmos", 4, "f");
  assert.equal(partsLatex.length, 3 * mDonut.stripCount + 6);
  assert.equal(partsLatex[0].label, "s(x,u)");
  assert.equal(partsLatex[0].isFinal, false);
  assert.equal(partsLatex[partsLatex.length - 1].label, "y = f(x)");
  assert.equal(partsLatex[partsLatex.length - 1].isFinal, true);
  assert.equal(partsLatex.map((p) => p.formula).join("\n"), helperLatex);

  const partsPy = formatMeshFormulaParts(mDonut, "python", 4, "f");
  assert.equal(partsPy[0].label, "s");
  assert.equal(partsPy[partsPy.length - 1].label, "y");
  assert.equal(partsPy.map((p) => p.formula).join("\n"), helperPy);
});

test("extractMeshCellsFromMask: avoids unnecessary cell splits on circles, donuts, steep thin lines, and 1-col noise while splitting real jumps", () => {
  // 1) Solid filled circle (80x80) -> single cell (no tip over-splitting)
  const w1 = 80;
  const h1 = 80;
  const circleMask = new Uint8Array(w1 * h1);
  for (let py = 0; py < h1; py++) {
    for (let px = 0; px < w1; px++) {
      if (Math.hypot(px - 40, py - 40) <= 30) {
        circleMask[py * w1 + px] = 1;
      }
    }
  }
  const exCircle = extractMeshCellsFromMask(circleMask, w1, h1, { colStep: 1, minRunPx: 2 });
  assert.equal(exCircle.cells.length, 1, `Expected 1 cell for solid circle, got ${exCircle.cells.length}`);

  // 2) Donut (80x80) -> topologically minimal 4 cells (left cap, top arc, bottom arc, right cap)
  const donutMask = new Uint8Array(w1 * h1);
  for (let py = 0; py < h1; py++) {
    for (let px = 0; px < w1; px++) {
      const r = Math.hypot(px - 40, py - 40);
      if (r <= 30 && r >= 12) {
        donutMask[py * w1 + px] = 1;
      }
    }
  }
  const exDonut = extractMeshCellsFromMask(donutMask, w1, h1, { colStep: 1, minRunPx: 2 });
  assert.equal(exDonut.cells.length, 4, `Expected minimal 4 cells for donut, got ${exDonut.cells.length}`);

  // 3) Steep thin diagonal stroke (80x80, slope 2, ~3px vertical thickness -> 8-neighbor diagonal touch) -> 1 cell
  const diagMask = new Uint8Array(w1 * h1);
  for (let px = 20; px <= 50; px++) {
    const yc = Math.round(70 - 2.0 * (px - 20));
    for (let dy = -1; dy <= 1; dy++) {
      const py = yc + dy;
      if (py >= 0 && py < h1) diagMask[py * w1 + px] = 1;
    }
  }
  const exDiag = extractMeshCellsFromMask(diagMask, w1, h1, { colStep: 1, minRunPx: 2 });
  assert.equal(exDiag.cells.length, 1, `Expected 1 cell for steep diagonal stroke, got ${exDiag.cells.length}`);

  // 4) Horizontal band with a detached 1-column noise spur causing temporary 2-run split -> stitched into 1 cell
  const noiseMask = new Uint8Array(w1 * h1);
  for (let px = 10; px <= 70; px++) {
    for (let py = 35; py <= 55; py++) {
      noiseMask[py * w1 + px] = 1;
    }
  }
  // 1-column noise speck at px = 40 above the band
  for (let py = 18; py <= 24; py++) {
    noiseMask[py * w1 + 40] = 1;
  }
  const exNoise = extractMeshCellsFromMask(noiseMask, w1, h1, { colStep: 1, minRunPx: 2 });
  assert.equal(exNoise.cells.length, 1, `Expected 1-col noise split to stitch to 1 cell, got ${exNoise.cells.length}`);

  // 5) L-shaped sharp vertical step (>= 30% of span) -> splits into 2 cells
  const stepMask = new Uint8Array(w1 * h1);
  for (let px = 10; px < 40; px++) {
    for (let py = 45; py <= 68; py++) stepMask[py * w1 + px] = 1;
  }
  for (let px = 40; px <= 70; px++) {
    for (let py = 12; py <= 68; py++) stepMask[py * w1 + px] = 1;
  }
  const exStep = extractMeshCellsFromMask(stepMask, w1, h1, { colStep: 1, minRunPx: 2 });
  assert.equal(exStep.cells.length, 2, `Expected 2 cells for sharp L-step jump, got ${exStep.cells.length}`);
});

test("extractMeshCellsFromMask & buildImageMeshColoringModel: prevents RBF overshoot needles in white gaps and closes touching cell seams", () => {
  // 1) Upper band with sharp step (< jumpTol) above a wide white gap + lower band (320x320)
  const w = 320;
  const h = 320;
  const stepGapMask = new Uint8Array(w * h);
  for (let py = 0; py < h; py++) {
    for (let px = 40; px <= 280; px++) {
      const bot = px < 160 ? 70 : 105; // sharp step (~1.4 units < jumpTol)
      if (py >= 30 && py <= bot) stepGapMask[py * w + px] = 1;
      if (py >= 230 && py <= 280) stepGapMask[py * w + px] = 1;
    }
  }
  const exStep = extractMeshCellsFromMask(stepGapMask, w, h, { targetCols: 220, minPointsPerCell: 12 });
  assert.equal(exStep.cells.length, 2);

  // Verify well-conditioned RBF weights and negligible downward overshoot on upper cell L(x)
  const upperCell = exStep.cells[0];
  const maxWeight = Math.max(...upperCell.wu.map(Math.abs), ...upperCell.wl.map(Math.abs));
  assert.ok(maxWeight < 15, `Expected bounded RBF weights, got max|w|=${maxWeight}`);

  const mStep = buildImageMeshColoringModel(exStep.cells, { y0: 0 });
  const upperStrip = mStep.strips[0];
  const scale = 10 / 250;
  const trueMinL = (155 - 105) * scale;
  let fittedMinL = Infinity;
  for (let k = 0; k <= 500; k++) {
    const xv = upperStrip.a + ((upperStrip.b - upperStrip.a) * k) / 500;
    const lv = mStep.y0 + upperStrip.evalLowerRel(xv);
    if (lv < fittedMinL) fittedMinL = lv;
  }
  assert.ok(
    trueMinL - fittedMinL < 0.25,
    `Expected L(x) overshoot < 0.25, got ${(trueMinL - fittedMinL).toFixed(4)}`,
  );

  // Verify zero oscillation / needle turning points inside the white gap y in [-2.0, 1.0]
  const nProbe = 100000;
  const ys = mStep.evalColoringRange(mStep.xMin, mStep.xMax, nProbe);
  let whiteTurningPts = 0;
  for (let i = 1; i < nProbe - 1; i++) {
    const yv = ys[i];
    if (yv > -2.0 && yv < 1.0) {
      if ((ys[i] < ys[i - 1] && ys[i] < ys[i + 1]) || (ys[i] > ys[i - 1] && ys[i] > ys[i + 1])) {
        whiteTurningPts++;
      }
    }
  }
  assert.equal(whiteTurningPts, 0, `Expected 0 turning points in white gap, got ${whiteTurningPts}`);

  // 2) Donut (160x160) -> touching left cap and top/bottom arcs share an exact midpoint seam (evalWin >= 0.45)
  const dw = 160;
  const dh = 160;
  const donutMask = new Uint8Array(dw * dh);
  for (let py = 0; py < dh; py++) {
    for (let px = 0; px < dw; px++) {
      const r = Math.hypot(px - 80, py - 80);
      if (r <= 64 && r >= 34) donutMask[py * dw + px] = 1;
    }
  }
  const exDonut = extractMeshCellsFromMask(donutMask, dw, dh, { colStep: 1, minRunPx: 2 });
  assert.equal(exDonut.cells.length, 4);
  const mDonut = buildImageMeshColoringModel(exDonut.cells, { y0: 0 });
  const leftCap = mDonut.strips[0];
  const topArc = mDonut.strips[1];
  assert.ok(
    Math.abs(leftCap.b - topArc.a) < 1e-9,
    `Expected touching seam alignment leftCap.b=${leftCap.b} == topArc.a=${topArc.a}`,
  );
  const seamX = 0.5 * (leftCap.b + topArc.a);
  assert.ok(
    leftCap.evalWin(seamX) >= 0.45 && topArc.evalWin(seamX) >= 0.45,
    `Expected evalWin >= 0.45 at seam, got left=${leftCap.evalWin(seamX)}, top=${topArc.evalWin(seamX)}`,
  );
});

test("formatMarkdownFormula: generates line-broken aligned LaTeX Markdown for single, helper, and 1-formula modes without invalid line breaks", () => {
  const assertMarkdownHygiene = (md) => {
    const lines = md.split(/\r?\n/);
    let inAligned = false;
    let inDisp = false;
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (line.trim() === "$$") {
        inDisp = !inDisp;
        continue;
      }
      if (line.trim() === "\\begin{aligned}") {
        inAligned = true;
        continue;
      }
      if (line.trim() === "\\end{aligned}") {
        inAligned = false;
        continue;
      }
      if (inAligned) {
        // Every line break inside aligned must leave \left and \right balanced on each line
        const leftCount = (line.match(/\\left(?![A-Za-z])/g) || []).length;
        const rightCount = (line.match(/\\right(?![A-Za-z])/g) || []).length;
        assert.equal(
          leftCount,
          rightCount,
          `Unbalanced \\left (${leftCount}) / \\right (${rightCount}) on aligned line ${idx + 1}: ${line}`,
        );
      } else if (!inDisp) {
        // Inline $ ... $ must not touch Japanese characters or **
        for (let j = 0; j < line.length; j++) {
          if (line[j] === "$" && line[j + 1] !== "$") {
            const prev = line[j - 1] || "";
            const next = line[j + 1] || "";
            assert.ok(
              !/[\u3000-\u9FFF\uFF00-\uFFEF]/.test(prev) && !/[\u3000-\u9FFF\uFF00-\uFFEF]/.test(next),
              `Inline $ touches full-width char on line ${idx + 1}: ${line}`,
            );
            assert.ok(
              !(prev === "*" && line[j - 2] === "*") && !(next === "*" && line[j + 2] === "*"),
              `Inline $ touches bold ** on line ${idx + 1}: ${line}`,
            );
          }
        }
      }
    }
    assert.equal(inDisp, false, "Unclosed $$ display math block");
    assert.equal(inAligned, false, "Unclosed \\begin{aligned} block");
  };

  // 1) Single-curve model (!isMesh)
  const pts = [];
  for (let i = 0; i < 16; i++) {
    const x = -2 + (4 * i) / 15;
    pts.push([x, 1 + 0.5 * Math.sin(2 * x)]);
  }
  for (let i = 15; i >= 0; i--) {
    const x = -2 + (4 * i) / 15;
    pts.push([x, -1 + 0.4 * Math.cos(2 * x)]);
  }
  const split = splitPointsByCurve(pts, 0, pts.length - 1, "shared");
  const singleModel = buildColoringModel(split, { y0: 0, useWindow: true });
  const mdSingle = formatMarkdownFormula(singleModel, 4, "f", { title: "single_test" });
  assert.ok(mdSingle.includes("# single_test（ $y = f(x)$ ）"));
  assert.ok(mdSingle.includes("\\begin{aligned}") && mdSingle.includes("\\\\\n"));
  assertMarkdownHygiene(mdSingle);
  assert.equal(formatMeshFormula(singleModel, "markdown", 4, "f", { title: "single_test" }), mdSingle);

  // 2) Height-scan mesh with > 4 strips (5 strips via donut + extra band) -> helper and 1-formula Markdown
  const w = 160;
  const h = 160;
  const mask = new Uint8Array(w * h);
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const r = Math.hypot(px - 60, py - 80);
      if (r <= 48 && r >= 22) mask[py * w + px] = 1; // 4 cells
      if (px >= 120 && px <= 148 && py >= 40 && py <= 120) mask[py * w + px] = 1; // +1 cell = 5 cells
    }
  }
  const ex = extractMeshCellsFromMask(mask, w, h, { colStep: 2, minRunPx: 2 });
  const meshModel = buildImageMeshColoringModel(ex.cells, { y0: 0 });
  assert.ok(meshModel.stripCount >= 5);

  const mdHelpers = formatMarkdownFormula(meshModel, 4, "f", { useHelpers: true, title: "donut_plus" });
  assert.ok(mdHelpers.includes("## 1. 縦スキャン関数"));
  assert.ok(mdHelpers.includes("s(x) = "));
  assert.ok(mdHelpers.includes("m_{1}(x) &="));
  assert.ok(mdHelpers.includes("Q(x) &="));
  assert.ok(!mdHelpers.includes("s\\left(x,u\\right)") && !mdHelpers.includes("s(x,u)"));
  assert.ok(mdHelpers.includes("\\frac{1}{Q(x)^{"));
  assertMarkdownHygiene(mdHelpers);

  const mdOneLine = formatMarkdownFormula(meshModel, 4, "f", { useHelpers: false, title: "donut_plus" });
  assert.ok(mdOneLine.includes("## 1 本数式"));
  assert.ok(!mdOneLine.includes("s(x) =") && !mdOneLine.includes("Q(x) &="));
  assert.ok(mdOneLine.includes("\\begin{aligned}") && mdOneLine.includes("\\\\\n"));
  assertMarkdownHygiene(mdOneLine);
  assert.equal(formatMeshFormula(meshModel, "markdown", 4, "f", { useHelpers: false, title: "donut_plus" }), mdOneLine);
});
