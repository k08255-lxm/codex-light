import * as T from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { makeProps } from './props.mjs';
import { createActionPlayer } from './actions.mjs';
import { makeForelimbs } from './forelimbs.mjs';
const model = new T.Group();
model.name = 'Nailong';
const U = 110;
const upright = new T.Group();
upright.name = 'Upright';
model.add(upright);
const v = (x, y, z) => new T.Vector3((x - 250) / U, (475 - y) / U, z / U);
const bones = [],
  rest = new Map();
function joint(name, parent, x, y, z) {
  const p = v(x, y, z),
    b = new T.Bone();
  b.name = name;
  b.position.copy(p);
  if (parent) b.position.sub(rest.get(parent));
  (parent || upright).add(b);
  rest.set(b, p);
  bones.push(b);
  return b;
}
const hips = joint('Pelvis', null, 270, 413, -10),
  chest = joint('Chest', hips, 271, 272, 0);
const neck = joint('Neck', chest, 271, 257, 25),
  head = joint('Head', neck, 273, 241, 43);
for (const [side, sx, sy, ex, ey, wx, wy] of [
  ['Right', 188, 240, 133, 226, 142, 192],
  ['Left', 363, 228, 427, 205, 419, 174],
]) {
  const shoulder = joint(side + 'Shoulder', chest, sx, sy, 30),
    elbow = joint(side + 'Elbow', shoulder, ex, ey, 53);
  joint(side + 'Paw', elbow, wx, wy, 66);
}
const legs = [];
for (const [name, s, x, y] of [
  ['Right', -1, 202, 431],
  ['Left', 1, 346, 421],
]) {
  const hip = joint(name + 'Hip', hips, x, 394, 0),
    hock = joint(name + 'Hock', hip, x, y, 4),
    foot = joint(name + 'Foot', hock, x + 4, y + 25, 18);
  legs.push({ s, hip, hock, foot });
}
const tail = joint('Tail', hips, 259, 399, -34);
model.updateMatrixWorld(true);
const skel = new T.Skeleton(bones),
  images = new T.TextureLoader();
const [data, map, happyMap, seatData, seatMap, blinkMap, tiredMap, joyMap, focusMap, timings] =
  await Promise.all([
    fetch('./fitted/Character.json').then((r) => r.json()),
    images.loadAsync('./fitted/Character.png'),
    images.loadAsync('./fitted/Expression.png'),
    fetch('./fitted/Sitting.json').then((r) => r.json()),
    images.loadAsync('./fitted/Sitting.png'),
    images.loadAsync('./fitted/Eyelids.png'),
    images.loadAsync('./fitted/Tired.png'),
    images.loadAsync('./fitted/Cheer.png'),
    images.loadAsync('./fitted/Focused.png'),
    fetch('./clips.json')
      .then((r) => r.json())
      .then((c) => c.nailong),
  ]);
for (const tex of [map, happyMap, seatMap, blinkMap, tiredMap, joyMap, focusMap]) {
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
}
const g = new T.BufferGeometry();
function weightLegs(data) {
  for (let i = 0; i < data.position.length / 3; i++) {
    const x = 250 + data.position[i * 3] * U,
      y = 475 - data.position[i * 3 + 1] * U;
    if (y < 391) continue;
    const leg = legs[x < 266 ? 0 : 1],
      lower = y - (leg.s < 0 ? 0 : -7);
    const fade = (a, b) => {
      const t = Math.min(1, Math.max(0, (lower - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const side = 1 - Math.min(1, Math.max(0, (42 - Math.abs(x - 270)) / 25));
    const upper = fade(391, 422) * side,
      knee = fade(419, 449),
      toes = fade(440, 463);
    const f = [
      [bones.indexOf(leg.hip), upper * (1 - knee)],
      [bones.indexOf(leg.hock), upper * knee * (1 - toes)],
      [bones.indexOf(leg.foot), upper * knee * toes],
    ];
    for (let j = 0; j < 4; j++) f.push([data.joints[4 * i + j], data.weights[4 * i + j] * (1 - upper)]);
    f.sort((a, b) => b[1] - a[1]);
    const sum = f.slice(0, 4).reduce((s, e) => s + e[1], 0);
    for (let j = 0; j < 4; j++) {
      data.joints[4 * i + j] = f[j][0];
      data.weights[4 * i + j] = f[j][1] / sum;
    }
  }
}
weightLegs(data);
g.setAttribute('position', new T.Float32BufferAttribute(data.position, 3));
g.setAttribute('uv', new T.Float32BufferAttribute(data.uv, 2));
g.setAttribute('skinIndex', new T.Uint16BufferAttribute(data.joints, 4));
g.setAttribute('skinWeight', new T.Float32BufferAttribute(data.weights, 4));
g.setIndex(data.index);
g.computeVertexNormals();
const skin = new T.SkinnedMesh(g, new T.MeshBasicMaterial({ map }));
skin.name = 'ContinuousSkin';
skin.frustumCulled = false;
upright.add(skin);
skin.bind(skel);
skin.computeBoundingSphere();
for (const { s, foot } of legs) {
  const g = new T.SphereGeometry(1, 32, 18),
    colors = [],
    n = g.getAttribute('normal');
  for (let i = 0; i < n.count; i++) {
    const c = new T.Color('#eda294').multiplyScalar(0.94 + 0.06 * n.getZ(i));
    colors.push(c.r, c.g, c.b);
  }
  g.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  const pad = new T.Mesh(g, new T.MeshBasicMaterial({ vertexColors: true }));
  pad.name = s < 0 ? 'RightSolePad' : 'LeftSolePad';
  pad.position.copy(v(s < 0 ? 207 : 350, s < 0 ? 473 : 461, 13)).sub(rest.get(foot));
  pad.scale.set(0.163, 0.021, 0.19);
  foot.add(pad);
}
{
  const pts = [],
    cols = [],
    idx = [],
    n = 22,
    m = 24;
  const curve = new T.CatmullRomCurve3([
    new T.Vector3(0, 0, 0),
    new T.Vector3(-0.04, -0.03, -0.26),
    new T.Vector3(-0.15, 0.015, -0.51),
    new T.Vector3(-0.23, 0.1, -0.68),
  ]);
  for (let i = 0; i <= n; i++) {
    const t = i / n,
      c = curve.getPoint(t),
      tang = curve.getTangent(t).normalize(),
      h = new T.Vector3(0, 1, 0).cross(tang).normalize(),
      up = tang.clone().cross(h),
      rad = 0.205 * Math.sqrt(1 - t) * (0.94 + 0.12 * Math.sin(t * Math.PI));
    for (let j = 0; j < m; j++) {
      const a = (j * Math.PI * 2) / m,
        norm = h.clone().multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a));
      pts.push(...c.clone().addScaledVector(norm, rad).toArray());
      const shade = new T.Color('#ffc954').multiplyScalar(0.73 + 0.2 * norm.y + 0.09 * norm.z);
      cols.push(shade.r, shade.g, shade.b);
      const k = i * m + j,
        l = i * m + ((j + 1) % m);
      if (i < n) idx.push(k, l, k + m, l, l + m, k + m);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
  geo.setAttribute('color', new T.Float32BufferAttribute(cols, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new T.Mesh(geo, new T.MeshBasicMaterial({ vertexColors: true }));
  mesh.name = 'TailTip';
  tail.add(mesh);
}
// The eyelids and smile are tiny conformal facial patches. Their reveal is a
// depth wipe driven by a morph, supported by core glTF, with one body and rig.
const [tx, ty, tw, th] = data.textureRect;
const forward = new T.Vector3(0, 0, -1),
  ray = new T.Raycaster();
// Rest skin and skeleton are coincident. A non-skinned ray target allows
// intersections to be computed once without evaluating per-triangle skinning.
const neutral = new T.Mesh(g, new T.MeshBasicMaterial());
function surface(x, y) {
  ray.set(v(x, y, 300), forward);
  return ray.intersectObject(neutral, false)[0].point.z;
}
const patches = [],
  lids = [],
  tiredFace = [],
  joyFace = [],
  focusedEyes = [];
for (const [name, l, t, r, b] of [
  ['RightExpression', 204, 89, 271, 145],
  ['LeftExpression', 311, 79, 365, 139],
  ['Smile', 276, 145, 320, 185],
]) {
  const pts = [],
    uv = [],
    indices = [],
    morph = [],
    nx = 20,
    ny = 18;
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) {
      const u = i / nx,
        w = j / ny,
        x = l + (r - l) * u,
        y = t + (b - t) * w;
      const p = v(x, y, 0);
      p.z = surface(x, y) - 0.016 - 0.033 * w;
      pts.push(...p.toArray());
      morph.push(0, 0, 0.064);
      uv.push((x - tx) / (2 * tw), 1 - (y - ty) / th);
      if (i < nx && j < ny) {
        const k = j * (nx + 1) + i;
        indices.push(k, k + nx + 1, k + 1, k + 1, k + nx + 1, k + nx + 2);
      }
    }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.morphTargetsRelative = true;
  geo.morphAttributes.position = [new T.Float32BufferAttribute(morph, 3)];
  const patch = new T.Mesh(geo, new T.MeshBasicMaterial({ map: happyMap }));
  patch.name = name;
  patch.position.copy(rest.get(head)).negate();
  head.add(patch);
  patches.push(patch);
  const tiredPatch = new T.Mesh(geo, new T.MeshBasicMaterial({ map: tiredMap }));
  tiredPatch.name = name + 'Tired';
  tiredPatch.position.copy(patch.position);
  tiredPatch.position.z += 0.0004;
  head.add(tiredPatch);
  tiredFace.push(tiredPatch);
  if (name === 'Smile') {
    const joy = new T.Mesh(geo, new T.MeshBasicMaterial({ map: joyMap }));
    joy.name = 'JoyfulSmile';
    joy.position.copy(patch.position);
    joy.position.z += 0.0006;
    head.add(joy);
    joyFace.push(joy);
  }

  if (name !== 'Smile') {
    const focus = new T.Mesh(geo, new T.MeshBasicMaterial({ map: focusMap }));
    focus.name = name + 'Focused';
    focus.position.copy(patch.position);
    focus.position.z += 0.00012;
    head.add(focus);
    focusedEyes.push(focus);
    const lid = new T.Mesh(geo, new T.MeshBasicMaterial({ map: blinkMap }));
    lid.name = name + 'Eyelid';
    lid.position.copy(patch.position);
    lid.position.z += 0.0002;
    head.add(lid);
    lids.push(lid);
  }
}
const smooth = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const seatGeometry = new T.BufferGeometry();
seatGeometry.setAttribute('position', new T.Float32BufferAttribute(seatData.position, 3));
seatGeometry.setAttribute('uv', new T.Float32BufferAttribute(seatData.uv, 2));
seatGeometry.setIndex(seatData.index);
seatGeometry.computeVertexNormals();
seatGeometry.morphTargetsRelative = true;
seatGeometry.morphAttributes.position = ['breath', 'nod'].map((key) => {
  const a = new T.Float32BufferAttribute(seatData[key], 3);
  a.name = key;
  return a;
});
const seated = new T.Mesh(seatGeometry, new T.MeshBasicMaterial({ map: seatMap, transparent: true }));
seated.name = 'Seated';
model.add(seated);
// The seated reference supplies the surfaces hidden in the upright view.
// The soles stay planted while the belly expands and the weight settles.
function sleepingPose(t, settling = false) {
  upright.scale.setScalar(0);
  seated.scale.setScalar(1);
  const wave = 0.5 - 0.5 * Math.cos((t * Math.PI) / 2);
  seated.morphTargetInfluences[0] = wave;
  // The seated photograph already rests the cheek on the shoulder. Only the
  // initial settling motion moves the head; subsequent breaths come from the belly.
  seated.morphTargetInfluences[1] = settling ? -0.18 * (1 - smooth(0, 1.6, t)) : 0;
}
const props = makeProps(model, upright);
const [coreData, coreMap] = await Promise.all([
  fetch('./fitted/Core.json').then((r) => r.json()),
  images.loadAsync('./fitted/Core.png'),
]);
weightLegs(coreData);
coreMap.colorSpace = T.SRGBColorSpace;
coreMap.anisotropy = 4;
const coreGeometry = new T.BufferGeometry();
coreGeometry.setAttribute('position', new T.Float32BufferAttribute(coreData.position, 3));
coreGeometry.setAttribute('uv', new T.Float32BufferAttribute(coreData.uv, 2));
coreGeometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(coreData.joints, 4));
coreGeometry.setAttribute('skinWeight', new T.Float32BufferAttribute(coreData.weights, 4));
coreGeometry.setIndex(coreData.index);
coreGeometry.computeVertexNormals();
const core = new T.SkinnedMesh(coreGeometry, new T.MeshBasicMaterial({ map: coreMap }));
core.name = 'RelaxedTorso';
core.frustumCulled = false;
upright.add(core);
core.bind(skel);
const arms = makeForelimbs(chest, rest.get(chest), v);
const drawAction = createActionPlayer(
  {
    upright,
    seated,
    skin,
    core,
    arms,
    hips,
    chest,
    neck,
    head,
    legs,
    rest,
    bones,
    patches,
    lids,
    tiredFace,
    joyFace,
    focusedEyes,
    point: v,
    sleeping: sleepingPose,
  },
  props,
  timings
);
const faceParts = [...patches, ...lids, ...tiredFace, ...joyFace, ...focusedEyes];
function makeClip(name, seconds, draw) {
  const count = Math.round(seconds * 30),
    times = Array.from({ length: count + 1 }, (_, i) => (i * seconds) / count);
  const tracks = [];
  const targets = [
    ...[...bones, ...arms.bones, ...props.helperJoints.flatMap((j) => [j.shoulder, j.elbow, j.head])].map(
      (b) => [b, 'quaternion']
    ),
    [hips, 'position'],
    [chest, 'position'],
    ...arms.bones.map(b => [b, 'position']),
      ...arms.arms.flatMap(arm => arm.chain.map(b => [b, 'scale'])),
    [upright, 'scale'],
    [seated, 'scale'],
    [core, 'scale'],
    [skin, 'scale'],
    [arms.group, 'scale'],
    ...props.moving.flatMap((object) =>
      ['position', 'quaternion', 'scale'].map((property) => [object, property])
    ),
  ];
  const values = targets.map(() => []),
    blendNodes = [seated, ...faceParts],
    weights = blendNodes.map(() => []);
  drawAction('Idle', 0);
  for (const t of times) {
    draw(t);
    for (const [i, [object, key]] of targets.entries()) values[i].push(...object[key].toArray());
    for (const [i, node] of blendNodes.entries()) weights[i].push(...node.morphTargetInfluences);
  }
  for (const [i, [object, key]] of targets.entries()) {
    const Type = key === 'quaternion' ? T.QuaternionKeyframeTrack : T.VectorKeyframeTrack;
    tracks.push(new Type(object.name + '.' + key, times, values[i]));
  }
  for (const [i, node] of blendNodes.entries())
    tracks.push(new T.NumberKeyframeTrack(node.name + '.morphTargetInfluences', times, weights[i]));
  return new T.AnimationClip(name, seconds, tracks).optimize();
}
const settle = (t) => {
  drawAction('Sleep', 0);
  sleepingPose(t, true);
};
const greetingSeconds=timings.Greet.ms.reduce((a,b)=>a+b)/1000;
const study=t=>drawAction('Greet',greetingSeconds*t/6);
const clips = Object.entries(timings).map(([name, clip]) =>
  makeClip(name, clip.ms.reduce((a, b) => a + b) / 1000, (t) => drawAction(name, t))
);
clips.push(makeClip('Bring_paws_to_cheeks', 6, study), makeClip('Drift_off_seated', 6, settle));
study(0);
const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setSize(500, 500);
renderer.setClearColor(0, 0);
renderer.outputColorSpace = T.SRGBColorSpace;
document.body.append(renderer.domElement);
const scene = new T.Scene();
scene.add(model);
scene.add(new T.HemisphereLight(0xfff5dc, 0xb1a598, 1.8));
const softbox = new T.DirectionalLight(0xfff2dd, 2.5);
softbox.position.set(-3, 6, 5);
scene.add(softbox);
const camera = new T.OrthographicCamera(-250 / U, 250 / U, 250 / U, -250 / U, 0.01, 40);
camera.position.set(0, 225 / U, 12);
camera.lookAt(0, 225 / U, 0);
window.actionFrame = (name, t) => {
  drawAction(name, t);
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/png').split(',')[1];
};
window.contactGaps = () => [...drawAction.contactGaps];
window.frame = (t) => {
  study(t);
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/png').split(',')[1];
};
window.sleepFrame = (t) => {
  settle(t);
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/png').split(',')[1];
};
window.sleepLoopFrame = (t) => {
  drawAction('Sleep', t);
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/png').split(',')[1];
};
window.exportModel = async () => {
  drawAction('Idle', 0);
  model.updateMatrixWorld(true);
  const buffer = await new GLTFExporter().parseAsync(model, { binary: true, animations: clips });
  const checked = await new GLTFLoader().parseAsync(buffer, '');
  if (!Object.keys(timings).every((name) => checked.animations.some((clip) => clip.name === name)))
    throw Error('missing desktop animation');
  const mixer = new T.AnimationMixer(checked.scene);
  for (const name of ['Greet', 'Wave', 'Work', 'Command', 'Approval']) {
    mixer.stopAllAction();
    const clip=T.AnimationClip.findByName(checked.animations, name);
    mixer.clipAction(clip).play();
    const count=Math.round(clip.duration*30);
    for(const fraction of [.15,.36,.62,.86]){
      const time=clip.duration*Math.round(fraction*count)/count;
      mixer.setTime(time);
      drawAction(name,time);
      model.updateMatrixWorld(true);
      checked.scene.updateMatrixWorld(true);
      if (name==='Work'||name==='Command') {
        const desk=checked.scene.getObjectByName('WritingDesk');
        const item=checked.scene.getObjectByName(name==='Work'?'FieldNotes':'TerminalBase');
        const left=desk.localToWorld(new T.Vector3(-.80,0,.40));
        const right=desk.localToWorld(new T.Vector3(.80,0,.40));
        const base=desk.worldToLocal(item.getWorldPosition(new T.Vector3()));
        if(item.parent!==desk || Math.abs(left.y-right.y)>.001 || Math.abs(base.y)>.001)
          throw new Error(`${name} prop lost its level tabletop on GLB import`);
        if(name==='Work'){
          const tip=checked.scene.getObjectByName('CedarPencil').localToWorld(new T.Vector3(0,-.361,0));
          const page=item.worldToLocal(tip.clone());
          if(Math.abs(page.x)>.54 || Math.abs(page.z)>.355 || props.paperPoint(page.x,page.z).distanceTo(tip)>.008)
            throw new Error('Writing pencil left the notebook page on GLB import');
        }
      }
      for (const {wrist,mesh} of arms.arms) {
        const imported=checked.scene.getObjectByName(wrist.name).getWorldPosition(new T.Vector3());
        if(imported.distanceTo(wrist.getWorldPosition(new T.Vector3()))>.008)
          throw new Error(`${name} lost the hand contact on GLB import`);
        const importedMesh=checked.scene.getObjectByName(mesh.name);
        const vertices=mesh.geometry.getAttribute('position').count;
        // Check the posed skin as well as the wrist. A lost corrective scale
        // can leave the fingertips in place while folding the inside of the elbow.
        for(let i=24;i<vertices;i+=97){
          const expected=mesh.localToWorld(mesh.getVertexPosition(i,new T.Vector3()));
          const actual=importedMesh.localToWorld(importedMesh.getVertexPosition(i,new T.Vector3()));
          if(expected.distanceTo(actual)>.012)throw new Error(`${name} forearm differs on GLB import`);
        }
      }
    }
  }
  mixer.stopAllAction();
  mixer.clipAction(T.AnimationClip.findByName(checked.animations, 'Sleep')).play();
  mixer.setTime(2);
  const seatedCheck = checked.scene.getObjectByName('Seated');
  if (
    seatedCheck.scale.x !== 1 ||
    checked.scene.getObjectByName('Upright').scale.x !== 0 ||
    seatedCheck.morphTargetInfluences[0] < 0.98
  )
    throw Error('exported seated clip differs');
  const bytes = new Uint8Array(buffer);
  let str = '';
  for (let off = 0; off < bytes.length; off += 32768)
    str += String.fromCharCode(...bytes.subarray(off, off + 32768));
  return btoa(str);
};
drawAction('Idle', 0);
renderer.render(scene, camera);
window.ready = true;
