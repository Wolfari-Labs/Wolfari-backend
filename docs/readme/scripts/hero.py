"""Render the README masthead locally. No server, network or app build required.

The optional --refresh-brand WEB_ROOT needs the Web checkout and its locked
dependencies. The default uses the checked-in lockup, including the role label.
"""
import argparse
from base64 import b64encode
from io import BytesIO
from math import tau
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROLE = "Backend"
ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "source"
ASSETS = ROOT / "assets"
SIZE = (1440, 288)
FRAMES, FRAME_MS = 96, 80


def embedded(path, mime):
    return f"data:{mime};base64," + b64encode(path.read_bytes()).decode("ascii")


def refresh_brand(page, web):
    # Original Wolfari assets and landing page type, from Wolfari-web-new.
    brand = web / "public/brand"
    fonts = web / "node_modules/@fontsource/fraunces/files"
    mark = embedded(brand / "wolfari-mark.png", "image/png")
    word = embedded(brand / "wolfari-wordmark.png", "image/png")
    font = embedded(fonts / "fraunces-latin-400-italic.woff2", "font/woff2")
    page.set_content(f"""
      <style>
        @font-face {{font-family: Fraunces; src: url({font}); font-style: italic}}
        body {{margin: 0}}
        div {{display: inline-flex; align-items: center; gap: 21px; padding: 8px}}
        span {{font: italic 71px/1 Fraunces; color: #0c7560;
               margin-top: 8px; letter-spacing: -2.6px}}
      </style>
      <div><img width="153" src="{mark}"><img width="340" src="{word}">
      <span>{ROLE}</span></div>
    """)
    page.evaluate("document.fonts.ready")
    if not page.evaluate("document.fonts.check('italic 71px Fraunces')"):
        raise RuntimeError("Failed to load Fraunces italic")
    page.locator("div").screenshot(
        path=SOURCE / "hero-lockup.png", omit_background=True
    )


# Only the illustration moves. Whole cycles give continuous position and
# velocity at the loop boundary. The scene SVG itself remains static.
MOTION = """
t => {
  const set = (id, transform) =>
    document.getElementById(id).setAttribute("transform", transform);
  const {sin, cos} = Math;
  // Begin partway through the journey, so even the poster tells the story.
  const phase = (t / (2 * Math.PI) + 0.43) % 1;
  const flight = document.getElementById("flight");
  const length = flight.getTotalLength();
  const distance = length * Math.min(1, phase / 0.89);
  const point = flight.getPointAtLength(distance);
  const a = flight.getPointAtLength(distance - 4);
  const b = flight.getPointAtLength(distance + 4);
  const angle = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  const fade = Math.min(1, phase / .06, (1 - phase) / .11);
  set("plane", `translate(${point.x} ${point.y}) rotate(${angle}) scale(${fade})`);
  document.getElementById("journey").setAttribute("opacity", fade);
  document.getElementById("reveal").setAttribute(
    "stroke-dasharray", `${Math.max(0, distance - 19)} ${length}`);
  // Staggered four-point glints with a soft rise and fall, no strobe.
  document.querySelectorAll("#gleams use").forEach((star, i) => {
    const x = star.x.baseVal.value, y = star.y.baseVal.value;
    const shine = ((1 + cos(2*t - i*1.3)) / 2) ** 2;
    const size = [.22, .12, .18, .09, .12, .12, .08, .12][i]
      + shine * [1.17, .54, 1.04, .6, .9, .86, .6, .72][i];
    star.setAttribute("transform",
      `translate(${x} ${y}) rotate(${23*sin(2*t - i)}) scale(${size}) translate(${-x} ${-y})`);
  });
  set("clouds", `translate(${26*sin(t)} 0)`);
  set("gulls", `translate(${19*sin(t)} ${4*sin(2*t)})`);
  set("boat", `translate(${1058 + 19*sin(t)} ${251 + 3.6*sin(3*t)})
               rotate(${2.25*cos(3*t)})`);
  set("ripples", `translate(${6*sin(2*t)} 0)`);
  document.querySelectorAll("#sunlight path").forEach((row, i) =>
    row.setAttribute("transform", `translate(${8*sin(3*t + 1.7*i)} 0)`));
}
"""


def frames(page):
    scene = (SOURCE / "hero-bay.svg").read_text(encoding="utf-8")
    page.set_content(f"<style>body{{margin:0}}svg{{display:block}}</style>{scene}")
    brand = Image.open(SOURCE / "hero-lockup.png").convert("RGBA")
    for i in range(FRAMES):
        page.evaluate(MOTION, tau * i / FRAMES)
        raw = page.screenshot(omit_background=True)
        frame = Image.open(BytesIO(raw)).convert("RGBA")
        frame.alpha_composite(brand, (110, 280 - brand.height // 2))
        yield frame.resize(SIZE, Image.Resampling.LANCZOS)


def shared_palette(frame):
    # Give the tiny green and blue figures on the compass sufficient weight
    # next to the large fields of cream and teal. Reserve #255 for the corners.
    samples = Image.new("RGB", (SIZE[0], SIZE[1] + 144))
    samples.paste(frame)
    mark = frame.crop((60, 66, 220, 210))
    sail = frame.crop((979, 120, 1139, 264))
    for i in range(9):
        samples.paste(mark if i < 7 else sail, (160 * i, SIZE[1]))
    return samples.quantize(colors=255, method=Image.Quantize.MEDIANCUT)


def export(stream):
    ASSETS.mkdir(parents=True, exist_ok=True)
    images = []
    for i, frame in enumerate(stream):
        rgb = frame.convert("RGB")
        if i == 0:
            frame.save(ASSETS / "hero.png", optimize=True)
            # A fixed palette prevents the logo and sky from flickering.
            palette = shared_palette(rgb)
            corners = frame.getchannel("A").point(lambda v: 255 if v < 128 else 0)
        indexed = rgb.quantize(palette=palette, dither=Image.Dither.NONE)
        indexed.paste(255, mask=corners)
        images.append(indexed)
    images[0].save(
        ASSETS / "hero.gif", save_all=True, append_images=images[1:],
        duration=FRAME_MS, loop=0, transparency=255, disposal=1, optimize=True,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refresh-brand", type=Path, metavar="WEB_ROOT")
    args = parser.parse_args()
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(
            viewport={"width": SIZE[0], "height": SIZE[1]}, device_scale_factor=2
        )
        page.context.set_offline(True)
        if args.refresh_brand:
            refresh_brand(page, args.refresh_brand)
        export(frames(page))
        browser.close()


if __name__ == "__main__":
    main()
