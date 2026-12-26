import {changeEvidence,summarizeFileRows} from './change-stats.js';
import {absolutePath,retainMeasuredChanges,mergeDelegatedFileSummary,delegatedItemsForTurn} from './delegated-changes.js';
import {fileSummary} from './state.js';

const failed=new Set(['failed','declined','rejected','cancelled','canceled']);
const delegateId=r=>r.id??JSON.stringify([r.agentId,String(r.eventId)]);
const compactRow=r=>({...r,diffs:[],diffLocations:r.diffLocations?.map(v=>v?{...v}:null)??[],previewPending:Boolean(r.previewPending||r.diffs?.length)});
const emptySummary=()=>({count:0,rows:[],running:false,added:null,removed:null,turnId:null});

// The active transcript owns diff bodies. Across navigation keep only paths,
// operation identities and measured counts, so two edits to one file can be
// updated or withdrawn independently without guessing from aggregate totals.
export class TurnFileCache {
  constructor({maxThreads=16,maxBytes=8*1024*1024,threadBytes=3*1024*1024}={}){
    Object.assign(this,{maxThreads,maxBytes,threadBytes});this.clear();
  }
  clear(){this.threads=new Map();this.active=null;this.compact=new WeakMap();this.memo=new Map();this.inventory=null;this.lastFiles=null;this.bytes=0;}
  forget(id){for(const [key,t] of this.threads)if(t.id===id){this.bytes-=t.bytes;this.threads.delete(key);if(this.active===t)this.select(null,null);}}
  select(scope,id){
    if(this.active?.scope!==scope||this.active?.id!==id){this.memo.clear();this.compact=new WeakMap();this.inventory=null;this.lastFiles=null;}
    if(!scope||!id){this.active=null;return;}
    const key=JSON.stringify([scope,id]);
    let t=this.threads.get(key);
    if(!t)t={id,scope,primary:new Map(),delegates:new Map(),net:new Map(),latest:new Map(),sizes:new Map(),bytes:0};
    this.threads.delete(key);this.threads.set(key,t);this.active=t;this.trim();
  }
  trim(){
    while(this.threads.size>this.maxThreads||this.bytes>this.maxBytes){
      const [key,t]=this.threads.entries().next().value;
      this.bytes-=t.bytes;this.threads.delete(key);if(t===this.active){this.active=null;break;}
    }
  }
  put(bucket,key,value){
    const t=this.active;if(!t||t.oversized)return;
    const sizeKey=JSON.stringify([bucket,key]),previous=t.sizes.get(sizeKey)??0;
    const size=value===null?0:2*(sizeKey.length+JSON.stringify(value).length)+96;
    t.bytes+=size-previous;this.bytes+=size-previous;
    if(value===null){t[bucket].delete(key);t.sizes.delete(sizeKey);}
    else{t[bucket].set(key,value);t.sizes.set(sizeKey,size);}
    if(t.bytes>this.threadBytes){
      for(const map of [t.primary,t.delegates,t.net,t.latest,t.sizes])map.clear();
      this.bytes-=t.bytes;t.bytes=0;t.oversized=true;this.memo.clear();this.lastFiles=null;
    }
    this.trim();
  }
  small(changes,item){
    const fields=[item?.type,item?.status,item?._complete,item?._fileChangeSource];
    for(const c of changes)fields.push(c.path,c.kind?.type??c.kind,c.kind?.move_path,c.diff,c.diffFormat,c.diffTruncated,c.binary,c.statsReason,c.lineStats?.added,c.lineStats?.removed,c.previewPending,c.reportedDiff);
    const prior=this.compact.get(changes);
    if(prior?.fields.length===fields.length&&fields.every((v,i)=>v===prior.fields[i]))return prior.result;
    const result=changes.map(c=>{
      const {added,removed,reason}=changeEvidence(c,item);
      return {path:c.path,kind:{type:c.kind?.type??c.kind,...(c.kind?.move_path&&{move_path:c.kind.move_path})},...(added!==null?{lineStats:{added,removed}}:{statsReason:reason}),
        ...((typeof c.diff==='string'||c.reportedDiff)&&{reportedDiff:true}),...((c.diff||c.previewPending)&&{previewPending:true})};
    });
    this.compact.set(changes,{fields,result});return result;
  }
  // Partial lists can only add evidence or explicitly retract an operation.
  // A completed inventory also proves which operations have disappeared.
  reconcileAgent(source,id,present,rejected,complete){
    let changed=false;
    for(const [key,r] of this.active?.delegates??[]){
      if(r.source!==source||r.agentId!==id)continue;
      if(rejected.has(key)||complete&&!present.has(key)){this.put('delegates',key,null);changed=true;}
    }
    return changed;
  }
  removeDsh(thread,agent,id){
    const key=JSON.stringify([agent,String(id)]);
    if(this.active?.id!==thread||!this.active.delegates.has(key))return false;
    this.put('delegates',key,null);return true;
  }
  historyPage(pager,items,complete){
    const t=this.active;if(!t||t.id!==pager.threadId)return;
    if(this.inventory?.pager!==pager)this.inventory={pager,missing:new Map(t.primary)};
    const missing=this.inventory.missing;
    for(const item of items)if(item.type==='fileChange')missing.delete(JSON.stringify([item._turnId,item.id]));
    if(!complete)return;
    for(const [key,prior] of missing)if(t.primary.get(key)===prior){this.put('primary',key,null);this.memo.delete(prior.turnId);}
    this.inventory=null;
  }
  knownTurns(ids){
    const t=this.active;if(!t)return;
    for(const [key,r] of t.primary)if(!ids.has(r.turnId))this.put('primary',key,null);
    for(const [key,r] of t.delegates)if(!ids.has(r.turnId))this.put('delegates',key,null);
    for(const key of t.net.keys())if(!ids.has(key))this.put('net',key,null);
    if(t.latest.has('pill')&&!ids.has(this.last().turnId))this.put('latest','pill',null);
  }
  delegates(records){
    const t=this.active;if(!t||t.oversized)return records;
    const all=new Map(t.delegates);
    for(const r of records){
      const key=delegateId(r),prior=t.delegates.get(key),restored=retainMeasuredChanges(prior?.changes,r.changes),changes=this.small(restored);
      if(prior?.changes!==changes||prior.turnId!==r.turnId||prior.cwd!==r.cwd)
        this.put('delegates',key,{id:r.id,eventId:r.eventId,agentId:r.agentId,cwd:r.cwd,turnId:r.turnId,success:true,
          source:r.id?'native':'dsh',changes});
      all.set(key,restored===r.changes?r:{...r,changes:restored});
    }
    return [...all.values()];
  }
  primaryFiles(turnId,items,diff,options){
    const t=this.active;if(!t||t.oversized)return fileSummary(items,diff,options);
    const merged=new Map(),changedNet=new Set();
    const retired=changes=>{if(typeof diff!=='string'&&t.net.has(turnId))for(const c of changes)changedNet.add(absolutePath(c.path,options.cwd));};
    for(const [key,r] of t.primary)if(r.turnId===turnId)merged.set(key,r);
    for(const item of items){
      if(item.type!=='fileChange'||!item.id)continue;
      const key=JSON.stringify([turnId,item.id]);
      if(failed.has(item.status)){const old=merged.get(key);if(old){retired(old.changes);this.put('primary',key,null);}merged.delete(key);continue;}
      if(!Array.isArray(item.changes))continue;
      const prior=t.primary.get(key);
      let current=item;
      if(item.status==='completed'&&item._complete!==false){
        let changes=this.small(item.changes,item);
        const preserved=retainMeasuredChanges(prior?.changes,changes);
        if(preserved!==changes){changes=preserved;current={...item,changes:item.changes.map((c,i)=>({...c,lineStats:changes[i].lineStats,statsReason:changes[i].statsReason}))};}
        if(prior?.changes!==changes){
          if(prior&&t.net.has(turnId)&&typeof diff!=='string'&&JSON.stringify(prior.changes)!==JSON.stringify(changes)){retired(prior.changes);retired(changes);}
          this.put('primary',key,{id:item.id,turnId,type:'fileChange',status:'completed',changes});
        }
      }else if(prior)continue;
      merged.set(key,current);
    }
    const files=fileSummary([...merged.values()],diff,options);
    if(changedNet.size&&t.net.has(turnId))this.put('net',turnId,t.net.get(turnId).filter(r=>!changedNet.has(absolutePath(r.fullPath||r.path,options.cwd))));
    if(typeof diff==='string'&&(files.rows.some(r=>r.statsBasis==='net')||!diff.trim())){
      const rows=files.rows.map(compactRow),previous=t.net.get(turnId);
      if(!previous||JSON.stringify(previous)!==JSON.stringify(rows))this.put('net',turnId,rows);
    }else if(t.net.has(turnId)){
      const restored=new Map(files.rows.map(r=>[absolutePath(r.fullPath||r.path,options.cwd),r]));
      for(const row of t.net.get(turnId))restored.set(absolutePath(row.fullPath||row.path,options.cwd),row);
      return summarizeFileRows([...restored.values()],options.running);
    }
    return files;
  }
  filesForTurn(turnId,items,diff,delegated,options){
    const {cwd,running}=options,keys=[];
    for(const item of items)if(item.type==='fileChange')keys.push(item.id,item.status,item._complete,Array.isArray(item.changes)?this.small(item.changes,item):null);
    for(const r of delegated)keys.push(delegateId(r),r.cwd,this.small(r.changes));
    const previous=this.memo.get(turnId);
    if(previous&&previous.cwd===cwd&&previous.running===running&&previous.diff===diff&&
       previous.keys.length===keys.length&&keys.every((v,i)=>v===previous.keys[i]))return previous.files;
    const primary=this.primaryFiles(turnId,items,diff,options);
    const secondary=fileSummary(delegatedItemsForTurn(delegated,turnId,cwd),null,options);
    const files=mergeDelegatedFileSummary(primary,secondary,{cwd});
    if(!this.active?.oversized){
      const pending=new Set();
      for(const r of delegated)for(const c of r.changes)if(c.previewPending)pending.add(absolutePath(c.path,r.cwd||cwd));
      for(const [key,r] of this.active?.primary??[])if(r.turnId===turnId)for(const c of r.changes)if(c.previewPending)pending.add(absolutePath(c.path,cwd));
      for(const row of files.rows)if(!row.diffs.length&&row.net!=='unchanged'&&pending.has(absolutePath(row.fullPath||row.path,cwd)))row.previewPending=true;
      const size=files.rows.reduce((n,r)=>n+r.diffs.reduce((s,d)=>s+2*d.length,0),keys.length*32+2*(diff?.length??0));
      this.memo.delete(turnId);
      if(size<=this.threadBytes)this.memo.set(turnId,{cwd,running,diff,keys,files,size});
      let bytes=0,count=0;
      for(const [id,v] of [...this.memo].reverse())if((bytes+=v.size)>this.threadBytes||++count>256)this.memo.delete(id);
    }
    return files;
  }
  last(){return this.active?.latest.get('pill')?.summary??emptySummary();}
  pill(turns,next){
    const t=this.active;if(!t||t.oversized)return next;
    const old=t.latest.get('pill'),turn=turns.find(r=>r.id===next.turnId);
    if(!turn){
      if(old&&turns.some(row=>row.id===old.summary.turnId)){this.put('latest','pill',null);return next;}
      return old?.summary??next;
    }
    const time=turn.meta?.startedAtMs??null;
    if(old&&old.summary.turnId!==turn.id&&!turns.some(r=>r.id===old.summary.turnId)&&
       turn.status!=='running'&&(time===null||old.time===null||time<old.time))return old.summary;
    if(this.lastFiles?.deref()===turn.files&&old?.summary.turnId===turn.id)return next;
    this.lastFiles=new WeakRef(turn.files);
    const summary={...next,rows:next.rows.map(compactRow)};
    const value={time,summary};
    if(!old||JSON.stringify(old)!==JSON.stringify(value))this.put('latest','pill',value);
    return next;
  }
}
