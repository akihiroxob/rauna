#!/usr/bin/env python3
"""Read exported GLBs back and check geometry, textures, all clip keys and bind/pose matrices."""
import hashlib, io,json,struct,sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.spatial.transform import Rotation
from export_glb import C,decode_mesh,png565,sampled,ROOT
from build_viewer import build

def read_glb(path):
    raw=path.read_bytes();magic,ver,n=struct.unpack_from('<4sII',raw);assert (magic,ver,n)==(b'glTF',2,len(raw));jl,jt=struct.unpack_from('<I4s',raw,12);assert jt==b'JSON';j=json.loads(raw[20:20+jl]);bl,bt=struct.unpack_from('<I4s',raw,20+jl);assert bt==b'BIN\0';b=raw[28+jl:];assert len(b)==bl==j['buffers'][0]['byteLength'];
    def view(i):
        v=j['bufferViews'][i];o=v.get('byteOffset',0);assert o%4==0 and o+v['byteLength']<=len(b);return b[o:o+v['byteLength']]
    def acc(i):
        a=j['accessors'][i];n={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4,'MAT4':16}[a['type']];dt={5121:'u1',5123:'<u2',5126:'<f4'}[a['componentType']];v=np.frombuffer(view(a['bufferView']),dt,count=a['count']*n,offset=a.get('byteOffset',0));return v if n==1 else v.reshape(-1,n)
    return j,view,acc

def main():
    src=ROOT/'source';r=json.loads((src/'rig.json').read_text());m=json.loads((src/'manifest.json').read_text());assert len(r['bones'])==18 and len(r['clips'])==33
    b=build().encode('utf-8');assert b==(ROOT/'Milna_B18_4_viewer.html').read_bytes();sha=hashlib.sha256(b).hexdigest();print('Viewer SHA256',sha,'original match',sha==m['viewer_sha256']);pv=np.array([x['pivot'] for x in r['bones']]);parents=[x['parent'] for x in r['bones']];report={'viewer_sha256':sha,'matches_original_viewer':sha==m['viewer_sha256'],'bones':18,'clips':33,'files':[],'max_rotation_matrix_error':0.,'max_skin_matrix_error':0.}
    for lod in m['lods']:
        for state in m['outfits']+m['variant_states']:
            path=ROOT/'glb'/f'lod{lod}'/f'{state}.glb';j,view,acc=read_glb(path);assert len(j['animations'])==33 and [a['name'] for a in j['animations']]==list(r['clips']);assert len(j['skins'][0]['joints'])==18 and [j['nodes'][i]['name'] for i in range(18)]==[x['name'] for x in r['bones']];assert j['skins'][0]['joints']==list(range(18));ib=acc(j['skins'][0]['inverseBindMatrices']).reshape(18,4,4).transpose(0,2,1);assert np.max(np.abs(ib[:,:3,3]+pv@C.T))<1e-6;geom='outing_winter' if state=='outing_winter_plain' else state;tri=vert=0
            for i,kind in enumerate(['body','outfit']):
                p=m['parts'][lod][kind+'_'+geom];a=decode_mesh(src/p['mesh'],src/p['weights']);pr=j['meshes'][i]['primitives'][0];assert j['nodes'][18+i]['skin']==0
                for k,v in zip(['POSITION','NORMAL','TEXCOORD_0','JOINTS_0','WEIGHTS_0'],a[:5]):assert np.array_equal(acc(pr['attributes'][k]),v), (state,k)
                assert np.array_equal(acc(pr['indices']),a[5]);assert np.max(np.abs(a[4].sum(axis=1)-1))<1e-6;tri+=len(a[5])//3;vert+=len(a[0]);
            assert np.array_equal(np.array(Image.open(io.BytesIO(view(j['images'][0]['bufferView'])))),np.array(Image.open(io.BytesIO(png565(src,m,lod,state)))))
            for a in j['animations']:
                clip=r['clips'][a['name']];t,ang,root=sampled(clip,r['motion_fps']);rr=Rotation.from_euler('xyz',ang.reshape(-1,3),degrees=True).as_matrix().reshape(len(t),18,3,3);assert len(a['channels'])==19;local=np.repeat(np.eye(4)[None,None],len(t)*18,axis=0).reshape(len(t),18,4,4);ref=local.copy()
                for ch in a['channels']:
                    sm=a['samplers'][ch['sampler']];assert np.array_equal(acc(sm['input']),t) and np.all(np.diff(t)>0);v=acc(sm['output']);i=ch['target']['node'];
                    if ch['target']['path']=='rotation':
                        assert np.max(np.abs(np.linalg.norm(v,axis=-1)-1))<1e-6;rot=Rotation.from_quat(v).as_matrix();e=float(np.max(np.abs(rot-C@rr[:,i]@C.T)));report['max_rotation_matrix_error']=max(report['max_rotation_matrix_error'],e);assert e<1e-6;local[:,i,:3,:3]=rot;local[:,i,:3,3]=j['nodes'][i]['translation']
                    else:assert i==0 and np.allclose(v,(root+pv[0])@C.T,atol=1e-6);rt=v
                local[:,0,:3,3]=rt
                # Independently reconstruct original viewer local transforms about absolute pivots.
                for i in range(18):
                    ref[:,i,:3,:3]=rr[:,i];ref[:,i,:3,3]=pv[i]-np.einsum('tij,j->ti',rr[:,i],pv[i]);
                    if i==0:ref[:,i,:3,3]+=root
                    else:ref[:,i]=ref[:,parents[i]]@ref[:,i];local[:,i]=local[:,parents[i]]@local[:,i]
                skin=local@ib;cc=np.eye(4);cc[:3,:3]=C;err=float(np.max(np.abs(skin-cc@ref@cc.T)));report['max_skin_matrix_error']=max(report['max_skin_matrix_error'],err);assert err<1e-5,(a['name'],err)
            report['files'].append({'file':str(path.relative_to(ROOT)),'triangles':tri,'vertices':vert,'bytes':path.stat().st_size,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()});print(path.name,lod,tri,'triangles, 33 clips OK')
    report['glb_count']=len(report['files']);report['keyframe_check']='all exported skeletal keys, root translations, skin matrices; not visual/interpolation or official glTF validator';(ROOT/'docs/validation.json').write_text(json.dumps(report,indent=2)+'\n');print('max skin matrix error',report['max_skin_matrix_error'])
if __name__=='__main__':main()
