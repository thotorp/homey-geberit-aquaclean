#!/usr/bin/env python3
"""Draws the bridge driver's images from the proxy driver's, and copies its icon.

  python tools/gen-bridge-images.py        (needs Pillow)

The two device types are the same toilet reached in two ways, so in Homey's "add
device" list they showed the same picture twice. The bridge driver gets
  - assets/images/{small,large,xlarge}.png: the proxy driver's picture with a badge in
    the lower left corner that shows a microcontroller chip;
  - assets/icon.svg: the proxy driver's icon, unchanged, so the device tiles look the same.
The chip is drawn here from plain rectangles and lines. No third-party artwork is added.
"""

from pathlib import Path
import shutil

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
PROXY = ROOT / "drivers" / "mera_comfort" / "assets"
BRIDGE = ROOT / "drivers" / "bridge" / "assets"
SIZES = {"small": 75, "large": 500, "xlarge": 1000}

BADGE = (31, 41, 55)      # the badge
GLYPH = (255, 255, 255)   # the chip on it
RING = (255, 255, 255)    # a rim that sets the badge off against the picture


def chip(draw, cx, cy, size, width, color):
    """A chip seen from above: a body, a die and three pins on every side."""
    half = size / 2
    body = [cx - half, cy - half, cx + half, cy + half]
    draw.rounded_rectangle(body, radius=size * 0.13, outline=color, width=width)
    die = size * 0.2
    draw.rounded_rectangle([cx - die, cy - die, cx + die, cy + die], radius=size * 0.04, outline=color,
                           width=max(1, round(width * 0.7)))
    pin = size * 0.24
    for offset in (-size * 0.3, 0, size * 0.3):
        for x0, y0, x1, y1 in (
            (cx + offset, cy - half, cx + offset, cy - half - pin),
            (cx + offset, cy + half, cx + offset, cy + half + pin),
            (cx - half, cy + offset, cx - half - pin, cy + offset),
            (cx + half, cy + offset, cx + half + pin, cy + offset),
        ):
            draw.line([x0, y0, x1, y1], fill=color, width=width)
            r = width / 2
            draw.ellipse([x1 - r, y1 - r, x1 + r, y1 + r], fill=color)


def badge(side, scale=4):
    """The proxy picture at `side` pixels with the badge, drawn large and reduced."""
    source = Image.open(PROXY / "images" / "xlarge.png").convert("RGB")
    big = source.resize((side * scale, side * scale), Image.LANCZOS)
    draw = ImageDraw.Draw(big)
    unit = side * scale / 1000
    # Larger on the small picture, where a badge of the same share would be a smudge.
    radius = (175 if side >= 500 else 250) * unit
    cx, cy = radius + 34 * unit, side * scale - radius - 34 * unit
    rim = 14 * unit
    draw.ellipse([cx - radius - rim, cy - radius - rim, cx + radius + rim, cy + radius + rim], fill=RING)
    draw.ellipse([cx - radius, cy - radius, cx + radius, cy + radius], fill=BADGE)
    chip(draw, cx, cy, radius * 0.78, max(2, round(radius * 0.085)), GLYPH)
    return big.resize((side, side), Image.LANCZOS)


def icon():
    """The proxy driver's icon as it is: the owner wants the same tile for both device types."""
    shutil.copyfile(PROXY / "icon.svg", BRIDGE / "icon.svg")


def main():
    for name, side in SIZES.items():
        badge(side).save(BRIDGE / "images" / f"{name}.png", optimize=True)
    icon()
    print("wrote the bridge driver's images and icon")


if __name__ == "__main__":
    main()
