// Each row describes one moving color center in the maximum-effort fill:
// RGB, horizontal origin/amplitude/frequency, vertical origin/amplitude/frequency, pulse.
const field=[
 [.592,.388,.945, .18,.18,.42, .36,.42,.50,.91],
 [.831,.710,.953, .34,.24,.62, .62,.38,.47,1.07],
 [.286,0,.404,    .52,.28,.38, .30,.36,.58,.76],
 [.145,.055,.478, .70,.24,.54, .68,.36,.41,1.18],
 [.592,0,.996,    .88,.16,.74, .36,.40,.64,1.03],
 [.780,.459,.914, .12,.20,.48, .72,.30,.70,.83],
 [.725,.576,1,    .30,.22,.58, .44,.42,.52,1.24],
 [.400,.212,.820, .46,.26,.68, .72,.32,.56,.96],
 [.882,.690,1,    .60,.28,.44, .26,.38,.60,1.11],
 [.498,.345,.957, .76,.22,.50, .54,.40,.66,.72],
 [.659,.275,.910, .92,.15,.70, .66,.30,.46,1.29],
 [.212,.063,.400, .06,.14,.40, .32,.40,.60,.88],
];

function createFill(canvas){
 const gl=canvas.getContext('webgl',{alpha:false,antialias:false,depth:false,stencil:false});
 if(!gl)return null;
 const program=gl.createProgram();
 const colors=field.map(([r,g,b],i)=>`blend(centers[${i}], vec3(${r.toFixed(3)},${g.toFixed(3)},${b.toFixed(3)}), point, sum, weight);`).join('\n');
 const vertex='attribute vec2 position; varying vec2 uv; void main(){uv=position*.5+.5;gl_Position=vec4(position,0.,1.);}';
 const fragment=`precision highp float;
 varying vec2 uv; uniform vec3 centers[12]; uniform float time; uniform vec2 size;
 void blend(vec3 center,vec3 color,vec2 point,inout vec3 sum,inout float weight){
   vec2 delta=(point-center.xy)*vec2(1.55,1.);
   float w=center.z*exp(-12.*dot(delta,delta));sum+=color*w;weight+=w;
 }
 void main(){
   vec2 point=vec2(uv.x,.40+.18*uv.y); vec3 sum=vec3(0.); float weight=0.;
   ${colors}
   vec3 base=pow(mix(vec3(.145,.055,.478),sum/max(.0001,weight),.96),vec3(.9));
   float noise=fract(43758.5453*sin(dot(uv*size*.5+time,vec2(12.9898,78.233))))*2.-1.;
   vec3 tint=.02*vec3(sin(.5*time),cos(.7*time),sin(.6*time));
   gl_FragColor=vec4(pow(max(vec3(0.),base+.012*noise+tint),vec3(.92)),1.);
 }`;
 for(const [kind,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
  const shader=gl.createShader(kind);gl.shaderSource(shader,source);gl.compileShader(shader);
  gl.attachShader(program,shader);gl.deleteShader(shader);
 }
 gl.linkProgram(program);
 if(!gl.getProgramParameter(program,gl.LINK_STATUS)){gl.deleteProgram(program);return null;}
 gl.useProgram(program);
 const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
 gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
 const position=gl.getAttribLocation(program,'position');gl.enableVertexAttribArray(position);gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
 const centers=gl.getUniformLocation(program,'centers[0]'),size=gl.getUniformLocation(program,'size'),time=gl.getUniformLocation(program,'time'),values=new Float32Array(36);
 return seconds=>{
  const width=canvas.clientWidth,height=canvas.clientHeight,dpr=Math.min(devicePixelRatio,2);
  if(canvas.width!==Math.round(width*dpr)||canvas.height!==Math.round(height*dpr)){
   canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
   gl.viewport(0,0,canvas.width,canvas.height);
  }
  field.forEach((row,i)=>{
   const x=i%2?Math.cos:Math.sin,y=i%2?Math.sin:Math.cos,phase=1.25*seconds;
   values[i*3]=row[3]+row[4]*x(phase*row[5]);
   values[i*3+1]=row[6]+row[7]*y(phase*row[8]);
   values[i*3+2]=.7+.3*x(seconds*row[9]);
  });
  gl.uniform3fv(centers,values);gl.uniform2f(size,width,height);gl.uniform1f(time,seconds);gl.drawArrays(gl.TRIANGLES,0,3);
 };
}

export function mountEffortEffects(track,reduceMotion){
 const document=track.ownerDocument,layer=document.createElement('span'),canvas=document.createElement('canvas');
 layer.className='effort-effects';layer.setAttribute('aria-hidden','true');layer.append(canvas);track.prepend(layer);
 const noise=(i,seed)=>{const value=43758.5453*Math.sin((i+1)*12.9898+78.233*seed);return value-Math.floor(value);};
 for(let i=0;i<14;i++){
  const dot=document.createElement('i');
  dot.style.setProperty('--duration',1.9/(.8+.4*noise(i,21))+'s');
  dot.style.setProperty('--delay',(i/14-1)*1.9+'s');
  dot.style.setProperty('--alpha',.4+.6*noise(i,11));dot.style.setProperty('--size',(.5+.45*noise(i,12))*3+'px');
  dot.style.top=12+76*noise(i,23)+'%';layer.append(dot);
 }
 let visible=false,max=false,frame=0,draw,start=0;
 function tick(now){
  frame=0;draw?.(reduceMotion()?0:(now-start)/1000);
  if(draw&&!reduceMotion())frame=requestAnimationFrame(tick);
 }
 function sync(){
  cancelAnimationFrame(frame);frame=0;
  if(!visible||!max||document.hidden)return;
  if(draw===undefined)draw=createFill(canvas);
  if(draw){if(!start)start=performance.now();tick(performance.now());}
  canvas.hidden=!draw;
 }
 const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync();});
 observer.observe(track);document.addEventListener('visibilitychange',sync);
 new ResizeObserver(()=>{if(max&&visible&&reduceMotion())sync();}).observe(track);
 new MutationObserver(sync).observe(document.documentElement,{attributes:true,attributeFilter:['data-reduced-motion']});
 canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();draw=null;canvas.hidden=true;sync();});
 canvas.addEventListener('webglcontextrestored',()=>{draw=undefined;sync();});
 return (active,enteredByUser)=>{
  if(max===active)return;
  max=active;start=0;sync();
  if(!max||!enteredByUser||reduceMotion())return;
  const thumb=track.querySelector('.effort-thumb');
  for(let i=0;i<16;i++){
   const dot=document.createElement('b');dot.className='effort-burst';thumb.append(dot);
   const angle=Math.PI*2*i/16,radius=24+12*noise(i,8);
   const flight=dot.animate([{opacity:0,transform:'scale(.2)'},{offset:.18,opacity:1},{opacity:0,transform:`translate(${Math.cos(angle)*radius}px,${Math.sin(angle)*radius}px) scale(.55)`}],{duration:620,easing:'cubic-bezier(.25,1,.5,1)'});
   flight.onfinish=flight.oncancel=()=>dot.remove();
  }
 };
}
