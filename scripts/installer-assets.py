#!/usr/bin/env python3
"""Generate 24-bit uncompressed Windows BMP artwork for QueryPier's NSIS installer and uninstaller."""

from __future__ import annotations

import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "build"
SCALE = 4


def load_font(candidates: list[tuple[str, int]], size: int) -> ImageFont.FreeTypeFont:
    for path, index in candidates:
        if Path(path).exists():
            return ImageFont.truetype(path, size=size, index=index)
    return ImageFont.load_default()


SANS_BOLD = [
    ("/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf", 0),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 0),
    ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 2),
]

SANS_REGULAR = [
    ("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", 0),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 0),
    ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 2),
]

MONO_BOLD = [
    ("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 0),
    ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 7),
]


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def lerp_rgb(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return (
        int(round(lerp(c1[0], c2[0], t))),
        int(round(lerp(c1[1], c2[1], t))),
        int(round(lerp(c1[2], c2[2], t))),
    )


def make_vertical_gradient(
    width: int,
    height: int,
    stops: list[tuple[float, tuple[int, int, int]]],
) -> Image.Image:
    strip = Image.new("RGBA", (1, height))
    px = strip.load()
    for y in range(height):
        t = y / max(1, height - 1)
        color = stops[-1][1]
        for i in range(len(stops) - 1):
            t0, c0 = stops[i]
            t1, c1 = stops[i + 1]
            if t0 <= t <= t1:
                local_t = (t - t0) / max(1e-6, t1 - t0)
                color = lerp_rgb(c0, c1, local_t)
                break
        px[0, y] = (*color, 255)
    return strip.resize((width, height), Image.Resampling.BILINEAR)


def add_radial_glow(
    canvas: Image.Image,
    center: tuple[float, float],
    radius: float,
    color: tuple[int, int, int],
    max_alpha: int,
) -> None:
    w, h = canvas.size
    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(glow)
    cx, cy = center
    steps = 36
    for i in range(steps, 0, -1):
        frac = i / steps
        r = radius * frac
        # Smooth cubic falloff for soft atmospheric glow
        alpha = int(round(max_alpha * ((1.0 - frac) ** 2.2) * 0.22))
        if alpha <= 0:
            continue
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(*color, alpha))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=radius * 0.16))
    canvas.alpha_composite(glow)


def draw_gradient_bar(
    canvas: Image.Image,
    box: tuple[int, int, int, int],
    c_left: tuple[int, int, int],
    c_mid: tuple[int, int, int],
    c_right: tuple[int, int, int],
) -> None:
    x0, y0, x1, y1 = box
    bw = max(1, x1 - x0)
    bh = max(1, y1 - y0)
    bar = Image.new("RGBA", (bw, 1))
    px = bar.load()
    for x in range(bw):
        t = x / max(1, bw - 1)
        if t < 0.55:
            col = lerp_rgb(c_left, c_mid, t / 0.55)
        else:
            col = lerp_rgb(c_mid, c_right, (t - 0.55) / 0.45)
        px[x, 0] = (*col, 255)
    bar = bar.resize((bw, bh), Image.Resampling.BILINEAR)
    canvas.alpha_composite(bar, (x0, y0))


def draw_hexagon_mark(
    canvas: Image.Image,
    cx: float,
    cy: float,
    size: float,
    grad_start: tuple[int, int, int],
    grad_end: tuple[int, int, int],
    prompt_color: tuple[int, int, int] = (255, 255, 255),
    stroke_color: tuple[int, int, int, int] | None = None,
    shadow_color: tuple[int, int, int, int] | None = None,
    badge_minus: bool = False,
    badge_ring_color: tuple[int, int, int, int] = (24, 20, 28, 255),
) -> None:
    """Draw the QueryPier hexagon >_ mark matching scripts/icon.ps1 proportions."""
    s = size / 32.0
    ox = cx - size / 2.0
    oy = cy - size / 2.0

    raw_poly = [(2, 9), (16, 1), (30, 9), (30, 23), (16, 31), (2, 23)]
    poly = [(ox + x * s, oy + y * s) for x, y in raw_poly]

    # Soft shadow behind hexagon
    if shadow_color is not None:
        sh = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        sd = ImageDraw.Draw(sh)
        sh_poly = [(x, y + 1.6 * s) for x, y in poly]
        sd.polygon(sh_poly, fill=shadow_color)
        sh = sh.filter(ImageFilter.GaussianBlur(radius=3.2 * s))
        canvas.alpha_composite(sh)

    # Diagonal linear gradient inside polygon mask (65 deg like icon.ps1)
    pad = int(math.ceil(size * 1.4))
    ix0 = int(round(cx - pad / 2))
    iy0 = int(round(cy - pad / 2))
    grad = Image.new("RGBA", (pad, pad), (0, 0, 0, 0))
    gpx = grad.load()
    angle = math.radians(65.0)
    dx = math.cos(angle)
    dy = math.sin(angle)
    for y in range(pad):
        for x in range(pad):
            nx = (x - pad * 0.5) / max(1.0, size)
            ny = (y - pad * 0.5) / max(1.0, size)
            proj = (nx * dx + ny * dy) + 0.5
            col = lerp_rgb(grad_start, grad_end, proj)
            gpx[x, y] = (*col, 255)

    mask = Image.new("L", (pad, pad), 0)
    md = ImageDraw.Draw(mask)
    local_poly = [(px - ix0, py - iy0) for px, py in poly]
    md.polygon(local_poly, fill=255)

    layer = Image.new("RGBA", (pad, pad), (0, 0, 0, 0))
    layer.paste(grad, (0, 0), mask)

    # Subtle inner highlight on top facets (alpha-composited so it never punches through opacity)
    ld = ImageDraw.Draw(layer)
    if stroke_color is not None:
        stroke_layer = Image.new("RGBA", (pad, pad), (0, 0, 0, 0))
        ImageDraw.Draw(stroke_layer).line(
            local_poly + [local_poly[0]],
            fill=stroke_color,
            width=max(1, int(round(1.15 * s))),
            joint="curve",
        )
        layer.alpha_composite(stroke_layer)
    else:
        hl_layer = Image.new("RGBA", (pad, pad), (0, 0, 0, 0))
        ImageDraw.Draw(hl_layer).line(
            [local_poly[0], local_poly[1], local_poly[2]],
            fill=(255, 255, 255, 68),
            width=max(1, int(round(0.9 * s))),
            joint="curve",
        )
        hl_clipped = Image.new("RGBA", (pad, pad), (0, 0, 0, 0))
        hl_clipped.paste(hl_layer, (0, 0), mask)
        layer.alpha_composite(hl_clipped)

    # Draw crisp >_ prompt with round caps
    pw = max(2, int(round(2.85 * s)))
    r = pw / 2.0

    def round_seg(p1: tuple[float, float], p2: tuple[float, float]) -> None:
        x1, y1 = ox + p1[0] * s - ix0, oy + p1[1] * s - iy0
        x2, y2 = ox + p2[0] * s - ix0, oy + p2[1] * s - iy0
        ld.line([(x1, y1), (x2, y2)], fill=(*prompt_color, 255), width=pw)
        ld.ellipse((x1 - r, y1 - r, x1 + r, y1 + r), fill=(*prompt_color, 255))
        ld.ellipse((x2 - r, y2 - r, x2 + r, y2 + r), fill=(*prompt_color, 255))

    round_seg((9.0, 11.0), (15.0, 16.0))
    round_seg((15.0, 16.0), (9.0, 21.0))
    round_seg((18.0, 21.0), (24.0, 21.0))

    canvas.alpha_composite(layer, (ix0, iy0))

    # Optional clean uninstall minus badge at bottom-right
    if badge_minus:
        draw = ImageDraw.Draw(canvas)
        bx = cx + size * 0.34
        by = cy + size * 0.32
        br = size * 0.195
        ring = 1.65 * s
        draw.ellipse((bx - br - ring, by - br - ring, bx + br + ring, by + br + ring), fill=badge_ring_color)
        draw.ellipse((bx - br, by - br, bx + br, by + br), fill=(214, 78, 102, 255))
        bar_w = br * 0.56
        bar_h = max(1.5, br * 0.22)
        draw.rounded_rectangle(
            (bx - bar_w, by - bar_h, bx + bar_w, by + bar_h),
            radius=bar_h,
            fill=(255, 255, 255, 255),
        )


def draw_tracked_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    center_x: float,
    y: float,
    font: ImageFont.FreeTypeFont,
    fill: tuple[int, int, int, int],
    tracking: float = 0.0,
    center_y: float | None = None,
) -> None:
    widths = [draw.textlength(ch, font=font) for ch in text]
    total_w = sum(widths) + tracking * max(0, len(text) - 1)
    x = center_x - total_w / 2.0
    if center_y is not None:
        bbox = draw.textbbox((0, 0), text, font=font)
        text_h = bbox[3] - bbox[1]
        y = center_y - text_h / 2.0 - bbox[1]
    for ch, cw in zip(text, widths):
        draw.text((x, y), ch, font=font, fill=fill)
        x += cw + tracking


def draw_sidebar(mode: str) -> Image.Image:
    w, h = 164 * SCALE, 314 * SCALE
    is_install = mode == "install"

    if is_install:
        canvas = make_vertical_gradient(
            w,
            h,
            [
                (0.0, (20, 22, 28)),     # #14161c
                (0.50, (24, 26, 38)),    # #181a26
                (1.0, (34, 26, 62)),     # #221a3e
            ],
        )
        add_radial_glow(canvas, (w * 0.50, h * 0.22), w * 0.90, (128, 101, 237), 205)
        add_radial_glow(canvas, (w * 0.14, h * 0.88), w * 0.72, (84, 209, 171), 95)
        add_radial_glow(canvas, (w * 0.90, h * 0.60), w * 0.55, (126, 183, 255), 65)
        draw_gradient_bar(canvas, (0, 0, w, 3 * SCALE), (166, 144, 255), (128, 101, 237), (84, 209, 171))
    else:
        canvas = make_vertical_gradient(
            w,
            h,
            [
                (0.0, (20, 22, 28)),     # #14161c
                (0.52, (30, 24, 33)),    # #1e1821
                (1.0, (42, 25, 36)),     # #2a1924
            ],
        )
        add_radial_glow(canvas, (w * 0.50, h * 0.22), w * 0.90, (198, 65, 88), 165)
        add_radial_glow(canvas, (w * 0.16, h * 0.86), w * 0.65, (128, 101, 237), 80)
        draw_gradient_bar(canvas, (0, 0, w, 3 * SCALE), (242, 128, 144), (198, 65, 88), (128, 101, 237))

    draw = ImageDraw.Draw(canvas)

    # Subtle architectural dot matrix in upper area
    dot_color = (174, 154, 255, 22) if is_install else (242, 128, 144, 18)
    step = 12 * SCALE
    for gx in range(10 * SCALE, w - 8 * SCALE, step):
        for gy in range(14 * SCALE, 150 * SCALE, step):
            r = 0.85 * SCALE
            draw.ellipse((gx - r, gy - r, gx + r, gy + r), fill=dot_color)

    # Hero emblem glass card
    card_s = 66 * SCALE
    card_x = (w - card_s) / 2.0
    card_y = 32 * SCALE
    card_box = (card_x, card_y, card_x + card_s, card_y + card_s)
    card_bg = (26, 29, 42, 236) if is_install else (33, 26, 36, 236)
    card_border = (78, 68, 126, 255) if is_install else (106, 60, 78, 255)
    draw.rounded_rectangle(card_box, radius=16 * SCALE, fill=card_bg, outline=card_border, width=SCALE)

    if is_install:
        draw_hexagon_mark(
            canvas,
            cx=w / 2.0,
            cy=card_y + card_s / 2.0,
            size=42 * SCALE,
            grad_start=(168, 146, 255),
            grad_end=(90, 57, 212),
            shadow_color=(112, 82, 236, 130),
        )
    else:
        draw_hexagon_mark(
            canvas,
            cx=w / 2.0,
            cy=card_y + card_s / 2.0,
            size=42 * SCALE,
            grad_start=(124, 98, 152),
            grad_end=(72, 50, 90),
            prompt_color=(246, 236, 242),
            stroke_color=(242, 128, 144, 135),
            shadow_color=(198, 65, 88, 110),
            badge_minus=True,
            badge_ring_color=card_bg,
        )

    # Wordmark + concise subtitle
    title_font = load_font(SANS_BOLD, int(19.5 * SCALE))
    sub_font = load_font(SANS_REGULAR, int(8.6 * SCALE))
    tag_font = load_font(MONO_BOLD, int(7.8 * SCALE))

    draw_tracked_text(draw, "QueryPier", w / 2.0, 110 * SCALE, title_font, (242, 245, 252, 255), tracking=0.3 * SCALE)

    sub_text = "SSH  ·  SFTP  ·  SQL" if is_install else "DESKTOP WORKBENCH"
    sub_color = (176, 186, 212, 255) if is_install else (186, 168, 180, 255)
    draw_tracked_text(draw, sub_text, w / 2.0, 136 * SCALE, sub_font, sub_color, tracking=0.55 * SCALE)

    # Thin luminous divider line
    div_y = 158 * SCALE
    div_col = (128, 101, 237, 98) if is_install else (242, 128, 144, 88)
    draw.line([(26 * SCALE, div_y), (w - 26 * SCALE, div_y)], fill=div_col, width=SCALE)

    # Mini workbench preview cards (visual echo of QueryPier's dark UI)
    cx0, cx1 = 18 * SCALE, w - 18 * SCALE
    if is_install:
        # Card 1: SSH Terminal preview
        c1_y0, c1_y1 = 172 * SCALE, 214 * SCALE
        draw.rounded_rectangle(
            (cx0, c1_y0, cx1, c1_y1),
            radius=8 * SCALE,
            fill=(25, 28, 38, 228),
            outline=(50, 55, 76, 255),
            width=SCALE,
        )
        draw.ellipse((cx0 + 9 * SCALE, c1_y0 + 9 * SCALE, cx0 + 14 * SCALE, c1_y0 + 14 * SCALE), fill=(84, 209, 171, 255))
        draw.rounded_rectangle((cx0 + 19 * SCALE, c1_y0 + 9.5 * SCALE, cx0 + 54 * SCALE, c1_y0 + 13.5 * SCALE), radius=2 * SCALE, fill=(174, 154, 255, 220))
        draw.rounded_rectangle((cx0 + 60 * SCALE, c1_y0 + 9.5 * SCALE, cx1 - 14 * SCALE, c1_y0 + 13.5 * SCALE), radius=2 * SCALE, fill=(84, 92, 118, 195))

        draw.rounded_rectangle((cx0 + 9 * SCALE, c1_y0 + 21 * SCALE, cx0 + 28 * SCALE, c1_y0 + 24.5 * SCALE), radius=1.8 * SCALE, fill=(126, 183, 255, 215))
        draw.rounded_rectangle((cx0 + 33 * SCALE, c1_y0 + 21 * SCALE, cx1 - 24 * SCALE, c1_y0 + 24.5 * SCALE), radius=1.8 * SCALE, fill=(122, 131, 158, 170))

        draw.rounded_rectangle((cx0 + 9 * SCALE, c1_y0 + 30 * SCALE, cx0 + 66 * SCALE, c1_y0 + 33.5 * SCALE), radius=1.8 * SCALE, fill=(92, 100, 126, 160))
        draw.rounded_rectangle((cx1 - 28 * SCALE, c1_y0 + 29 * SCALE, cx1 - 9 * SCALE, c1_y0 + 34.5 * SCALE), radius=2.5 * SCALE, fill=(84, 209, 171, 80), outline=(84, 209, 171, 185), width=max(1, SCALE // 2))

        # Card 2: SQL Grid preview
        c2_y0, c2_y1 = 223 * SCALE, 272 * SCALE
        draw.rounded_rectangle(
            (cx0, c2_y0, cx1, c2_y1),
            radius=8 * SCALE,
            fill=(25, 28, 38, 228),
            outline=(50, 55, 76, 255),
            width=SCALE,
        )
        draw.rounded_rectangle(
            (cx0 + SCALE, c2_y0 + SCALE, cx1 - SCALE, c2_y0 + 13 * SCALE),
            radius=6 * SCALE,
            fill=(34, 38, 54, 255),
        )
        draw.ellipse((cx0 + 9 * SCALE, c2_y0 + 5 * SCALE, cx0 + 13 * SCALE, c2_y0 + 9 * SCALE), fill=(126, 183, 255, 255))
        draw.rounded_rectangle((cx0 + 18 * SCALE, c2_y0 + 5.5 * SCALE, cx0 + 50 * SCALE, c2_y0 + 8.5 * SCALE), radius=1.5 * SCALE, fill=(198, 206, 226, 215))
        draw.rounded_rectangle((cx0 + 58 * SCALE, c2_y0 + 5.5 * SCALE, cx0 + 86 * SCALE, c2_y0 + 8.5 * SCALE), radius=1.5 * SCALE, fill=(140, 150, 176, 185))

        row_specs = [
            (20, (84, 209, 171, 240), 46),
            (30, (126, 183, 255, 235), 38),
            (40, (239, 181, 121, 235), 52),
        ]
        for dy, dot_c, bar_len in row_specs:
            ry = c2_y0 + dy * SCALE
            draw.rounded_rectangle((cx0 + 9 * SCALE, ry, cx0 + (9 + bar_len) * SCALE, ry + 3.2 * SCALE), radius=1.5 * SCALE, fill=(124, 132, 160, 175))
            draw.ellipse((cx1 - 24 * SCALE, ry - 0.5 * SCALE, cx1 - 20 * SCALE, ry + 3.5 * SCALE), fill=dot_c)
            draw.rounded_rectangle((cx1 - 17 * SCALE, ry, cx1 - 8 * SCALE, ry + 3.2 * SCALE), radius=1.5 * SCALE, fill=(158, 168, 192, 175))
    else:
        # Uninstaller cards: calm removal summary + data safety cue
        c1_y0, c1_y1 = 172 * SCALE, 216 * SCALE
        draw.rounded_rectangle(
            (cx0, c1_y0, cx1, c1_y1),
            radius=8 * SCALE,
            fill=(31, 26, 36, 228),
            outline=(82, 52, 66, 255),
            width=SCALE,
        )
        draw.ellipse((cx0 + 9 * SCALE, c1_y0 + 10 * SCALE, cx0 + 14.5 * SCALE, c1_y0 + 15.5 * SCALE), fill=(242, 128, 144, 245))
        draw.rounded_rectangle((cx0 + 20 * SCALE, c1_y0 + 10.5 * SCALE, cx0 + 68 * SCALE, c1_y0 + 14.5 * SCALE), radius=2 * SCALE, fill=(228, 200, 210, 215))
        draw.rounded_rectangle((cx0 + 9 * SCALE, c1_y0 + 23 * SCALE, cx1 - 18 * SCALE, c1_y0 + 26.5 * SCALE), radius=1.8 * SCALE, fill=(142, 122, 136, 170))
        draw.rounded_rectangle((cx0 + 9 * SCALE, c1_y0 + 32 * SCALE, cx0 + 74 * SCALE, c1_y0 + 35.5 * SCALE), radius=1.8 * SCALE, fill=(118, 100, 114, 150))

        c2_y0, c2_y1 = 225 * SCALE, 269 * SCALE
        draw.rounded_rectangle(
            (cx0, c2_y0, cx1, c2_y1),
            radius=8 * SCALE,
            fill=(26, 29, 38, 224),
            outline=(52, 66, 78, 255),
            width=SCALE,
        )
        draw.ellipse((cx0 + 9 * SCALE, c2_y0 + 10 * SCALE, cx0 + 14.5 * SCALE, c2_y0 + 15.5 * SCALE), fill=(84, 209, 171, 235))
        draw.rounded_rectangle((cx0 + 20 * SCALE, c2_y0 + 10.5 * SCALE, cx0 + 78 * SCALE, c2_y0 + 14.5 * SCALE), radius=2 * SCALE, fill=(196, 210, 222, 210))
        draw.rounded_rectangle((cx0 + 9 * SCALE, c2_y0 + 23 * SCALE, cx1 - 24 * SCALE, c2_y0 + 26.5 * SCALE), radius=1.8 * SCALE, fill=(118, 132, 152, 165))
        draw.rounded_rectangle((cx0 + 9 * SCALE, c2_y0 + 32 * SCALE, cx0 + 62 * SCALE, c2_y0 + 35.5 * SCALE), radius=1.8 * SCALE, fill=(98, 112, 130, 145))

    # Bottom status pill
    pill_w = 88 * SCALE if is_install else 98 * SCALE
    pill_h = 18 * SCALE
    px0 = (w - pill_w) / 2.0
    py0 = 285 * SCALE
    pill_bg = (36, 32, 64, 238) if is_install else (50, 30, 42, 238)
    pill_bd = (104, 84, 194, 225) if is_install else (174, 78, 98, 215)
    dot_c = (84, 209, 171, 255) if is_install else (242, 128, 144, 255)
    draw.rounded_rectangle((px0, py0, px0 + pill_w, py0 + pill_h), radius=9 * SCALE, fill=pill_bg, outline=pill_bd, width=SCALE)
    draw.ellipse((px0 + 10 * SCALE, py0 + 6.5 * SCALE, px0 + 15 * SCALE, py0 + 11.5 * SCALE), fill=dot_c)
    label_txt = "SETUP" if is_install else "UNINSTALL"
    label_col = (218, 210, 255, 255) if is_install else (250, 208, 216, 255)
    draw_tracked_text(
        draw,
        label_txt,
        px0 + pill_w * 0.56,
        0,
        tag_font,
        label_col,
        tracking=0.95 * SCALE,
        center_y=py0 + pill_h / 2.0,
    )

    # Crisp 1px right border separating dark sidebar from white wizard body
    draw.line([(w - SCALE, 0), (w - SCALE, h)], fill=(44, 48, 64, 255), width=SCALE)

    return canvas.resize((164, 314), Image.Resampling.LANCZOS).convert("RGB")


def draw_header(mode: str) -> Image.Image:
    w, h = 150 * SCALE, 57 * SCALE
    is_install = mode == "install"

    # Pure white background matching MUI_BGCOLOR "FFFFFF" seamlessly
    canvas = Image.new("RGBA", (w, h), (255, 255, 255, 255))
    draw = ImageDraw.Draw(canvas)

    # Right-balanced brand lockup with comfortable right margin
    mark_size = 30 * SCALE
    mark_cx = 40 * SCALE
    mark_cy = h * 0.50

    if is_install:
        draw_hexagon_mark(
            canvas,
            cx=mark_cx,
            cy=mark_cy,
            size=mark_size,
            grad_start=(160, 138, 255),
            grad_end=(90, 57, 212),
            shadow_color=(112, 74, 205, 55),
        )
    else:
        draw_hexagon_mark(
            canvas,
            cx=mark_cx,
            cy=mark_cy,
            size=mark_size,
            grad_start=(226, 98, 120),
            grad_end=(148, 52, 82),
            shadow_color=(198, 65, 88, 52),
            badge_minus=True,
            badge_ring_color=(255, 255, 255, 255),
        )

    word_font = load_font(SANS_BOLD, int(14.5 * SCALE))
    badge_font = load_font(MONO_BOLD, int(7.2 * SCALE))

    text_x = 61 * SCALE
    draw.text((text_x, 12 * SCALE), "QueryPier", font=word_font, fill=(32, 36, 55, 255))

    # Crisp subtle mode pill beneath wordmark
    pill_y0 = 32 * SCALE
    pill_h = 13.5 * SCALE
    if is_install:
        pill_w = 50 * SCALE
        pill_bg = (238, 233, 255, 255)      # QueryPier light --focus #eee9ff
        pill_bd = (206, 194, 250, 255)
        pill_fg = (112, 74, 205, 255)       # QueryPier light --accent #704acd
        label = "SETUP"
    else:
        pill_w = 66 * SCALE
        pill_bg = (253, 236, 240, 255)
        pill_bd = (244, 198, 208, 255)
        pill_fg = (198, 65, 88, 255)        # QueryPier light --red #c64158
        label = "UNINSTALL"

    draw.rounded_rectangle(
        (text_x, pill_y0, text_x + pill_w, pill_y0 + pill_h),
        radius=pill_h / 2.0,
        fill=pill_bg,
        outline=pill_bd,
        width=max(1, int(0.8 * SCALE)),
    )
    draw_tracked_text(
        draw,
        label,
        text_x + pill_w / 2.0,
        0,
        badge_font,
        pill_fg,
        tracking=0.55 * SCALE,
        center_y=pill_y0 + pill_h / 2.0,
    )

    return canvas.resize((150, 57), Image.Resampling.LANCZOS).convert("RGB")


def draw_app_icon() -> Image.Image:
    """Draw a crisp 1024x1024 PNG icon for macOS (.icns auto-conversion by electron-builder)."""
    size = 1024
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)

    # Apple HIG macOS squircle-like rounded background with subtle inner border
    margin = 100
    box = (margin, margin, size - margin, size - margin)
    bg = make_vertical_gradient(
        size,
        size,
        [
            (0.0, (28, 31, 44)),
            (0.55, (23, 25, 37)),
            (1.0, (36, 26, 66)),
        ],
    )
    add_radial_glow(bg, (size * 0.50, size * 0.36), size * 0.56, (128, 101, 237), 190)
    add_radial_glow(bg, (size * 0.25, size * 0.80), size * 0.42, (84, 209, 171), 85)

    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, radius=186, fill=255)
    canvas.paste(bg, (0, 0), mask)

    draw.rounded_rectangle(box, radius=186, outline=(120, 104, 186, 145), width=6)

    draw_hexagon_mark(
        canvas,
        cx=size * 0.50,
        cy=size * 0.50,
        size=540,
        grad_start=(168, 146, 255),
        grad_end=(90, 57, 212),
        shadow_color=(86, 56, 204, 130),
    )
    return canvas


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    outputs = {
        "installerSidebar.bmp": draw_sidebar("install"),
        "uninstallerSidebar.bmp": draw_sidebar("uninstall"),
        "installerHeader.bmp": draw_header("install"),
        "uninstallerHeader.bmp": draw_header("uninstall"),
    }
    for name, img in outputs.items():
        dest = OUT_DIR / name
        # Save as standard 24-bit uncompressed Windows BMP (BITMAPINFOHEADER)
        img.save(dest, format="BMP")
        print(f"Wrote {dest.relative_to(ROOT)} ({img.width}x{img.height}, {img.mode}, {dest.stat().st_size} bytes)")

    icon_dest = OUT_DIR / "icon.png"
    icon = draw_app_icon()
    icon.save(icon_dest, format="PNG")
    print(f"Wrote {icon_dest.relative_to(ROOT)} ({icon.width}x{icon.height}, {icon.mode}, {icon_dest.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
