"""Generate the compact room background and sleeping model from the project sources."""

from bisect import bisect_left
import json
from math import hypot
from pathlib import Path
import sys
import zlib

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "assets" / "room"
HANDOFF = ROOT / "handover_from_gpt" / "milna" / "Milna_B18_4_Codex"


def write_background():
    with Image.open(OUTPUT / "milna-room.png") as source:
        background = ImageOps.fit(source.convert("RGB"), (466, 466), Image.Resampling.LANCZOS)
    pixels = bytearray()
    for index, (r, g, b) in enumerate(background.getdata()):
        y, x = divmod(index, 466)
        rgb565 = 0
        if (2 * x + 1 - 466) ** 2 + (2 * y + 1 - 466) ** 2 <= 466 ** 2:
            rgb565 = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
        pixels.extend(rgb565.to_bytes(2, "little"))
    (OUTPUT / "background.rgb565.zlib").write_bytes(zlib.compress(pixels, level=9))


def interpolate(channel, time, rotation):
    right = bisect_left(channel.times, time)
    if right == 0:
        return channel.values[0]
    if right == len(channel.times):
        return channel.values[-1]
    left = right - 1
    fraction = (time - channel.times[left]) / (channel.times[right] - channel.times[left])
    a, b = channel.values[left], channel.values[right]
    if rotation and sum(x * y for x, y in zip(a, b)) < 0:
        b = tuple(-value for value in b)
    value = tuple(x + (y - x) * fraction for x, y in zip(a, b))
    if rotation:
        length = hypot(*value)
        return tuple(item / length for item in value)
    return value


def trim(clip, start, end, rotation_path):
    """Keep only start..end (seconds) of a clip, so that it can loop."""
    clip.duration_ms = round((end - start) * 1000)
    for channel in clip.channels:
        rotation = channel.path == rotation_path
        start_value = interpolate(channel, start, rotation)
        end_value = interpolate(channel, end, rotation)
        keys = [(time, value) for time, value in zip(channel.times, channel.values)
                if start < time < end]
        channel.times = [0.0, *(time - start for time, _ in keys), end - start]
        channel.values = [start_value, *(value for _, value in keys), end_value]


def write_sleep_model(a3d_tools):
    sys.path.insert(0, str(a3d_tools))
    from a3d_gltf import convert
    from a3d_scene import ANIM_ROTATION, build_container

    source = HANDOFF / "source"
    rig = json.loads((source / "rig.json").read_text())
    sleep = rig["daily_states"]["sleep"]
    scene = convert(HANDOFF / "glb" / "lod2" / "pajamas.glb", clips=["sleep"])
    clip, = scene.clips
    trim(clip, sleep["loop_start"], sleep["loop_end"], ANIM_ROTATION)

    texture, = scene.textures
    manifest = json.loads((source / "manifest.json").read_text())
    patch = manifest["patch"][str(texture.width)]
    x, y, width, height = patch["rect"]
    closed = (source / patch["data"]["closed"]).read_bytes()
    pixels = bytearray(texture.pixels)
    for row in range(height):
        offset = ((y + row) * texture.width + x) * 2
        pixels[offset:offset + width * 2] = closed[row * width * 2:(row + 1) * width * 2]
    texture.pixels = bytes(pixels)
    (OUTPUT / "MilnaSleep.a3d").write_bytes(build_container(scene))


if __name__ == "__main__":
    OUTPUT.mkdir(parents=True, exist_ok=True)
    write_background()
    write_sleep_model(Path.home() / "Workspace" / "rauna-3d-lab" / "a3d" / "tools")
