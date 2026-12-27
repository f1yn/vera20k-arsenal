#!/usr/bin/env python3
"""Generate authentic Red Alert 2 / Yuri's Revenge cameo icons for VERA20K.

Renders the classic Westwood 5px cameo bitmap font (exact 5-row vertical
white-to-silver gradient + 1px right-side drop shadow), darkened bottom text
band, subtle 1px edge bevel, and 12-pixel rounded-corner alpha mask onto a
60x48 (1x) or 120x96 (2x, VERA20K CameoPicture-compatible) RGBA PNG.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Sequence

from PIL import Image

BASE_WIDTH = 60
BASE_HEIGHT = 48

# Exact 5-row vertical silver gradient measured from retail RA2/YR cameos (y=42..46)
FONT_RAMP: tuple[tuple[int, int, int], ...] = (
    (255, 255, 255),
    (247, 251, 247),
    (215, 215, 215),
    (174, 174, 174),
    (166, 166, 166),
)

# Exact 1px right-side drop shadow color per row (matches retail cameo.pal dark ramp)
SHADOW_RAMP: tuple[tuple[int, int, int], ...] = (
    (0, 0, 0),
    (0, 0, 0),
    (0, 0, 0),
    (8, 8, 8),
    (16, 16, 16),
)

# Exact 12 transparent corner pixels on a 60x48 RA2/YR cameo (3 per corner)
CORNER_MASK_1X: frozenset[tuple[int, int]] = frozenset(
    {
        (0, 0),
        (1, 0),
        (0, 1),
        (BASE_WIDTH - 2, 0),
        (BASE_WIDTH - 1, 0),
        (BASE_WIDTH - 1, 1),
        (0, BASE_HEIGHT - 2),
        (0, BASE_HEIGHT - 1),
        (1, BASE_HEIGHT - 1),
        (BASE_WIDTH - 1, BASE_HEIGHT - 2),
        (BASE_WIDTH - 2, BASE_HEIGHT - 1),
        (BASE_WIDTH - 1, BASE_HEIGHT - 1),
    }
)

# Authentic 5px-tall Westwood cameo bitmap font (verified against retail RA2/YR cameos).
# Variable widths (1-5 px); inter-character tracking is 1 px (which also holds the 1 px right shadow).
GLYPHS: dict[str, tuple[str, str, str, str, str]] = {
    "A": (
        ".##.",
        "#..#",
        "####",
        "#..#",
        "#..#",
    ),
    "B": (
        "###.",
        "#..#",
        "###.",
        "#..#",
        "###.",
    ),
    "C": (
        ".##.",
        "#..#",
        "#...",
        "#..#",
        ".##.",
    ),
    "D": (
        "###.",
        "#..#",
        "#..#",
        "#..#",
        "###.",
    ),
    "E": (
        "###",
        "#..",
        "##.",
        "#..",
        "###",
    ),
    "F": (
        "###",
        "#..",
        "##.",
        "#..",
        "#..",
    ),
    "G": (
        ".##.",
        "#...",
        "#.##",
        "#..#",
        ".##.",
    ),
    "H": (
        "#..#",
        "#..#",
        "####",
        "#..#",
        "#..#",
    ),
    "I": (
        "#",
        "#",
        "#",
        "#",
        "#",
    ),
    "J": (
        "..##",
        "...#",
        "...#",
        "#..#",
        ".##.",
    ),
    "K": (
        "#..#",
        "#.#.",
        "##..",
        "#.#.",
        "#..#",
    ),
    "L": (
        "#..",
        "#..",
        "#..",
        "#..",
        "###",
    ),
    "M": (
        "#...#",
        "##.##",
        "#.#.#",
        "#...#",
        "#...#",
    ),
    "N": (
        "#..#",
        "##.#",
        "####",
        "#.##",
        "#..#",
    ),
    "O": (
        ".##.",
        "#..#",
        "#..#",
        "#..#",
        ".##.",
    ),
    "P": (
        "###.",
        "#..#",
        "###.",
        "#...",
        "#...",
    ),
    "Q": (
        ".##.",
        "#..#",
        "#..#",
        "#.#.",
        ".#.#",
    ),
    "R": (
        "###.",
        "#..#",
        "###.",
        "#..#",
        "#..#",
    ),
    "S": (
        ".###",
        "#...",
        ".##.",
        "...#",
        "###.",
    ),
    "T": (
        "###",
        ".#.",
        ".#.",
        ".#.",
        ".#.",
    ),
    "U": (
        "#..#",
        "#..#",
        "#..#",
        "#..#",
        ".##.",
    ),
    "V": (
        "#...#",
        "#...#",
        "#...#",
        ".#.#.",
        "..#..",
    ),
    "W": (
        "#...#",
        "#...#",
        "#.#.#",
        "#.#.#",
        ".#.#.",
    ),
    "X": (
        "#..#",
        "#..#",
        ".##.",
        "#..#",
        "#..#",
    ),
    "Y": (
        "#...#",
        "#...#",
        ".#.#.",
        "..#..",
        "..#..",
    ),
    "Z": (
        "####",
        "...#",
        "..#.",
        ".#..",
        "####",
    ),
    "0": (
        ".##.",
        "#.##",
        "##.#",
        "#..#",
        ".##.",
    ),
    "1": (
        ".#.",
        "##.",
        ".#.",
        ".#.",
        "###",
    ),
    "2": (
        "###.",
        "...#",
        ".##.",
        "#...",
        "####",
    ),
    "3": (
        "###.",
        "...#",
        ".##.",
        "...#",
        "###.",
    ),
    "4": (
        "#..#",
        "#..#",
        "####",
        "...#",
        "...#",
    ),
    "5": (
        "####",
        "#...",
        "###.",
        "...#",
        "###.",
    ),
    "6": (
        ".##.",
        "#...",
        "###.",
        "#..#",
        ".##.",
    ),
    "7": (
        "####",
        "...#",
        "..#.",
        ".#..",
        ".#..",
    ),
    "8": (
        ".##.",
        "#..#",
        ".##.",
        "#..#",
        ".##.",
    ),
    "9": (
        ".##.",
        "#..#",
        ".###",
        "...#",
        ".##.",
    ),
    " ": (
        "..",
        "..",
        "..",
        "..",
        "..",
    ),
    "-": (
        "...",
        "...",
        "###",
        "...",
        "...",
    ),
    ".": (
        ".",
        ".",
        ".",
        ".",
        "#",
    ),
    ",": (
        "..",
        "..",
        "..",
        ".#",
        "#.",
    ),
    "'": (
        "#",
        "#",
        ".",
        ".",
        ".",
    ),
    ":": (
        ".",
        "#",
        ".",
        "#",
        ".",
    ),
    "!": (
        "#",
        "#",
        "#",
        ".",
        "#",
    ),
    "?": (
        "###",
        "..#",
        ".#.",
        "...",
        ".#.",
    ),
    "/": (
        "..#",
        "..#",
        ".#.",
        "#..",
        "#..",
    ),
    "+": (
        "...",
        ".#.",
        "###",
        ".#.",
        "...",
    ),
    "(": (
        ".#",
        "#.",
        "#.",
        "#.",
        ".#",
    ),
    ")": (
        "#.",
        ".#",
        ".#",
        ".#",
        "#.",
    ),
}


def measure_line(text: str, tracking: int = 1) -> int:
    """Return total pixel width (in 1x cameo pixels) of a single text line."""
    if not text:
        return 0
    width = 0
    for idx, ch in enumerate(text):
        glyph = GLYPHS.get(ch)
        if glyph is None:
            raise ValueError(f"Unsupported cameo font character: {ch!r}")
        width += len(glyph[0])
        if idx + 1 < len(text):
            width += tracking
    return width


def fit_artwork(img: Image.Image, target_w: int, target_h: int, fit: str) -> Image.Image:
    """Resize source artwork to target cameo dimensions."""
    rgba = img.convert("RGBA")
    if rgba.size == (target_w, target_h):
        return rgba.copy()
    if fit == "stretch":
        return rgba.resize((target_w, target_h), Image.Resampling.LANCZOS)

    # Default "cover": aspect-preserving center crop to 5:4 cameo aspect ratio
    src_w, src_h = rgba.size
    target_ratio = target_w / target_h
    src_ratio = src_w / src_h
    if src_ratio > target_ratio:
        crop_w = max(1, round(src_h * target_ratio))
        left = (src_w - crop_w) // 2
        rgba = rgba.crop((left, 0, left + crop_w, src_h))
    elif src_ratio < target_ratio:
        crop_h = max(1, round(src_w / target_ratio))
        top = (src_h - crop_h) // 2
        rgba = rgba.crop((0, top, src_w, top + crop_h))
    return rgba.resize((target_w, target_h), Image.Resampling.LANCZOS)


def apply_bevel(img: Image.Image, scale: int) -> None:
    """Apply a subtle 1x-scaled RA2 cameo edge bevel (light top/left, dark bottom/right)."""
    w, h = img.size
    px = img.load()
    band = scale

    def adjust(x: int, y: int, delta: int) -> None:
        r, g, b, a = px[x, y]
        if a == 0:
            return
        px[x, y] = (
            max(0, min(255, r + delta)),
            max(0, min(255, g + delta)),
            max(0, min(255, b + delta)),
            a,
        )

    for y in range(h):
        for x in range(w):
            top = y < band
            left = x < band
            bottom = y >= h - band
            right = x >= w - band
            if (top or left) and not (bottom or right):
                adjust(x, y, 28)
            elif bottom or right:
                adjust(x, y, -36)


def apply_dark_bar(img: Image.Image, start_y_1x: int, scale: int, opacity: float) -> None:
    """Darken the bottom text strip (rows start_y_1x..47 in 1x coordinates)."""
    w, h = img.size
    px = img.load()
    factor = max(0.0, min(1.0, 1.0 - opacity))
    for y in range(start_y_1x * scale, h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a == 0:
                continue
            px[x, y] = (
                round(r * factor),
                round(g * factor),
                round(b * factor),
                a,
            )


def stamp_pixel(px, x1: int, y1: int, scale: int, color: tuple[int, int, int, int]) -> None:
    """Stamp a single 1x logical pixel as a scale x scale block."""
    if not (0 <= x1 < BASE_WIDTH and 0 <= y1 < BASE_HEIGHT):
        return
    sx = x1 * scale
    sy = y1 * scale
    for dy in range(scale):
        for dx in range(scale):
            px[sx + dx, sy + dy] = color


def render_label_lines(img: Image.Image, lines: Sequence[str], scale: int) -> None:
    """Draw 1 or 2 centered Westwood cameo text lines onto img."""
    if len(lines) == 1:
        y_starts = (42,)
    elif len(lines) == 2:
        y_starts = (36, 42)
    else:
        raise ValueError("RA2/YR cameos support at most 2 lines of label text.")

    px = img.load()
    for line, y0 in zip(lines, y_starts):
        text = line.strip().upper()
        if not text:
            continue
        # Use standard 1px tracking; tighten to 0px only if line would otherwise clip
        tracking = 1
        line_w = measure_line(text, tracking=tracking)
        if line_w > BASE_WIDTH - 2:
            # Check space-compact variant first before failing/warning
            compact = text.replace(" ", " ")
            if line_w > BASE_WIDTH:
                print(
                    f"warning: line {text!r} ({line_w}px) exceeds {BASE_WIDTH}px cameo width and will clip",
                    file=sys.stderr,
                )
        # Center matching Westwood's retail horizontal placement (ceil((60 - line_w) / 2))
        x_cursor = (BASE_WIDTH - line_w + 1) // 2

        lit_coords: set[tuple[int, int]] = set()
        shadow_coords: list[tuple[int, int, int]] = []
        fg_coords: list[tuple[int, int, int]] = []

        for ch in text:
            glyph = GLYPHS[ch]
            gw = len(glyph[0])
            for row_idx, row in enumerate(glyph):
                for col_idx, cell in enumerate(row):
                    if cell == "#":
                        gx = x_cursor + col_idx
                        gy = y0 + row_idx
                        lit_coords.add((gx, gy))
                        fg_coords.append((gx, gy, row_idx))
                        shadow_coords.append((gx + 1, gy, row_idx))
            x_cursor += gw + tracking

        # Draw 1px right shadow first (never overwriting another lit glyph pixel)
        for sx, sy, row_idx in shadow_coords:
            if (sx, sy) not in lit_coords:
                sr, sg, sb = SHADOW_RAMP[row_idx]
                stamp_pixel(px, sx, sy, scale, (sr, sg, sb, 255))

        # Draw foreground vertical silver ramp
        for gx, gy, row_idx in fg_coords:
            fr, fg, fb = FONT_RAMP[row_idx]
            stamp_pixel(px, gx, gy, scale, (fr, fg, fb, 255))


def apply_corner_mask(img: Image.Image, scale: int) -> None:
    """Clear the exact 12 Westwood rounded-corner pixels to alpha=0."""
    px = img.load()
    for x1, y1 in CORNER_MASK_1X:
        stamp_pixel(px, x1, y1, scale, (0, 0, 0, 0))


def generate_cameo(
    source: Path,
    output: Path,
    *,
    label: str | None = None,
    corners: bool = True,
    scale_2x: bool = False,
    bevel: bool = True,
    bar: bool = True,
    bar_opacity: float = 0.55,
    fit: str = "cover",
) -> Path:
    """Build a VERA20K-ready cameo PNG from source artwork."""
    scale = 2 if scale_2x else 1
    target_w = BASE_WIDTH * scale
    target_h = BASE_HEIGHT * scale

    with Image.open(source) as raw:
        canvas = fit_artwork(raw, target_w, target_h, fit=fit)

    if bevel:
        apply_bevel(canvas, scale)

    lines: list[str] = []
    if label is not None:
        normalized = label.replace("\\n", "\n")
        lines = [part for part in normalized.split("\n")]
        if len(lines) > 2:
            raise ValueError("RA2/YR cameos support at most 2 lines of label text.")
        if any(line.strip() for line in lines):
            if bar:
                bar_start = 41 if len(lines) == 1 else 35
                apply_dark_bar(canvas, bar_start, scale, opacity=bar_opacity)
            render_label_lines(canvas, lines, scale)

    if corners:
        apply_corner_mask(canvas, scale)

    output.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(output, format="PNG")
    return output


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="generate_icon",
        description="Generate RA2/YR Westwood-style sidebar cameo icons for VERA20K.",
    )
    parser.add_argument(
        "source",
        type=Path,
        help="Path to the source artwork image (PNG, WebP, JPG, etc.).",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=None,
        help="Output PNG path (default: <source_stem>_cameo.png next to source).",
    )
    parser.add_argument(
        "-l",
        "--label",
        type=str,
        default=None,
        help=r'Label text to embed (max 2 lines; use \n for line break, e.g. "SUPER\nDOG").',
    )
    parser.add_argument(
        "--no-corners",
        action="store_true",
        help="Keep square corners instead of applying the 12px RA2 rounded-corner alpha mask.",
    )
    parser.add_argument(
        "--2x",
        dest="scale_2x",
        action="store_true",
        default=False,
        help="Output 120x96 (2x) instead of the default native 60x48 (1x).",
    )
    parser.add_argument(
        "--no-2x",
        dest="scale_2x",
        action="store_false",
        help="Output native 60x48 (1x, the default).",
    )
    parser.add_argument(
        "--no-bevel",
        action="store_true",
        help="Skip the subtle 1px cameo border bevel.",
    )
    parser.add_argument(
        "--no-bar",
        action="store_true",
        help="Skip the darkened translucent bottom text bar.",
    )
    parser.add_argument(
        "--bar-opacity",
        type=float,
        default=0.55,
        help="Opacity of the darkened bottom text bar (0.0-1.0, default: 0.55).",
    )
    parser.add_argument(
        "--fit",
        choices=("cover", "stretch"),
        default="cover",
        help="How to fit source artwork to 5:4 cameo aspect ratio (default: cover).",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if not args.source.is_file():
        parser.error(f"Source file not found: {args.source}")

    output = args.output or args.source.with_name(f"{args.source.stem}_cameo.png")
    try:
        written = generate_cameo(
            args.source,
            output,
            label=args.label,
            corners=not args.no_corners,
            scale_2x=args.scale_2x,
            bevel=not args.no_bevel,
            bar=not args.no_bar,
            bar_opacity=args.bar_opacity,
            fit=args.fit,
        )
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    dims = "120x96" if args.scale_2x else "60x48"
    print(f"Wrote {written} ({dims})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
