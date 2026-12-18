import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash,createHmac,timingSafeEqual,verify} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {readQueueDescriptor} from './callback-queue.mjs';

export const approvalId=v=>typeof v==='string'&&/^[\w.:-]{1,256}$/.test(v);
export const nonce=v=>typeof v==='string'&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(v);
const maxWait=10*60_000;
export const leaseMs=15_000;
export const scopeKey=p=>createHash('sha256').update(JSON.stringify([p.threadId,p.taskId,p.generationId])).digest('hex');
export const sameScope=(a,b)=>['threadId','taskId','generationId'].every(k=>a?.[k]===b?.[k]);
export const sameRequest=(a,b)=>sameScope(a,b)&&['account','hostId','requestId','bindingId','digest'].every(k=>a?.[k]===b?.[k]);
export const requestDigest=p=>createHash('sha256').update(JSON.stringify(['threadId','taskId','generationId','requestId','hostId','account','bindingId','turnId','tool','reason','command','details','cwd','permission','model','provider','expiresAt','reviewAction'].map(k=>p[k]??null))).digest('hex');
export function directory(file){
  const dir=path.join(path.dirname(file),'approvals');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const s=fs.lstatSync(dir);
  if(!s.isDirectory()||s.isSymbolicLink())throw Error('Invalid DSH approval directory');
  return dir;
}
export function get(file){
  const st=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!st)return null;
  if(!st.isFile()||st.isSymbolicLink()||st.size>128*1024)throw Error('Invalid DSH approval packet');
  try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}
}
export function put(file,value,exclusive=false){
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(tmp,JSON.stringify(value),{flag:'wx',mode:0o600});
    if(exclusive)fs.linkSync(tmp,file);else fs.renameSync(tmp,file);
  }finally{fs.rmSync(tmp,{force:true});}
}
const mac=(payload,d)=>createHmac('sha256',Buffer.from(d.key,'base64url')).update(JSON.stringify(payload)).digest();
export function writePacket(file,d,body,exclusive){
  const payload={...body,bindingId:d.bindingId,targetIdentity:d.targetIdentity};
  put(file,{payload,mac:mac(payload,d).toString('hex')},exclusive);
}
export function readPacket(file,d){
  const packet=get(file);if(!packet)return null;
  if(!packet.payload||packet.payload.bindingId!==d.bindingId||packet.payload.targetIdentity!==d.targetIdentity||!/^[a-f0-9]{64}$/.test(packet.mac))throw Error('Invalid DSH approval binding');
  const hash=Buffer.from(packet.mac,'hex');
  if(hash.length!==32||!timingSafeEqual(hash,mac(packet.payload,d)))throw Error('Invalid DSH approval authentication');
  return packet.payload;
}
function toolArguments(data){
  let a=data.arguments;
  try{if(typeof a==='string')a=JSON.parse(a);}catch{return null;}
  return a&&typeof a==='object'&&!Array.isArray(a)?a:null;
}
export function approvalCommand(data){
  const a=toolArguments(data);
  const text=a?.command??a?.cmd??a?.file_path??a?.path;
  return typeof text==='string'?display(text,6000):null;
}
export function approvalDetails(data){
  if(!data)return '';
  const a=toolArguments(data);
  if(!a)return '';
  const details=[];
  if(typeof a.sandbox_permissions==='string')details.push('申请权限 '+display(a.sandbox_permissions,128));
  if(typeof a.workdir==='string')details.push('工作目录参数 '+display(a.workdir,1000));
  if(a.run_in_background===true)details.push('后台运行');
  if(a.tty===true)details.push('使用交互终端');
  if(typeof a.timeoutMs==='number')details.push('超时 '+a.timeoutMs+' 毫秒');
  if(['pwsh','bash'].includes(data.name)){
    const others=Object.keys(a).filter(k=>!['command','description','justification','sandbox_permissions','workdir','run_in_background','tty','timeoutMs'].includes(k));
    if(others.length)details.push('其他参数 '+others.slice(0,12).map(k=>display(k,50)).join('、'));
  }
  return details.join(' · ');
}
// Only the foreground shell shape from the installed DSH tool schema is
// equivalent to one command review. Unknown controls always require a person.
export function shellReviewAction(data,cwd,platform=process.platform){
  const paths=platform==='win32'?path.win32:path.posix;
  if(!data||!['pwsh','bash'].includes(data.name)||typeof cwd!=='string'||!paths.isAbsolute(cwd))return null;
  const args=toolArguments(data);
  if(!args||Array.isArray(args)||typeof args!=='object'||Object.keys(args).some(k=>!['command','description','workdir','run_in_background','justification','sandbox_permissions'].includes(k)))return null;
  if(args.run_in_background!==undefined&&args.run_in_background!==false||!['workspace-write','danger-full-access'].includes(args.sandbox_permissions))return null;
  if([args.description,args.justification].some(v=>typeof v!=='string'||!v.trim()))return null;
  if(typeof args.command!=='string'||!args.command.trim()||Buffer.byteLength(args.command)>16000||args.command.includes('\0')||display(args.command,args.command.length)!==args.command)return null;
  if(args.workdir!==undefined&&(typeof args.workdir!=='string'||!args.workdir.trim()||/[\x00-\x1f]/.test(args.workdir)||/^[A-Za-z]:(?:[^\\/]|$)/.test(args.workdir)))return null;
  const workdir=paths.resolve(cwd,args.workdir??'.');
  if(workdir.length>4096||display(workdir,4096)!==workdir)return null;
  return {tool:data.name,command:args.command,workdir,requestedPermission:args.sandbox_permissions};
}
export function reviewerMetadata(result){
  const out={reviewer:result.reviewer};
  for(const [source,key] of [['reviewId','reviewId'],['provider','reviewProvider'],['model','reviewModel']]){
    const value=result[source];
    if(typeof value==='string'&&/^[\w.:/@+-]{1,256}$/.test(value)&&!/(?:^|\/)(?:sk-|ghp_)/i.test(value))out[key]=value;
  }
  return out;
}
export class SdkApprovalEvidence{
  constructor(){this.tools=new Map();this.asks=new Map();}
  observe({type,data={}}){
    const call=data.callId??data.id;
    if(type==='tool/call'&&call)this.tools.set(call,this.tools.has(call)?null:data);
    if(type==='tool/result')this.tools.delete(data.callId??data.message?.toolCallId??call);
    if(type==='approval/asked')this.asks.set(data.callId??data.toolName,data);
    if(type==='approval/decided')for(const [key,ask] of this.asks)if(ask.id===data.id)this.asks.delete(key);
    if(type==='turn/end'){this.tools.clear();this.asks.clear();}
  }
  async read(rt,sessionId,permission,p,platform=process.platform){
    const key=p.callId??p.toolName,audit=this.asks.get(key);
    if(!audit||audit.toolName!==p.toolName)return null;
    const candidate=p.callId&&this.tools.get(p.callId),tool=candidate?.name===p.toolName?candidate:null;
    let cwd=null;
    if(tool&&['pwsh','bash'].includes(tool.name)){
      try{
        const native=await rt.request('session/prepare',{sessionId},2000);
        if(native.session_id===sessionId&&native.permission===permission)cwd=native.cwd;
      }catch{/* The GUI can still show the actual tool and reason to a human. */}
      if(this.asks.get(key)!==audit)return null;
    }
    return {auditId:audit.id,command:tool?approvalCommand(tool):null,details:approvalDetails(tool),reviewAction:shellReviewAction(tool,cwd,platform),cwd};
  }
}
function display(value,max){
  if(typeof value!=='string')return '';
  const safe=value.replace(/\b(Bearer\s+|(?:api[_-]?key|password|access[_-]?token)["']?\s*[:=]\s*["']?)[^\s,'"]+/ig,'$1[已隐藏]').replace(/\b(?:sk-|ghp_)[\w-]+/g,'[已隐藏]');
  return safe.length>max?safe.slice(0,max)+'…（已截断）':safe;
}
// A human decision is signed by the GUI's process-private key. The shared
// callback credential can publish a question but cannot sign an answer.
export class ChildApprovals {
  constructor({now=Date.now,interval=250,bindWait=4000,timeout=maxWait}={}){
    Object.assign(this,{now,interval,bindWait,timeout});this.pending=new Map();
  }
  async request({file,scope,runtime,wire,auditId,command,details:summary,reviewAction,cwd,model,provider,permission}){
    const controller=new AbortController(),requestId=randomUUID();
    const entry={runtime,wire,auditId,scope,controller,requestId};
    this.pending.set(requestId,entry);
    try{
      if(!file||!auditId||!scope||!Object.values(scope).every(approvalId))throw Error('未绑定可处理此审批的码舱主对话。');
      const d=readQueueDescriptor(file),dir=directory(file),ticket=path.join(dir,'scope-'+scopeKey(scope)+'.json');
      const deadline=this.now()+this.bindWait;
      let owner;
      do{
        controller.signal.throwIfAborted();
        owner=readPacket(ticket,d);
        if(owner&&sameScope(scope,owner)&&nonce(owner.hostId)&&typeof owner.publicKey==='string')break;
        if(this.now()>=deadline)throw Error('码舱未接入此子任务的审批。');
        await wait(this.interval,null,{signal:controller.signal});
      }while(true);
      const lease=path.join(dir,'host-'+owner.hostId+'.json');
      const alive=()=>{const h=readPacket(lease,d),b=readPacket(ticket,d);return b?.hostId===owner.hostId&&b.account===owner.account&&h?.hostId===owner.hostId&&h.account===owner.account&&h.until>=this.now();};
      if(!alive())throw Error('码舱审批窗口已断开。');
      const identity={...scope,requestId,hostId:owner.hostId,account:owner.account,bindingId:d.bindingId};
      const expiresAt=this.now()+this.timeout;
      const request=path.join(dir,'req-'+requestId+'.json'),response=path.join(dir,'response-'+requestId+'.json');
      Object.assign(entry,{d,dir,identity,request,response,expiresAt});
      const details={...identity,expiresAt,tool:display(wire.params.toolName,256),reason:display(wire.params.reason,4096),
        command:display(command,6000),details:display(summary,2000),cwd:display(cwd,4096),turnId:owner.turnId,model,provider,permission,...(reviewAction&&{reviewAction})};
      identity.digest=requestDigest(details);
      writePacket(request,d,{...details,digest:identity.digest},true);
      let touched=this.now();
      for(;;){
        controller.signal.throwIfAborted();
        if(this.now()>=expiresAt)throw Error('等待用户审批已超时。');
        if(!alive())throw Error('码舱审批窗口已断开。');
        const result=get(response);
        if(result){
          const p=result.payload;
          if(!sameRequest(identity,p)||!['allowed-once','rejected','cancelled'].includes(p.outcome)||!['user','guardian','current-model','selected-model'].includes(p.reviewer)||
            !verify(null,Buffer.from(JSON.stringify(p)),owner.publicKey,Buffer.from(result.signature,'base64')))throw Error('审批答复签名或归属不符。');
          entry.review={reviewer:p.reviewer,...(p.reviewId&&{reviewId:p.reviewId}),...(p.reviewModel&&{reviewModel:p.reviewModel}),...(p.reviewProvider&&{reviewProvider:p.reviewProvider})};
          entry.outcome=p.outcome;entry.replied=true;
          runtime.reply(wire.id,{outcome:p.outcome});return;
        }
        if(this.now()-touched>1500){const date=new Date();fs.utimesSync(request,date,date);touched=this.now();}
        await wait(this.interval,null,{signal:controller.signal});
      }
    }catch(error){
      if(!entry.replied&&!runtime.exited)runtime.reply(wire.id,null,{code:-32001,message:controller.signal.aborted?'DSH 审批已取消。':error.message});
      this.clear(entry);
    }
  }
  decided(runtime,auditId,outcome){
    for(const entry of this.pending.values())if(entry.runtime===runtime&&entry.auditId===auditId){
      try{
        if(entry.identity)writePacket(path.join(entry.dir,'ack-'+entry.requestId+'.json'),entry.d,{...entry.identity,outcome,expiresAt:entry.expiresAt});
      }finally{this.clear(entry);}
      return entry.outcome===outcome?entry.review:null;
    }
  }
  clear(entry){
    this.pending.delete(entry.requestId);entry.controller.abort();
    if(entry.request)fs.rmSync(entry.request,{force:true});
  }
  cancel(runtime){
    for(const entry of this.pending.values())if(entry.runtime===runtime){
      if(!entry.replied&&!runtime.exited){runtime.reply(entry.wire.id,{outcome:'cancelled'});entry.replied=true;}
      this.clear(entry);
    }
  }
}
