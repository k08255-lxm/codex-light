import * as T from 'three';
import { palmRotation } from './forelimbs.mjs';

const TAU = 2 * Math.PI;
function ease(a, b, t) {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
}
function blink(t, center, span = 0.04) {
  const d = Math.abs(t - center);
  return 1 - ease(0, span, d);
}

export function createActionPlayer(rig, props, timings) {
  const {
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
    point,
    sleeping,
  } = rig;

  const contactGaps = [];
  const restChest = chest.position.clone();
  const sole = (leg) => leg.foot.localToWorld(new T.Vector3(0, -0.1, 0.045)).y;
  const floor = Math.min(...legs.map(sole));
  function face(smile = 0, shy = 0, closed = 0) {
    for (let i = 0; i < 2; i++) {
      patches[i].morphTargetInfluences[0] = shy;
      lids[i].morphTargetInfluences[0] = closed;
    }
    patches[2].morphTargetInfluences[0] = smile;
  }
  function place(item, x, y, z, rx = 0, ry = 0, rz = 0, scale = 1) {
    item.position.copy(point(x, y, z));
    item.rotation.set(rx, ry, rz);
    item.scale.setScalar(scale);
  }
  function reset() {
    contactGaps.length = 0;
    props.hide();
    upright.scale.setScalar(1);
    seated.scale.setScalar(0);
    for (const bone of bones) bone.quaternion.identity();
    for (const bone of arms.bones) bone.quaternion.identity();
    hips.position.copy(rest.get(hips));
    chest.position.copy(restChest);
    seated.morphTargetInfluences.fill(0);
    face();
    for (const patch of [...tiredFace, ...joyFace, ...rig.focusedEyes]) patch.morphTargetInfluences[0] = 0;
  }
  const vec = (x,y,z) => new T.Vector3(x,y,z);
  const restPad = side => vec(side === 0 ? .92 : -.92, -.04, -.33);
  const guide = (side,x,y,z) => point(x ?? (side===0?144:411), y ?? 280, z ?? 59);
  function paw(side, center, direction, normal, curve) {
    arms.reach(arms.arms[side], center, curve, direction, normal);
  }
  function hang(side, wave=0) {
    const left=side===0;
    paw(side,point(left?172+1.9*wave:374+1.4*wave,left?311:305,left?62:67),
      vec(left?.13:-.13,-.98,.12),restPad(side),guide(side,left?174:374,left?263:259,29));
  }
  function contact(side,target,direction,normal,site,curve) {
    const arm=arms.arms[side];
    const marker=arm.sites[site], q=palmRotation(direction,normal);
    const center=target.clone().sub(marker.clone().applyQuaternion(q));
    paw(side,center,direction,normal,curve);
    contactGaps.push(arm.wrist.localToWorld(marker.clone()).distanceTo(target)*110);
  }
  const surface=(mesh,x,y,z)=>mesh.localToWorld(vec(x,y,z));
  function articulatedPose(name,p,wave,breath) {
    if(name==='Idle'||name==='Offline'){
      hang(0,wave);
      if(name==='Idle')hang(1,-wave);
      else paw(1,point(346,315,86),vec(-.55,-.78,.17),vec(-.35,.04,-.9),guide(1,399,272,60));
      return;
    }
    if(name==='Thinking'){
      paw(0,point(204+1.3*wave,256+breath,97),vec(.48,.83,.20),vec(.45,-.11,-.86),guide(0,166,280,59));
      paw(1,point(327,311,98),vec(-.88,-.46,.11),vec(-.18,.15,-.93),guide(1,396,279,65));
      return;
    }
    if(name==='Question'){
      paw(0,point(151-3*breath,277-4*breath,87),vec(-.65,.63,.24),vec(.05,.35,.93),guide(0,136,299,62));
      hang(1,.45*wave);return;
    }
    if(name==='Low'){
      paw(0,point(210,326+breath,92),vec(.46,-.88,.04),vec(.42,.05,-.90),guide(0,156,275,44));
      paw(1,point(337,319+breath,97),vec(-.51,-.84,.08),vec(-.36,.12,-.92),guide(1,395,267,45));
      return;
    }
    if(name==='Team'){
      for(const [i,sign] of [[0,-1],[1,1]]){
        const cue=(1+sign*wave)/2;
        paw(i,point((i===0?165:382)+sign*19*cue,303-27*cue,77+8*cue),
          vec(sign*(.27+.63*cue),-.88+.66*cue,.2),vec(-sign*.57,.80*cue,.55),guide(i,i===0?143:411,283,53));
      }return;
    }
    if(name==='Greet'||name==='Cheer'||name==='Wave'){
      const lift=name==='Greet'?ease(.02,.36,p)*(1-ease(.70,1,p)):name==='Wave'?ease(0,.26,p)*(1-ease(.78,1,p)):ease(.13,.44,p)*(1-ease(.65,.97,p));
      for(const [i,side] of [[0,-1],[1,1]]){
        if(name==='Wave' && i===0){hang(0);continue;}
        const s=name==='Greet'?ease(i*.045,.37+i*.035,p)*(1-ease(.73+i*.02,1,p)):lift;
        const sweep=name==='Wave' ? .22*Math.sin(TAU*2*ease(.22,.80,p))*s : 0;
        const low=point(i===0?172:374,i===0?311:305,i===0?62:67);
        let high,axis,normal;
        if(name==='Greet'){
          high=point(i===0?179:376,i===0?237:217,i===0?104:101);
          axis=vec(side*.30,.82,.48);normal=vec(-side*.28,-.30,-.91);
        }else if(name==='Wave'){
          const pivot=point(365,228,34), rotation=new T.Quaternion().setFromAxisAngle(vec(0,0,1),sweep);
          high=pivot.clone().add(vec(.46,.42,.42).applyQuaternion(rotation));
          axis=vec(.14,.96,.18).applyQuaternion(rotation);normal=vec(-.12,-.10,1).applyQuaternion(rotation);
        }else{
          high=point(i===0?140:412,i===0?205:194,77);
          axis=vec(side*.51,.83,.13);normal=vec(-side*.18,.15,.98);
        }
        // Lift through an outward elbow. Interpolate whole palm frames so
        // the nail row and pad travel together, including midway through the lift.
        const restFrame=palmRotation(vec(-side*.13,-.98,.12),restPad(i));
        const arcFrame=palmRotation(vec(side*.80,-.15,.57),
          name==='Greet'?vec(-side*.23,.16,-.90):vec(-side*.24,.92,.30));
        const highFrame=palmRotation(axis,normal);
        const rotation=restFrame.slerp(arcFrame,s).slerp(arcFrame.clone().slerp(highFrame,s),s);
        const direction=vec(0,1,0).applyQuaternion(rotation), palm=vec(0,0,1).applyQuaternion(rotation);
        const center=low.lerp(high,s), arc=Math.sin(Math.PI*s);
        center.x+=side*.17*arc;center.z+=.19*arc;
        const bendX=name==='Greet'?(i===0?181:364):name==='Wave'?369:(i===0?146:406);
        const bendY=name==='Greet'?242:name==='Wave'?214:251;
        paw(i,center,direction,palm,guide(i,T.MathUtils.lerp(i===0?174:374,bendX,s),T.MathUtils.lerp(265,bendY,s),29+13*s));
      }
      return;
    }
    if(name==='Approval'){
      place(props.board,274,280,100,-.15,.19,.082+.015*wave,.76);
      contact(0,surface(props.board,-.32,-.57,.045),vec(.84,.18,.40),vec(-.24,.94,.12),'support',guide(0,152,296,66));
      contact(1,surface(props.board,.484,.08,.046),vec(-.37,-.84,.32),vec(-.83,.32,-.33),'support',guide(1,387,267,60));return;
    }
    // The book, terminal support and legs share a level tabletop. The scene's
    // slight downward view applies to the complete desk and everything on it.
    place(props.desk,267,346,125,.33);
    if(name==='Work'){
      const stroke=Math.sin(TAU*3*p),roll=Math.cos(TAU*3*p);
      props.book.position.set(0,0,-.018);props.book.scale.setScalar(1);
      const ink=props.paperPoint(-.27+.12*stroke,-.06+.038*roll-.032*wave);
      props.pencil.rotation.set(.15,-.18,.34+.058*stroke);props.pencil.scale.setScalar(.85);
      props.pencil.position.copy(ink).sub(vec(0,-.361*props.pencil.scale.y,0).applyQuaternion(props.pencil.quaternion));
      contact(0,surface(props.pencil,0,-.077,.012),vec(.72,-.61,.24),vec(.43,-.10,-.90),'grip',guide(0,159,293,64));
      contact(1,props.paperPoint(.455,-.105),vec(-.58,-.69,-.31),vec(.09,-.63,.74),'press',guide(1,385,269,59));return;
    }
    if(name==='Command'){
      props.consoleBase.position.set(0,0,-.015);props.consoleBase.scale.setScalar(1);
      const tap=.5-.5*Math.cos(TAU*2*p);
      const key=surface(props.terminal,.504,.064,.189);key.y+=(1-tap)*.105;
      contact(1,key,vec(-.33,-.86,-.36),vec(-.63,-.15,.76),'press',guide(1,383,265,63));
      contact(0,surface(props.terminal,-.67,.095,.116),vec(.67,-.64,.19),vec(.70,.39,-.57),'support',guide(0,143,295,58));
    }
  }

  function look(pitch, yaw, roll) {
    // Pose a single skull orientation and share it between the neck and head.
    // Adding the same roll at both joints used to tilt the face twice.
    const target = new T.Quaternion().setFromEuler(new T.Euler(pitch,yaw,roll,'YXZ'));
    const trunk = chest.getWorldQuaternion(new T.Quaternion());
    const throat = trunk.clone().slerp(target,.46);
    neck.quaternion.copy(trunk.invert().multiply(throat));
    head.quaternion.copy(throat.invert().multiply(target));
  }
  function draw(name, seconds) {
    reset();
    const length = timings[name].ms.reduce((a,b)=>a+b)/1000;
    const p=name==='Offline'?0:((seconds%length)+length)%length/length;
    const wave=Math.sin(TAU*p),breath=(1-Math.cos(TAU*p))*.5;
    const follow=(1-Math.cos(TAU*(p-.045)))*.5;
    skin.scale.setScalar(0); core.scale.setScalar(1); arms.group.scale.setScalar(1);
    if(name==='Sleep'){sleeping(seconds);return;}
    chest.position.y+=.012*breath;
    switch(name){
      case 'Idle':
        chest.rotation.z=.011*wave;look(-.012*breath,.050*wave,.015*wave);
        face(1,0,blink(p,.472,.042));break;
      case 'Offline':
        chest.rotation.x=.035;look(.075,-.075,.020);face(1);break;
      case 'Work':
        hips.position.x-=.047;legs[0].hip.rotation.set(-.085,0,.03);legs[1].hock.rotation.x=.065;
        chest.rotation.set(.090,.042,.023+.009*wave);
        look(.155+.009*Math.cos(TAU*3*p),-.058+.023*wave,.026);
        face(1,0,blink(p,.67,.043));
        for(const patch of rig.focusedEyes)patch.morphTargetInfluences[0]=1-lids[0].morphTargetInfluences[0];
        break;
      case 'Thinking':
        hips.position.x-=.035*breath;chest.rotation.z=.02+.022*breath;
        look(-.035*follow,.045+.047*wave,.035+.031*follow);
        face(0,0,blink(p,.77,.044));break;
      case 'Command':
        hips.position.x+=.030;legs[1].hip.rotation.set(-.067,0,-.044);
        chest.rotation.set(.067,-.049,-.021);look(.13+.012*wave,-.055,.01*wave);
        face(1,0,blink(p,.72,.043));for(const patch of rig.focusedEyes)patch.morphTargetInfluences[0]=1-lids[0].morphTargetInfluences[0];
        props.cursor.scale.x=.58+.42*Math.cos(TAU*2*p);break;
      case 'Team':
        hips.position.x-=.038;chest.rotation.y=.035*wave;
        look(.022*breath,.126*wave,.016*wave);
        face(1,0,blink(p,.48,.051));props.crew.scale.setScalar(1);
        for(const [i,helper] of props.helpers.entries()){
          const side=i===0?-1:1,answer=Math.max(0,side*wave);
          place(helper,side<0?96:395,474-answer*3,107,-.035*answer,-side*.18,side*.026*answer,.33);
          const child=props.helperJoints[i];child.shoulder.rotation.z=-side*(.16+.14*answer);
          child.elbow.rotation.z=side*(.10+.12*answer);child.head.rotation.set(.025+.052*answer,-side*.060,side*.024*answer);
        }break;
      case 'Question':
        hips.position.x-=.042*breath;legs[1].hip.rotation.z=.055*breath;chest.rotation.z=.012+.032*breath;
        look(-.018*follow,-.023+.049*follow,.026+.037*follow);face(0,0,blink(p,.85,.046));break;
      case 'Approval':
        chest.rotation.set(.044-.022*breath,.024,.012);look(.091-.122*follow,.041*wave,-.013*wave);
        face(1,0,blink(p,.43,.047));break;
      case 'Low':
        chest.position.y-=.040+.012*breath;
        for(const leg of legs){leg.hip.rotation.x=-.12;leg.hock.rotation.x=.17;}
        chest.rotation.set(.097,0,-.015);look(.133+.014*breath,-.034,.020);
        face();for(const part of tiredFace)part.morphTargetInfluences[0]=1;break;
      case 'Greet': {
        const gather=ease(.02,.36,p)*(1-ease(.73,1,p));
        const nestle=ease(.13,.47,p)*(1-ease(.73,1,p));
        hips.position.x-=.024*gather;chest.rotation.set(.014,.028*gather,.025*gather);
        look(.022*nestle,.054*nestle,.058*nestle);face(1,gather,0);break;
      }
      case 'Wave': {
        const lift=ease(0,.26,p)*(1-ease(.78,1,p));
        hips.position.x-=.048*lift;chest.rotation.z=.025*lift;
        look(-.021*lift,.036*lift,.018*lift);face(1,0,blink(p,.81,.034));break;
      }
      case 'Cheer': {
        const load=ease(0,.18,p)*(1-ease(.18,.33,p));
        const flight=ease(.20,.48,p)*(1-ease(.54,.81,p)),landing=ease(.69,.83,p)*(1-ease(.83,1,p));
        hips.position.y+=.225*flight-.047*load-.041*landing;chest.rotation.x=.038*load-.033*flight;
        look(-.054*flight,0,.018*flight);
        for(const {s,hip,foot} of legs){hip.rotation.z=s*.055*flight;foot.rotation.x=-.10*flight;}
        face(0,0,.98*flight);joyFace[0].morphTargetInfluences[0]=1;break;
      }
      default:throw new Error('Unknown desktop pose '+name);
    }
    if(name!=='Cheer')hips.position.y+=floor-Math.min(...legs.map(sole));
    articulatedPose(name,p,wave,breath);
  }

  draw.contactGaps = contactGaps;
  return draw;
}
