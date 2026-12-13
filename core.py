"""Core logic for single-formula coloring art generation."""

from __future__ import annotations

import ast
import json
import re
import subprocess
from dataclasses import dataclass
from typing import Iterable, Sequence

import numpy as np


@dataclass
class SplitResult:
    """Result of splitting points into upper and lower contours by a separator curve."""

    left_idx: int
    right_idx: int
    curve_x: np.ndarray
    curve_y: np.ndarray
    upper_points: np.ndarray
    lower_points: np.ndarray
    upper_indices: list[int]
    lower_indices: list[int]


@dataclass
class ModelResult:
    """Fitted Gaussian RBF coloring model y = f(x)."""

    y0: float
    sigma: float
    k: float
    upper_x: np.ndarray
    upper_weights: np.ndarray
    lower_x: np.ndarray
    lower_weights: np.ndarray
    x_min: float
    x_max: float

    def _eval_rbf(self, x: np.ndarray | float, centers: np.ndarray, weights: np.ndarray) -> np.ndarray:
        arr = np.asarray(x, dtype=float)
        scalar = arr.ndim == 0
        flat = np.atleast_1d(arr)
        if centers.size == 0:
            out = np.full_like(flat, self.y0, dtype=float)
        else:
            diff = flat[:, None] - centers[None, :]
            basis = np.exp(-(diff ** 2) / (2.0 * self.sigma ** 2))
            out = self.y0 + basis @ weights
        return out[0] if scalar else out

    def eval_upper(self, x: np.ndarray | float) -> np.ndarray | float:
        """Evaluate the upper contour U(x)."""
        return self._eval_rbf(x, self.upper_x, self.upper_weights)

    def eval_lower(self, x: np.ndarray | float) -> np.ndarray | float:
        """Evaluate the lower contour L(x)."""
        return self._eval_rbf(x, self.lower_x, self.lower_weights)

    def eval_coloring(self, x: np.ndarray | float) -> np.ndarray | float:
        """Evaluate the single coloring function y = f(x)."""
        arr = np.asarray(x, dtype=float)
        u = self.eval_upper(arr)
        l = self.eval_lower(arr)
        return 0.5 * (u + l) + 0.5 * (u - l) * np.sin(self.k * arr)


def _validate_points_array(arr: np.ndarray) -> np.ndarray:
    pts = np.asarray(arr, dtype=float)
    if pts.ndim != 2 or pts.shape[1] != 2 or pts.shape[0] == 0:
        raise ValueError("点データの形式が正しくありません（(N, 2) の座標が必要です）。")
    if not np.all(np.isfinite(pts)):
        raise ValueError("座標に NaN または無限大が含まれています。")
    return pts


def _extract_xy_from_mapping(obj: dict) -> np.ndarray | None:
    lower_map = {str(k).lower(): v for k, v in obj.items()}
    if "x" in lower_map and "y" in lower_map:
        xs = lower_map["x"]
        ys = lower_map["y"]
        if isinstance(xs, (list, tuple)) and isinstance(ys, (list, tuple)) and len(xs) == len(ys):
            return _validate_points_array(np.column_stack([xs, ys]))
    return None


def _try_parse_json(text: str) -> np.ndarray | None:
    stripped = text.strip()
    if not stripped or stripped[0] not in "[{":
        return None
    try:
        data = json.loads(stripped)
    except json.JSONDecodeError:
        return None

    if isinstance(data, dict):
        res = _extract_xy_from_mapping(data)
        if res is not None:
            return res
        raise ValueError("JSONオブジェクトには同じ長さの 'x' と 'y' 配列が必要です。")

    if isinstance(data, list):
        if not data:
            raise ValueError("JSON配列が空です。")
        if all(isinstance(item, dict) for item in data):
            rows = []
            for item in data:
                lm = {str(k).lower(): v for k, v in item.items()}
                if "x" not in lm or "y" not in lm:
                    raise ValueError("JSONの各要素に 'x' と 'y' が必要です。")
                rows.append([float(lm["x"]), float(lm["y"])])
            return _validate_points_array(np.array(rows, dtype=float))
        if all(isinstance(item, (list, tuple)) and len(item) >= 2 for item in data):
            rows = [[float(item[0]), float(item[1])] for item in data]
            return _validate_points_array(np.array(rows, dtype=float))
    return None


def _eval_numeric_ast_node(node: ast.AST) -> object:
    """Safely evaluate numeric lists, tuples, unary numbers, or np.array(...) calls."""
    if isinstance(node, ast.Call):
        func = node.func
        is_np_array = (
            isinstance(func, ast.Attribute)
            and func.attr == "array"
            and isinstance(func.value, ast.Name)
            and func.value.id in ("np", "numpy")
        )
        if is_np_array and node.args:
            return _eval_numeric_ast_node(node.args[0])
        raise ValueError("サポートされていない関数呼び出しです。")
    if isinstance(node, (ast.List, ast.Tuple)):
        return [_eval_numeric_ast_node(elt) for elt in node.elts]
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        val = _eval_numeric_ast_node(node.operand)
        if isinstance(val, (int, float)):
            return +val if isinstance(node.op, ast.UAdd) else -val
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
        return float(node.value)
    raise ValueError("数値以外の要素が含まれています。")


def _try_parse_python(text: str) -> np.ndarray | None:
    stripped = text.strip()
    if not stripped:
        return None
    try:
        tree = ast.parse(stripped)
    except SyntaxError:
        return None

    # Pattern 1: X = [...], Y = [...]
    vars_found: dict[str, object] = {}
    for stmt in tree.body:
        if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
            name = stmt.targets[0].id.lower()
            if name in ("x", "y", "xs", "ys", "points", "pts"):
                try:
                    vars_found[name] = _eval_numeric_ast_node(stmt.value)
                except ValueError:
                    return None

    x_vals = vars_found.get("x") if "x" in vars_found else vars_found.get("xs")
    y_vals = vars_found.get("y") if "y" in vars_found else vars_found.get("ys")
    if isinstance(x_vals, list) and isinstance(y_vals, list):
        if len(x_vals) != len(y_vals):
            raise ValueError("X と Y の配列長が一致していません。")
        return _validate_points_array(np.column_stack([x_vals, y_vals]))

    pts_val = vars_found.get("points") if "points" in vars_found else vars_found.get("pts")
    if isinstance(pts_val, list) and pts_val and all(isinstance(p, list) and len(p) >= 2 for p in pts_val):
        return _validate_points_array(np.array([[p[0], p[1]] for p in pts_val], dtype=float))

    # Pattern 2: single expression [(x, y), ...]
    if len(tree.body) == 1 and isinstance(tree.body[0], ast.Expr):
        try:
            val = _eval_numeric_ast_node(tree.body[0].value)
        except ValueError:
            return None
        if isinstance(val, list) and val and all(isinstance(p, list) and len(p) >= 2 for p in val):
            return _validate_points_array(np.array([[p[0], p[1]] for p in val], dtype=float))
    return None


def _parse_line_numbers(line: str) -> list[float] | None:
    cleaned = re.sub(r"[\(\)\[\],;\t]+", " ", line).strip()
    if not cleaned:
        return None
    parts = cleaned.split()
    try:
        nums = [float(p) for p in parts]
    except ValueError:
        return None
    return nums


def parse_points_text(text: str) -> np.ndarray:
    """Parse coordinate points from CSV/TSV/space text, JSON, or Python arrays."""
    if not text or not text.strip():
        raise ValueError("入力テキストが空です。")

    json_pts = _try_parse_json(text)
    if json_pts is not None:
        return json_pts

    py_pts = _try_parse_python(text)
    if py_pts is not None:
        return py_pts

    rows: list[list[float]] = []
    saw_non_empty = False
    for raw_line in text.splitlines():
        no_comment = re.split(r"(?:#|//)", raw_line, maxsplit=1)[0].strip()
        if not no_comment:
            continue
        nums = _parse_line_numbers(no_comment)
        if nums is None or len(nums) < 2:
            if not saw_non_empty:
                # Allow a single header line like "x, y" at the top
                saw_non_empty = True
                continue
            raise ValueError(f"座標として解釈できない行があります: {raw_line.strip()}")
        saw_non_empty = True
        rows.append([nums[0], nums[1]])

    if not rows:
        raise ValueError("有効な座標点が見つかりませんでした。")
    return _validate_points_array(np.array(rows, dtype=float))


def load_points_file(path: str) -> np.ndarray:
    """Load and parse coordinate points from a file (UTF-8 / CP932 fallback)."""
    last_err: Exception | None = None
    for encoding in ("utf-8-sig", "cp932"):
        try:
            with open(path, "r", encoding=encoding) as fh:
                content = fh.read()
            return parse_points_text(content)
        except UnicodeDecodeError as exc:
            last_err = exc
    raise ValueError(f"ファイルをテキストとして読み込めませんでした: {last_err}")


def find_extreme_indices(points: np.ndarray) -> tuple[int, int]:
    """Return indices of the leftmost (min x) and rightmost (max x) points."""
    pts = _validate_points_array(points)
    if len(pts) < 2:
        raise ValueError("左端と右端を決めるには少なくとも2点必要です。")

    xs = pts[:, 0]
    x_min = float(np.min(xs))
    x_max = float(np.max(xs))
    if x_max - x_min <= 1e-12:
        raise ValueError("すべての点の x 座標がほぼ同じため、左右端を決められません。")

    left_idx = int(np.argmin(xs))
    right_idx = int(np.argmax(xs))
    if left_idx == right_idx:
        raise ValueError("左端と右端の点を区別できません。")
    return left_idx, right_idx


def normalize_separator_curve(
    raw_curve: np.ndarray,
    left_pt: np.ndarray,
    right_pt: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """Snap a drawn separator curve to endpoints and enforce strict monotonic x."""
    left = np.asarray(left_pt, dtype=float)
    right = np.asarray(right_pt, dtype=float)
    x_left = float(left[0])
    x_right = float(right[0])
    x_span = x_right - x_left
    if x_span <= 1e-12:
        raise ValueError("左右端点の x 座標の間隔が狭すぎます。")

    curve = np.asarray(raw_curve, dtype=float)
    if curve.ndim != 2 or curve.shape[1] != 2:
        curve = np.empty((0, 2), dtype=float)
    else:
        curve = curve[np.all(np.isfinite(curve), axis=1)]

    if len(curve) >= 2 and curve[0, 0] > curve[-1, 0]:
        curve = curve[::-1]

    tol = x_span * 1e-4
    mask = (curve[:, 0] > x_left + tol) & (curve[:, 0] < x_right - tol) if len(curve) > 0 else np.array([], dtype=bool)
    interior = curve[mask] if len(curve) > 0 else np.empty((0, 2), dtype=float)

    if len(interior) == 0:
        return np.array([x_left, x_right], dtype=float), np.array([float(left[1]), float(right[1])], dtype=float)

    order = np.argsort(interior[:, 0], kind="mergesort")
    interior = interior[order]

    merged_x: list[float] = []
    merged_y: list[float] = []
    cluster_x = [float(interior[0, 0])]
    cluster_y = [float(interior[0, 1])]

    for px, py in interior[1:]:
        if float(px) - cluster_x[-1] < tol:
            cluster_x.append(float(px))
            cluster_y.append(float(py))
        else:
            merged_x.append(float(np.mean(cluster_x)))
            merged_y.append(float(np.mean(cluster_y)))
            cluster_x = [float(px)]
            cluster_y = [float(py)]
    merged_x.append(float(np.mean(cluster_x)))
    merged_y.append(float(np.mean(cluster_y)))

    curve_x = np.array([x_left, *merged_x, x_right], dtype=float)
    curve_y = np.array([float(left[1]), *merged_y, float(right[1])], dtype=float)
    return curve_x, curve_y


def split_points_by_curve(points: np.ndarray, raw_curve: np.ndarray) -> SplitResult:
    """Split points into upper and lower groups using a user-drawn separator curve."""
    pts = _validate_points_array(points)
    if len(pts) < 3:
        raise ValueError("上側と下側に分けるには少なくとも3点必要です。")

    left_idx, right_idx = find_extreme_indices(pts)
    left_pt = pts[left_idx]
    right_pt = pts[right_idx]
    curve_x, curve_y = normalize_separator_curve(raw_curve, left_pt, right_pt)

    upper_indices: list[int] = []
    lower_indices: list[int] = []
    for idx in range(len(pts)):
        if idx == left_idx or idx == right_idx:
            continue
        px, py = float(pts[idx, 0]), float(pts[idx, 1])
        sep_y = float(np.interp(px, curve_x, curve_y))
        if py >= sep_y:
            upper_indices.append(idx)
        else:
            lower_indices.append(idx)

    upper_list = [left_pt] + [pts[i] for i in upper_indices] + [right_pt]
    lower_list = [left_pt] + [pts[i] for i in lower_indices] + [right_pt]

    return SplitResult(
        left_idx=left_idx,
        right_idx=right_idx,
        curve_x=curve_x,
        curve_y=curve_y,
        upper_points=np.array(upper_list, dtype=float),
        lower_points=np.array(lower_list, dtype=float),
        upper_indices=upper_indices,
        lower_indices=lower_indices,
    )


def clean_x_points(pts: np.ndarray, mode: str, x_span: float) -> tuple[np.ndarray, np.ndarray]:
    """Sort points by x and merge near-duplicate x coordinates while keeping endpoints exact."""
    if mode not in ("upper", "lower"):
        raise ValueError("mode は 'upper' または 'lower' を指定してください。")
    arr = _validate_points_array(pts)
    if len(arr) <= 2:
        order = np.argsort(arr[:, 0], kind="mergesort")
        return arr[order, 0].copy(), arr[order, 1].copy()

    order = np.argsort(arr[:, 0], kind="mergesort")
    sorted_pts = arr[order]
    left_pt = sorted_pts[0]
    right_pt = sorted_pts[-1]
    tol = max(float(x_span) * 1e-4, 1e-9)

    # Keep interior points separated from endpoints so endpoint coordinates remain exact
    interior = sorted_pts[1:-1]
    keep_mask = (interior[:, 0] > left_pt[0] + tol) & (interior[:, 0] < right_pt[0] - tol)
    interior = interior[keep_mask]

    xs_out: list[float] = [float(left_pt[0])]
    ys_out: list[float] = [float(left_pt[1])]

    if len(interior) > 0:
        cx = [float(interior[0, 0])]
        cy = [float(interior[0, 1])]
        for px, py in interior[1:]:
            if float(px) - cx[-1] < tol:
                cx.append(float(px))
                cy.append(float(py))
            else:
                xs_out.append(float(np.mean(cx)))
                ys_out.append(float(np.max(cy) if mode == "upper" else np.min(cy)))
                cx = [float(px)]
                cy = [float(py)]
        xs_out.append(float(np.mean(cx)))
        ys_out.append(float(np.max(cy) if mode == "upper" else np.min(cy)))

    xs_out.append(float(right_pt[0]))
    ys_out.append(float(right_pt[1]))
    return np.array(xs_out, dtype=float), np.array(ys_out, dtype=float)


def estimate_sigma(split: SplitResult) -> float:
    """Estimate Gaussian RBF width sigma from typical x spacing."""
    x_min = float(split.curve_x[0])
    x_max = float(split.curve_x[-1])
    x_span = x_max - x_min
    ux, _ = clean_x_points(split.upper_points, "upper", x_span)
    lx, _ = clean_x_points(split.lower_points, "lower", x_span)

    diffs: list[np.ndarray] = []
    for xs in (ux, lx):
        if len(xs) >= 2:
            d = np.diff(xs)
            d = d[d > 1e-9]
            if len(d) > 0:
                diffs.append(d)

    if diffs:
        all_diffs = np.concatenate(diffs)
        med_dx = float(np.median(all_diffs))
        return max(round(1.5 * med_dx, 4), 1e-3)
    return max(round(x_span / 6.0, 4), 1e-3)


def estimate_k(x_min: float, x_max: float, cycles: float = 45.0) -> float:
    """Estimate oscillation frequency k so sin(k*x) completes ~cycles across [x_min, x_max]."""
    x_span = float(x_max) - float(x_min)
    if x_span <= 1e-12:
        return 10.0
    k_val = 2.0 * np.pi * cycles / x_span
    return max(round(k_val, 2), 1.0)


def fit_gaussian_rbf(
    xs: np.ndarray,
    ys: np.ndarray,
    y0: float,
    sigma: float,
    ridge: float = 1e-6,
) -> np.ndarray:
    """Solve Gaussian RBF weights for y(x) = y0 + sum_i w_i exp(-(x - x_i)^2 / (2*sigma^2))."""
    if sigma <= 0:
        raise ValueError("σ (sigma) は 0 より大きい値にしてください。")
    xs_arr = np.asarray(xs, dtype=float)
    ys_arr = np.asarray(ys, dtype=float)
    if len(xs_arr) == 0:
        return np.array([], dtype=float)

    diff = xs_arr[:, None] - xs_arr[None, :]
    kernel = np.exp(-(diff ** 2) / (2.0 * sigma ** 2))
    kernel[np.diag_indices_from(kernel)] += ridge
    rhs = ys_arr - float(y0)
    try:
        weights = np.linalg.solve(kernel, rhs)
    except np.linalg.LinAlgError:
        weights, *_ = np.linalg.lstsq(kernel, rhs, rcond=None)
    return weights


def build_coloring_model(
    split: SplitResult,
    sigma: float | None = None,
    k: float | None = None,
) -> ModelResult:
    """Build the single-equation coloring model from a SplitResult."""
    x_min = float(split.curve_x[0])
    x_max = float(split.curve_x[-1])
    x_span = x_max - x_min

    upper_x, upper_y = clean_x_points(split.upper_points, "upper", x_span)
    lower_x, lower_y = clean_x_points(split.lower_points, "lower", x_span)

    y0 = 0.5 * (float(split.curve_y[0]) + float(split.curve_y[-1]))
    sigma_val = estimate_sigma(split) if sigma is None else float(sigma)
    if sigma_val <= 0:
        raise ValueError("σ (sigma) は正の数値である必要があります。")

    k_val = estimate_k(x_min, x_max) if k is None else float(k)
    if k_val <= 0:
        raise ValueError("k は正の数値である必要があります。")

    upper_weights = fit_gaussian_rbf(upper_x, upper_y, y0, sigma_val)
    lower_weights = fit_gaussian_rbf(lower_x, lower_y, y0, sigma_val)

    return ModelResult(
        y0=y0,
        sigma=sigma_val,
        k=k_val,
        upper_x=upper_x,
        upper_weights=upper_weights,
        lower_x=lower_x,
        lower_weights=lower_weights,
        x_min=x_min,
        x_max=x_max,
    )


def _fmt_num(val: float, decimals: int) -> str:
    rounded = round(float(val), decimals)
    if abs(rounded) < 0.5 * (10.0 ** (-decimals)):
        return "0"
    text = f"{rounded:.{decimals}f}".rstrip("0").rstrip(".")
    return "0" if text in ("", "-0") else text


def _format_gaussian_sum(
    centers: np.ndarray,
    weights: np.ndarray,
    two_sigma_sq: float,
    fmt: str,
    decimals: int,
) -> str:
    denom_str = _fmt_num(two_sigma_sq, decimals)
    if denom_str == "0":
        denom_str = f"{two_sigma_sq:.6g}"

    terms: list[tuple[bool, str]] = []
    for xi, wi in zip(centers, weights):
        if abs(float(wi)) < 1e-7:
            continue
        w_rounded = round(float(wi), decimals)
        if abs(w_rounded) < 0.5 * (10.0 ** (-decimals)):
            continue
        is_neg = w_rounded < 0
        abs_w_str = _fmt_num(abs(w_rounded), decimals)
        coeff_prefix = "" if abs_w_str == "1" else abs_w_str

        xi_rounded = round(float(xi), decimals)
        if abs(xi_rounded) < 0.5 * (10.0 ** (-decimals)):
            sq_expr_latex = "x^2"
            sq_expr_text = "x^2"
            sq_expr_py = "x**2"
        elif xi_rounded > 0:
            xi_str = _fmt_num(xi_rounded, decimals)
            sq_expr_latex = f"(x-{xi_str})^2"
            sq_expr_text = f"(x-{xi_str})^2"
            sq_expr_py = f"(x-{xi_str})**2"
        else:
            xi_str = _fmt_num(abs(xi_rounded), decimals)
            sq_expr_latex = f"(x+{xi_str})^2"
            sq_expr_text = f"(x+{xi_str})^2"
            sq_expr_py = f"(x+{xi_str})**2"

        if fmt == "desmos":
            term_body = f"{coeff_prefix}e^{{-\\frac{{{sq_expr_latex}}}{{{denom_str}}}}}"
        elif fmt == "text":
            mul = f"{coeff_prefix}*" if coeff_prefix else ""
            term_body = f"{mul}e^((-{sq_expr_text})/{denom_str})"
        elif fmt == "python":
            mul = f"{coeff_prefix}*" if coeff_prefix else ""
            term_body = f"{mul}np.exp(-({sq_expr_py})/{denom_str})"
        else:
            raise ValueError(f"未対応の出力形式です: {fmt}")

        terms.append((is_neg, term_body))

    if not terms:
        return "0"

    parts: list[str] = []
    for idx, (is_neg, body) in enumerate(terms):
        if idx == 0:
            parts.append(f"-{body}" if is_neg else body)
        else:
            parts.append(f" - {body}" if is_neg else f" + {body}")
    return "".join(parts)


def format_formula(model: ModelResult, fmt: str = "desmos", decimals: int = 4) -> str:
    """Format the coloring model as a single equation string."""
    two_sigma_sq = 2.0 * (model.sigma ** 2)
    u_sum = _format_gaussian_sum(model.upper_x, model.upper_weights, two_sigma_sq, fmt, decimals)
    l_sum = _format_gaussian_sum(model.lower_x, model.lower_weights, two_sigma_sq, fmt, decimals)
    k_str = _fmt_num(model.k, decimals)

    y0_rounded = round(float(model.y0), decimals)
    include_y0 = abs(y0_rounded) >= 10.0 ** (-decimals)
    y0_prefix = f"{_fmt_num(y0_rounded, decimals)} + " if include_y0 else ""

    if fmt == "desmos":
        return (
            f"y = {y0_prefix}"
            f"\\frac{{1+\\sin({k_str}x)}}{{2}}\\left({u_sum}\\right)"
            f" + \\frac{{1-\\sin({k_str}x)}}{{2}}\\left({l_sum}\\right)"
        )
    if fmt == "text":
        return (
            f"y = {y0_prefix}"
            f"((1+sin({k_str}*x))/2)*({u_sum})"
            f" + ((1-sin({k_str}*x))/2)*({l_sum})"
        )
    if fmt == "python":
        return (
            f"y = {y0_prefix}"
            f"((1 + np.sin({k_str}*x))/2) * ({u_sum})"
            f" + ((1 - np.sin({k_str}*x))/2) * ({l_sum})"
        )
    raise ValueError(f"未対応の出力形式です: {fmt}")


def copy_to_clipboard(text: str, tk_root: object | None = None) -> None:
    """Copy text to the Windows clipboard via clip, with optional Tkinter fallback."""
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        subprocess.run(
            ["clip"],
            input=text.encode("utf-16le"),
            check=True,
            creationflags=creationflags,
        )
        return
    except Exception as exc:
        if tk_root is not None:
            try:
                tk_root.clipboard_clear()  # type: ignore[attr-defined]
                tk_root.clipboard_append(text)  # type: ignore[attr-defined]
                tk_root.update()  # type: ignore[attr-defined]
                return
            except Exception:
                pass
        raise RuntimeError(f"クリップボードへのコピーに失敗しました: {exc}") from exc
