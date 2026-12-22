const fs=require('fs'),vm=require('vm'),assert=require('assert');
const html=fs.readFileSync(require('path').join(__dirname,'../Milna_B18_4_viewer.html'),'utf8'),src=html.split('<script>')[1].split('</script>')[0];
const nodes={};function node(id){if(!nodes[id]) nodes[id]={id,dataset:{},style:{},classList:{add(){},remove(){},toggle(){}},events:{},addEventListener(k,v){this.events[k]=v},setPointerCapture(){},setAttribute(){},textContent:'',value:'auto'};return nodes[id]}
const motion=['idle','look','call','happy','sleepy','ear_left','ear_right','curious','relax','pet','wave','cheer','step','reach','walk','stretch','sit','sleep','gaze_scan','shy','surprised','thinking','pleased','notice_hello','approach_friend','invite_pet','thank_pet','read_book','eat_snack','study','draw_picture','window_watch','daily_walk','static'].map(m=>{const n=node('motion_'+m);n.dataset.motion=m;return n});
const angle=[0,30,90,180,270].map(a=>{const n=node('angle_'+a);n.dataset.angle=a;return n});
let drawCalls=0,texCalls=0,matCalls=0,lastPatch=[],lastFaceMatrix,queued;
const gl=new Proxy({getShaderParameter(){return true},getProgramParameter(){return true},getAttribLocation(){return 1},getUniformLocation(p,n){return n},texSubImage2D(...a){texCalls++;assert(a[8].length===a[4]*a[5]);lastPatch=a},texImage2D(...a){assert(a[8].length===a[3]*a[4])},uniformMatrix4fv(loc,t,m){assert((m.length===288||m.length===16)&&m.every(Number.isFinite));if(m.length===288){matCalls++;lastFaceMatrix=Array.from(m)}},drawElements(){drawCalls++}}, {get(o,k){return k in o?o[k]:()=>({})}});
node('view').getContext=()=>gl;node('view').getBoundingClientRect=()=>({width:466,height:466});node('view').width=node('view').height=466;
const root={dataset:{}};
const ctx={console,document:{getElementById:node,querySelectorAll:s=>s==='[data-motion]'?motion:angle,documentElement:root},atob,Uint8Array,Uint16Array,Float32Array,DataView,Math,requestAnimationFrame(f){queued=f;return 1},cancelAnimationFrame(){}};
vm.runInNewContext(src,ctx);assert.equal(root.dataset.ready,'true');assert(!node('status').textContent);node('socialAuto').onclick();node('lifeAuto').onclick();
let ts=1000;for(const m of motion){m.onclick();for(let i=0;i<150;i++){ts+=33;queued(ts);}}
node('pause').onclick();for(const f of ['up','down','shy','surprised','thinking','pleased'])node('expression').onchange({target:{value:f}});node('expression').onchange({target:{value:'happy'}});node('lod2').onclick();node('lod1').onclick();
angle.forEach(a=>a.events.click());node('face').onclick();node('full').onclick();node('spin').onclick();queued(ts+33);node('spin').onclick();node('reset').onclick();node('paw').onclick();assert.equal(node('activity').textContent,'手を振っている');node('reset').onclick();
node('touch').onclick();
const ev=(type,x,y)=>({type,pointerId:1,clientX:x,clientY:y});
const v=node('view');v.events.pointerdown(ev('pointerdown',220,180));v.events.pointermove(ev('pointermove',250,181));
for(let i=0;i<30;i++){ts+=33;queued(ts)}
assert(node('activity').textContent.includes('なでなで'));
v.events.pointerup(ev('pointerup',250,181));assert(node('activity').textContent.includes('ありがとう'));for(let i=0;i<85;i++){ts+=33;queued(ts)}
assert.equal(node('activity').textContent,'いつものミルナ');
v.events.pointerdown(ev('pointerdown',220,180));v.events.pointerup(ev('pointerup',220,180));assert.equal(node('activity').textContent,'気づいて手を振る');
node('rotate').onclick();v.events.pointerdown(ev('pointerdown',210,170));v.events.pointermove(ev('pointermove',270,180));v.events.pointerup(ev('pointerup',270,180));assert.equal(node('activity').textContent,'気づいて手を振る');
node('touch').onclick();v.events.pointerdown(ev('pointerdown',250,200));v.events.pointermove(ev('pointermove',290,200));v.events.pointercancel(ev('pointercancel',290,200));for(let i=0;i<20;i++){ts+=33;queued(ts)}assert.equal(node('activity').textContent,'いつものミルナ');
node('outfit_uniform').onclick();node('lod2').onclick();node('outfit_home').onclick();node('outfit_uniform').onclick();node('lod1').onclick();node('outfit_home').onclick();assert(drawCalls>100&&texCalls>5&&matCalls*2===drawCalls);assert(!node('status').textContent);
for(const n of ['home','outing','dress','pajamas','uniform','uniform_summer','outing_winter']){node('outfit_'+n).onclick();node('lod2').onclick();node('lod1').onclick();node('motion_wave').onclick();for(let i=0;i<15;i++){ts+=33;queued(ts)}}
console.log('JS mock:',drawCalls,'draws;',texCalls,'texture patches;',matCalls,'bone palettes; LOD/motion/face/camera controls OK');
node('outfit_uniform').onclick();node('scarfToggle').onclick();assert(node('scarfToggle').textContent.includes('ON'));node('lod2').onclick();node('lod1').onclick();node('outfit_uniform_summer').onclick();assert(node('scarfToggle').disabled);node('outfit_uniform').onclick();assert(node('scarfToggle').textContent.includes('ON'));node('scarfToggle').onclick();assert(node('scarfToggle').textContent.includes('OFF'));assert(!node('status').textContent);console.log('summer and scarf toggle OK');
node('outfit_outing_winter').onclick();assert(!node('boaToggle').disabled);assert(node('boaToggle').textContent.includes('ON'));node('boaToggle').onclick();assert(node('boaToggle').textContent.includes('OFF'));node('lod2').onclick();node('lod1').onclick();node('boaToggle').onclick();assert(node('boaToggle').textContent.includes('ON'));node('outfit_home').onclick();assert(node('boaToggle').disabled);console.log('collar toggle OK');

for(const n of ['home','outing','dress','pajamas','uniform','uniform_summer','outing_winter']){node('outfit_'+n).onclick();for(const lod of ['lod1','lod2']){node(lod).onclick();for(const m of ['read_book','eat_snack','study','draw_picture','window_watch','daily_walk']){node('motion_'+m).onclick();for(let i=0;i<260;i++){ts+=33;queued(ts)}}}}
assert(!node('status').textContent);console.log('84 wardrobe/LOD/new-action sequences OK');
