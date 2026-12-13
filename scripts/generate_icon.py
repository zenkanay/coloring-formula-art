"""Generate simple, mathematically accurate app icons (PNG, ICO, SVG) without AI image generation."""

from __future__ import annotations

import io
from pathlib import Path

import matplotlib
import numpy as np
from PIL import Image, ImageDraw

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402


ROOT_DIR = Path(__file__).resolve().parent.parent
ASSETS_DIR = ROOT_DIR / "assets"

LIMIT = 1.35
OUT_SIZE = 512
RENDER_SIZE = 1024
CORNER_RATIO = 0.22


def eval_curves(t: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Evaluate U(t), L(t), and single coloring function f(t) on t in [-1, 1]."""
    u = 0.62 * np.cos(0.5 * np.pi * t) + 0.14 * np.sin(np.pi * t)
    l = -0.62 * np.cos(0.5 * np.pi * t) + 0.14 * np.sin(np.pi * t)
    f = 0.5 * (u + l) + 0.5 * (u - l) * np.sin(7.5 * np.pi * t)
    return u, l, f


def render_plot_image() -> Image.Image:
    """Render the mathematical motif on a 1024x1024 canvas using Matplotlib Agg."""
    dpi = 100
    fig = plt.figure(figsize=(RENDER_SIZE / dpi, RENDER_SIZE / dpi), dpi=dpi)
    ax = fig.add_axes([0.0, 0.0, 1.0, 1.0])
    ax.set_xlim(-LIMIT, LIMIT)
    ax.set_ylim(-LIMIT, LIMIT)
    ax.set_axis_off()

    # Soft vertical background gradient (#ffffff top -> #eef2fa bottom)
    grad_y = np.linspace(0.0, 1.0, 256)[:, None]
    top_rgb = np.array([255.0, 255.0, 255.0])
    bot_rgb = np.array([238.0, 242.0, 250.0])
    bg = ((1.0 - grad_y) * top_rgb + grad_y * bot_rgb) / 255.0
    bg = np.repeat(bg[:, None, :], 2, axis=1)
    ax.imshow(bg, extent=(-LIMIT, LIMIT, -LIMIT, LIMIT), aspect="auto", zorder=0)

    # Subtle guide lines and origin axes
    for pos in (-0.675, 0.675):
        ax.axhline(pos, color="#e2e8f2", linewidth=2.2, zorder=1)
        ax.axvline(pos, color="#e2e8f2", linewidth=2.2, zorder=1)
    ax.axhline(0.0, color="#cbd5e1", linewidth=3.2, zorder=1)
    ax.axvline(0.0, color="#cbd5e1", linewidth=3.2, zorder=1)

    t = np.linspace(-1.0, 1.0, 2400)
    u, l, f = eval_curves(t)

    ax.plot(
        t,
        f,
        color="#5b4bdb",
        linewidth=12.5,
        solid_capstyle="round",
        solid_joinstyle="round",
        zorder=2,
    )
    ax.plot(
        t,
        u,
        color="#e03131",
        linewidth=17.0,
        solid_capstyle="round",
        solid_joinstyle="round",
        zorder=3,
    )
    ax.plot(
        t,
        l,
        color="#1971c2",
        linewidth=17.0,
        solid_capstyle="round",
        solid_joinstyle="round",
        zorder=3,
    )

    ax.scatter(
        [-1.0, 1.0],
        [0.0, 0.0],
        s=1550,
        c="#2b8a3e",
        edgecolors="#ffffff",
        linewidths=4.5,
        zorder=4,
    )

    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=dpi)
    plt.close(fig)
    buf.seek(0)
    return Image.open(buf).convert("RGBA")


def apply_rounded_frame(base_img: Image.Image) -> Image.Image:
    """Resize to 512x512 and apply a 4x supersampled rounded-square alpha mask + crisp border."""
    img = base_img.resize((OUT_SIZE, OUT_SIZE), Image.Resampling.LANCZOS)

    ss = 4
    big = OUT_SIZE * ss
    radius = int(big * CORNER_RATIO)

    # Rounded alpha mask
    mask_big = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask_big).rounded_rectangle([0, 0, big - 1, big - 1], radius=radius, fill=255)
    mask = mask_big.resize((OUT_SIZE, OUT_SIZE), Image.Resampling.LANCZOS)
    img.putalpha(mask)

    # Subtle 1px-equivalent rounded border (#ccd5e4)
    border_big = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    inset = ss // 2
    ImageDraw.Draw(border_big).rounded_rectangle(
        [inset, inset, big - 1 - inset, big - 1 - inset],
        radius=max(radius - inset, 1),
        outline=(204, 213, 228, 255),
        width=ss,
    )
    border = border_big.resize((OUT_SIZE, OUT_SIZE), Image.Resampling.LANCZOS)
    return Image.alpha_composite(img, border)


def build_svg() -> str:
    """Generate a clean vector SVG from the exact same curve equations."""
    size = OUT_SIZE
    radius = round(size * CORNER_RATIO, 2)

    def to_px(x: float, y: float) -> tuple[float, float]:
        px = (x + LIMIT) / (2.0 * LIMIT) * size
        py = (LIMIT - y) / (2.0 * LIMIT) * size
        return px, py

    def path_data(ts: np.ndarray, ys: np.ndarray) -> str:
        pts = [to_px(float(xv), float(yv)) for xv, yv in zip(ts, ys)]
        cmds = [f"M {pts[0][0]:.2f} {pts[0][1]:.2f}"]
        cmds.extend(f"L {px:.2f} {py:.2f}" for px, py in pts[1:])
        return " ".join(cmds)

    t_fill = np.linspace(-1.0, 1.0, 600)
    u_fill, l_fill, f_fill = eval_curves(t_fill)
    t_edge = np.linspace(-1.0, 1.0, 200)
    u_edge, l_edge, _ = eval_curves(t_edge)

    guide_lines = []
    for pos in (-0.675, 0.675):
        gx, _ = to_px(pos, 0.0)
        _, gy = to_px(0.0, pos)
        guide_lines.append(f'<line x1="{gx:.2f}" y1="0" x2="{gx:.2f}" y2="{size}" stroke="#e2e8f2" stroke-width="1.1" />')
        guide_lines.append(f'<line x1="0" y1="{gy:.2f}" x2="{size}" y2="{gy:.2f}" stroke="#e2e8f2" stroke-width="1.1" />')

    ox, oy = to_px(0.0, 0.0)
    lx, ly = to_px(-1.0, 0.0)
    rx, ry = to_px(1.0, 0.0)

    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">
  <defs>
    <linearGradient id="bg-grad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" />
      <stop offset="100%" stop-color="#eef2fa" />
    </linearGradient>
    <clipPath id="icon-clip">
      <rect x="0" y="0" width="{size}" height="{size}" rx="{radius}" ry="{radius}" />
    </clipPath>
  </defs>
  <g clip-path="url(#icon-clip)">
    <rect x="0" y="0" width="{size}" height="{size}" fill="url(#bg-grad)" />
    {''.join(guide_lines)}
    <line x1="0" y1="{oy:.2f}" x2="{size}" y2="{oy:.2f}" stroke="#cbd5e1" stroke-width="1.6" />
    <line x1="{ox:.2f}" y1="0" x2="{ox:.2f}" y2="{size}" stroke="#cbd5e1" stroke-width="1.6" />
    <path d="{path_data(t_fill, f_fill)}" fill="none" stroke="#5b4bdb" stroke-width="6.2" stroke-linecap="round" stroke-linejoin="round" />
    <path d="{path_data(t_edge, u_edge)}" fill="none" stroke="#e03131" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round" />
    <path d="{path_data(t_edge, l_edge)}" fill="none" stroke="#1971c2" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="{lx:.2f}" cy="{ly:.2f}" r="11" fill="#2b8a3e" stroke="#ffffff" stroke-width="2.5" />
    <circle cx="{rx:.2f}" cy="{ry:.2f}" r="11" fill="#2b8a3e" stroke="#ffffff" stroke-width="2.5" />
  </g>
  <rect x="0.5" y="0.5" width="{size - 1}" height="{size - 1}" rx="{radius}" ry="{radius}" fill="none" stroke="#ccd5e4" stroke-width="1" />
</svg>
"""


def main() -> None:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    raw = render_plot_image()
    icon = apply_rounded_frame(raw)

    png_path = ASSETS_DIR / "icon.png"
    ico_path = ASSETS_DIR / "icon.ico"
    svg_path = ASSETS_DIR / "icon.svg"

    icon.save(png_path, format="PNG")
    icon.save(
        ico_path,
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    svg_path.write_text(build_svg(), encoding="utf-8")

    print("Generated:", png_path, icon.size, icon.mode)
    print("Generated:", ico_path, ico_path.stat().st_size, "bytes")
    print("Generated:", svg_path, svg_path.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
