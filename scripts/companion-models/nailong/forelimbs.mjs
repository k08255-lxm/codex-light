import * as T from 'three';

const vec = (x, y, z) => new T.Vector3(x, y, z);
const heel = -0.265;
const rootY = -1.015;
// The proximal palm flexes along with the forearm. Only the crown holding
// the three nails and the distal grip sites stay rigid.
const crownY = .12;
const bends = 16;
const sides = 48;
const smooth = (min,max,x) => T.MathUtils.smoothstep(x,min,max);

// Sample the same warm skin and peach pad in diffuse light and in the
// ambient fill. A constant yellow fill turns the pads beige in shadow.
const skinPalette=new T.DataTexture(new Uint8Array([
  255,128,31,255, 250,139,114,255,
  255,204,90,255, 255,154,128,255,
]),2,2,T.RGBAFormat);
skinPalette.colorSpace=T.SRGBColorSpace;
skinPalette.minFilter=skinPalette.magFilter=T.LinearFilter;
skinPalette.needsUpdate=true;
const armMaterial=new T.MeshStandardMaterial({
  map:skinPalette, color:new T.Color().setScalar(.36), roughness:.94, metalness:0,
  emissive:new T.Color().setRGB(1,.89,.85),emissiveMap:skinPalette,emissiveIntensity:.84,
});

// Sections through the cheek-paw reference, from the fleshy heel to the tip.
// The tip sweeps to one side. The back stays round and the padded face is flatter.
// Each row gives the long axis, half-width, depth towards the pad/back and side offset.
const outline = [
  [heel, .239, .192, .209, 0],
  [-.18, .278, .212, .229, -.012],
  [-.09, .294, .221, .246, -.020],
  [ .00, .276, .206, .240, -.012],
  [ .09, .240, .170, .209,  .014],
  [ .17, .194, .139, .174,  .045],
  [ .23, .147, .109, .135,  .068],
  [ .276,.085, .072, .087,  .083],
  [ .302,.035, .037, .045,  .087],
  [ .309,0,    0,    0,     .088],
];
function sectionAt(y) {
  const j = Math.max(1, outline.findIndex(row => y <= row[0]));
  const a=outline[j-1], b=outline[j], span=b[0]-a[0];
  const t=T.MathUtils.clamp((y-a[0])/span,0,1), t2=t*t, t3=t2*t;
  const previous=outline[Math.max(0,j-2)], next=outline[Math.min(outline.length-1,j+1)];
  return [1,2,3,4].map(k=>{
    const da=(b[k]-previous[k])/(b[0]-previous[0]);
    const db=(next[k]-a[k])/(next[0]-a[0]);
    return (2*t3-3*t2+1)*a[k]+(t3-2*t2+t)*span*da+(-2*t3+3*t2)*b[k]+(t3-t2)*span*db;
  });
}
function sectionPoint(side, y, angle) {
  const [width, inside, outside, offset]=sectionAt(y);
  const c=Math.cos(angle), s=Math.sin(angle);
  // On the raised palm the longest claw is nearer the face. Turning the
  // paw over to rest against a cheek reveals the opposite slope on its back.
  const x=-side*offset+width*c;
  const z=s*(s>0?inside:outside);
  // The thin peach pad follows the slope of the distal face in the reference.
  const dx=x-side*.008, dy=y-.091;
  const lateral=dx*.94-side*dy*.342, longitudinal=side*dx*.342+dy*.94;
  const pad=smooth(.38,.71,s)*(1-smooth(.78,1.04,Math.hypot(lateral/.149,longitudinal/.068)));
  return {point:vec(x,y,z+.0025*pad),pad};
}
function armSection(y){
  if(y>=heel)return sectionAt(y).slice(0,3);
  const t=(y-rootY)/(heel-rootY), emergence=smooth(0,.42,t);
  return [(.169+.070*t)*emergence,(.144+.048*t)*emergence,(.146+.063*t)*emergence];
}
export function palmRotation(axis, facing) {
  const y=axis.clone().normalize(), x=y.clone().cross(facing);
  if(x.lengthSq()<.0001)throw new Error('Paw facing must be independent of its tip direction');
  x.normalize();
  return new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(x,y,x.clone().cross(y)));
}

// Intersect a line along the long axis with the distal crown. The dark shell
// straddles the top edge, so it reads from both the padded and back views.
function crownHeight(side,x,z) {
  let low=-.055, high=outline.at(-1)[0];
  for(let i=0;i<20;i++) {
    const y=(low+high)/2, [width,palm,back,offset]=sectionAt(y);
    const r=((x+side*offset)/width)**2+(z/(z>=0?palm:back))**2;
    if(r<=1)low=y;else high=y;
  }
  return low;
}
function addClaws(wrist,side,name) {
  const nails=[];
  for(const [i,[ax,az,rx,rz,rise]] of [
    [-.149,.010,.044,.086,.027],[.011,.003,.050,.096,.047],[.157,-.026,.044,.084,.044],
  ].entries()){
    const positions=[], colors=[],indices=[];
    const rings=10, sectors=32, cx=-side*ax;
    function surface(r,angle) {
      const u=r*Math.cos(angle),v=r*Math.sin(angle);
      const x=cx+u*rx*(1-.18*v)-side*.021*v, z=az+v*rz;
      const h=crownHeight(side,x,z),e=.0007;
      const normal=vec((crownHeight(side,x-e,z)-crownHeight(side,x+e,z))/(2*e),1,
                       (crownHeight(side,x,z-e)-crownHeight(side,x,z+e))/(2*e)).normalize();
      const dome=(1-r)**.87*(1+.25*r);
      return {position:vec(x,h,z).addScaledVector(normal,.0008+rise*dome*(1-.18*v)),dome,v};
    }
    for(let j=0;j<=rings;j++)for(let k=0;k<sectors;k++){
      const {position,dome,v}=surface(j/rings,k*Math.PI*2/sectors);
      positions.push(...position.toArray());
      const l=.32+.43*dome+.16*(1-v)/2;
      colors.push(...new T.Color().setRGB((103+69*l)/255,(57+53*l)/255,(32+34*l)/255,T.SRGBColorSpace).toArray());
      if(j<rings){const a=j*sectors+k,b=j*sectors+(k+1)%sectors;indices.push(a,b+sectors,a+sectors,a,b,b+sectors);}
    }
    const geo=new T.BufferGeometry();geo.setAttribute('position',new T.Float32BufferAttribute(positions,3));
    geo.setAttribute('color',new T.Float32BufferAttribute(colors,3));geo.setIndex(indices);geo.computeVertexNormals();
    const nail=new T.Mesh(geo,new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide}));nail.name=name+'Claw'+i;wrist.add(nail);
    nails.push(surface(0,0).position);
  }
  return nails;
}

function makeArm(group, side, name, root) {
  // Transport one continuous skin from the shoulder into the fleshy palm.
  const chain=Array.from({length:bends+1},(_,i)=>{
    const bone=new T.Bone();bone.name=name+'Forelimb'+i;bone.position.y=T.MathUtils.lerp(rootY,crownY,i/bends);
    group.add(bone);return bone;
  });
  const wrist=new T.Bone();wrist.name=name+'RelaxedPalm';group.add(wrist);
  const joints=[...chain,wrist];
  const widths=chain.map(bone=>armSection(bone.position.y));
  const points=[],uvs=[],boneIds=[],weights=[],index=[];
  const upperRings=40,pawRings=38;
  for(let k=0;k<=upperRings+pawRings;k++){
    const distal=k>upperRings;
    const t=distal?(k-upperRings)/pawRings:k/upperRings;
    const y=distal?T.MathUtils.lerp(heel,outline.at(-1)[0],t):T.MathUtils.lerp(rootY,heel,t);
    const [width,inside,back]=armSection(y);
    for(let h=0;h<sides;h++){
      const angle=h*2*Math.PI/sides;
      let point,pad=0;
      if(distal){
        ({point,pad}=sectionPoint(side,y,angle));
      }else{
        const s=Math.sin(angle);
        point=vec(Math.cos(angle)*width,y,s*(s>=0?inside:back));
      }
      if(y<crownY){
        const f=(y-rootY)/(crownY-rootY)*bends,lo=Math.floor(f),hi=Math.min(bends,lo+1);
        boneIds.push(lo,hi,0,0);weights.push(1-(f-lo),f-lo,0,0);
      }else{
        boneIds.push(bends+1,0,0,0);weights.push(1,0,0,0);
      }
      points.push(...point.toArray());
      const proximal=distal?0:1-smooth(.1,.85,t);
      const palmSide=smooth(-.35,.72,Math.sin(angle));
      const insideElbow=Math.exp(-(((y+.30)/.38)**2));
      // The raised-paw reference has a warm orange inner elbow and a lighter
      // crown. Its cheek-resting reverse is golden all the way down the back.
      const light=T.MathUtils.clamp(.84-.42*proximal-palmSide*(.09+.59*insideElbow),0,1);
      uvs.push(.25+.5*pad,.25+.5*light);
      if(k<upperRings+pawRings){const j=k*sides+h,n=k*sides+(h+1)%sides;index.push(j,j+sides,n+sides,j,n+sides,n);}
    }
  }
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(points,3));
  g.setAttribute('uv',new T.Float32BufferAttribute(uvs,2));
  g.setAttribute('skinIndex',new T.Uint16BufferAttribute(boneIds,4));g.setAttribute('skinWeight',new T.Float32BufferAttribute(weights,4));
  g.setIndex(index);g.computeVertexNormals();
  const mesh=new T.SkinnedMesh(g,armMaterial);
  mesh.name=name+'SoftArm';mesh.frustumCulled=false;group.add(mesh);
  group.updateWorldMatrix(true,true);mesh.bind(new T.Skeleton(joints));
  const nails=addClaws(wrist,side,name);
  return {side,root,chain,widths,wrist,joints,mesh,sites:{
    press:nails[1], grip:sectionPoint(side,.151,side<0?.90:Math.PI-.90).point,
    support:sectionPoint(side,.138,Math.PI/2).point,
  }};
}

export function makeForelimbs(chest,restChest,point) {
  const group=new T.Group();group.name='ArticulatedForelimbs';chest.add(group);
  const arms=[makeArm(group,-1,'Right',point(219,250,4).sub(restChest)),makeArm(group,1,'Left',point(327,246,4).sub(restChest))];
  function reach(arm, center, guide, axis, facing) {
    group.updateWorldMatrix(true,false);
    const worldInverse=group.matrixWorld.clone().invert();
    const parentInverse=group.getWorldQuaternion(new T.Quaternion()).invert();
    const direction=axis.clone().normalize(), palm=palmRotation(direction,facing);
    const end=center.clone().addScaledVector(direction,crownY);
    const start=arm.root.clone().applyMatrix4(group.matrixWorld);
    const lead=T.MathUtils.clamp(start.distanceTo(end)*.41,.20,.62);
    const path=new T.CubicBezierCurve3(start,guide,end.clone().addScaledVector(direction,-lead),end);
    // Transport the pad frame from the paw back to the shoulder. The wrist
    // cannot flip when the paw passes vertical or the arm folds towards the face.
    const centers=arm.chain.map((_,i)=>path.getPointAt(i/bends));
    const tangents=arm.chain.map((_,i)=>path.getTangentAt(i/bends));
    const frame=palm.clone(),previous=direction.clone();
    for(let i=bends;i>=0;i--){
      const tangent=tangents[i], centerline=centers[i].clone();
      frame.premultiply(new T.Quaternion().setFromUnitVectors(previous,tangent));
      const b=arm.chain[i];
      b.scale.set(1,1,1);
      if(i>0 && i<bends){
        const before=tangents[i-1],after=tangents[i+1],curvature=before.angleTo(after);
        if(curvature>.015){
          const normal=after.clone().sub(before);
          normal.addScaledVector(tangent,-normal.dot(tangent)).normalize();
          const local=normal.clone().applyQuaternion(frame.clone().invert());
          const [width,front,back]=arm.widths[i];
          const thickness=Math.hypot(width*local.x,(local.z>0?front:back)*local.z);
          const radius=(centers[i-1].distanceTo(centers[i])+centers[i].distanceTo(centers[i+1]))/curvature;
          // Where a bent tube folds over itself, preserve its outer silhouette
          // and shorten only the compressed inner side. Leave a round inner elbow.
          const excess=thickness-radius*.82;
          if(excess>0 && thickness>0){
            const correction=excess*smooth(0,.045,excess);
            const scale=1-correction/(2*thickness);
            b.scale.set(scale,1,scale);
            centerline.addScaledVector(normal,-correction/2);
          }
        }
      }
      b.position.copy(centerline.applyMatrix4(worldInverse));
      b.quaternion.multiplyQuaternions(parentInverse,frame);
      previous.copy(tangent);
    }
    arm.wrist.position.copy(center).applyMatrix4(worldInverse);
    arm.wrist.quaternion.multiplyQuaternions(parentInverse,palm);
    arm.wrist.updateWorldMatrix(true,false);
  }
  return {group,arms,bones:arms.flatMap(arm=>arm.joints),reach};
}
