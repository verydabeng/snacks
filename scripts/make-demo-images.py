"""Draws simple illustrated placeholder photos for the demo shop (demo/images/*.jpg).
Run: python3 scripts/make-demo-images.py   (needs Pillow)"""
from PIL import Image, ImageDraw, ImageFont
import os

OUT = os.path.join(os.path.dirname(__file__), "..", "demo", "images")
os.makedirs(OUT, exist_ok=True)

# sku: (label, background, item colour, shape)
ITEMS = {
    "PT-L": ("Pineapple tarts", "#f6d7a7", "#e0a33b", "tart"),
    "PT-S": ("Pineapple tarts", "#f9e3bf", "#e0a33b", "tart"),
    "LL-M": ("Love letters", "#f3cfc2", "#e8b86a", "roll"),
    "KB-M": ("Kueh bangkit", "#f4e9dc", "#fbf7ef", "flower"),
    "AC-M": ("Almond cookies", "#ead7c3", "#c98d4f", "cookie"),
    "PN-M": ("Peanut cookies", "#efdcc8", "#b97a3e", "cookie"),
}

def font(size):
    for p in ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf"]:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()

for sku, (label, bg, colour, shape) in ITEMS.items():
    im = Image.new("RGB", (480, 480), bg)
    d = ImageDraw.Draw(im)
    d.ellipse((40, 60, 440, 420), fill="#b3261e")          # red plate
    d.ellipse((60, 80, 420, 400), fill="#fff8ef")          # inner plate
    spots = [(180, 170), (300, 170), (140, 270), (240, 260), (340, 270), (240, 340)]
    for (x, y) in spots:
        if shape == "tart":
            d.ellipse((x - 42, y - 42, x + 42, y + 42), fill=colour)
            d.ellipse((x - 20, y - 22, x + 20, y + 18), fill="#c9781a")
        elif shape == "roll":
            d.rounded_rectangle((x - 22, y - 46, x + 22, y + 46), radius=18, fill=colour, outline="#c98d4f", width=3)
        elif shape == "flower":
            for dx, dy in [(-16, 0), (16, 0), (0, -16), (0, 16)]:
                d.ellipse((x + dx - 18, y + dy - 18, x + dx + 18, y + dy + 18), fill=colour, outline="#e3d3bd", width=2)
            d.ellipse((x - 6, y - 6, x + 6, y + 6), fill="#d94b3d")
        else:
            d.ellipse((x - 38, y - 38, x + 38, y + 38), fill=colour)
            d.ellipse((x - 8, y - 8, x + 8, y + 8), fill="#f3e1c7")
    d.rectangle((0, 430, 480, 480), fill="#8c1d17")
    f = font(26)
    w = d.textlength(label, font=f)
    d.text(((480 - w) / 2, 440), label, fill="#ffd77a", font=f)
    im.save(os.path.join(OUT, sku + ".jpg"), "JPEG", quality=80, optimize=True)
    print(sku, os.path.getsize(os.path.join(OUT, sku + ".jpg")))
