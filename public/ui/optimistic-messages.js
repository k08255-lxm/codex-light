import {userMessageAttachments} from '../file-reference.js';
// Ephemeral display state only. The durable mutation ledger remains the authority for retries.
export class OptimisticMessages {
 constructor(onRemove=()=>{}){this.rows=new Map();this.claimed=new Set();this.onRemove=onRemove;}
 begin({threadId=null,generation,text,images=[],files=[],beforeIds=[],afterItemId=null,method='turn/start'}){
  const row={id:globalThis.crypto.randomUUID(),threadId,generation,text,images:images.map(x=>({id:x.id,name:x.name})),files:files.map(x=>({id:x.id,name:x.name,size:x.size})),beforeIds:[...beforeIds],afterItemId,method,status:'sending',requestId:null,turnId:null,error:''};
  this.rows.set(row.id,row);return row;
 }
 patch(id,values){const row=this.rows.get(id);if(row)Object.assign(row,values);return row;}
 resolve(requestId,decision,result,error=''){
  const row=[...this.rows.values()].find(x=>x.requestId===requestId);if(!row)return;
  if(decision==='succeeded'){
   if(row.method==='thread/start')this.patch(row.id,{threadId:result?.thread?.id||row.threadId,status:'notExecuted',error:'对话已创建，消息尚未发送。'});
   else this.patch(row.id,{status:'accepted',turnId:result?.turn?.id||result?.turnId||row.turnId,error:''});
  }else this.patch(row.id,{status:decision==='notExecuted'?'notExecuted':decision==='failed'?'failed':'unknown',error});
 }
 visible(threadId,generation){return [...this.rows.values()].filter(x=>x.threadId?x.threadId===threadId:!threadId&&x.generation===generation);}
 timeline(threadId,items){
  this.reconcile(threadId,items);
  const pending=[...this.rows.values()].filter(row=>row.threadId===threadId&&row.status==='accepted'&&row.turnId&&row.method!=='turn/steer');
  if(!pending.length)return items;
  const result=[...items],tails=new Map();
  for(const row of pending){
   const first=result.findIndex(item=>item._turnId===row.turnId);
   const anchor=tails.get(row.afterItemId)||row.afterItemId;
   const after=result.findIndex(item=>item.id===anchor);
   let index=after>=0?after+1:result.length;
    if(first>=0)index=first;
    else if(after<0&&row.afterItemId===null)index=0;
   const id='sent:'+row.id;
   const content=[{type:'text',text:[row.text,...row.images.map(file=>'附件 · '+file.name)].filter(Boolean).join('\n')}];
   result.splice(index,0,{id,type:'userMessage',content,_localFiles:row.files,_turnId:row.turnId,_local:true,_complete:true});
   tails.set(row.afterItemId,id);
  }
  return result;
 }
 reconcile(threadId,items){
  for(const row of this.rows.values()){
   if(row.threadId!==threadId||!['accepted','unconfirmed'].includes(row.status)||!row.turnId)continue;
   const native=items.find(item=>{
    if(item.type!=='userMessage'||item._local||item._turnId!==row.turnId||row.beforeIds.includes(item.id)||this.claimed.has(item.id))return false;
    const parts=item.content||[], display=userMessageAttachments(parts);
    if(display.text.trim()!==row.text.trim())return false;
    const audio=parts.filter(part=>['audio','localAudio'].includes(part.type)).length;
    if(display.files.length+audio!==row.files.length||!display.files.every(f=>row.files.some(sent=>f.name===sent.name&&f.size===sent.size)))return false;
    if(parts.filter(part=>['image','localImage'].includes(part.type)).length!==row.images.length)return false;
    return true;
   });
   if(native){
    this.claimed.add(native.id);
    if(this.claimed.size>2048)this.claimed.delete(this.claimed.values().next().value);
    this.remove(row.id);
   }
  }
 }
 finishSteers(threadId,turnId){
  let changed=false;
  for(const row of this.rows.values())if(row.threadId===threadId&&row.turnId===turnId&&row.method==='turn/steer'&&row.status==='accepted'){
   row.status='unconfirmed';changed=true;
  }
  return changed;
 }
 remove(id){
  const row=this.rows.get(id);
  if(this.rows.delete(id))this.onRemove(row);
 }
}
