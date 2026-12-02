"""Regenerate the app icons: python3 tools/make_icons.py (needs Pillow).

A little face peeking over a flash card, holding it with both hands.
"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
BG = (255, 122, 89)  # coral
FACE = (255, 209, 92)
HAND = (255, 196, 70)
CARD = (255, 255, 255)
INK = (43, 38, 34)
CARD_LINE = (255, 176, 156)


def icon(size: int) -> Image.Image:
    s = 4  # supersample for smooth edges
    n = size * s
    u = n / 100  # 1 unit = 1% of the icon
    img = Image.new("RGB", (n, n), BG)
    d = ImageDraw.Draw(img)

    # head (only the top shows above the card)
    cx, cy, r = 50 * u, 47 * u, 27 * u
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=FACE)
    # eyes looking down at the card
    for ex in (39 * u, 61 * u):
        ey, er, pr = 41 * u, 7.5 * u, 4 * u
        d.ellipse([ex - er, ey - er, ex + er, ey + er], fill=CARD)
        d.ellipse([ex - pr, ey - pr + 2.2 * u, ex + pr, ey + pr + 2.2 * u], fill=INK)

    # the card
    d.rounded_rectangle([17 * u, 53 * u, 83 * u, 87 * u], radius=6 * u, fill=CARD)
    for y in (66, 75):  # faint lines, like writing on the card
        d.rounded_rectangle([30 * u, (y - 1.4) * u, 70 * u, (y + 1.4) * u], radius=1.4 * u, fill=CARD_LINE)

    # hands gripping the top edge
    for hx in (25 * u, 75 * u):
        hr = 7 * u
        d.ellipse([hx - hr, 53 * u - hr, hx + hr, 53 * u + hr], fill=HAND)
    return img.resize((size, size), Image.LANCZOS)


for px in (180, 192, 512):
    icon(px).save(OUT / f"icon-{px}.png", optimize=True)
    print("wrote", OUT / f"icon-{px}.png")
