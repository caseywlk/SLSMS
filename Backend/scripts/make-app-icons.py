"""Generates the installable-app icons in Frontend/icons from the in-app crest (gold tile, green serif "M").
Run once after changing the design: python Backend/scripts/make-app-icons.py"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'Frontend', 'icons')
GREEN, GOLD = (0, 61, 31), (255, 215, 0)   # --green-800, --gold in styles.css
FONT = r'C:\Windows\Fonts\georgiab.ttf'


def icon(size, tile_ratio, radius_ratio):
    """Green background with a centred gold rounded tile holding the M. tile_ratio keeps it inside the maskable safe zone."""
    im = Image.new('RGB', (size, size), GREEN)
    d = ImageDraw.Draw(im)
    tile = int(size * tile_ratio)
    x0 = (size - tile) // 2
    d.rounded_rectangle([x0, x0, x0 + tile, x0 + tile], radius=int(tile * radius_ratio), fill=GOLD)
    font = ImageFont.truetype(FONT, int(tile * 0.62))
    box = d.textbbox((0, 0), 'M', font=font)
    w, h = box[2] - box[0], box[3] - box[1]
    d.text((size / 2 - w / 2 - box[0], size / 2 - h / 2 - box[1]), 'M', font=font, fill=GREEN)
    return im


os.makedirs(ROOT, exist_ok=True)
icon(192, 0.72, 0.18).save(os.path.join(ROOT, 'icon-192.png'))
icon(512, 0.72, 0.18).save(os.path.join(ROOT, 'icon-512.png'))
icon(512, 0.58, 0.18).save(os.path.join(ROOT, 'icon-maskable-512.png'))   # content inside the 80% safe circle
icon(180, 0.72, 0.18).save(os.path.join(ROOT, 'apple-touch-icon.png'))
icon(32, 0.84, 0.2).save(os.path.join(ROOT, 'favicon-32.png'))
print('icons written to', os.path.abspath(ROOT))
