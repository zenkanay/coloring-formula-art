import assert from "node:assert/strict";
import test from "node:test";

import {
  alignExtremesToY0,
  buildColoringModel,
  createHistory,
  formatFormula,
  getPointsCenter,
  getPointsSize,
  movePointsCenterTo,
  parsePointsText,
  resizePointsTo,
  scalePoints,
  shiftPoints,
  splitPointsByCurve,
} from "../src/core.js";

function evalPythonFormulaAt(formulaStr, x) {
  assert.ok(formulaStr.startsWith("y = "));
  const expr = formulaStr
    .slice(4)
    .replace(/\bnp\.sin\(/g, "Math.sin(")
    .replace(/\bnp\.exp\(/g, "Math.exp(");
  const fn = new Function("x", `return ${expr};`);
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
