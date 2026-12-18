"""Generate Milna's awake model in each outfit, facial patches and facial timing from B18.4."""

import copy
import json
from math import cos, hypot, pi, radians, sin
from pathlib import Path
import struct
import sys

from build_room_preview import trim

ROOT = Path(__file__).resolve().parents[1]
HANDOFF = ROOT / "handover_from_gpt" / "milna" / "Milna_B18_4_Codex"
SOURCE = HANDOFF / "source"
OUTPUT = ROOT / "assets" / "milna"
A3D_TOOLS = Path.home() / "Workspace" / "rauna-3d-lab" / "a3d" / "tools"

OUTFITS = ["home", "pajamas", "uniform", "uniform_summer", "outing", "outing_winter", "dress"]
# 変換後の番号は GLB に入っている順番で決まる。
CLIPS = ["idle", "call", "happy", "curious", "wave", "walk", "thinking", "notice_hello"]
# 続けて繰り返せる区間だけを使う。始まりと終わりは描画側の補間でつなぐ。
HOBBIES = {
    "read_book": (30, 175),
    "draw_picture": (31, 193),
    "window_watch": (30, 180),
    "study": (33, 197),
    "eat_snack": (27, 134),
}
# 始まりと終わりの姿勢が離れている動きは、終わりの数秒を始まりの姿勢へ寄せる。
CLOSE = {"study": 0.3, "eat_snack": 0.4}
PROPS = ["book", "drawing", "pencil", "notebook", "snack"]
PALETTE = 16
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


def to_gltf(point):
    x, y, z = point
    return x, z, -y


def quaternion(degrees):
    """rig.json と同じ Rz Ry Rx の回転を、glTF の座標で表す。"""
    (cx, sx), (cy, sy), (cz, sz) = (
        (cos(radians(value) / 2), sin(radians(value) / 2)) for value in degrees
    )
    w = cx * cy * cz + sx * sy * sz
    axis = (
        sx * cy * cz - cx * sy * sz,
        cx * sy * cz + sx * cy * sz,
        cx * cy * sz - sx * sy * cz,
    )
    return (*to_gltf(axis), w)


def add_props(scene, hobbies):
    """Add the hand-held props as rigid nodes that are shown only in their clips."""
    from a3d_scene import (
        ANIM_ROTATION, ANIM_SCALE, ANIM_TRANSLATION, Channel, Material, Mesh, Node, Texture,
    )

    data = json.loads((SOURCE / "props.json").read_text())
    vertices = {
        name: [tuple(data["meshes"][name][at:at + 6]) for at in range(0, len(data["meshes"][name]), 6)]
        for name in PROPS
    }
    colors = sorted({vertex[3:] for mesh in vertices.values() for vertex in mesh})
    pixels = [encode(color) for color in colors] + [0] * (PALETTE**2 - len(colors))
    # 面の陰影は色に入っているので、法線を持たせずそのままの色で描く。
    scene.textures.append(
        Texture("props", PALETTE, PALETTE, pixels=struct.pack(f"<{PALETTE**2}H", *pixels))
    )
    scene.materials.append(Material("props", texture_index=len(scene.textures) - 1))
    for name in PROPS:
        unique = sorted(set(vertices[name]))
        index_of = {vertex: index for index, vertex in enumerate(unique)}
        cells = [divmod(colors.index(vertex[3:]), PALETTE) for vertex in unique]
        scene.meshes.append(Mesh(
            name,
            positions=[to_gltf(vertex[:3]) for vertex in unique],
            texcoords=[((x + 0.5) / PALETTE, (y + 0.5) / PALETTE) for y, x in cells],
            indices=[index_of[vertex] for vertex in vertices[name]],
            material_index=len(scene.materials) - 1,
        ))
        node = len(scene.nodes)
        hidden = (0.0, 0.0, 0.0)
        # 大きさ0でも位置は全体の範囲に入るので、体の中に置く。
        scene.nodes.append(Node(
            name, mesh_index=len(scene.meshes) - 1, translation=(0.0, 1.2, 0.0), scale=hidden,
        ))
        for clip in scene.clips:
            start, end = hobbies.get(clip.name, (0, 0))
            frames = data["tracks"].get(clip.name, [])[start:end + 1]
            poses = [item for frame in frames for item in frame if item["mesh"] == name]
            if not poses:
                clip.channels.append(Channel(node, ANIM_SCALE, times=[0.0], values=[hidden]))
                continue
            if len(poses) != len(frames):
                raise SystemExit(f"{name} is not held throughout {clip.name}")
            times = [index / data["fps"] for index in range(len(poses))]
            sizes = [(pose["scale"],) * 3 for pose in poses]
            fixed = len(set(sizes)) == 1
            clip.channels += [
                Channel(
                    node, ANIM_SCALE,
                    times=times[:1] if fixed else times, values=sizes[:1] if fixed else sizes,
                ),
                Channel(node, ANIM_TRANSLATION, times=times, values=[to_gltf(pose["pos"]) for pose in poses]),
                Channel(node, ANIM_ROTATION, times=times, values=[quaternion(pose["rot"]) for pose in poses]),
            ]


def close_loop(clip, seconds, rotation_path):
    """Ease the last seconds of a clip into its first pose, so that it can repeat."""
    end = clip.duration_ms / 1000
    for channel in clip.channels:
        if len(channel.times) < 2:
            continue
        first = channel.values[0]
        for index, time in enumerate(channel.times):
            amount = smoothstep(end - seconds, end, time)
            value = channel.values[index]
            rotation = channel.path == rotation_path
            if rotation and sum(x * y for x, y in zip(value, first)) < 0:
                value = tuple(-x for x in value)
            value = mix(value, first, amount)
            length = hypot(*value) if rotation else 1.0
            channel.values[index] = tuple(x / length for x in value)


def face_outward(mesh):
    """Wind each triangle to match its normals.

    The B18.4 viewer draws both sides, so some of the skirt is wound backwards
    there. The renderer culls back faces and would drop it.
    """
    for at in range(0, len(mesh.indices), 3):
        a, b, c = mesh.indices[at:at + 3]
        origin, u, v = (mesh.positions[index] for index in (a, b, c))
        u, v = ([x - o for x, o in zip(point, origin)] for point in (u, v))
        winding = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
        normal = [sum(values) for values in zip(*(mesh.normals[index] for index in (a, b, c)))]
        if sum(x * y for x, y in zip(winding, normal)) < 0:
            mesh.indices[at + 1:at + 3] = c, b


def build(outfit):
    """Convert one outfit with every clip and prop that the room uses."""
    from a3d_gltf import convert
    from a3d_scene import ANIM_ROTATION, ANIM_TRANSLATION, build_container

    source = HANDOFF / "glb" / "lod2" / f"{outfit}.glb"
    scene = convert(source, clips=[*CLIPS, *HOBBIES], max_texture=SIZE)
    if {clip.name for clip in scene.clips} != {*CLIPS, *HOBBIES}:
        raise SystemExit("The converter dropped a clip")
    for mesh in scene.meshes:
        face_outward(mesh)
    stroll_name, walk, start, end = STROLL
    clips = {clip.name: clip for clip in scene.clips}
    stroll = copy.deepcopy(clips[walk])
    stroll.name = stroll_name
    trim(stroll, start, end, ANIM_ROTATION)
    root, = (channel for channel in stroll.channels if channel.path == ANIM_TRANSLATION)
    root.values = [(x, y, 0.0) for x, y, _ in root.values]
    scene.clips.append(stroll)

    fps = json.loads((SOURCE / "rig.json").read_text())["motion_fps"]
    for name, (start, end) in HOBBIES.items():
        trim(clips[name], start / fps, end / fps, ANIM_ROTATION)
    # 窓のほうを向く回転は、部屋での体の向きとして描画側で付ける。
    turn, = (
        channel for channel in clips["window_watch"].channels
        if channel.path == ANIM_ROTATION and scene.nodes[channel.target_node].name == "Root"
    )
    turn.times, turn.values = [0.0], [(0.0, 0.0, 0.0, 1.0)]
    source_texture, = scene.textures
    add_props(scene, HOBBIES)
    for name, seconds in CLOSE.items():
        close_loop(clips[name], seconds, ANIM_ROTATION)
    (ROOT / "assets" / f"Milna{variant(outfit)}.a3d").write_bytes(build_container(scene))
    return source_texture.pixels, [(clip.name, clip.duration_ms) for clip in scene.clips]


def variant(name):
    return "".join(part.capitalize() for part in name.split("_"))


def crop(pixels, rect):
    left, top, width, height = rect
    rows = range(top, top + height)
    return b"".join(pixels[(y * SIZE + left) * 2:(y * SIZE + left + width) * 2] for y in rows)


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    sys.path.insert(0, str(A3D_TOOLS))
    rig = json.loads((SOURCE / "rig.json").read_text())
    patch = json.loads((SOURCE / "manifest.json").read_text())["patch"][str(SIZE)]

    # 表情・口の絵と動きの時刻表は、どの服でも同じものを使う。
    pixels, clips = build(OUTFITS[0])
    for outfit in OUTFITS[1:]:
        other, other_clips = build(outfit)
        if other_clips != clips:
            raise SystemExit(f"{outfit} has different clips")
        if any(crop(other, rect) != crop(pixels, rect) for rect in (patch["rect"], MOUTH)):
            raise SystemExit(f"{outfit} changes the face")

    texture = struct.unpack(f"<{SIZE * SIZE}H", pixels)

    tracks = []
    for name, duration in clips:
        if name == STROLL[0]:
            tracks.append((name, duration, [(0, "neutral")]))
            continue
        clip = rig["clips"][name]
        samples = clip["samples"]
        if name in HOBBIES:
            samples = samples[slice(*HOBBIES[name])]
        else:
            duration = round(clip["duration"] * 1000)
        track = []
        for index, sample in enumerate(samples):
            face = sample.get("face", "neutral")
            if not track or track[-1][1] != face:
                track.append((round(index * 1000 / rig["motion_fps"]), face))
        tracks.append((name, duration, track))
    used = {face for _, _, track in tracks for _, face in track}
    faces = ["neutral"] + sorted(used - {"neutral"})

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
