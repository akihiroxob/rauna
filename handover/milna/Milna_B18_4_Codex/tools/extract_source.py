#!/usr/bin/env python3
"""Extract the lossless B18.4 source from the approved offline viewer."""
import argparse, base64, hashlib, json, re, shutil, struct
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
KEYS=('RIG','PARTS','PATCH','LIFE_PROPS','SPEED_PROFILES')
def dump(path,obj):
    path.parent.mkdir(parents=True,exist_ok=True);path.write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
def main():
    ap=argparse.ArgumentParser();ap.add_argument('viewer',type=Path);ap.add_argument('--root',type=Path,default=ROOT);a=ap.parse_args();root=a.root;src=root/'source';src.mkdir(parents=True,exist_ok=True)
    raw=a.viewer.read_bytes();s=raw.decode('utf-8');data={};
    for k in KEYS:
        m=re.search(r'const '+k+r'=(.*?);\n',s);assert m,k;data[k]=json.loads(m[1]);s=s.replace(m[0],f'const {k}=__MILNA_{k}__;\n',1)
    dump(src/'rig.json',data['RIG']);dump(src/'props.json',data['LIFE_PROPS']);dump(src/'speed_profiles.json',data['SPEED_PROFILES'])
    parts={};patch={}
    def write(rel,b):
        p=src/rel;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(base64.b64decode(b,validate=True));return rel
    for lod,items in data['PARTS'].items():
        parts[lod]={}
        for k,v in items.items():
            if isinstance(v,dict):parts[lod][k]={t:write(f'meshes/lod{lod}/{k}.{ext}',v[t]) for t,ext in [('mesh','bin'),('weights','weights')]}
            else:parts[lod][k]=write(f'textures/lod{lod}/{k}.rgb565',v)
    for size,p in data['PATCH'].items():
        patch[size]={'rect':p['rect'],'data':{k:write(f'expressions/{size}/{k}.rgb565',v) for k,v in p['data'].items()}}
    dump(src/'manifest.json',{'version':'B18.4','lods':{'1':512,'2':256},'outfits':['home','outing','dress','pajamas','uniform','uniform_summer','outing_winter'],'variant_states':['uniform_scarf','outing_winter_plain'],'default_boa':True,'parts':parts,'patch':patch,'coordinate_system':'right-handed, z up, -y forward','viewer_sha256':hashlib.sha256(raw).hexdigest()})
    (src/'viewer_template.html').write_text(s,encoding='utf-8');
    for k in ('vertex','fragment'):
        m=re.search(r'const '+k+r'=`(.*?)`;',s,re.S);assert m,k;(src/f'{k}.glsl').write_text(m[1],encoding='utf-8')
    print('Extracted',len(data['RIG']['bones']),'bones',len(data['RIG']['clips']),'clips')
if __name__=='__main__':main()
