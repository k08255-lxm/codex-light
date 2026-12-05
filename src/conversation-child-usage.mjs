import {contextFields} from '../public/context-usage.js';
import {dshLifecycleEvent,dshToolResultParentThreadId} from '../public/dsh.js';
import {validTaskId as validId} from './mobile-task-routes.mjs';

const maxChildren=128, maxPages=8;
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
  constructor({rpc,readUsage,onChanged=()=>{},now=Date.now}) {
    Object.assign(this,{rpc,readUsage,onChanged,now});
    this.reset();
  }
  reset() {
    this.parents=new Map();this.dsh=new Map();this.descriptions=new Map();this.scans=new Map();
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
    if(this.parents.size>4096)this.parents.delete(this.parents.keys().next().value);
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
    if(this.dsh.size>4096)this.dsh.delete(this.dsh.keys().next().value);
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
  async discover(root,scans) {
    const current=()=>this.scans===scans;
    let partial=false;
    // Explicit parent metadata also protects against older engines silently
    // ignoring the ancestor filter. Never assign an unfiltered listing to root.
    for(const archived of [false,true]){
      let cursor=null;
      for(let page=0;page<maxPages&&current();page++){
        try{
          const result=await this.rpc.call('thread/list',{ancestorThreadId:root,sourceKinds:['subAgent','subAgentThreadSpawn'],modelProviders:[],archived,limit:64,...(cursor&&{cursor})});
          if(!current())return true;
          if(!Array.isArray(result?.data)){partial=true;break;}
          for(const thread of result.data)if(validId(parentOf(thread)))this.remember(thread);
          if(!result.nextCursor)break;
          if(result.nextCursor===cursor||page===maxPages-1){partial=true;break;}
          cursor=result.nextCursor;
        }catch{partial=true;break;}
      }
    }
    // MCP children do not appear in the native index. Persisted spawn items
    // also recover native lineage on older engines. A copied item in a user
    // fork needs independent evidence of the original owner.
    // Budget a first page for the root and every measured child, with a
    // bounded allowance for older activity in those conversations.
    const pageBudget=1+maxChildren+maxPages;
    let lookups=maxChildren;
    const queue=[],visited=new Set();
    const enqueue=parent=>{
      if(visited.has(parent))return;
      if(visited.size>=1+maxChildren){partial=true;return;}
      visited.add(parent);queue.push({parent,cursor:null,seenCursors:new Set()});
    };
    enqueue(root);
    for(const child of this.descendants(root))enqueue(child);
    // Share the page budget across threads. A long main conversation can use
    // the spare pages after shorter children finish, without starving them.
    for(let index=0;index<queue.length&&current();index++){
      if(index>=pageBudget){partial=true;break;}
      const {parent,cursor,seenCursors}=queue[index];
      try{
        const result=await this.rpc.call('thread/items/list',{threadId:parent,sortDirection:'desc',limit:64,...(cursor&&{cursor})});
        if(!current())return true;
        if(!Array.isArray(result?.data)){partial=true;continue;}
        for(const {item} of result.data){
          const dsh=dshChild(parent,item,false);
          if(dsh)this.addDsh(parent,dsh);
          else if(item?.tool==='dsh_start'&&dshLifecycleEvent(item)&&!dshToolResultParentThreadId(item.result))partial=true;
          for(const child of spawned(parent,item)){
            if(!validId(child)||visited.has(child))continue;
            if(!this.parents.has(child)&&item.senderThreadId===parent)this.link(parent,child);
            if(!this.parents.has(child)){
              if(!lookups){partial=true;continue;}
              lookups--;
              try{
                const {thread}=await this.rpc.call('thread/read',{threadId:child,includeTurns:false});
                if(!current())return true;
                if(thread?.id===child)this.remember(thread);
              }catch{partial=true;continue;}
            }
            if(this.parents.get(child)===parent)enqueue(child);
            else if(!this.parents.has(child))partial=true;
          }
        }
        if(result.nextCursor){
          if(seenCursors.has(result.nextCursor)){partial=true;continue;}
          seenCursors.add(result.nextCursor);
          queue.push({parent,cursor:result.nextCursor,seenCursors});
        }
      }catch{partial=true;}
    }
    return partial;
  }
  async read(root) {
    if(!validId(root))throw new TypeError('对话标识无效');
    const scans=this.scans;
    let scan=scans.get(root);
    if(!scan||this.now()-scan.at>=30000){
      scan={at:Infinity,promise:this.discover(root,scans).finally(()=>{scan.at=this.now();})};
      scans.set(root,scan);
      if(scans.size>64)scans.delete(scans.keys().next().value);
    }
    const discoveryPartial=await scan.promise;
    let tokenPartial=discoveryPartial,measuredPartial=false;
    const assertCurrent=()=>{if(scans!==this.scans)throw new Error('计量所属的引擎已切换');};
    assertCurrent();
    const all=this.descendants(root),children=[...all].slice(0,maxChildren);
    let dshCount=0;
    for(const parent of this.dsh.values())if(parent===root||all.has(parent))dshCount++;
    if(all.size>maxChildren||dshCount)tokenPartial=true;
    let total=null,usd=null,coveredTokens=0,measuredCount=0,costPartial=false;
    const breakdowns=[],reasons=new Set();
    for(let i=0;i<children.length;i+=3){
      const batch=await Promise.allSettled(children.slice(i,i+3).map(async id=>{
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
      for(const entry of batch){
        const value=entry.status==='fulfilled'&&entry.value;
        if(!Number.isSafeInteger(value?.total?.totalTokens)){tokenPartial=true;costPartial=true;continue;}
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
    return {count:all.size+dshCount,measuredCount,total,...(mixed&&{breakdowns}),usd,coveredTokens,
      ...(reasons.size&&{reason:[...reasons].join('；')}),discoveryPartial,measuredPartial,tokenPartial,partial:tokenPartial||costPartial};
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
