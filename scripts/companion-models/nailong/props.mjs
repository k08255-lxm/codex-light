import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { clone as cloneRig } from 'three/addons/utils/SkeletonUtils.js';

const palette = new Map();
function material(color) {
  if (!palette.has(color)) palette.set(color, new T.MeshStandardMaterial({ color, roughness: 0.76 }));
  return palette.get(color);
}
function box(parent, w, h, d, radius, color, x, y, z) {
  const mesh = new T.Mesh(new RoundedBoxGeometry(w, h, d, 4, radius), material(color));
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}
function cylinder(parent, top, bottom, height, color, y) {
  const mesh = new T.Mesh(new T.CylinderGeometry(top, bottom, height, 24), material(color));
  mesh.position.y = y;
  parent.add(mesh);
}
function line(parent, from, to, width, color) {
  const a = new T.Vector3(...from),
    b = new T.Vector3(...to),
    delta = b.clone().sub(a);
  const m = new T.Mesh(new T.CylinderGeometry(width, width, delta.length(), 12), material(color));
  m.position.copy(a).lerp(b, 0.5);
  m.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), delta.normalize());
  parent.add(m);
}

// A horizontal slab with independent plan corners and a small edge bevel.
// Its local origin is the centre of the upper surface.
function slab(parent, width, depth, thickness, radius, bevel, color, y=0) {
  const x=width/2-bevel,z=depth/2-bevel,r=radius-bevel;
  const outline=new T.Shape();
  outline.moveTo(-x+r,-z);outline.lineTo(x-r,-z);outline.quadraticCurveTo(x,-z,x,-z+r);
  outline.lineTo(x,z-r);outline.quadraticCurveTo(x,z,x-r,z);
  outline.lineTo(-x+r,z);outline.quadraticCurveTo(-x,z,-x,z-r);
  outline.lineTo(-x,-z+r);outline.quadraticCurveTo(-x,-z,-x+r,-z);
  const g=new T.ExtrudeGeometry(outline,{depth:thickness-2*bevel,bevelEnabled:true,
    bevelSegments:4,bevelSize:bevel,bevelThickness:bevel,curveSegments:10});
  g.rotateX(-Math.PI/2);g.translate(0,y-thickness+bevel,0);
  const mesh=new T.Mesh(g,material(color));parent.add(mesh);return mesh;
}

const leafWidth=.54, leafDepth=.71;
function paperHeight(x) {
  const u=Math.min(1,Math.abs(x)/leafWidth);
  return .052+.043*Math.exp(-(((u-.20)/.28)**2))-.014*Math.exp(-((u/.065)**2))-.009*u;
}
function leafMaterial(side){
  const paper=document.createElement('canvas');paper.width=320;paper.height=384;
  const ink=paper.getContext('2d');ink.fillStyle=side<0?'#fff3d8':'#fff6df';ink.fillRect(0,0,320,384);
  const gutter=ink.createLinearGradient(side<0?320:0,0,side<0?277:43,0);
  gutter.addColorStop(0,'rgba(126,97,62,.19)');gutter.addColorStop(1,'rgba(126,97,62,0)');
  ink.fillStyle=gutter;ink.fillRect(0,0,320,384);
  ink.strokeStyle='#d8caaf';ink.lineWidth=3.7;
  for(const y of [107,163,219,275]){
    ink.beginPath();ink.moveTo(33,y);ink.lineTo(285,y);ink.stroke();
  }
  if(side<0){
    ink.strokeStyle='#937d67';ink.lineWidth=5;ink.lineCap='round';ink.lineJoin='round';
    for(const [x,y,w] of [[39,100,70],[121,99,50],[39,156,84]]){
      ink.beginPath();ink.moveTo(x,y);
      ink.bezierCurveTo(x+w*.19,y-7,x+w*.2,y+3,x+w*.35,y-1);
      ink.bezierCurveTo(x+w*.62,y-6,x+w*.72,y+2,x+w,y-3);ink.stroke();
    }
  }
  const map=new T.CanvasTexture(paper);map.colorSpace=T.SRGBColorSpace;map.anisotropy=4;
  return new T.MeshStandardMaterial({map,color:new T.Color().setRGB(.70,.80,.90),roughness:.98,side:T.DoubleSide});
}
function deskShadow(parent,width,depth){
  const canvas=document.createElement('canvas');canvas.width=192;canvas.height=128;
  const ctx=canvas.getContext('2d');ctx.filter='blur(4px)';ctx.fillStyle='rgba(102,69,43,.28)';
  ctx.beginPath();ctx.roundRect(10,9,172,110,8);ctx.fill();
  const map=new T.CanvasTexture(canvas);map.colorSpace=T.SRGBColorSpace;
  const shade=new T.Mesh(new T.PlaneGeometry(width+.13,depth+.11),
    new T.MeshBasicMaterial({map,transparent:true,depthWrite:false}));
  shade.rotation.x=-Math.PI/2;shade.position.set(.008,.0007,.009);parent.add(shade);
}
function openBook(book) {
  deskShadow(book,1.15,.77);
  slab(book,1.15,.77,.019,.046,.005,'#a68a70',.019);
  for(const side of [-1,1]){
    const stack=box(book,leafWidth,.023,leafDepth,.010,'#ecdbb8',side*leafWidth/2,.0305,0);
    stack.name=side<0?'LeftPageEdges':'RightPageEdges';
    const positions=[],uv=[],indices=[],across=32,along=18;
    for(let j=0;j<=along;j++)for(let i=0;i<=across;i++){
      const u=i/across,v=j/along,z=(v-.5)*leafDepth;
      const corner=Math.max(0,(Math.abs(v-.5)-.435)/.065);
      const x=side*u*(leafWidth-.032*corner*corner);
      positions.push(x,paperHeight(x),z);uv.push(side<0?1-u:u,1-v);
      if(i<across&&j<along){
        const a=j*(across+1)+i,b=a+across+1;
        if(side>0)indices.push(a,b,a+1,a+1,b,b+1);else indices.push(a,a+1,b,a+1,b+1,b);
      }
    }
    const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(positions,3));
    g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));g.setIndex(indices);g.computeVertexNormals();
    book.add(new T.Mesh(g,leafMaterial(side)));
  }
  return (x,z)=>book.localToWorld(new T.Vector3(x,paperHeight(x),z));
}

export function makeProps(model, upright) {
  const moving = [];
  function group(name, parent = model) {
    const g = new T.Group();
    g.name = name;
    parent.add(g);
    moving.push(g);
    return g;
  }
  const desk = group('WritingDesk');
  slab(desk,1.82,1.04,.084,.135,.018,'#c6a584');
  for(const x of [-.741,.741])for(const z of [-.354,.354]){
    const foot=new T.Mesh(new T.LatheGeometry([
      new T.Vector2(0,0),new T.Vector2(.046,0),new T.Vector2(.054,.012),
      new T.Vector2(.068,.98),new T.Vector2(.069,1.023),new T.Vector2(0,1.023),
    ],32),material('#c09e7b'));
    foot.position.set(x,-1.095,z);desk.add(foot);
  }
  const book = group('FieldNotes',desk);
  const paperPoint=openBook(book);
  const pencil = group('CedarPencil');
  cylinder(pencil, 0.047, 0.047, 0.54, '#568a7b', 0.07);
  cylinder(pencil, 0.047, 0.047, 0.07, '#d7c39a', 0.374);
  cylinder(pencil, 0.044, 0.046, 0.08, '#d68d75', 0.433);
  cylinder(pencil, 0.047, 0.01, 0.126, '#e6be90', -0.263);
  cylinder(pencil, 0.012, 0, 0.038, '#423e39', -0.342);

  const consoleBase=group('TerminalBase',desk);
  deskShadow(consoleBase,1.47,.77);
  const terminal=new T.Group();terminal.name='PocketTerminal';consoleBase.add(terminal);
  const incline=.33,halfThickness=.0925;
  terminal.rotation.x=incline-Math.PI/2;
  terminal.position.y=.425*Math.sin(incline)+halfThickness*Math.cos(incline);
  const standHeight=.66*Math.sin(incline);
  box(consoleBase,1.15,standHeight,.12,.028,'#748277',0,standHeight/2,-.27);
  box(terminal, 1.48, 0.85, 0.185, 0.12, '#647c71', 0, 0, 0);
  box(terminal, 1.36, 0.742, 0.06, 0.075, '#a1a58b', 0, 0.012, 0.098);
  box(terminal, 0.82, 0.476, 0.043, 0.047, '#3e5047', -0.174, 0.101, 0.146);
  box(terminal, 0.744, 0.41, 0.018, 0.028, '#536f60', -0.174, 0.101, 0.174);
  line(terminal, [-0.435, 0.185, 0.191], [-0.377, 0.138, 0.191], 0.011, '#c6daad');
  line(terminal, [-0.377, 0.138, 0.191], [-0.435, 0.09, 0.191], 0.011, '#c6daad');
  const cursor = group('TerminalCursor', terminal);
  box(cursor, 0.1, 0.018, 0.009, 0.004, '#d6e9ba', 0, 0, 0);
  cursor.position.set(-0.296, 0.084, 0.19);
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 2; col++) {
      box(
        terminal,
        0.123,
        0.106,
        0.053,
        0.028,
        row === 0 ? '#e6ba7f' : '#718576',
        0.354 + col * 0.15,
        0.214 - row * 0.148,
        0.158
      );
    }
  for (let i = 0; i < 5; i++)
    box(terminal, 0.116, 0.04, 0.026, 0.012, '#879681', -0.486 + i * 0.152, -0.235, 0.155);

  const board = group('ReviewClipboard');
  box(board, 1.0, 1.18, 0.103, 0.082, '#6f8b76', 0, 0, 0);
  box(board, 0.835, 1.0, 0.041, 0.044, '#f7e9c9', 0, -0.017, 0.069);
  box(board, 0.32, 0.137, 0.055, 0.035, '#bb9362', 0, 0.46, 0.109);
  for (let i = 0; i < 3; i++) {
    const y = 0.243 - i * 0.209;
    box(board, 0.11, 0.104, 0.018, 0.013, '#74927d', -0.248, y, 0.104);
    box(board, 0.072, 0.066, 0.02, 0.008, '#f7e9c9', -0.248, y, 0.114);
    box(board, i === 1 ? 0.25 : 0.33, 0.02, 0.012, 0.007, '#a6aa8e', 0.079, y, 0.105);
  }
  const crew = group('AssistantPair');
  const helpers = [],
    helperJoints = [];
  for (const [prefix, side] of [
    ['LeftHelper', -1],
    ['RightHelper', 1],
  ]) {
    const helper = cloneRig(upright);
    helper.traverse((node) => {
      if (node.name) node.name = prefix + '_' + node.name;
    });
    helper.name = prefix;
    crew.add(helper);
    moving.push(helper);
    helpers.push(helper);
    const shoulder = helper.getObjectByName(prefix + '_' + (side < 0 ? 'RightShoulder' : 'LeftShoulder'));
    const elbow = helper.getObjectByName(prefix + '_' + (side < 0 ? 'RightElbow' : 'LeftElbow'));
    const head = helper.getObjectByName(prefix + '_Head');
    helperJoints.push({ shoulder, elbow, head });
  }
  const roots = [desk, book, pencil, consoleBase, board, crew];
  const hide = () => {
    for (const item of roots) {
      item.position.set(0, 0, 0);
      item.quaternion.identity();
      item.scale.setScalar(0);
    }
    for (const helper of helpers) {
      helper.position.set(0, 0, 0);
      helper.quaternion.identity();
      helper.scale.setScalar(1);
    }
    for (const { head, shoulder, elbow } of helperJoints) {
      head.quaternion.identity();
      shoulder.quaternion.identity();
      elbow.quaternion.identity();
    }
    cursor.scale.setScalar(1);
  };
  hide();
  return {desk,book,paperPoint,pencil,consoleBase,terminal,cursor,board,crew,helpers,helperJoints,moving,hide};
}
