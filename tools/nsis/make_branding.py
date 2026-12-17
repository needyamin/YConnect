# Generates the NSIS welcome + header bitmaps from the app icon and brand tokens.
# Run from anywhere:  python tools/nsis/make_branding.py
# Outputs tools/nsis/welcome.bmp (164x314) and tools/nsis/header.bmp (150x57), 24-bit.
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
NSIS = ROOT / "tools" / "nsis"
ICON = ROOT / "ui" / "desktop" / "icon.png"
FONT_BOLD = "C:/Windows/Fonts/segoeuib.ttf"
FONT_REG = "C:/Windows/Fonts/segoeui.ttf"
FONT_MONO = "C:/Windows/Fonts/consola.ttf"

PAPER = (242, 239, 230)   # #F2EFE6
INK = (16, 18, 13)        # #10120D
MUTED = (102, 106, 94)    # #666A5E
LIME = (199, 242, 77)     # #C7F24D


def font(path, size):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.load_default()


def paste_icon(canvas, box):
    icon = Image.open(ICON).convert("RGBA").resize((box, box), Image.LANCZOS)
    x = (canvas.width - box) // 2
    canvas.paste(icon, (x, 0), icon)


def center_text(draw, text, y, fnt, fill):
    w = draw.textlength(text, font=fnt)
    draw.text(((draw.im.size[0] - w) / 2, y), text, font=fnt, fill=fill)


def make_welcome(version):
    w, h = 164, 314
    im = Image.new("RGB", (w, h), PAPER)
    d = ImageDraw.Draw(im)
    paste_icon(im, 76)
    # top padding for the icon
    im2 = Image.new("RGB", (w, h), PAPER)
    im2.paste(im.crop((0, 0, w, 76)), (0, 34))
    d = ImageDraw.Draw(im2)
    center_text(d, "YConnect", 128, font(FONT_BOLD, 21), INK)
    d.rectangle([(w // 2 - 18, 160), (w // 2 + 18, 163)], fill=LIME)
    center_text(d, "Private LAN mesh for", 174, font(FONT_REG, 10), MUTED)
    center_text(d, "files, remote and power", 187, font(FONT_REG, 10), MUTED)
    center_text(d, "v" + version, 282, font(FONT_MONO, 9), MUTED)
    im2.save(NSIS / "welcome.bmp", "BMP")
    return im2


def make_header():
    w, h = 150, 57
    im = Image.new("RGB", (w, h), PAPER)
    icon = Image.open(ICON).convert("RGBA").resize((36, 36), Image.LANCZOS)
    im.paste(icon, (8, 10), icon)
    d = ImageDraw.Draw(im)
    d.text((52, 19), "YConnect", font=font(FONT_BOLD, 15), fill=INK)
    im.save(NSIS / "header.bmp", "BMP")
    return im


if __name__ == "__main__":
    import re
    toml = (ROOT / "spider.toml").read_text(encoding="utf-8")
    m = re.search(r'version\s*=\s*"([^"]+)"', toml)
    ver = m.group(1) if m else "0.0.0"
    NSIS.mkdir(parents=True, exist_ok=True)
    w = make_welcome(ver)
    hd = make_header()
    print("welcome.bmp", w.size, "header.bmp", hd.size, "version", ver)
