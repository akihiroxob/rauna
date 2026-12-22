# Milna / Rauna asset handoff (B18.4)

## Source of truth
- Start from this package, not from any B16–B18 patch chain or the experimental C series.
- `source/` is the lossless, authoritative B18.4 renderer asset set. `glb/` and the HTML viewer are generated outputs. Preserve the approved round B-style appearance, 7 outfits, scarf, winter coat with boa trim on by default, 18-bone skeleton, 33 clips, 13 expression patches, and the cat mouth (upper ω, lower U).
- Do not assume a GLB by itself reproduces the viewer. GLB carries the meshes, skeleton, weights, neutral texture, and 33 skeletal animation tracks. Expression patches, mouth, runtime transitions, floor correction, props, and behavior remain separate.
- Keep model-space Z up, -Y forward in canonical source; export GLB using (x,y,z) -> (x,z,-y). Never accidentally apply this transform twice.
- Avoid mass redesign of appearance or behavior. Make focused changes and compare against `reference/approved_B18_4_comparison.png` and the approved offline viewer.

## Workflow
1. Read README.md and docs/FORMAT.md; run `python tools/validate_assets.py` and `node tools/test_viewer.cjs` before modifying.
2. Use `source/rig.json`, `source/props.json`, `source/manifest.json`, raw mesh/weights and textures for changes; GLB is also editable in Blender. The Blender-to-MLN1 round-trip importer is not yet implemented; if editing in Blender, first implement and validate that pipeline or adopt an explicitly documented source-of-truth migration. Do not silently change the master.
3. Rebuild with `python tools/build_viewer.py` and `python tools/export_glb.py`, then validate. Keep runtime and export formats separate. Never overwrite the baseline reference when reviewing a change.
4. A3D format and rendering contracts must be checked in the user's local project before implementing the converter. Do not infer support for skinning, shader mouth, texture patches, root motion or RGB565 from GLB compatibility.
5. Keep runtime memory bounded: share rig/clips, load only active outfit, and measure actual flash partition, PSRAM, frame time, and display resolution on the target board. The PC GLB collection is not intended to be flashed.

## Known next work
- Fix floating window by placing it in a wall/room scene; model persistent object ownership/location (shelf -> hand -> desk -> shelf) for book/notebook/pencil; synchronize the last bite disappearance with mouth contact, not hand lowering.
- Check grip and sleeve/arm collision, foot sliding, page turns, action transitions, daily-life scheduler, room assets.
- Keep the approved B18.3 mouth function when porting. Do not add knee bones unless needed; existing legs were acceptable.
- First prove baseline A3D/ESP32-S3 rendering and animation on a single outfit before expanding the world.

No GitHub changes were made during handoff creation. This package is a local import candidate; the user controls where it is merged.
