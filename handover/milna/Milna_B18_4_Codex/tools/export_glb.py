#!/usr/bin/env python3
"""Export standard glTF 2.0 binary with 18 joints and all 33 skeletal clips.
Reference renderer's expression patches, mouth GLSL and prop/state tracks remain external.
"""
import argparse, io, json, struct
from pathlib import Path
import numpy as np
from scipy.spatial.transform import Rotation
from PIL import Image
ROOT=Path(__file__).resolve().parents[1]
C=np.array([[1,0,0],[0,0,1],[0,-1,0]],dtype=np.float64) # z-up -> y-up
DT=np.dtype([('p','<i2',(3,)),('n','i1',(3,)),('pad','u1'),('uv','<u2',(2,))])

def decode_mesh(p,w):
    b=p.read_bytes();magic,V,T,S=struct.unpack_from('<4sIII',b);assert magic==b'MLN1' and S==14 and len(b)==16+V*14+T*6
    a=np.frombuffer(b,DT,V,16);idx=np.frombuffer(b,'<u2',T*3,16+V*14);assert idx.max()<V
    ws=np.frombuffer(w.read_bytes(),np.uint8).reshape(V,4);assert (ws[:,:2]<18).all()
    pos=a['p'].astype(np.float64)/4096;norm=a['n'].astype(np.float64)/127
    uv=a['uv'].astype(np.float64)/65535;uv[:,1]=1-uv[:,1]
    joints=np.zeros((V,4),np.uint8);joints[:,:2]=ws[:,:2]
    weights=np.zeros((V,4),np.float32);weights[:,0]=ws[:,2]/255;weights[:,1]=1-weights[:,0]
    norm=norm@C.T;length=np.linalg.norm(norm,axis=1);norm[length<1e-8]=[0,1,0];norm/=np.linalg.norm(norm,axis=1)[:,None]
    return (pos@C.T).astype('<f4'),norm.astype('<f4'),uv.astype('<f4'),joints,weights,idx

def png565(src,m,lod,state):
    sz=m['lods'][lod];parts=m['parts'][lod];tx=np.frombuffer((src/parts['atlas_'+state]).read_bytes(),'<u2').reshape(sz,sz).copy()
    p=m['patch'][str(sz)];x,y,w,h=p['rect'];tx[y:y+h,x:x+w]=np.frombuffer((src/p['data']['neutral']).read_bytes(),'<u2').reshape(h,w)
    rgb=np.stack([((tx>>11)&31)*255//31,((tx>>5)&63)*255//63,(tx&31)*255//31],axis=-1).astype('u1');buf=io.BytesIO();Image.fromarray(rgb).save(buf,format='PNG');return buf.getvalue()

class GLB:
    def __init__(self):
        self.b=bytearray();self.j={'asset':{'version':'2.0','generator':'Milna B18.4 integrated export','extras':{'runtime':'See source/rig.json, props.json, expressions and GLSL; this is skeletal preview/editing GLB, not full viewer.'}},'scene':0,'scenes':[],'nodes':[],'skins':[],'meshes':[],'materials':[],'images':[],'textures':[],'samplers':[],'animations':[],'accessors':[],'bufferViews':[],'buffers':[]}
    def view(self,b,target=None):
        self.b.extend(b'\0'*(-len(self.b)%4));start=len(self.b);self.b.extend(b);d={'buffer':0,'byteOffset':start,'byteLength':len(b)}
        if target:d['target']=target
        self.j['bufferViews'].append(d);return len(self.j['bufferViews'])-1
    def acc(self,a,typ,ct=5126,target=None,bounds=False):
        a=np.ascontiguousarray(a);v=self.view(a.tobytes(),target);d={'bufferView':v,'componentType':ct,'count':len(a),'type':typ}
        if bounds:d['min']=np.atleast_1d(a.min(axis=0)).tolist();d['max']=np.atleast_1d(a.max(axis=0)).tolist()
        self.j['accessors'].append(d);return len(self.j['accessors'])-1
    def save(self,p):
        self.b.extend(b'\0'*(-len(self.b)%4));self.j['buffers']=[{'byteLength':len(self.b)}];j=json.dumps(self.j,separators=(',',':'),ensure_ascii=False).encode();j+=b' '*(-len(j)%4)
        p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(struct.pack('<4sII',b'glTF',2,12+8+len(j)+8+len(self.b))+struct.pack('<I4s',len(j),b'JSON')+j+struct.pack('<I4s',len(self.b),b'BIN\0')+self.b)

def sampled(c,fps):
    # Match clamped viewer sample time, including fractional final frame for sit/sleep.
    n=len(c['samples']);t=np.arange(n,dtype=np.float64)/fps;t=t[t<c['duration']-1e-8];t=np.r_[t,c['duration']];x=t*fps;i=np.minimum(np.floor(x+1e-9).astype(int),n-1);j=np.minimum(i+1,n-1);u=np.clip(x-i,0,1)
    angles=np.array([p['angles'] for p in c['samples']]);root=np.array([[p.get(k,0) for k in 'xyz'] for p in c['samples']]);
    return t.astype('<f4'),angles[i]*(1-u[:,None,None])+angles[j]*u[:,None,None],root[i]*(1-u[:,None])+root[j]*u[:,None]

def export(src,m,rig,lod,state,p):
    g=GLB();j=g.j;bones=rig['bones'];assert len(bones)==18;pv=np.array([b['pivot'] for b in bones]);parents=[b['parent'] for b in bones]
    for i,b in enumerate(bones):
        tr=(pv[i]-(pv[parents[i]] if parents[i]>=0 else 0))@C.T;n={'name':b['name'],'translation':tr.tolist()};children=[k for k,v in enumerate(parents) if v==i]
        if children:n['children']=children
        j['nodes'].append(n)
    ib=np.repeat(np.eye(4,dtype='<f4')[None],18,axis=0);ib[:,:3,3]=-(pv@C.T);j['skins']=[{'name':'Milna_18_bones','joints':list(range(18)),'skeleton':0,'inverseBindMatrices':g.acc(ib.transpose(0,2,1).reshape(18,16),'MAT4')}]
    j['samplers']=[{'magFilter':9729,'minFilter':9729,'wrapS':33071,'wrapT':33071}];j['images']=[{'name':'neutral_rgb565_atlas','mimeType':'image/png','bufferView':g.view(png565(src,m,lod,state))}];j['textures']=[{'source':0,'sampler':0}];j['materials']=[{'name':'Milna_'+state,'pbrMetallicRoughness':{'baseColorTexture':{'index':0},'metallicFactor':0,'roughnessFactor':1},'doubleSided':True}]
    parts=m['parts'][lod];geom='outing_winter' if state=='outing_winter_plain' else state
    for kind in ('body','outfit'):
        part=parts[kind+'_'+geom];pos,norm,uv,joints,weights,idx=decode_mesh(src/part['mesh'],src/part['weights']);attrs={}
        for name,a,typ,ct in [('POSITION',pos,'VEC3',5126),('NORMAL',norm,'VEC3',5126),('TEXCOORD_0',uv,'VEC2',5126),('JOINTS_0',joints,'VEC4',5121),('WEIGHTS_0',weights,'VEC4',5126)]:attrs[name]=g.acc(a,typ,ct,34962,name=='POSITION')
        j['meshes'].append({'name':kind+'_'+geom,'primitives':[{'attributes':attrs,'indices':g.acc(idx,'SCALAR',5123,34963),'material':0,'mode':4}]});j['nodes'].append({'name':kind+'_'+geom,'mesh':len(j['meshes'])-1,'skin':0})
    j['scenes']=[{'name':state,'nodes':[0,18,19]}]
    for name,clip in rig['clips'].items():
        t,ang,root=sampled(clip,rig['motion_fps']);ti=g.acc(t,'SCALAR',bounds=True);R=Rotation.from_euler('xyz',ang.reshape(-1,3),degrees=True).as_matrix().reshape(len(t),18,3,3);q=Rotation.from_matrix((C@R@C.T).reshape(-1,3,3)).as_quat().reshape(len(t),18,4)
        for k in range(1,len(t)):
            q[k,np.sum(q[k-1]*q[k],axis=-1)<0]*=-1
        a={'name':name,'samplers':[],'channels':[],'extras':{'duration':clip['duration'],'face_and_state_tracks':'source/rig.json'}}
        for i in range(18):
            a['samplers'].append({'input':ti,'output':g.acc(q[:,i,:].astype('<f4'),'VEC4'),'interpolation':'LINEAR'});a['channels'].append({'sampler':i,'target':{'node':i,'path':'rotation'}})
        a['samplers'].append({'input':ti,'output':g.acc(((root+pv[0])@C.T).astype('<f4'),'VEC3'),'interpolation':'LINEAR'});a['channels'].append({'sampler':18,'target':{'node':0,'path':'translation'}});j['animations'].append(a)
    g.save(p)

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--out',type=Path,default=ROOT/'glb');a=ap.parse_args();src=ROOT/'source';m=json.loads((src/'manifest.json').read_text());rig=json.loads((src/'rig.json').read_text());
    for lod in m['lods']:
        for state in m['outfits']+m['variant_states']:
            p=a.out/f'lod{lod}'/f'{state}.glb';export(src,m,rig,lod,state,p);print(p.relative_to(a.out),p.stat().st_size)
if __name__=='__main__':main()
