# Fox.a3d

This is the A3D conversion of [Fox.glb](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Fox), copied byte for byte from the A3D ESP-IDF examples.

| Part | Author | License |
|---|---|---|
| Model | PixelMannen | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) |
| Rigging and animation | tomkranis | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| glTF conversion | Asobo Studio and scurest | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |

# Japanese bitmap fonts

`ui/fonts/inbox-jp.bin` and `ui/fonts/talk-jp.bin` contain 20-pixel and 22-pixel monochrome glyphs from Noto Sans CJK JP Regular. Copyright 2014–2021 Adobe. Noto is a trademark of Google Inc. [Original font](https://github.com/notofonts/noto-cjk/tree/main/Sans/OTF/Japanese) · [SIL Open Font License 1.1](ui/fonts/OFL-NotoSansCJK.txt)

Generate both glyph tables with Pillow and `python3 tools/build_inbox_font.py path/to/NotoSansCJKjp-Regular.otf`. The source font used for the checked-in bitmaps has SHA-256 `68a3fc98800b2a27b371f2fb79991daf3633bd89309d4ffaa6946fd587f375b5`.
