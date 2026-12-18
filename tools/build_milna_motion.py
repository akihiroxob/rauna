"""Generate Milna's awake model, facial patches and facial timing from B18.4."""

import copy
import json
from math import pi, sin
from pathlib import Path
import struct
import sys

from build_room_preview import trim

ROOT = Path(__file__).resolve().parents[1]
HANDOFF = ROOT / "handover_from_gpt" / "milna" / "Milna_B18_4_Codex"
SOURCE = HANDOFF / "source"
OUTPUT = ROOT / "assets" / "milna"
A3D_TOOLS = Path.home() / "Workspace" / "rauna-3d-lab" / "a3d" / "tools"

# 変換後の番号は GLB に入っている順番で決まる。
CLIPS = ["idle", "call", "happy", "curious", "wave", "walk", "thinking", "notice_hello"]
# walk の1周期。前進は部屋の中の位置で表すので取り除く。
STROLL = ("stroll", "walk", 20 / 30, 56.5 / 30)
SIZE = 256
# 口の開きを描く範囲。B18.4 のシェーダーが変える部分を覆う。
MOUTH = (119, 83, 18, 20)
OPENINGS = [0.0, 0.14, 0.28, 0.42, 0.56, 0.70]
MOUTH_SHAPE = 0.65


def clamp(value):
    return max(0.0, min(1.0, value))


def smoothstep(low, high, value):
    value = clamp((value - low) / (high - low))
    return value * value * (3 - 2 * value)


def mix(a, b, amount):
    return tuple(x + (y - x) * amount for x, y in zip(a, b))


def mouth_color(base, u, v, opening):
    """fragment.glsl の口の色。頂点の変形は含まない。"""
    q = abs(u - 0.5) / 0.030
    top = 0.334 + 0.014 * sin(pi * clamp(q)) - 0.005 * q
    arc = max(0.0, 1 - q * q) ** (0.78 + (0.48 - 0.78) * MOUTH_SHAPE)
    legacy = opening * max(0.0, 0.329 + 0.061 * arc - top)
    bottom = 0.329 + (0.005 + 0.056 * opening) * arc
    gap = legacy + (max(0.0, bottom - top) - legacy) * smoothstep(0.16, 0.42, opening)
    y = (v - top) / max(0.0004, gap)
    edge = (
        (1 - smoothstep(0.94, 1.01, q))
        * smoothstep(top - 0.0012, top + 0.0012, v)
        * (1 - smoothstep(top + gap - 0.0015, top + gap + 0.0015, v))
    )
    inside = mix((0.16, 0.071, 0.072), (0.37, 0.13, 0.14), smoothstep(0.12, 0.95, y))
    distance = (((u - 0.5) / 0.017) ** 2 + ((y - 0.83) / 0.30) ** 2) ** 0.5
    tongue = mix((0.64, 0.25, 0.28), (0.86, 0.46, 0.45), smoothstep(0.50, 0.95, y))
    inside = mix(inside, tongue, 1 - smoothstep(0.80, 1.04, distance))
    inside = mix(inside, (0.33, 0.14, 0.13), smoothstep(0.87, 1.0, y))
    return mix(base, inside, edge * smoothstep(0.008, 0.12, opening))


def decode(pixel):
    return (pixel >> 11) / 31, (pixel >> 5 & 63) / 63, (pixel & 31) / 31


def encode(color):
    r, g, b = color
    return round(r * 31) << 11 | round(g * 63) << 5 | round(b * 31)


def mouths(texture):
    left, top, width, height = MOUTH
    steps = 4
    data = bytearray()
    for opening in OPENINGS:
        for y in range(top, top + height):
            for x in range(left, left + width):
                base = decode(texture[y * SIZE + x])
                total = (0.0, 0.0, 0.0)
                for step in range(steps * steps):
                    u = (x + (step % steps + 0.5) / steps) / SIZE
                    v = (y + (step // steps + 0.5) / steps) / SIZE
                    color = mouth_color(base, u, v, opening)
                    total = tuple(a + b for a, b in zip(total, color))
                pixel = encode(tuple(value / steps**2 for value in total)) if opening else texture[y * SIZE + x]
                data += pixel.to_bytes(2, "little")
    return bytes(data)


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    sys.path.insert(0, str(A3D_TOOLS))
    from a3d_gltf import convert
    from a3d_scene import ANIM_ROTATION, ANIM_TRANSLATION, build_container

    scene = convert(HANDOFF / "glb" / "lod2" / "home.glb", clips=CLIPS, max_texture=SIZE)
    if [clip.name for clip in scene.clips] != CLIPS:
        raise SystemExit("The converter changed the clip order")
    stroll_name, walk, start, end = STROLL
    stroll = copy.deepcopy(scene.clips[CLIPS.index(walk)])
    stroll.name = stroll_name
    trim(stroll, start, end, ANIM_ROTATION)
    root, = (channel for channel in stroll.channels if channel.path == ANIM_TRANSLATION)
    root.values = [(x, y, 0.0) for x, y, _ in root.values]
    scene.clips.append(stroll)
    (ROOT / "assets" / "MilnaHome.a3d").write_bytes(build_container(scene))

    source_texture, = scene.textures
    texture = struct.unpack(f"<{SIZE * SIZE}H", source_texture.pixels)

    rig = json.loads((SOURCE / "rig.json").read_text())
    patch = json.loads((SOURCE / "manifest.json").read_text())["patch"][str(SIZE)]
    tracks = []
    for name in CLIPS:
        clip = rig["clips"][name]
        track = []
        for index, sample in enumerate(clip["samples"]):
            face = sample.get("face", "neutral")
            if not track or track[-1][1] != face:
                track.append((round(index * 1000 / rig["motion_fps"]), face))
        tracks.append((name, round(clip["duration"] * 1000), track))
    tracks.append((stroll_name, stroll.duration_ms, [(0, "neutral")]))
    faces = ["neutral"] + sorted({face for _, _, track in tracks for _, face in track} - {"neutral"})

    left, top, width, height = patch["rect"]
    mouth_left, mouth_top, mouth_width, _ = MOUTH
    patches = [(SOURCE / patch["data"][face]).read_bytes() for face in faces]
    for face, pixels in zip(faces, patches):
        # 口の範囲が表情で変わると、口を戻したときに別の表情の画素が残る。
        for y in range(mouth_top, top + height):
            start = ((y - top) * width + mouth_left - left) * 2
            span = slice(start, start + mouth_width * 2)
            if pixels[span] != patches[0][span]:
                raise SystemExit(f"{face} changes the mouth area at row {y}")
    (OUTPUT / "faces.bin").write_bytes(b"".join(patches))
    (OUTPUT / "mouths.bin").write_bytes(mouths(texture))

    def variant(name):
        return "".join(part.capitalize() for part in name.split("_"))

    with (OUTPUT / "motion.rs").open("w") as out:
        out.write("// Generated by tools/build_milna_motion.py.\n\n")
        for kind, names in [("Clip", [name for name, _, _ in tracks]), ("Face", faces)]:
            out.write("#[derive(Clone, Copy, Debug, Eq, PartialEq)]\n")
            out.write(f"pub enum {kind} {{\n")
            out.writelines(f"    {variant(name)},\n" for name in names)
            out.write("}\n\n")
        out.write(f"pub const FACE_RECT: [usize; 4] = {patch['rect']};\n")
        out.write(f"pub const FACES: usize = {len(faces)};\n")
        out.write(f"pub const MOUTH_RECT: [usize; 4] = {list(MOUTH)};\n")
        out.write(f"pub const MOUTHS: usize = {len(OPENINGS)};\n\n")
        out.write("/// 動きごとの長さと、表情が変わる時刻。単位はミリ秒。\n")
        out.write(f"pub const CLIPS: [(f32, &[(u16, Face)]); {len(tracks)}] = [\n")
        for _, duration, track in tracks:
            out.write(f"    (\n        {duration}.0,\n        &[\n")
            out.writelines(f"            ({time}, Face::{variant(face)}),\n" for time, face in track)
            out.write("        ],\n    ),\n")
        out.write("];\n")


if __name__ == "__main__":
    main()
