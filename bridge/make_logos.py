#!/usr/bin/env python3
"""Generate TestCraft logo PNGs at deploy time.

Binary files cannot ride the GitHub snapshot push, so the live PNG
favicons stayed the old blue T. The Pages workflow runs this after
`vite build` and overwrites dist/ icons with the black dart logo:
  - tab icons (favicon-*.png, apple-touch-icon.png, favicon.ico):
    borderless dart on transparency, no box, no border
  - logo-bordered.png: the outside/Google + email logo, with border
Usage: python3 bridge/make_logos.py [output-dir]   (default: dist)
"""
import pathlib
import sys

from PIL import Image, ImageDraw

INK = (10, 21, 18, 255)
GREEN = (14, 122, 95, 255)
PAPER = (244, 245, 243, 255)
DART = [(4, 29), (97, 3), (40, 38), (43, 97), (26, 45)]  # in a 100 box
SS = 4  # supersample for clean edges


def draw_dart(draw, box_x, box_y, box_size):
    pts = [(box_x + x / 100 * box_size, box_y + y / 100 * box_size)
           for x, y in DART]
    draw.polygon(pts, fill=INK)
    cx, cy, r = box_x + 0.80 * box_size, box_y + 0.80 * box_size, 0.11 * box_size
    draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=GREEN)


def borderless(size):
    big = size * SS
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw_dart(ImageDraw.Draw(img), 0, 0, big)
    return img.resize((size, size), Image.LANCZOS)


def bordered(size):
    big = size * SS
    img = Image.new("RGBA", (big, big), PAPER)
    draw = ImageDraw.Draw(img)
    inset = 0.045 * big
    draw.rectangle([inset, inset, big - inset, big - inset],
                   outline=INK, width=max(2, int(0.035 * big)))
    offset = 0.17 * big
    draw_dart(draw, offset, offset, 0.66 * big)
    return img.resize((size, size), Image.LANCZOS)


def main():
    out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "dist")
    out.mkdir(parents=True, exist_ok=True)
    for size in (32, 48, 96, 144, 192, 512):
        borderless(size).save(out / f"favicon-{size}x{size}.png")
    borderless(180).save(out / "apple-touch-icon.png")
    bordered(512).save(out / "logo-bordered.png")
    bordered(512).save(out / "logo-email.png")
    borderless(48).save(out / "favicon.ico",
                        sizes=[(16, 16), (32, 32), (48, 48)])
    print(f"logo PNGs written to {out}/")


if __name__ == "__main__":
    main()
