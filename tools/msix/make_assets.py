"""Generates the Microsoft Store tile/logo PNGs in store/Assets from
ui/desktop/icon.png.

Usage:
    python tools/msix/make_assets.py

The icon is a dark rounded square (#10120D) with a lime "Y" (#C7F24D) and
transparent corners, so every tile is painted on the same dark background and
the icon is placed on top - the rounded corners blend into the tile and the
Store/Start assets stay recognisably YConnect.

Outputs (pixel sizes required by the MSIX manifest):
    store/Assets/StoreLogo.png          50 x 50
    store/Assets/Square44x44Logo.png    44 x 44
    store/Assets/Square71x71Logo.png    71 x 71
    store/Assets/Square150x150Logo.png  150 x 150
    store/Assets/Square310x310Logo.png  310 x 310
    store/Assets/Wide310x150Logo.png    310 x 150 (icon + "YConnect" wordmark)
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
ICON = ROOT / "ui" / "desktop" / "icon.png"
OUT = ROOT / "store" / "Assets"

BG = (16, 18, 13, 255)      # #10120D - the icon's own background
INK = (245, 247, 240, 255)  # near-white wordmark
LIME = (199, 242, 77, 255)  # #C7F24D - the icon's "Y"

SQUARE_SIZES = {
    "StoreLogo.png": 50,
    "Square44x44Logo.png": 44,
    "Square71x71Logo.png": 71,
    "Square150x150Logo.png": 150,
    "Square310x310Logo.png": 310,
}


def square_tile(icon: Image.Image, size: int) -> Image.Image:
    tile = Image.new("RGBA", (size, size), BG)
    scaled = icon.resize((size, size), Image.LANCZOS)
    tile.alpha_composite(scaled)
    return tile


def load_font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont:
    names = ["segoeuib.ttf", "seguisb.ttf", "arialbd.ttf"] if bold else ["segoeui.ttf", "arial.ttf"]
    for name in names:
        for base in (Path("C:/Windows/Fonts"), Path("/usr/share/fonts/truetype/dejavu")):
            p = base / name
            if p.exists():
                try:
                    return ImageFont.truetype(str(p), size)
                except OSError:
                    pass
    return ImageFont.load_default()


def wide_tile(icon: Image.Image) -> Image.Image:
    w, h = 310, 150
    tile = Image.new("RGBA", (w, h), BG)
    side = 96
    tile.alpha_composite(icon.resize((side, side), Image.LANCZOS), (20, (h - side) // 2))
    draw = ImageDraw.Draw(tile)
    title = load_font(34, bold=True)
    sub = load_font(13, bold=False)
    tx = 20 + side + 14
    draw.text((tx, 42), "YConnect", font=title, fill=INK)
    draw.text((tx + 1, 88), "LAN files · remote · power", font=sub, fill=LIME)
    return tile


def main() -> None:
    icon = Image.open(ICON).convert("RGBA")
    OUT.mkdir(parents=True, exist_ok=True)
    for name, size in SQUARE_SIZES.items():
        square_tile(icon, size).save(OUT / name, optimize=True)
        print(f"wrote {OUT / name} ({size}x{size})")
    wide_tile(icon).save(OUT / "Wide310x150Logo.png", optimize=True)
    print(f"wrote {OUT / 'Wide310x150Logo.png'} (310x150)")


if __name__ == "__main__":
    main()
