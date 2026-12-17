"""Build the inbox and talk glyph tables from NotoSansCJKjp-Regular.otf using Pillow."""

import argparse
import struct
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

# Output name, square cell size, font size, baseline.
TABLES = [("inbox-jp.bin", 20, 17, 16), ("talk-jp.bin", 22, 21, 19)]

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("font", type=Path)
args = parser.parse_args()

# Include printable ASCII, Japanese kana, JIS X 0208, and the UI punctuation.
codes = set(range(32, 127)) | set(range(0x3000, 0x3100)) | set(range(0xFF01, 0xFF9E))
codes |= {ord(c) for c in "‹›…□◇"}
for first in range(0xA1, 0xFF):
    for second in range(0xA1, 0xFF):
        try:
            value = bytes([first, second]).decode("euc_jp")
        except UnicodeDecodeError:
            continue
        codes.add(ord(value))

for name, size, pixels, baseline in TABLES:
    font = ImageFont.truetype(str(args.font), pixels)
    table = bytearray()
    glyphs = bytearray()
    for code in sorted(codes):
        glyph = Image.new("L", (size, size))
        # Place every glyph on a common baseline, including punctuation and kana.
        ImageDraw.Draw(glyph).text((size // 2, baseline), chr(code), font=font, fill=255, anchor="ms")
        alphas = glyph.tobytes()
        mask = bytes(
            sum((alpha >= 100) << (7 - bit) for bit, alpha in enumerate(alphas[i:i + 8]))
            for i in range(0, size * size, 8)
        )
        assert len(mask) == (size * size + 7) // 8
        table += struct.pack("<H", code)
        glyphs += mask

    out = Path(__file__).resolve().parents[1] / "assets/ui/fonts" / name
    out.write_bytes(struct.pack("<H", len(codes)) + table + glyphs)
