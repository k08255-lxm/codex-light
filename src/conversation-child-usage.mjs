import {contextFields} from '../public/context-usage.js';
import {dshLifecycleEvent,dshToolResultParentThreadId} from '../public/dsh.js';
import {validTaskId as validId} from './mobile-task-routes.mjs';

const parentOf=thread=>thread?.parentThreadId||thread?.source?.subAgent?.thread_spawn?.parent_thread_id;
function spawned(parent,item) {
  if(item?.type==='subAgentActivity'&&item.kind==='started')return [item.agentThreadId];
  if(item?.type==='collabAgentToolCall' && item.tool==='spawnAgent' && (!item.senderThreadId||item.senderThreadId===parent) && Array.isArray(item.receiverThreadIds))return item.receiverThreadIds;
  return [];
}
function dshChild(parent,item,live) {
  if(item?.tool!=='dsh_start')return null;
  const event=dshLifecycleEvent(item),owner=dshToolResultParentThreadId(item.result);
  return event?.kind==='started' && validId(event.id) && (owner===parent || !owner&&live) ? event.id : null;
}

// A thread's own context meter and its descendants' independent requests have
// different meanings. This index carries lineage and exposes additive usage only.
export class ConversationChildUsage {
  constructor({rpc,readUsage,readDshOwner,readDshUsage,dshSource,onChanged=()=>{},now=Date.now}) {
    Object.assign(this,{rpc,readUsage,readDshOwner,readDshUsage,dshSource,onChanged,now});
    this.reset();
  }
  reset() {
    this.parents=new Map();this.dsh=new Map();this.descriptions=new Map();this.scans=new Map();
    this.historyHeads=new Map();this.reads=new Map();
  }
  notifyAncestors(child) {
    const seen=new Set([child]);
    for(let parent=this.parents.get(child);parent&&!seen.has(parent);parent=this.parents.get(parent)){
      seen.add(parent);this.onChanged(parent);
    }
  }
  link(parent,child,fromMetadata=false) {
    const previous=this.parents.get(child);
    if(!validId(parent)||!validId(child)||parent===child||previous===parent||previous&&!fromMetadata)return false;
    this.parents.set(child,parent);
    if(this.parents.size>4096){const [id,owner]=this.parents.entries().next().value;this.parents.delete(id);this.historyHeads.delete(owner);}
    return true;
  }
  remember(thread) {
    if(!validId(thread?.id))return;
    // Keep only metadata needed to open and account for the verified rollout.
    const parent=parentOf(thread);
    if(validId(parent))this.link(parent,thread.id,true);
    if(typeof thread.path==='string'&&thread.path.length<=32768){
      this.descriptions.set(thread.id,{id:thread.id,parentThreadId:parent||null,path:thread.path});
      if(this.descriptions.size>4096)this.descriptions.delete(this.descriptions.keys().next().value);
    }
  }
  addDsh(parent,child) {
    if(this.dsh.has(child))return false;
    this.dsh.set(child,parent);
    if(this.dsh.size>4096){const [id,owner]=this.dsh.entries().next().value;this.dsh.delete(id);this.historyHeads.delete(owner);}
    return true;
  }
  observe({method,params={}}) {
    const parent=params.threadId||params.thread?.id;
    if(!validId(parent))return;
    if(method==='thread/started'){
      this.remember(params.thread);
      this.notifyAncestors(parent);return;
    }
    if(method==='item/completed'||method==='item/started'){
      let changed=false;
      for(const child of spawned(parent,params.item))if(this.link(parent,child))changed=true;
      const dsh=dshChild(parent,params.item,true);
      if(dsh&&this.addDsh(parent,dsh))changed=true;
      if(changed){this.onChanged(parent);this.notifyAncestors(parent);}
    }
    if(method==='thread/tokenUsage/updated'||method==='turn/completed'||method==='turn/interrupted')this.notifyAncestors(parent);
  }
  descendants(root) {
    const children=new Set(),queue=[root],index=new Map();
    for(const [child,parent] of this.parents){
      if(!index.has(parent))index.set(parent,[]);
      index.get(parent).push(child);
    }
    for(let i=0;i<queue.length;i++)for(const child of index.get(queue[i])||[]){
      if(child===root||children.has(child))continue;
      children.add(child);queue.push(child);
    }
    return children;
  }
  async discover(root,scans,loadDsh) {
    const current=()=>this.scans===scans;
    const issues=new Set();
    // Explicit parent metadata also protects against older engines silently
    // ignoring the ancestor filter. Never assign an unfiltered listing to root.
    await Promise.all([false,true].map(async archived=>{
      let cursor=null;
      const seen=new Set();
      while(current()){
        try{
          const result=await this.rpc.call('thread/list',{ancestorThreadId:root,sourceKinds:['subAgent','subAgentThreadSpawn'],modelProviders:[],archived,limit:64,...(cursor&&{cursor})});
          if(!current())return;
          if(!Array.isArray(result?.data)){issues.add('引擎未返回子代理目录。');break;}
          for(const thread of result.data)if(validId(parentOf(thread)))this.remember(thread);
          if(!result.nextCursor)break;
          if(seen.has(result.nextCursor)){issues.add('子代理目录返回了重复的分页位置。');break;}
          seen.add(result.nextCursor);
          cursor=result.nextCursor;
        }catch{issues.add('读取子代理目录失败。');break;}
      }
    }));
    if(!current())return '';
    // MCP children do not appear in the native index. Persisted spawn items
    // also recover native lineage on older engines. A copied item in a user
    // fork needs independent evidence of the original owner.
    const queue=[],visited=new Set(),owners=new Map(),heads=new Map();
    const enqueue=parent=>{
      if(visited.has(parent))return;
      visited.add(parent);queue.push({parent,cursor:null,seenCursors:new Set(),head:{previous:this.historyHeads.get(parent)}});
    };
    enqueue(root);
    for(const child of this.descendants(root))enqueue(child);
    // Round-robin cursors let small child threads finish alongside a long parent.
    for(let index=0;index<queue.length&&current();index++){
      const {parent,cursor,seenCursors,head}=queue[index];
      try{
        const result=await this.rpc.call('thread/items/list',{threadId:parent,sortDirection:'desc',limit:64,...(cursor&&{cursor})});
        if(!current())return '';
        if(!Array.isArray(result?.data)){issues.add('引擎未返回任务记录。');continue;}
        let reached=false;
        for(const {item,turnId} of result.data){
          const anchor=validId(item?.id)?JSON.stringify([turnId??null,item.id]):null;
          head.first??=anchor;
          if(anchor&&head.previous===anchor)reached=true;
          if((item?.tool==='dsh_start'||item?.type==='collabAgentToolCall'&&item.tool==='spawnAgent')&&
             ['inProgress','running'].includes(item.status))head.unfinished=true;
          const dsh=dshChild(parent,item,false);
          if(dsh)this.addDsh(parent,dsh);
          else if(item?.tool==='dsh_start'&&!dshToolResultParentThreadId(item.result)){
            const dispatch=dshLifecycleEvent(item);
            if(dispatch?.kind==='started'&&validId(dispatch.id)&&!this.dsh.has(dispatch.id)){
              owners.set(JSON.stringify([parent,dispatch.id]),{parent,id:dispatch.id});
            }
          }
          for(const child of spawned(parent,item)){
            if(!validId(child)||visited.has(child))continue;
            if(!this.parents.has(child)&&item.senderThreadId===parent)this.link(parent,child);
            if(!this.parents.has(child)){
              try{
                const {thread}=await this.rpc.call('thread/read',{threadId:child,includeTurns:false});
                if(!current())return '';
                if(thread?.id===child)this.remember(thread);
              }catch{issues.add('读取子代理所属对话失败。');continue;}
            }
            if(this.parents.get(child)===parent)enqueue(child);
            else if(!this.parents.has(child))issues.add('引擎未提供子代理所属的对话。');
          }
        }
        if(result.nextCursor&&!reached){
          if(seenCursors.has(result.nextCursor)){issues.add('任务历史返回了重复的分页位置。');continue;}
          seenCursors.add(result.nextCursor);
          queue.push({parent,cursor:result.nextCursor,seenCursors,head});
        }else if(!head.unfinished&&head.first){
          // Descending history is append-only. Revisit the whole overlapping page
          // to catch updated spawn results. A missing anchor falls back to all pages.
          heads.set(parent,head.first);
        }
      }catch{issues.add('读取任务历史失败。');}
    }
    let local;
    if(owners.size&&loadDsh){
      try{local=await loadDsh();}catch{/* The bridge can still verify ownership. */}
    }
    for(const {parent,id} of owners.values()){
      if(!current())return '';
      try{
        const owner=local?.agents.get(id)?.parent??await this.readDshOwner?.(parent,id);
        if(!current())return '';
        if(owner===parent)this.addDsh(parent,id);
        else if(!owner)issues.add('DSH 未提供这项任务所属的对话。');
      }catch{issues.add('读取 DSH 任务归属失败。');}
    }
    if(current()&&!issues.size)for(const [parent,first] of heads){
      this.historyHeads.delete(parent);this.historyHeads.set(parent,first);
      if(this.historyHeads.size>4096)this.historyHeads.delete(this.historyHeads.keys().next().value);
    }
    return [...issues].join('');
  }
  async read(root) {
    if(!validId(root))throw new TypeError('对话标识无效');
    if(this.reads.has(root))return this.reads.get(root);
    const pending=this.measure(root);
    this.reads.set(root,pending);
    try{return await pending;}finally{if(this.reads.get(root)===pending)this.reads.delete(root);}
  }
  async measure(root){
    const scans=this.scans;
    let dshRequest,requestedParents;
    const loadDsh=this.dshSource&&(()=>{
      const parents=[root,...this.descendants(root)].sort(),key=JSON.stringify(parents);
      if(key!==requestedParents){requestedParents=key;dshRequest=this.dshSource(parents);}
      return dshRequest;
    });
    let scan=scans.get(root);
    if(!scan||this.now()-scan.at>=30000){
      scan={at:Infinity,promise:this.discover(root,scans,loadDsh).finally(()=>{scan.at=this.now();})};
      scans.set(root,scan);
      if(scans.size>64)scans.delete(scans.keys().next().value);
    }
    let discoveryReason=await scan.promise;
    const assertCurrent=()=>{if(scans!==this.scans)throw new Error('计量所属的引擎已切换');};
    assertCurrent();
    const all=this.descendants(root),children=[...all];
    const dshAgents=new Map([...this.dsh].filter(([,parent])=>parent===root||all.has(parent)));
    let readDsh=this.readDshUsage;
    if(loadDsh){
      try{
        const source=await loadDsh();
        readDsh=source?.read;
        for(const [id,{parent}] of source?.agents??[])if(validId(id)&&(parent===root||all.has(parent)))dshAgents.set(id,parent);
      }catch{discoveryReason+='读取 DSH 任务目录失败。';readDsh=null;}
      assertCurrent();
    }
    const sources=[...children.map(id=>({id})),...[...dshAgents].map(([id,parent])=>({id,parent}))];
    const discoveryPartial=Boolean(discoveryReason);
    let tokenPartial=discoveryPartial,measuredPartial=false;
    let missingDsh=0;
    let total=null,usd=null,coveredTokens=0,measuredCount=0,costPartial=false;
    const breakdowns=[],reasons=new Set();
    for(let i=0;i<sources.length;i+=3){
      const group=sources.slice(i,i+3);
      const batch=await Promise.allSettled(group.map(async({id,parent})=>{
        if(parent)return readDsh?.(parent,id);
        let thread=this.descriptions.get(id);
        if(!thread){
          try{
            const read=await this.rpc.call('thread/read',{threadId:id,includeTurns:false});assertCurrent();
            if(read?.thread?.id===id)this.remember(read.thread);
          }catch{assertCurrent();} // Live statistics can still contain independent receipts.
          thread=this.descriptions.get(id)||{id};
        }
        if(!this.descendsFrom(id,root))return null;
        return this.readUsage(thread);
      }));
      assertCurrent();
      for(const [slot,entry] of batch.entries()){
        const value=entry.status==='fulfilled'&&entry.value;
        if(!Number.isSafeInteger(value?.total?.totalTokens)){if(group[slot].parent)missingDsh++;tokenPartial=true;costPartial=true;continue;}
        measuredCount++;
        const {inputTokens,cachedInputTokens,outputTokens}=value.total;
        breakdowns.push({inputTokens,cachedInputTokens,outputTokens});
        if(!total)total=Object.fromEntries(contextFields.map(([key])=>[key,0]));
        for(const [key] of contextFields)total[key]=total[key]!==null&&Number.isSafeInteger(value.total[key])?total[key]+value.total[key]:null;
        if(typeof value.usd==='number'&&Number.isFinite(value.usd))usd=(usd??0)+value.usd;
        coveredTokens+=value.coveredTokens??0;
        measuredPartial ||= value.tokenPartial??value.partial;
        costPartial ||= value.partial || value.usd==null || value.coveredTokens!==value.total.totalTokens;
        if(value.reason)reasons.add(value.reason);
      }
    }
    tokenPartial ||= measuredPartial;
    // Preserve usable components of mixed records when their strict sum is unknown.
    const mixed=breakdowns.length>1&&['inputTokens','cachedInputTokens','outputTokens'].some(key=>total[key]===null);
    return {count:sources.length,missingDsh,measuredCount,total,...(mixed&&{breakdowns}),usd,coveredTokens,
      ...(reasons.size&&{reason:[...reasons].join('；')}),discoveryPartial,discoveryReason,measuredPartial,tokenPartial,partial:tokenPartial||costPartial};
  }
  descendsFrom(id,root) {
    const seen=new Set();
    while(id&&!seen.has(id)){
      if(id===root)return true;
      seen.add(id);id=this.parents.get(id);
    }
    return false;
  }
}
