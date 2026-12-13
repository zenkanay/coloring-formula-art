"""Simple desktop GUI application for single-formula coloring art."""

from __future__ import annotations

import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, scrolledtext, ttk
from typing import Callable

import matplotlib
import numpy as np
from matplotlib.backends.backend_tkagg import FigureCanvasTkAgg
from matplotlib.figure import Figure

from core import (
    ModelResult,
    SplitResult,
    build_coloring_model,
    copy_to_clipboard,
    estimate_k,
    estimate_sigma,
    find_extreme_indices,
    format_formula,
    load_points_file,
    parse_points_text,
    split_points_by_curve,
)

matplotlib.rcParams["font.family"] = ["Yu Gothic", "Meiryo", "MS Gothic", "sans-serif"]
matplotlib.rcParams["axes.unicode_minus"] = False

FORMAT_OPTIONS = {
    "LaTeX": "desmos",
    "標準数式 (テキスト)": "text",
    "Python (NumPy)": "python",
}


class ImportDialog(tk.Toplevel):
    """Modal dialog for importing points from a file or pasted text."""

    def __init__(self, parent: tk.Misc, on_import: Callable[[np.ndarray], None]) -> None:
        super().__init__(parent)
        self.title("座標データのインポート")
        self.geometry("580x480")
        self.minsize(460, 360)
        self.transient(parent)
        self.grab_set()

        self._on_import = on_import

        container = ttk.Frame(self, padding=12)
        container.pack(fill=tk.BOTH, expand=True)

        top_row = ttk.Frame(container)
        top_row.pack(side=tk.TOP, fill=tk.X, pady=(0, 8))
        ttk.Button(
            top_row,
            text="ファイルを開く (CSV / TXT / JSON)...",
            command=self._open_file,
        ).pack(side=tk.LEFT)

        guide = ttk.Label(
            container,
            text=(
                "1行に「x, y」を並べるか、JSON配列 / Python配列 (X=[...], Y=[...]) を貼り付けてください。\n"
                "例:  -2.5, 1.4   または   [[-2.5, 1.4], [0, 3.0], [2.5, 1.2]]"
            ),
            justify=tk.LEFT,
        )
        guide.pack(side=tk.TOP, fill=tk.X, pady=(0, 6))

        # Pack button row BEFORE the expanding ScrolledText so buttons are never clipped
        btn_row = ttk.Frame(container)
        btn_row.pack(side=tk.BOTTOM, fill=tk.X)
        ttk.Button(btn_row, text="キャンセル", command=self.destroy).pack(side=tk.RIGHT, padx=(6, 0))
        self.submit_btn = ttk.Button(btn_row, text="取り込む", command=self._submit)
        self.submit_btn.pack(side=tk.RIGHT)

        self.text_box = scrolledtext.ScrolledText(
            container,
            height=12,
            width=50,
            wrap=tk.NONE,
            font=("Consolas", 10),
        )
        self.text_box.pack(side=tk.TOP, fill=tk.BOTH, expand=True, pady=(0, 10))

        self.bind("<Control-Return>", lambda _e: self._submit())
        self.bind("<Escape>", lambda _e: self.destroy())
        self.text_box.focus_set()

    def _open_file(self) -> None:
        path = filedialog.askopenfilename(
            parent=self,
            title="座標ファイルを選択",
            filetypes=[
                ("座標ファイル", "*.csv *.txt *.json *.tsv *.py"),
                ("すべてのファイル", "*.*"),
            ],
        )
        if not path:
            return
        try:
            pts = load_points_file(path)
        except Exception as exc:
            messagebox.showerror("読み込みエラー", str(exc), parent=self)
            return

        # Populate preview and import immediately
        formatted = "\n".join(f"{x:.6g}, {y:.6g}" for x, y in pts)
        self.text_box.delete("1.0", tk.END)
        self.text_box.insert("1.0", formatted)
        self._on_import(pts)
        self.destroy()

    def _submit(self) -> None:
        raw = self.text_box.get("1.0", tk.END)
        try:
            pts = parse_points_text(raw)
        except Exception as exc:
            messagebox.showerror("解析エラー", str(exc), parent=self)
            return
        self._on_import(pts)
        self.destroy()


class ColoringApp:
    """Main desktop application window."""

    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.root.title("1本数式 塗り絵関数ジェネレーター")
        self.root.geometry("1120x720")
        self.root.minsize(880, 580)
        self._apply_window_icon()

        # Application state
        self.points: np.ndarray = np.empty((0, 2), dtype=float)
        self.split_result: SplitResult | None = None
        self.model_result: ModelResult | None = None
        self.formula_text: str = ""
        self.view_xlim: tuple[float, float] = (-10.0, 10.0)
        self.view_ylim: tuple[float, float] = (-10.0, 10.0)

        # Drag state for separator drawing
        self._is_dragging = False
        self._drag_points: list[tuple[float, float]] = []
        self._drag_line = None

        # Pan state for right-button drag
        self._is_panning = False
        self._pan_moved = False
        self._pan_start_px: tuple[float, float] = (0.0, 0.0)
        self._pan_start_xlim: tuple[float, float] = (-10.0, 10.0)
        self._pan_start_ylim: tuple[float, float] = (-10.0, 10.0)
        self._pan_start_data: tuple[float, float] = (0.0, 0.0)

        # Tk variables
        self.mode_var = tk.StringVar(value="add")
        self.auto_sigma_var = tk.BooleanVar(value=True)
        self.auto_k_var = tk.BooleanVar(value=True)
        self.sigma_var = tk.StringVar(value="1.5")
        self.k_var = tk.StringVar(value="15")
        self.format_var = tk.StringVar(value="LaTeX")
        self.status_var = tk.StringVar(value="座標平面をクリックして点を打つか、「インポート」から点データを読み込んでください。")

        self._build_ui()
        self._sync_param_entry_states()
        self._redraw_canvas()

    def _apply_window_icon(self) -> None:
        assets_dir = Path(__file__).resolve().parent / "assets"
        ico_path = assets_dir / "icon.ico"
        png_path = assets_dir / "icon.png"
        try:
            if ico_path.exists():
                self.root.iconbitmap(str(ico_path))
        except Exception:
            pass
        try:
            if png_path.exists():
                self._icon_photo = tk.PhotoImage(file=str(png_path))
                self.root.iconphoto(True, self._icon_photo)
        except Exception:
            pass

    def _build_ui(self) -> None:
        # Top toolbar
        toolbar = ttk.Frame(self.root, padding=(10, 8))
        toolbar.pack(side=tk.TOP, fill=tk.X)

        ttk.Radiobutton(
            toolbar,
            text="点を打つ",
            value="add",
            variable=self.mode_var,
            command=self._on_mode_change,
        ).pack(side=tk.LEFT, padx=(0, 8))
        ttk.Radiobutton(
            toolbar,
            text="曲線で分ける",
            value="split",
            variable=self.mode_var,
            command=self._on_mode_change,
        ).pack(side=tk.LEFT, padx=(0, 12))

        ttk.Separator(toolbar, orient=tk.VERTICAL).pack(side=tk.LEFT, fill=tk.Y, padx=6)

        ttk.Button(toolbar, text="インポート", command=self._open_import_dialog).pack(side=tk.LEFT, padx=4)
        ttk.Button(toolbar, text="1つ戻す", command=self._undo_last_point).pack(side=tk.LEFT, padx=4)
        ttk.Button(toolbar, text="表示リセット", command=self.reset_view).pack(side=tk.LEFT, padx=4)
        ttk.Button(toolbar, text="クリア", command=self.clear_all).pack(side=tk.LEFT, padx=4)

        # Bottom formula preview + status bar (pack BEFORE expanding middle frame)
        bottom = ttk.Frame(self.root, padding=(10, 8))
        bottom.pack(side=tk.BOTTOM, fill=tk.X)

        ttk.Label(bottom, text="生成された1本数式:").pack(anchor=tk.W)
        self.formula_box = scrolledtext.ScrolledText(
            bottom,
            height=4,
            wrap=tk.CHAR,
            font=("Consolas", 10),
            state="disabled",
        )
        self.formula_box.pack(fill=tk.X, pady=(3, 6))

        status_label = ttk.Label(bottom, textvariable=self.status_var, relief=tk.SUNKEN, anchor=tk.W, padding=(6, 3))
        status_label.pack(fill=tk.X)

        # Main middle area (Canvas left + Controls right)
        middle = ttk.Frame(self.root, padding=(10, 0))
        middle.pack(side=tk.TOP, fill=tk.BOTH, expand=True)

        canvas_frame = ttk.Frame(middle)
        canvas_frame.pack(side=tk.LEFT, fill=tk.BOTH, expand=True)

        self.figure = Figure(figsize=(7.5, 5.2), dpi=100)
        self.ax = self.figure.add_subplot(111)
        self.figure.subplots_adjust(left=0.08, right=0.97, top=0.95, bottom=0.09)

        self.canvas = FigureCanvasTkAgg(self.figure, master=canvas_frame)
        self.canvas_widget = self.canvas.get_tk_widget()
        self.canvas_widget.pack(fill=tk.BOTH, expand=True)

        self.canvas.mpl_connect("button_press_event", self._on_canvas_press)
        self.canvas.mpl_connect("motion_notify_event", self._on_canvas_motion)
        self.canvas.mpl_connect("button_release_event", self._on_canvas_release)
        self.canvas.mpl_connect("scroll_event", self._on_canvas_scroll)

        # Side control panel
        side = ttk.LabelFrame(middle, text="設定・操作", padding=12, width=250)
        side.pack(side=tk.RIGHT, fill=tk.Y, padx=(10, 0))
        side.pack_propagate(False)

        # Sigma control
        ttk.Label(side, text="σ（滑らかさ）").pack(anchor=tk.W)
        sigma_row = ttk.Frame(side)
        sigma_row.pack(fill=tk.X, pady=(2, 10))
        self.sigma_entry = ttk.Entry(sigma_row, textvariable=self.sigma_var, width=12)
        self.sigma_entry.pack(side=tk.LEFT, fill=tk.X, expand=True)
        ttk.Checkbutton(
            sigma_row,
            text="自動",
            variable=self.auto_sigma_var,
            command=self._sync_param_entry_states,
        ).pack(side=tk.LEFT, padx=(8, 0))

        # k control
        ttk.Label(side, text="k（波の細かさ）").pack(anchor=tk.W)
        k_row = ttk.Frame(side)
        k_row.pack(fill=tk.X, pady=(2, 10))
        self.k_entry = ttk.Entry(k_row, textvariable=self.k_var, width=12)
        self.k_entry.pack(side=tk.LEFT, fill=tk.X, expand=True)
        ttk.Checkbutton(
            k_row,
            text="自動",
            variable=self.auto_k_var,
            command=self._sync_param_entry_states,
        ).pack(side=tk.LEFT, padx=(8, 0))

        # Output format
        ttk.Label(side, text="出力形式").pack(anchor=tk.W)
        self.format_combo = ttk.Combobox(
            side,
            textvariable=self.format_var,
            values=list(FORMAT_OPTIONS.keys()),
            state="readonly",
        )
        self.format_combo.pack(fill=tk.X, pady=(2, 12))
        self.format_combo.bind("<<ComboboxSelected>>", lambda _e: self._reformat_existing_model())

        ttk.Button(side, text="関数を生成", command=self.generate_formula).pack(fill=tk.X, pady=(0, 6))
        ttk.Button(side, text="数式をコピー", command=self.copy_formula).pack(fill=tk.X, pady=(0, 14))

        ttk.Separator(side, orient=tk.HORIZONTAL).pack(fill=tk.X, pady=(0, 10))

        guide_text = (
            "使い方:\n"
            "1. 点を打つかインポート\n"
            "   (右クリックで近くの点を削除)\n"
            "2.「曲線で分ける」を選び\n"
            "   左端★〜右端★をドラッグ\n"
            "3. 自動で関数生成\n"
            "   （「数式をコピー」でコピー）\n"
            "\n"
            "表示操作:\n"
            "・ホイール: ズーム\n"
            "・右ドラッグ: 移動"
        )
        ttk.Label(side, text=guide_text, justify=tk.LEFT, foreground="#444444").pack(anchor=tk.W)

    def _sync_param_entry_states(self) -> None:
        self.sigma_entry.configure(state="readonly" if self.auto_sigma_var.get() else "normal")
        self.k_entry.configure(state="readonly" if self.auto_k_var.get() else "normal")

    def _set_formula_box_text(self, text: str) -> None:
        self.formula_text = text
        self.formula_box.configure(state="normal")
        self.formula_box.delete("1.0", tk.END)
        self.formula_box.insert("1.0", text)
        self.formula_box.configure(state="disabled")

    def _invalidate_fit(self) -> None:
        self.split_result = None
        self.model_result = None
        self._set_formula_box_text("")

    def _on_mode_change(self) -> None:
        mode = self.mode_var.get()
        if mode == "add":
            self.status_var.set("「点を打つ」モード: 左クリックで追加、右クリックで近くの点を削除します。")
        else:
            if len(self.points) < 3:
                self.status_var.set("「曲線で分ける」モード: まず点を3つ以上用意してください。")
            else:
                self.status_var.set("「曲線で分ける」モード: 緑の左端★から右端★へマウスをドラッグして仕切り線を引いてください。")
        self._redraw_canvas()

    def _open_import_dialog(self) -> None:
        ImportDialog(self.root, self.load_points)

    def load_points(self, pts: np.ndarray) -> None:
        """Load new coordinate points, fit view, and switch to split mode."""
        self.points = np.asarray(pts, dtype=float).copy()
        self._invalidate_fit()
        self.reset_view(redraw=False)
        if len(self.points) >= 3:
            self.mode_var.set("split")
            self.status_var.set(
                f"{len(self.points)} 点を読み込みました。左端★と右端★をマウスドラッグで結んでください。"
            )
        else:
            self.mode_var.set("add")
            self.status_var.set(f"{len(self.points)} 点を読み込みました。あと {max(0, 3 - len(self.points))} 点以上追加してください。")
        self._redraw_canvas()

    def reset_view(self, redraw: bool = True) -> None:
        """Adjust plot bounds to fit all points with 15% padding, or [-10, 10] when empty."""
        if len(self.points) == 0:
            self.view_xlim = (-10.0, 10.0)
            self.view_ylim = (-10.0, 10.0)
        else:
            xs = self.points[:, 0]
            ys = self.points[:, 1]
            x_min, x_max = float(np.min(xs)), float(np.max(xs))
            y_min, y_max = float(np.min(ys)), float(np.max(ys))
            x_span = max(x_max - x_min, 2.0)
            y_span = max(y_max - y_min, 2.0)
            x_pad = x_span * 0.15
            y_pad = y_span * 0.15
            self.view_xlim = (x_min - x_pad, x_max + x_pad)
            self.view_ylim = (y_min - y_pad, y_max + y_pad)
        if redraw:
            self._redraw_canvas()

    def clear_all(self) -> None:
        """Clear all points, curves, and generated formulas."""
        self.points = np.empty((0, 2), dtype=float)
        self._is_dragging = False
        self._drag_points = []
        self._drag_line = None
        self._is_panning = False
        self._pan_moved = False
        self._invalidate_fit()
        self.mode_var.set("add")
        self.reset_view(redraw=False)
        self.status_var.set("すべてクリアしました。点を打つかインポートしてください。")
        self._redraw_canvas()

    def _undo_last_point(self) -> None:
        if len(self.points) == 0:
            return
        self.points = self.points[:-1]
        self._invalidate_fit()
        self.status_var.set(f"最後の点を削除しました（残り {len(self.points)} 点）。")
        self._redraw_canvas()

    def zoom_at(self, cx: float, cy: float, scale: float) -> None:
        """Zoom the viewport around data point (cx, cy) by the given scale factor."""
        x0, x1 = self.view_xlim
        y0, y1 = self.view_ylim
        new_w = (x1 - x0) * scale
        new_h = (y1 - y0) * scale
        if not (1e-6 <= new_w <= 1e8 and 1e-6 <= new_h <= 1e8):
            return
        self.view_xlim = (cx - (cx - x0) * scale, cx + (x1 - cx) * scale)
        self.view_ylim = (cy - (cy - y0) * scale, cy + (y1 - cy) * scale)
        self._redraw_canvas()

    def pan_by(self, dx_data: float, dy_data: float) -> None:
        """Shift the viewport by (dx_data, dy_data) in data coordinates."""
        self.view_xlim = (self.view_xlim[0] + dx_data, self.view_xlim[1] + dx_data)
        self.view_ylim = (self.view_ylim[0] + dy_data, self.view_ylim[1] + dy_data)
        self._redraw_canvas()

    def _on_canvas_scroll(self, event) -> None:
        if event.inaxes != self.ax or event.xdata is None or event.ydata is None:
            return
        step = getattr(event, "step", 0)
        if step:
            scale = 0.85 ** float(step)
        elif event.button == "up":
            scale = 0.85
        else:
            scale = 1.0 / 0.85
        self.zoom_at(float(event.xdata), float(event.ydata), scale)

    def _delete_nearest_point(self, xdata: float, ydata: float) -> None:
        if len(self.points) == 0:
            return
        x_span = max(self.view_xlim[1] - self.view_xlim[0], 1e-9)
        y_span = max(self.view_ylim[1] - self.view_ylim[0], 1e-9)
        dx = (self.points[:, 0] - xdata) / x_span
        dy = (self.points[:, 1] - ydata) / y_span
        dists = np.hypot(dx, dy)
        nearest = int(np.argmin(dists))
        if dists[nearest] <= 0.04:
            self.points = np.delete(self.points, nearest, axis=0)
            self._invalidate_fit()
            self.status_var.set(f"近くの点を削除しました（残り {len(self.points)} 点）。")
            self._redraw_canvas()

    def _on_canvas_press(self, event) -> None:
        if event.inaxes != self.ax or event.xdata is None or event.ydata is None:
            return
        if event.button == 3:
            self._is_panning = True
            self._pan_moved = False
            self._pan_start_px = (float(event.x or 0.0), float(event.y or 0.0))
            self._pan_start_xlim = self.view_xlim
            self._pan_start_ylim = self.view_ylim
            self._pan_start_data = (float(event.xdata), float(event.ydata))
            return

        mode = self.mode_var.get()
        if mode == "add" and event.button == 1:
            new_pt = np.array([[float(event.xdata), float(event.ydata)]], dtype=float)
            self.points = np.vstack([self.points, new_pt]) if len(self.points) > 0 else new_pt
            self._invalidate_fit()
            self.status_var.set(f"点を追加しました（合計 {len(self.points)} 点）。")
            self._redraw_canvas()
        elif mode == "split" and event.button == 1:
            if len(self.points) < 3:
                self.status_var.set("仕切り線を引くには点が3つ以上必要です。")
                return
            self._is_dragging = True
            self._drag_points = [(float(event.xdata), float(event.ydata))]
            if self._drag_line is not None:
                try:
                    self._drag_line.remove()
                except Exception:
                    pass
                self._drag_line = None
            (self._drag_line,) = self.ax.plot(
                [event.xdata],
                [event.ydata],
                color="#2e8b57",
                linestyle="--",
                linewidth=2.0,
                alpha=0.85,
            )
            self.canvas.draw_idle()

    def _on_canvas_motion(self, event) -> None:
        if self._is_panning and event.x is not None and event.y is not None:
            dx_px = float(event.x) - self._pan_start_px[0]
            dy_px = float(event.y) - self._pan_start_px[1]
            if not self._pan_moved and (dx_px ** 2 + dy_px ** 2) >= 16.0:
                self._pan_moved = True
            if self._pan_moved:
                bbox = self.ax.bbox
                if bbox.width > 0 and bbox.height > 0:
                    x_span = self._pan_start_xlim[1] - self._pan_start_xlim[0]
                    y_span = self._pan_start_ylim[1] - self._pan_start_ylim[0]
                    dx_data = -(dx_px / bbox.width) * x_span
                    dy_data = -(dy_px / bbox.height) * y_span
                    self.view_xlim = (self._pan_start_xlim[0] + dx_data, self._pan_start_xlim[1] + dx_data)
                    self.view_ylim = (self._pan_start_ylim[0] + dy_data, self._pan_start_ylim[1] + dy_data)
                    self._redraw_canvas()
            return

        if not self._is_dragging or event.inaxes != self.ax or event.xdata is None or event.ydata is None:
            return
        self._drag_points.append((float(event.xdata), float(event.ydata)))
        if self._drag_line is not None:
            xs, ys = zip(*self._drag_points)
            self._drag_line.set_data(xs, ys)
            self.canvas.draw_idle()

    def _on_canvas_release(self, event) -> None:
        if event.button == 3 and self._is_panning:
            was_moved = self._pan_moved
            self._is_panning = False
            self._pan_moved = False
            if not was_moved and self.mode_var.get() == "add":
                self._delete_nearest_point(self._pan_start_data[0], self._pan_start_data[1])
            return

        if not self._is_dragging or event.button != 1:
            return
        self._is_dragging = False
        if event.inaxes == self.ax and event.xdata is not None and event.ydata is not None:
            self._drag_points.append((float(event.xdata), float(event.ydata)))

        raw_curve = np.array(self._drag_points, dtype=float) if self._drag_points else np.empty((0, 2), dtype=float)
        self._drag_points = []
        self._drag_line = None
        self.apply_separator_curve(raw_curve, copy_clipboard=False)

    def apply_separator_curve(self, raw_curve: np.ndarray, copy_clipboard: bool = False) -> None:
        """Split points with the given separator curve and build the coloring equation."""
        try:
            split = split_points_by_curve(self.points, raw_curve)
        except Exception as exc:
            self.status_var.set(f"分割エラー: {exc}")
            self._redraw_canvas()
            return

        self.split_result = split
        self.generate_formula(copy_clipboard=copy_clipboard)

    def _read_param_overrides(self, split: SplitResult) -> tuple[float, float]:
        if self.auto_sigma_var.get():
            sigma_val = estimate_sigma(split)
            self.sigma_var.set(f"{sigma_val:g}")
        else:
            try:
                sigma_val = float(self.sigma_var.get())
            except ValueError as exc:
                raise ValueError("σ には正の数値を入力してください。") from exc

        if self.auto_k_var.get():
            k_val = estimate_k(float(split.curve_x[0]), float(split.curve_x[-1]))
            self.k_var.set(f"{k_val:g}")
        else:
            try:
                k_val = float(self.k_var.get())
            except ValueError as exc:
                raise ValueError("k には正の数値を入力してください。") from exc
        return sigma_val, k_val

    def generate_formula(self, copy_clipboard: bool = False) -> None:
        """Fit the coloring model from the current SplitResult and update UI."""
        if self.split_result is None:
            self.status_var.set("先に「曲線で分ける」モードで左端と右端を結んでください。")
            return

        try:
            sigma_val, k_val = self._read_param_overrides(self.split_result)
            model = build_coloring_model(self.split_result, sigma=sigma_val, k=k_val)
            fmt_key = FORMAT_OPTIONS.get(self.format_var.get(), "desmos")
            formula = format_formula(model, fmt=fmt_key)
        except Exception as exc:
            self.status_var.set(f"生成エラー: {exc}")
            messagebox.showerror("生成エラー", str(exc), parent=self.root)
            return

        self.model_result = model
        self._set_formula_box_text(formula)
        self._redraw_canvas()

        u_count = len(self.split_result.upper_indices)
        l_count = len(self.split_result.lower_indices)
        msg = f"生成完了: U(x)={u_count}点 / L(x)={l_count}点 (+両端2点), σ={model.sigma:g}, k={model.k:g}"

        if copy_clipboard:
            try:
                copy_to_clipboard(formula, tk_root=self.root)
                msg += " — クリップボードにコピーしました。"
            except Exception as exc:
                msg += f" — コピー失敗: {exc}"
        self.status_var.set(msg)

    def _reformat_existing_model(self) -> None:
        if self.model_result is None:
            return
        fmt_key = FORMAT_OPTIONS.get(self.format_var.get(), "desmos")
        formula = format_formula(self.model_result, fmt=fmt_key)
        self._set_formula_box_text(formula)
        self.status_var.set(f"出力形式を「{self.format_var.get()}」に切り替えました。")

    def copy_formula(self) -> None:
        """Copy the current formula text to clipboard."""
        if not self.formula_text:
            self.status_var.set("コピーする数式がまだありません。")
            return
        try:
            copy_to_clipboard(self.formula_text, tk_root=self.root)
            self.status_var.set("数式をクリップボードにコピーしました。")
        except Exception as exc:
            messagebox.showerror("コピーエラー", str(exc), parent=self.root)

    def _redraw_canvas(self) -> None:
        self.ax.clear()
        self.ax.set_aspect("equal", adjustable="box")
        self.ax.set_xlim(self.view_xlim)
        self.ax.set_ylim(self.view_ylim)
        self.ax.grid(True, linestyle=":", linewidth=0.7, alpha=0.6)
        self.ax.axhline(0.0, color="#aaaaaa", linewidth=0.8, zorder=1)
        self.ax.axvline(0.0, color="#aaaaaa", linewidth=0.8, zorder=1)
        self.ax.set_xlabel("x")
        self.ax.set_ylabel("y")

        # Draw fitted coloring curve and contours across the entire visible x-range
        if self.model_result is not None:
            x_left, x_right = self.view_xlim
            cycles_in_view = (self.model_result.k * max(x_right - x_left, 1e-9)) / (2.0 * np.pi)
            n_samples = int(np.clip(cycles_in_view * 16.0, 2500, 8000))
            xs = np.linspace(x_left, x_right, n_samples)
            y_fill = self.model_result.eval_coloring(xs)
            y_u = self.model_result.eval_upper(xs)
            y_l = self.model_result.eval_lower(xs)
            self.ax.plot(xs, y_fill, color="#5b4bdb", linewidth=1.0, alpha=0.85, label="f(x)", zorder=2)
            self.ax.plot(xs, y_u, color="#d62728", linewidth=1.2, alpha=0.7, label="U(x)", zorder=3)
            self.ax.plot(xs, y_l, color="#1f77b4", linewidth=1.2, alpha=0.7, label="L(x)", zorder=3)

        # Draw separator curve if split exists
        if self.split_result is not None:
            self.ax.plot(
                self.split_result.curve_x,
                self.split_result.curve_y,
                color="#2e8b57",
                linestyle="--",
                linewidth=1.8,
                alpha=0.85,
                label="仕切り曲線",
                zorder=4,
            )

        # Draw points
        if len(self.points) > 0:
            if self.split_result is not None:
                u_idx = self.split_result.upper_indices
                l_idx = self.split_result.lower_indices
                if u_idx:
                    self.ax.scatter(
                        self.points[u_idx, 0],
                        self.points[u_idx, 1],
                        color="#d62728",
                        s=38,
                        zorder=5,
                        label="上側 (U)",
                    )
                if l_idx:
                    self.ax.scatter(
                        self.points[l_idx, 0],
                        self.points[l_idx, 1],
                        color="#1f77b4",
                        s=38,
                        zorder=5,
                        label="下側 (L)",
                    )
            else:
                self.ax.scatter(
                    self.points[:, 0],
                    self.points[:, 1],
                    color="#333333",
                    s=36,
                    zorder=5,
                    label="点群",
                )

            # Highlight extreme left & right points when in split mode or after splitting
            if (self.mode_var.get() == "split" or self.split_result is not None) and len(self.points) >= 2:
                try:
                    l_idx, r_idx = find_extreme_indices(self.points)
                    extremes = self.points[[l_idx, r_idx]]
                    self.ax.scatter(
                        extremes[:, 0],
                        extremes[:, 1],
                        color="#2e8b57",
                        edgecolor="#ffffff",
                        linewidth=1.0,
                        marker="*",
                        s=180,
                        zorder=6,
                        label="左端・右端",
                    )
                except ValueError:
                    pass

            self.ax.legend(loc="upper right", fontsize=8, framealpha=0.85)

        self.canvas.draw_idle()


def main() -> None:
    root = tk.Tk()
    ColoringApp(root)
    root.mainloop()


if __name__ == "__main__":
    main()
