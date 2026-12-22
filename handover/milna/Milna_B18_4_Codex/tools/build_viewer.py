#!/usr/bin/env python3
"""Rebuild offline viewer from canonical source. GLSL files override template shaders."""
import base64,json,re,argparse
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def build(root=ROOT):
    src=root/'source';read=lambda n:json.loads((src/n).read_text());m=read('manifest.json');b64=lambda n:base64.b64encode((src/n).read_bytes()).decode('ascii')
    parts={l:{k:({t:b64(p) for t,p in v.items()} if isinstance(v,dict) else b64(v)) for k,v in items.items()} for l,items in m['parts'].items()}
    patch={l:{'rect':p['rect'],'data':{k:b64(v) for k,v in p['data'].items()}} for l,p in m['patch'].items()}
    data={'RIG':read('rig.json'),'PARTS':parts,'PATCH':patch,'LIFE_PROPS':read('props.json'),'SPEED_PROFILES':read('speed_profiles.json')};s=(src/'viewer_template.html').read_text()
    for k,v in data.items():s=s.replace('__MILNA_'+k+'__',json.dumps(v,separators=(',',':'),ensure_ascii=False),1)
    for k in ('vertex','fragment'):
        s,n=re.subn(r'const '+k+r'=`(.*?)`;',lambda m:'const '+k+'=`'+(src/f'{k}.glsl').read_text()+'`;',s,count=1,flags=re.S);assert n==1
    return s
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--output',type=Path,default=ROOT/'Milna_B18_4_viewer.html');a=p.parse_args();a.output.write_text(build(),encoding='utf-8');print(a.output)
