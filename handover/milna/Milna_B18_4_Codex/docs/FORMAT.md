# B18.4 source format and porting contract

## Binary mesh (MLN1)
Little endian. Header `magic[4]='MLN1', vertex_count:u32, triangle_count:u32, stride:u32=14`. Each packed vertex:

| Offset | Type | Meaning |
|---:|---|---|
| 0 | i16[3] | position / 4096 |
| 6 | i8[3] | normal / 127 (normalize for GLB) |
| 9 | u8 | padding |
| 10 | u16[2] | UV / 65535 |

After vertices: `triangle_count*3` little-endian u16 indices. `*.weights` has 4 bytes per vertex: bone0, bone1, weight0 (0–255), reserved. weight1=255-weight0. Body mesh is outfit-specific (hidden geometry), outfit is separate, both use the same rig. The scarf variant has its own body/outfit/atlas; the plain winter coat shares the trimmed coat geometry. Do not combine clothing states without handling hidden geometry.

## Rig / animation
`rig.json`: bones (name, parent, pivot in absolute rest coordinates), clips (duration, samples), `motion_fps` 30, `daily_states` for sit/sleep loop+exit. Samples include angles (degrees, XYZ Euler with Rz Ry Rx), root x/y/z translation, face, and optional camera/near fields. Missing root x/y/z -> 0. For joint i in canonical Z-up coordinates:

```
L_i = T(pivot_i) * Rz(z) * Ry(y) * Rx(x) * T(-pivot_i)
L_root = T(root_xyz) * L_root
M_i = M_parent * L_i   # or L_i for root
v_skinned = M_b0 * v * w0 + M_b1 * v * w1
```

View sample logic: t is clamped to clip duration (or wrapped for loop); sample index=floor(t*fps), fractional linear interpolation of Euler angles and root positions. GLB uses quaternion keys at equivalent times (fractional final key clipped to duration), and proper bind transforms, so keyframe matrices match but subframe rotational interpolation may differ slightly. See `viewer_template.html` for transitions, action hold, blink, recovery, near and speed logic. Root translation is part of GLB; state machine is not.

## Textures / expressions
RGB565 little endian, row-major as uploaded to WebGL, LOD1 512², LOD2 256². Shader samples `(u, 1-v)`. GLB UV uses `(u, 1-v)` and neutral patch composited into PNG. RGB565 conversion expands 5/6-bit channels to 8-bit using integer scaling. `manifest.json` references all assets and expression rectangle `[x,y,w,h]`; `source/expressions` stores 13 rectangles at each resolution. Reuse across outfit states; do not duplicate into embedded frame textures. Native viewer does sub-image update when expression changes.

## Mouth / floor correction
`vertex.glsl` and `fragment.glsl` are the exact B18.4 shader sources. Mouth shape uses a uniform vec2 (opening, width/shape), local UV-derived geometry displacement on face vertices, and procedural mouth interior colors; not a standard glTF morph or separate jaw bone. Upper ω and lower U preserved. `mouthPose()` in the template maps time/motion to the two scalars. Port both vertex and color components, not only geometry. The outfit pass applies soft floor correction after skinning. GLB intentionally does not fake these functions with a different open-mouth morph; it shows the closed neutral expression. The HTML reference retains them in full.

## Props
`props.json` has six independent vertex-color meshes (book, notebook, drawing, pencil, snack, window), 30-fps tracks for six daily clips, and position/rotation/scale values. Existing renderer tracks and draw logic are in template; see `LIFE_PROPS`, prop renderer and `mouthPose()`. Props are not embedded in character GLBs; their separation is deliberate. Track scaling can currently make snack disappear before/after ideal bite time. For future scenes, prefer explicit object state/attachment semantics and IK over teleporting props.

## GLB coordinate/export details
Right-handed conversion C: (x,y,z)→(x,z,-y), determinant +1. Node local translation = converted (pivot - parent pivot); local rotation = C R C^-1, quaternion xyzw. Inverse bind = T(-C*pivot). Root local translation additionally includes converted root motion. Body and clothing are separate skinned mesh nodes, with 18 shared joints in each GLB. All 33 named clips exported; each clip has 18 rotation tracks + root translation. PBR material and neutral PNG are approximate lighting vs WebGL. Model units are not calibrated meters. Don't flash the 18 PC GLBs to ESP32-S3.

## Validation / limits
`tools/validate_assets.py` reads GLB bytes back, compares each accessor and PNG, names, bind matrices, and all clip keys to source, validates skin matrices against canonical pivot math, and verifies original viewer hash. `tools/test_viewer.cjs` uses a mock WebGL context, not an actual GPU. A Blender import helper is included but Blender is not installed in the creation environment. No A3D or ESP32-S3 run, official Khronos validator, visual GLB playback, full collision checks, or Blender round-trip performed.
