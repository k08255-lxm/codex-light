import fs from 'node:fs';
import path from 'node:path';
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {directory,put,readPacket,writePacket,scopeKey,sameScope,sameRequest,nonce,approvalId,leaseMs,requestDigest,reviewerMetadata} from '../components/dsh-bridge/src/approval-channel.mjs';

const stale=()=>Object.assign(Error('此 DSH 审批已失效，请刷新对话。'),{status:409,code:'STALE_APPROVAL',outcome:'notExecuted'});
const unknown=()=>Object.assign(Error('审批决定已发送，尚未收到 DSH 的决定回执。'),{status:409,code:'DSH_APPROVAL_UNCONFIRMED',outcome:'unknown'});
export class DshChildApprovals {
  constructor({file,descriptor,active,connected,account,authorized,onEvent,reviewChildApproval,now=Date.now}){
    Object.assign(this,{file,descriptor,active,connected,account,authorized,onEvent,reviewChildApproval,now});
    this.keys=generateKeyPairSync('ed25519');this.hostId=randomUUID();
    this.publicKey=this.keys.publicKey.export({type:'spki',format:'pem'});
    this.bindings=new Map();this.requests=new Map();this.entries=new Map();this.lastBeat=0;
  }
  bind(scope,turnId,task){
    if(!this.active()||!approvalId(turnId))return;
    const id=scopeKey(scope),prior=this.bindings.get(id);
    if(prior&&prior.account===this.account())return;
    const body={...scope,hostId:this.hostId,publicKey:this.publicKey,account:this.account(),turnId};
    this.dir??=directory(this.file);
    for(const p of this.bindings.values())if(p.threadId===scope.threadId&&p.taskId===scope.taskId)this.revoke(p);
    this.bindings.set(id,{...body,task:typeof task==='string'&&task.length<=65536?task:''});this.heartbeat();
    writePacket(path.join(this.dir,'scope-'+id+'.json'),this.descriptor,body);
  }
  heartbeat(){
    this.lastBeat=this.now();writePacket(path.join(this.dir,'host-'+this.hostId+'.json'),this.descriptor,{hostId:this.hostId,account:this.account(),until:this.lastBeat+leaseMs});
  }
  valid(p){
    const owner=this.bindings.get(scopeKey(p));
    return this.active()&&owner?.hostId===this.hostId&&p.hostId===this.hostId&&sameScope(owner,p)&&owner.turnId===p.turnId&&owner.account===p.account&&p.account===this.account()&&this.authorized(p)&&p.expiresAt>this.now();
  }
  readLive(id){
    const file=path.join(this.dir,'req-'+id+'.json');
    const stat=fs.statSync(file,{throwIfNoEntry:false});
    if(!stat||this.now()-stat.mtimeMs>leaseMs)return null;
    try{
      const p=readPacket(file,this.descriptor);
      return p?.requestId===id&&p.digest===requestDigest(p)&&this.valid(p)?p:null;
    }catch{this.invalidPacket=true;return null;}
  }
  tick(){
    if(!this.dir)return;
    if(!this.active()){if(!this.connected())this.reset();return;}
    for(const scope of this.bindings.values())if(!this.authorized(scope))this.revoke(scope);
    if(this.now()-this.lastBeat>=2500)this.heartbeat();
    for(const [id,entry] of this.entries)if(!entry.sending&&!this.readLive(id))this.hide(entry);
    const files=fs.readdirSync(this.dir);
    for(const name of files){
      const match=/^(req|ack|response)-([a-f0-9-]{36})\.json$/.exec(name);
      if(!match||!nonce(match[2]))continue;
      const [,kind,id]=match;
      const file=path.join(this.dir,name),s=fs.statSync(file,{throwIfNoEntry:false});
      if(s&&this.now()-s.mtimeMs>15*60_000){fs.rmSync(file,{force:true});continue;}
      if(kind!=='req'||this.entries.has(id)||fs.existsSync(path.join(this.dir,'response-'+id+'.json')))continue;
      const p=this.readLive(id);if(!p)continue;
      const entry={p,id:'dsh-child:'+id,controller:new AbortController(),sending:false};this.entries.set(id,entry);
      void this.present(entry).catch(e=>{this.hide(entry);this.onEvent({method:'bridge/warning',params:{threadId:p.threadId,message:e.message}});});
    }
  }
  async present(entry){
    const p=entry.p;
    let warning='';
    const scope=this.bindings.get(scopeKey(p));
    const evidence=this.rootEvidence?.(p);
    if(this.reviewChildApproval&&p.reviewAction&&scope?.task&&evidence){
      try{
        const result=await this.reviewChildApproval({...p,task:scope.task,rootEvidence:evidence,signal:entry.controller.signal});
        if(result){
          if(evidence!==this.rootEvidence?.(p))throw Error('等待审批期间用户更新了指令。');
          if(!['guardian','current-model','selected-model'].includes(result.reviewer)||!['allowed-once','rejected','cancelled'].includes(result.outcome))throw Error('审查服务没有返回可验证的决定。');
          await this.send(entry,result.outcome,reviewerMetadata(result));return;
        }
      }catch(error){
        if(entry.controller.signal.aborted)return;
        if(entry.sending)throw error;
        warning='自动审查未确认决定，需要你处理。';
      }
    }
    if(entry.controller.signal.aborted||!this.readLive(p.requestId)){this.hide(entry);return;}
    const request={id:entry.id,method:'item/commandExecution/requestApproval',params:{threadId:p.threadId,turnId:p.turnId,
      itemId:entry.id,cwd:p.cwd,command:p.command||p.tool,reason:['DSH 子代理 '+p.taskId+' 请求使用 '+p.tool,p.details,p.reason,warning].filter(Boolean).join('\n'),
      dshChildApproval:{taskId:p.taskId,generationId:p.generationId,tool:p.tool,reviewer:'user'},availableDecisions:['accept','decline','cancel']}};
    this.requests.set(entry.id,request);this.onEvent(request);
  }
  respond(id,result,error){
    const entry=this.entries.get(id.slice('dsh-child:'.length));
    if(!entry||!this.requests.has(id))throw stale();
    const outcome=error?'cancelled':{accept:'allowed-once',decline:'rejected',cancel:'cancelled'}[result?.decision];
    if(!outcome)throw stale();return this.send(entry,outcome,{reviewer:'user'});
  }
  async send(entry,outcome,reviewer){
    const p=entry.p;
    if(entry.sending||!sameRequest(p,this.readLive(p.requestId)))throw stale();
    const {threadId,taskId,generationId,hostId,account,requestId,bindingId,digest}=p;
    const payload={threadId,taskId,generationId,hostId,account,requestId,bindingId,digest,outcome,...reviewer};
    const response=path.join(this.dir,'response-'+requestId+'.json'),ack=path.join(this.dir,'ack-'+requestId+'.json');
    put(response,{payload,signature:sign(null,Buffer.from(JSON.stringify(payload)),this.keys.privateKey).toString('base64')},true);
    entry.sending=true;
    try{
      const end=this.now()+6500;
      while(this.now()<end){
        const receipt=readPacket(ack,this.descriptor);
        if(receipt&&sameRequest(p,receipt)){
          if(receipt.outcome!==outcome)throw stale();
          fs.rmSync(ack,{force:true});fs.rmSync(response,{force:true});return;
        }
        if(entry.controller.signal.aborted)throw unknown();
        await wait(100);
      }
      throw unknown();
    }finally{this.hide(entry);}
  }
  hide(entry){
    entry.controller.abort();this.entries.delete(entry.p.requestId);
    if(this.requests.delete(entry.id))this.onEvent({method:'serverRequest/resolved',params:{threadId:entry.p.threadId,requestId:entry.id}});
  }
  revoke(scope){
    const key=scopeKey(scope);this.bindings.delete(key);
    const file=path.join(this.dir,'scope-'+key+'.json');
    if(readPacket(file,this.descriptor)?.hostId===this.hostId)fs.rmSync(file,{force:true});
    for(const entry of this.entries.values())if(sameScope(entry.p,scope))this.hide(entry);
  }
  reset(){
    for(const p of this.bindings.values())this.revoke(p);
    if(this.dir)fs.rmSync(path.join(this.dir,'host-'+this.hostId+'.json'),{force:true});
    this.dir=null;
  }
}
