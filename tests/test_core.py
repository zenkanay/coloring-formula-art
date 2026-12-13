"""Unit tests for core.py and smoke test for app.py."""

from __future__ import annotations

import os
import tempfile
import tkinter as tk
import unittest

import numpy as np

from app import ColoringApp, ImportDialog
from core import (
    build_coloring_model,
    format_formula,
    load_points_file,
    parse_points_text,
    split_points_by_curve,
)


class TestParsePoints(unittest.TestCase):
    def test_csv_with_header_and_comments(self) -> None:
        text = """
        # sample coordinates
        x, y
        -2.0, 1.5
        0.0, 3.0 // peak
        2.0, 1.0
        """
        pts = parse_points_text(text)
        expected = np.array([[-2.0, 1.5], [0.0, 3.0], [2.0, 1.0]])
        np.testing.assert_allclose(pts, expected)

    def test_space_tab_and_parentheses(self) -> None:
        text = "(1.0, 2.5)\n3.0\t4.5\n5.0 6.5\n"
        pts = parse_points_text(text)
        expected = np.array([[1.0, 2.5], [3.0, 4.5], [5.0, 6.5]])
        np.testing.assert_allclose(pts, expected)

    def test_json_variants(self) -> None:
        pts1 = parse_points_text('[[-1, 2], [0, 3], [1, 2]]')
        pts2 = parse_points_text('{"x": [-1, 0, 1], "y": [2, 3, 2]}')
        pts3 = parse_points_text('[{"X": -1, "Y": 2}, {"X": 0, "Y": 3}, {"X": 1, "Y": 2}]')
        expected = np.array([[-1.0, 2.0], [0.0, 3.0], [1.0, 2.0]])
        np.testing.assert_allclose(pts1, expected)
        np.testing.assert_allclose(pts2, expected)
        np.testing.assert_allclose(pts3, expected)

    def test_python_arrays(self) -> None:
        text = "X = np.array([-3, 0, 3])\nY = [1.0, 4.0, 1.0]"
        pts = parse_points_text(text)
        expected = np.array([[-3.0, 1.0], [0.0, 4.0], [3.0, 1.0]])
        np.testing.assert_allclose(pts, expected)

        pts_tuples = parse_points_text("[(-3, 1), (0, 4), (3, 1)]")
        np.testing.assert_allclose(pts_tuples, expected)

    def test_invalid_inputs_raise_value_error(self) -> None:
        for bad in ("", "   \n  ", "x, y\nabc, def", '{"x": [1, 2], "y": [1]}', "1, nan"):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    parse_points_text(bad)

    def test_load_points_file_utf8_and_cp932(self) -> None:
        content = "# 日本語コメント\n-1, 0\n0, 2\n1, 0\n"
        for enc in ("utf-8-sig", "cp932"):
            with tempfile.NamedTemporaryFile("w", encoding=enc, suffix=".csv", delete=False) as tf:
                tf.write(content)
                path = tf.name
            try:
                pts = load_points_file(path)
                np.testing.assert_allclose(pts, np.array([[-1.0, 0.0], [0.0, 2.0], [1.0, 0.0]]))
            finally:
                os.remove(path)


class TestSplitAndModel(unittest.TestCase):
    def _make_s_band_points(self) -> tuple[np.ndarray, np.ndarray]:
        xs = np.linspace(-4.0, 4.0, 17)
        center = 1.5 * np.sin(0.7 * xs)
        upper_y = center + 1.2
        lower_y = center - 1.2
        # Leftmost and rightmost points on the centerline
        pts = [[-4.2, float(1.5 * np.sin(0.7 * -4.2))], [4.2, float(1.5 * np.sin(0.7 * 4.2))]]
        for x, yu, yl in zip(xs, upper_y, lower_y):
            pts.append([float(x), float(yu)])
            pts.append([float(x), float(yl)])
        # Shuffle to test order-invariance
        rng = np.random.default_rng(42)
        arr = np.array(pts, dtype=float)
        rng.shuffle(arr)

        # Separator curve drawn roughly along the S centerline with slight jitter
        cx = np.linspace(-4.0, 4.0, 30)
        cy = 1.5 * np.sin(0.7 * cx)
        curve = np.column_stack([cx, cy])
        return arr, curve

    def test_split_s_band_forward_and_reverse_with_backtracking(self) -> None:
        pts, curve = self._make_s_band_points()
        # Inject slight x backtracking (hand tremor) and reverse the curve direction
        tremor_curve = curve.copy()
        tremor_curve[10, 0] -= 0.08
        tremor_curve = tremor_curve[::-1]

        split = split_points_by_curve(pts, tremor_curve)
        self.assertEqual(len(split.upper_indices), 17)
        self.assertEqual(len(split.lower_indices), 17)
        self.assertTrue(np.all(np.diff(split.curve_x) > 0))
        self.assertAlmostEqual(float(split.curve_x[0]), -4.2)
        self.assertAlmostEqual(float(split.curve_x[-1]), 4.2)

        # Every upper point must sit above centerline and lower below
        for idx in split.upper_indices:
            x, y = pts[idx]
            self.assertGreater(y, 1.5 * np.sin(0.7 * x))
        for idx in split.lower_indices:
            x, y = pts[idx]
            self.assertLess(y, 1.5 * np.sin(0.7 * x))

    def test_model_fits_contours_and_closes_endpoints(self) -> None:
        pts, curve = self._make_s_band_points()
        split = split_points_by_curve(pts, curve)
        model = build_coloring_model(split)

        u_pred = model.eval_upper(split.upper_points[:, 0])
        l_pred = model.eval_lower(split.lower_points[:, 0])
        np.testing.assert_allclose(u_pred, split.upper_points[:, 1], atol=1e-2)
        np.testing.assert_allclose(l_pred, split.lower_points[:, 1], atol=1e-2)

        # Endpoints must close cleanly
        for x_end in (model.x_min, model.x_max):
            u_end = float(model.eval_upper(x_end))
            l_end = float(model.eval_lower(x_end))
            f_end = float(model.eval_coloring(x_end))
            self.assertAlmostEqual(u_end, l_end, places=3)
            self.assertAlmostEqual(f_end, u_end, places=3)

    def test_duplicate_x_and_large_y_offset(self) -> None:
        pts = np.array([
            [-2.0, 105.0],
            [0.0, 108.0],
            [0.0, 109.0],  # duplicate x on upper side
            [0.0, 102.0],  # lower side
            [2.0, 105.0],
        ])
        curve = np.array([[-2.0, 105.0], [0.0, 105.0], [2.0, 105.0]])
        split = split_points_by_curve(pts, curve)
        model = build_coloring_model(split, sigma=1.5, k=20.0)
        # Upper duplicate x should pick max(y) = 109.0
        self.assertAlmostEqual(float(model.eval_upper(0.0)), 109.0, places=2)
        self.assertAlmostEqual(float(model.eval_lower(0.0)), 102.0, places=2)
        self.assertAlmostEqual(float(model.eval_upper(-2.0)), 105.0, places=2)
        self.assertAlmostEqual(float(model.eval_lower(2.0)), 105.0, places=2)


class TestFormulaFormatting(unittest.TestCase):
    def _build_apple_model(self):
        pts = np.array([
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
        ])
        curve = np.array([[-3.0, 0.0], [0.0, 0.0], [3.0, 0.0]])
        split = split_points_by_curve(pts, curve)
        return build_coloring_model(split, sigma=1.5, k=25.0)

    def test_python_formula_matches_model_eval(self) -> None:
        model = self._build_apple_model()
        py_formula = format_formula(model, fmt="python")
        self.assertTrue(py_formula.startswith("y = "))
        expr = py_formula[4:]
        xs = np.linspace(model.x_min, model.x_max, 200)
        y_eval = eval(expr, {"np": np, "x": xs})
        y_model = model.eval_coloring(xs)
        max_err = float(np.max(np.abs(y_eval - y_model)))
        self.assertLess(max_err, 1e-3)

    def test_desmos_and_text_formatting_clean_signs(self) -> None:
        model = self._build_apple_model()
        desmos = format_formula(model, fmt="desmos")
        text = format_formula(model, fmt="text")

        self.assertIn(r"\frac{1+\sin(", desmos)
        self.assertIn(r"e^{-\frac{", desmos)
        for s in (desmos, text):
            self.assertNotIn("+-", s)
            self.assertNotIn("-+", s)
            self.assertNotIn("(x--", s)


class TestAppSmoke(unittest.TestCase):
    def test_app_load_split_and_generate(self) -> None:
        root = tk.Tk()
        root.withdraw()
        try:
            app = ColoringApp(root)
            pts = np.array([
                [-3.0, 0.0],
                [-1.5, 2.5],
                [0.0, 3.0],
                [1.5, 2.5],
                [3.0, 0.0],
                [-1.5, -2.0],
                [0.0, -2.5],
                [1.5, -2.0],
            ])
            app.load_points(pts)
            curve = np.array([[-3.0, 0.0], [0.0, 0.0], [3.0, 0.0]])
            app.apply_separator_curve(curve, copy_clipboard=False)
            root.update()
            self.assertIsNotNone(app.model_result)
            self.assertTrue(app.formula_text.startswith("y = "))

            # Zoom out: plotted line should span all the way to the new view_xlim
            prev_span = app.view_xlim[1] - app.view_xlim[0]
            app.zoom_at(0.0, 0.0, 2.0)
            root.update()
            new_span = app.view_xlim[1] - app.view_xlim[0]
            self.assertAlmostEqual(new_span, prev_span * 2.0)

            fill_line = next(line for line in app.ax.get_lines() if line.get_label() == "f(x)")
            xdata = fill_line.get_xdata()
            self.assertAlmostEqual(float(xdata[0]), app.view_xlim[0], places=6)
            self.assertAlmostEqual(float(xdata[-1]), app.view_xlim[1], places=6)
            self.assertLess(float(xdata[0]), app.model_result.x_min)
            self.assertGreater(float(xdata[-1]), app.model_result.x_max)

            # Pan: view limits and plotted range shift accordingly
            old_xlim = app.view_xlim
            old_ylim = app.view_ylim
            app.pan_by(5.0, -2.0)
            root.update()
            self.assertAlmostEqual(app.view_xlim[0], old_xlim[0] + 5.0)
            self.assertAlmostEqual(app.view_xlim[1], old_xlim[1] + 5.0)
            self.assertAlmostEqual(app.view_ylim[0], old_ylim[0] - 2.0)
            self.assertAlmostEqual(app.view_ylim[1], old_ylim[1] - 2.0)

            fill_line_panned = next(line for line in app.ax.get_lines() if line.get_label() == "f(x)")
            self.assertAlmostEqual(float(fill_line_panned.get_xdata()[-1]), app.view_xlim[1], places=6)
        finally:
            root.destroy()

    def test_import_dialog_buttons_visible_and_submit(self) -> None:
        root = tk.Tk()
        root.withdraw()
        try:
            app = ColoringApp(root)
            dialog = ImportDialog(root, app.load_points)
            pasted = "\n".join(f"{-5.0 + i * 0.3:.2f}, {np.sin(i * 0.2):.2f}" for i in range(30))
            dialog.text_box.insert("1.0", pasted)
            dialog.update_idletasks()
            dialog.update()

            btn_h = dialog.submit_btn.winfo_height()
            dlg_h = dialog.winfo_height()
            btn_bottom = (dialog.submit_btn.winfo_rooty() - dialog.winfo_rooty()) + btn_h
            self.assertGreater(btn_h, 0)
            self.assertLessEqual(btn_bottom, dlg_h)

            dialog._submit()
            root.update()
            self.assertEqual(len(app.points), 30)
            self.assertEqual(app.mode_var.get(), "split")
        finally:
            root.destroy()


if __name__ == "__main__":
    unittest.main()
