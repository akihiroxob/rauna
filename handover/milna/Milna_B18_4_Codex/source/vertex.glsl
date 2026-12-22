attribute vec3 p;attribute vec3 n;attribute vec2 uv;attribute vec3 skin;uniform mat4 bones[18];uniform mediump float garmentPass;uniform mediump vec2 mouth;uniform vec4 camera;uniform vec2 sc;uniform vec3 target;varying vec2 vuv;varying float light;
mat4 pick(float i){if(i<0.5)return bones[0];if(i<1.5)return bones[1];if(i<2.5)return bones[2];if(i<3.5)return bones[3];if(i<4.5)return bones[4];if(i<5.5)return bones[5];if(i<6.5)return bones[6];if(i<7.5)return bones[7];if(i<8.5)return bones[8];if(i<9.5)return bones[9];if(i<10.5)return bones[10];if(i<11.5)return bones[11];if(i<12.5)return bones[12];if(i<13.5)return bones[13];if(i<14.5)return bones[14];if(i<15.5)return bones[15];if(i<16.5)return bones[16];return bones[17];}

float mouthX(vec2 t){return abs(t.x-.5)/.030;}
float mouthTop(float q){return .334+.014*sin(3.14159265*clamp(q,0.,1.))-.005*q;}
float mouthGap(float q,vec2 m){
 float top=mouthTop(q), arc=pow(max(0.,1.-q*q),mix(.78,.48,m.y));
 float legacy=m.x*max(0.,.329+.061*arc-top);
 float bottom=.329+(.005+.056*m.x)*arc;
 return mix(legacy,max(0.,bottom-top),smoothstep(.16,.42,m.x));
}
float mouthY(vec2 t,vec2 m){float q=mouthX(t);return (t.y-mouthTop(q))/max(.0004,mouthGap(q,m));}
float mouthBlend(vec2 m){return smoothstep(.008,.12,m.x);}
float mouthEdge(vec2 t,vec2 m){float q=mouthX(t),top=mouthTop(q),bot=top+mouthGap(q,m);return (1.-smoothstep(.94,1.01,q))*smoothstep(top-.0012,top+.0012,t.y)*(1.-smoothstep(bot-.0015,bot+.0015,t.y));}
void main(){mat4 A=pick(skin.x);mat4 B=pick(skin.y);vec3 mp=p;vec2 t=vec2(uv.x,1.-uv.y);if(garmentPass<.5 && p.z>1.8 && p.y<-.35){float q=mouthX(t),y=mouthY(t,mouth),top=mouthTop(q);float gate=(1.-smoothstep(.85,1.3,q))*smoothstep(top+.001,top+.009,t.y)*(1.-smoothstep(.382,.407,t.y));float bowl=mouthEdge(t,mouth)*sin(3.14159265*clamp(y,0.,1.));mp.y+=.088*mouth.x*bowl;mp.z-=.053*mouth.x*gate;vec2 tc=vec2((t.x-.5)/.017,(y-.76)/.22);float tongue=exp(-dot(tc,tc));mp.y-=.028*mouth.x*tongue*bowl;}vec3 pp=(A*vec4(mp,1.0)*skin.z+B*vec4(mp,1.0)*(1.0-skin.z)).xyz;vec3 nn=normalize((A*vec4(n,0.0)*skin.z+B*vec4(n,0.0)*(1.0-skin.z)).xyz);if(garmentPass>0.5){float d=pp.z-0.008;if(d<0.012){pp.z=d<=-0.012?0.008:0.008+(d+0.012)*(d+0.012)/0.048;}}vec3 q=pp-target;float sa=camera.x,ca=camera.y,se=camera.z,ce=camera.w;
float x=ca*q.x+sa*q.y;float y=-sa*se*q.x+ca*se*q.y+ce*q.z;float z=-sa*ce*q.x+ca*ce*q.y-se*q.z;
gl_Position=vec4(x*sc.x,y*sc.y,z/5.0,1.0);
vuv=vec2(uv.x,1.0-uv.y);float ambient=mix(.73,.81,smoothstep(1.63,1.70,p.z));light=ambient+(1.0-ambient)*max(0.0,dot(nn,normalize(vec3(-.316,-.691,.652))));}