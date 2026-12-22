"""Run with Blender's bundled Python: blender -b --python tools/export_blend.py -- --lod 1 --outfit home
One .blend per outfit state; all actions are imported from its GLB. Not tested in the creation environment.
"""
import argparse, sys
from pathlib import Path
import bpy
ROOT=Path(__file__).resolve().parents[1]

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--lod',choices=['1','2'],default='1');ap.add_argument('--outfit',default='home');ap.add_argument('--all',action='store_true');ap.add_argument('--output-dir',type=Path,default=ROOT/'blend');args=ap.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    files=sorted((ROOT/'glb').glob('lod*/*.glb')) if args.all else [ROOT/'glb'/f'lod{args.lod}'/f'{args.outfit}.glb']
    for p in files:
        if not p.is_file():raise FileNotFoundError(p)
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=str(p))
        arm=[x for x in bpy.data.objects if x.type=='ARMATURE'];assert len(arm)==1 and len(arm[0].data.bones)==18,'armature import mismatch'
        for a in bpy.data.actions:a.use_fake_user=True
        bpy.ops.file.pack_all()
        out=args.output_dir/p.parent.name/(p.stem+'.blend');out.parent.mkdir(parents=True,exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(out));print('Saved',out,'actions:',len(bpy.data.actions))
if __name__=='__main__':main()
