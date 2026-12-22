precision mediump float;uniform sampler2D atlas;uniform mediump vec2 mouth;uniform mediump float garmentPass;varying vec2 vuv;varying float light;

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
void main(){vec3 col=texture2D(atlas,vuv).rgb;float b=mouthBlend(mouth);if(garmentPass<.5 && vuv.y>.315 && vuv.y<.42 && abs(vuv.x-.5)<.055){float y=mouthY(vuv,mouth);float edge=mouthEdge(vuv,mouth);vec3 inside=mix(vec3(.16,.071,.072),vec3(.37,.13,.14),smoothstep(.12,.95,y));float tongue=1.-smoothstep(.80,1.04,length(vec2((vuv.x-.5)/.017,(y-.83)/.30)));inside=mix(inside,mix(vec3(.64,.25,.28),vec3(.86,.46,.45),smoothstep(.50,.95,y)),tongue);inside=mix(inside,vec3(.33,.14,.13),smoothstep(.87,1.,y));col=mix(col,inside,edge*b);}gl_FragColor=vec4(col*light,1.0);}