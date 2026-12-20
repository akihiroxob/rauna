// 将棋の駒と背景を作る。`swift tools/build_game_art.swift` で assets/ui に書き出す。
import AppKit
import zlib

let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
let output = root.appendingPathComponent("assets/ui")

/// SVG を、乗算済みの RGBA にする。
func render(_ svg: String, width: Int, height: Int) throws -> [UInt8] {
    var rect = NSRect(x: 0, y: 0, width: width, height: height)
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    try pixels.withUnsafeMutableBytes { bytes in
        guard let bitmap = CGContext(
            data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8,
            bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        ) else { throw CocoaError(.fileReadCorruptFile) }
        let context = NSGraphicsContext(cgContext: bitmap, flipped: false)
        guard let image = NSImage(data: Data(svg.utf8))?.cgImage(
            forProposedRect: &rect, context: context, hints: nil
        ) else { throw CocoaError(.fileReadCorruptFile) }
        bitmap.draw(image, in: rect)
    }
    return pixels
}

func rgb565(_ r: UInt8, _ g: UInt8, _ b: UInt8) -> [UInt8] {
    let pixel = UInt16(r >> 3) << 11 | UInt16(g >> 2) << 5 | UInt16(b >> 3)
    return [UInt8(truncatingIfNeeded: pixel), UInt8(pixel >> 8)]
}

func write(_ name: String, _ bytes: [UInt8]) throws {
    var length = compressBound(UInt(bytes.count))
    var packed = [UInt8](repeating: 0, count: Int(length))
    guard compress2(&packed, &length, bytes, UInt(bytes.count), Z_BEST_COMPRESSION) == Z_OK else {
        throw CocoaError(.fileWriteUnknown)
    }
    try Data(packed.prefix(Int(length))).write(to: output.appendingPathComponent(name), options: .atomic)
    print(name, length)
}

func document(_ width: Int, _ height: Int, _ body: String) -> String {
    "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"\(width)\" height=\"\(height)\" viewBox=\"0 0 \(width) \(height)\">\(body)</svg>"
}

let line = "stroke=\"#5b3f2c\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\""
func eyes(_ y: Double, _ gap: Double) -> String {
    [38 - gap, 38 + gap].map {
        "<ellipse cx=\"\($0)\" cy=\"\(y)\" rx=\"2.3\" ry=\"3\" fill=\"#3a2a20\"/><circle cx=\"\($0 + 0.8)\" cy=\"\(y - 1.1)\" r=\".9\" fill=\"#fff\"/>"
    }.joined()
}
func cheeks(_ y: Double, _ gap: Double) -> String {
    [38 - gap, 38 + gap].map { "<ellipse cx=\"\($0)\" cy=\"\(y)\" rx=\"3.4\" ry=\"2.1\" fill=\"#f08f7d\" opacity=\".6\"/>" }.joined()
}
func mouth(_ y: Double) -> String {
    "<path d=\"M34.5 \(y) Q36.4 \(y + 2.6) 38 \(y) Q39.6 \(y + 2.6) 41.5 \(y)\" fill=\"none\" \(line)/>"
}

let nose = "<path d=\"M36.2 45 H39.8 L38 47 Z\" fill=\"#b9594d\"/>"
func cat(_ expression: String) -> String {
    """
    <path d="M20 35 L20 19 L32 25 Z M56 35 L56 19 L44 25 Z" fill="#f3a75c" \(line)/>
    <path d="M23 29 L23 23.5 L28 26 Z M53 29 L53 23.5 L48 26 Z" fill="#f7c9b4"/>
    <ellipse cx="38" cy="41" rx="20" ry="17" fill="#f6b469" \(line)/>
    <path d="M38 24.5 V31 M32.5 25.5 L33.5 30.5 M43.5 25.5 L42.5 30.5" fill="none" stroke="#c97a35" stroke-width="2.2" stroke-linecap="round"/>
    <ellipse cx="38" cy="48" rx="9" ry="6.5" fill="#fdeacb"/>
    \(expression)
    <path d="M16 43 L22 44 M16 49 L22 48 M60 43 L54 44 M60 49 L54 48" \(line)/>
    <path d="M29 22 L27.5 11.5 L33.5 16 L38 9.5 L42.5 16 L48.5 11.5 L47 22 Z" fill="#f7d25c" stroke="#a9761f" stroke-width="1.5" stroke-linejoin="round"/>
    <circle cx="38" cy="18" r="1.8" fill="#d9604f"/>
    """
}

/// 顔は76 px の駒の中央に置く。
let faces = [
    // ねこ。王さまなので冠をかぶる。
    cat(eyes(41, 8) + cheeks(47.5, 14) + nose + mouth(48)),
    // うさぎ
    """
    <path d="M30 31 C22 21 23 8 28.5 9 C34 10 35.5 22 35 30 Z M46 31 C54 21 53 8 47.5 9 C42 10 40.5 22 41 30 Z" fill="#fbf6ee" \(line)/>
    <path d="M30.5 26 C26.5 20 26.7 13.5 28.7 13.6 C31.4 14 32.2 21 32.3 26 Z M45.5 26 C49.5 20 49.3 13.5 47.3 13.6 C44.6 14 43.8 21 43.7 26 Z" fill="#f4b5b0"/>
    <ellipse cx="38" cy="44" rx="18.5" ry="16" fill="#fdf9f2" \(line)/>
    \(eyes(43, 7.5))\(cheeks(49, 12.5))<path d="M36.4 46.5 H39.6 L38 48.4 Z" fill="#e07f7a"/>\(mouth(49))
    """,
    // くま
    """
    <circle cx="23" cy="27" r="7.5" fill="#a9744a" \(line)/><circle cx="53" cy="27" r="7.5" fill="#a9744a" \(line)/>
    <circle cx="23" cy="27" r="3.6" fill="#e3b88f"/><circle cx="53" cy="27" r="3.6" fill="#e3b88f"/>
    <ellipse cx="38" cy="41" rx="20.5" ry="18" fill="#b98356" \(line)/>
    <ellipse cx="38" cy="48" rx="10" ry="7.5" fill="#f2d9b8"/>
    \(eyes(39, 8.5))\(cheeks(46.5, 15))<ellipse cx="38" cy="44.6" rx="3.3" ry="2.3" fill="#3a2a20"/>\(mouth(48.8))
    """,
    // どんぐり
    """
    <path d="M22 35 C22 52 31 61 38 64 C45 61 54 52 54 35 Z" fill="#d29a55" \(line)/>
    <path d="M27 38 C27 48 30 53 33 56" fill="none" stroke="#edc68c" stroke-width="2.6" stroke-linecap="round"/>
    <path d="M18.5 35 C18 24 28 18.5 38 18.5 C48 18.5 58 24 57.5 35 C50 38.5 26 38.5 18.5 35 Z" fill="#8a6038" \(line)/>
    <path d="M25 33 L33 21 M33 35.5 L43 20 M42 36 L50 24 M26 24 L34 35.5 M34 20 L44 35.5 M43 20 L52 33" stroke="#6d4827" stroke-width="1.1"/>
    <path d="M38 18.5 C37.5 15 38.5 13 41 11.5" fill="none" stroke="#5b3f2c" stroke-width="3" stroke-linecap="round"/>
    \(eyes(44, 6))\(cheeks(49, 10))\(mouth(49))
    """,
    // りす
    """
    <path d="M52 58 C66 58 67 43 60 37 C55 33 60 27 64 29 C61 18 46 20 47 33 Z" fill="#a8622f" \(line)/>
    <path d="M55 52 C61 50 61 43 56 39 C52 35 53 29 57 26" fill="none" stroke="#d99a5f" stroke-width="3" stroke-linecap="round"/>
    <path d="M19 32 L19.5 17 L29 25 Z M47 25 L52 17 L53 32 Z" fill="#c67a3e" \(line)/>
    <ellipse cx="36" cy="40" rx="18.5" ry="16.5" fill="#d58a4b" \(line)/>
    <path d="M36 25 V33" stroke="#8a4d22" stroke-width="3" stroke-linecap="round"/>
    <ellipse cx="36" cy="47" rx="11" ry="7.6" fill="#fbe6c8"/>
    <g transform="translate(-2 0)">\(eyes(39, 8))\(cheeks(46, 13.5))<path d="M36.2 43.3 H39.8 L38 45.3 Z" fill="#6b3b22"/>\(mouth(46.3))</g>
    <rect x="34.3" y="49.2" width="3.4" height="3.6" rx=".8" fill="#fff" stroke="#5b3f2c" stroke-width=".9"/>
    """,
]

/// 動けるマス。前を上として、左右と前後のずれ。Rust の `Kind::steps` と同じ。
let steps: [[(Int, Int)]] = [
    [(-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)],
    [(-1, -1), (1, -1), (-1, 1), (1, 1)],
    [(0, -1), (-1, 0), (1, 0), (0, 1)],
    [(0, -1)],
    [(-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (0, 1)],
]

func tile(_ kind: Int, milna: Bool) -> String {
    let (fill, edge, mark) = milna ? ("#a9cdd6", "#4f8494", "#1f5f75") : ("#f6e4b9", "#c08f3d", "#c64f35")
    let marks = steps[kind].map { x, y in
        // 角の印は、丸い縁に重ならないよう内側に寄せる。
        let reach = x != 0 && y != 0 ? 27.0 : 30.5
        let dx = Double(x) * reach, dy = Double(milna ? -y : y) * reach
        return "<circle cx=\"\(38 + dx)\" cy=\"\(38 + dy)\" r=\"2.9\" fill=\"\(mark)\"/>"
    }.joined()
    let face = "<g transform=\"translate(38 38) scale(.93) translate(-38 -39)\">\(faces[kind])</g>"
    return "<rect x=\"1.5\" y=\"1.5\" width=\"73\" height=\"73\" rx=\"13\" fill=\"\(fill)\" stroke=\"\(edge)\" stroke-width=\"2\"/>\(marks)\(face)"
}

/// 1画素を RGB565 の2バイトと不透明度の1バイトで並べる。
func texels(_ pixels: [UInt8]) -> [UInt8] {
    stride(from: 0, to: pixels.count, by: 4).flatMap { at -> [UInt8] in
        let alpha = Int(pixels[at + 3])
        let plain = (0..<3).map { alpha == 0 ? 0 : UInt8(min(255, Int(pixels[at + $0]) * 255 / alpha)) }
        return rgb565(plain[0], plain[1], plain[2]) + [UInt8(alpha)]
    }
}

func pieces(_ size: Int, kinds: Range<Int>) throws -> [UInt8] {
    var bytes = [UInt8]()
    for milna in [false, true] {
        for kind in kinds {
            let svg = document(size, size, "<g transform=\"scale(\(Double(size) / 76))\">\(tile(kind, milna: milna))</g>")
            bytes += texels(try render(svg, width: size, height: size))
        }
    }
    return bytes
}

try write("game-pieces.zlib", pieces(76, kinds: 0..<5))
// 持ち駒になるのは、うさぎ、くま、どんぐりだけ。
try write("game-held.zlib", pieces(56, kinds: 1..<4))

// 勝負がついたときのねこ。子どもの喜ぶ顔とくやしい顔、ミルナの喜ぶ顔とくやしい顔の順。
let happy = cat("""
<path d="M26.5 41.5 Q30 36.5 33.5 41.5 M42.5 41.5 Q46 36.5 49.5 41.5" fill="none" stroke="#3a2a20" stroke-width="2.2" stroke-linecap="round"/>
\(cheeks(46.5, 14))\(nose)<path d="M32.5 48.2 Q38 50 43.5 48.2 Q43 55.5 38 55.5 Q33 55.5 32.5 48.2 Z" fill="#a5413a" \(line)/><path d="M35 53.6 Q38 51.4 41 53.6 Q40 55.2 38 55.2 Q36 55.2 35 53.6 Z" fill="#f2958c"/>
""")
let sad = cat("""
<path d="M27 38.5 L33 41 L27 43.5 M49 38.5 L43 41 L49 43.5" fill="none" stroke="#3a2a20" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
\(cheeks(47.5, 14))\(nose)<path d="M33.5 51.5 Q35 48.6 36.8 50.6 Q38 52 39.2 50.6 Q41 48.6 42.5 51.5" fill="none" \(line)/>
<path d="M25 44.5 C21.5 49.5 22 53 25 53 C28 53 28.5 49.5 25 44.5 Z M51 44.5 C47.5 49.5 48 53 51 53 C54 53 54.5 49.5 51 44.5 Z" fill="#79c3ea" stroke="#3f86ad" stroke-width="1"/>
""")
func celebrant(_ face: String, milna: Bool, cheers: Bool) -> String {
    let (fill, edge) = milna ? ("#a9cdd6", "#4f8494") : ("#f6e4b9", "#c08f3d")
    let paw = "fill=\"#f6b469\" \(line)"
    let paws = cheers
        ? "<path d=\"M17 47 C8 43 6 34 9 28 C12 24 17 26 17 31 C17 36 20 40 24 42 Z M59 47 C68 43 70 34 67 28 C64 24 59 26 59 31 C59 36 56 40 52 42 Z\" \(paw)/>"
        : "<ellipse cx=\"27\" cy=\"61\" rx=\"6\" ry=\"4.6\" \(paw)/><ellipse cx=\"49\" cy=\"61\" rx=\"6\" ry=\"4.6\" \(paw)/>"
    return "<circle cx=\"38\" cy=\"40\" r=\"34.5\" fill=\"\(fill)\" stroke=\"\(edge)\" stroke-width=\"2\"/>" + (cheers ? paws + face : face + paws)
}
let celebrants = try [(happy, false, true), (sad, false, false), (happy, true, true), (sad, true, false)].flatMap { face, milna, cheers in
    let body = celebrant(face, milna: milna, cheers: cheers)
    return texels(try render(document(120, 120, "<g transform=\"scale(\(120.0 / 76))\">\(body)</g>"), width: 120, height: 120))
}
try write("game-cats.zlib", celebrants)

// 勝ち、負け、引き分けの大きな文字。
let banners = try [("勝ち！", "#ffd84d", "#b8461f"), ("負け…", "#bfe3f2", "#2d5f86"), ("引き分け", "#f6efd8", "#4f7a5c")].flatMap { label, fill, edge in
    let text = { (attributes: String) in
        "<text x=\"150\" y=\"76\" text-anchor=\"middle\" font-family=\"Hiragino Maru Gothic ProN\" font-size=\"68\" \(attributes)>\(label)</text>"
    }
    let body = text("fill=\"#ffffff\" stroke=\"#ffffff\" stroke-width=\"17\" stroke-linejoin=\"round\"")
        + text("fill=\"\(edge)\" stroke=\"\(edge)\" stroke-width=\"10\" stroke-linejoin=\"round\"")
        + text("fill=\"\(fill)\" stroke=\"\(fill)\" stroke-width=\"2.4\"")
    return texels(try render(document(300, 100, body), width: 300, height: 100))
}
try write("game-banners.zlib", banners)

let background = document(466, 466, """
<defs>
<radialGradient id="g" cx="50%" cy="38%" r="62%"><stop offset="0" stop-color="#27443a"/><stop offset=".6" stop-color="#1b322d"/><stop offset="1" stop-color="#0f1f1c"/></radialGradient>
<linearGradient id="r" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e2cd98"/><stop offset=".5" stop-color="#8f7648"/><stop offset="1" stop-color="#d9c08a"/></linearGradient>
</defs>
<rect width="466" height="466" fill="#000"/>
<circle cx="233" cy="233" r="228" fill="url(#g)" stroke="url(#r)" stroke-width="5"/>
""")
let pixels = try render(background, width: 466, height: 466)
try write("game.rgb565.zlib", stride(from: 0, to: pixels.count, by: 4).flatMap { rgb565(pixels[$0], pixels[$0 + 1], pixels[$0 + 2]) })
