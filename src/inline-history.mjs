import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {contextFields,contextSnapshot} from '../public/context-usage.js';
import {createLocalUsageParser,MAX_RECOVERY_LOG_BYTES,replyTiming} from './local-usage.mjs';
import {approvalMode} from '../public/permission-mode.js';
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
export const defaultRolloutRoots=()=>['sessions','archived_sessions'].map(p=>path.join(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),p));
const within=(root,file)=>{const r=path.relative(root,file);return r&&!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep);};
// Codex on Windows can report the same file as C:\... or \\?\C:\....
function rolloutPath(value){
 if(process.platform!=='win32'||typeof value!=='string')return value;
 if(/^\\\\\?\\[a-z]:\\/i.test(value))return value.slice(4);
 if(/^\\\\\?\\UNC\\/i.test(value))return '\\\\'+value.slice(8);
 return value;
}
async function openThreadRollout({rollout,threadId,roots=defaultRolloutRoots(),caseSensitive=false}){
 rollout=rolloutPath(rollout);
 roots=roots.map(rolloutPath);
 const samePath=caseSensitive?((a,b)=>a===b):same;
 if(typeof rollout!=='string'||!path.isAbsolute(rollout)||!roots.some(r=>within(path.resolve(r),rollout)&&(!caseSensitive||rollout.startsWith(path.resolve(r)+path.sep)))||!path.basename(rollout).endsWith('-'+threadId+'.jsonl'))return null;
 for(let p=rollout;;p=path.dirname(p)){const s=await fs.lstat(p);if(s.isSymbolicLink())throw Error('History link refused');if(path.dirname(p)===p)break;}
 if(!samePath(await fs.realpath(rollout),path.resolve(rollout)))throw Error('History path changed');
 const before=await fs.lstat(rollout,{bigint:true});
 const handle=await fs.open(rollout,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
 try{
  const info=await handle.stat({bigint:true});
  if(!info.isFile()||info.nlink!==1n||before.isSymbolicLink()||info.dev!==before.dev||info.ino!==before.ino||
   !samePath(await fs.realpath(rollout),path.resolve(rollout)))throw Error('History file changed');
  return {handle,info:{dev:info.dev,ino:info.ino,birthtimeNs:info.birthtimeNs,mtimeNs:info.mtimeNs,ctimeNs:info.ctimeNs,size:Number(info.size)}};
 }catch(error){await handle.close();throw error;}
}

const PERMISSION_MODE_CACHE=new Map();
const MAX_PERMISSION_MODE_CACHE=128;
const INLINE_IMAGE_CACHE=new Map();
let inlineImageCacheBytes=0;
const MAX_INLINE_IMAGE_CACHE=16;
const MAX_INLINE_IMAGE_CACHE_BYTES=16*1024*1024;
function cacheLru(map,key,value,max){
 map.delete(key);map.set(key,value);
 while(map.size>max)map.delete(map.keys().next().value);
}
async function readExactEdge(handle,pos,len){
 const buf=Buffer.allocUnsafe(len);let off=0;
 while(off<len){const r=await handle.read(buf,off,len-off,pos+off);if(!r.bytesRead)break;off+=r.bytesRead;}
 return buf.subarray(0,off);
}
// Native thread/read exposes no approvals reviewer. Look for the latest settings
// record belonging to this exact thread, skipping copied parent records in forks.
export async function readRecordedPermissionMode({rollout,threadId,roots,caseSensitive=false}){
 const opened=await openThreadRollout({rollout,threadId,roots,caseSensitive});
 if(!opened)return null;
 const {handle,info}=opened;
 try{
  const edgeLen=Math.min(info.size,256),tailLen=Math.min(info.size,4096);
  const headEdge=edgeLen?await readExactEdge(handle,0,edgeLen):Buffer.alloc(0);
  const tailEdge=tailLen?await readExactEdge(handle,info.size-tailLen,tailLen):Buffer.alloc(0);
  const edgeHash=createHash('sha256').update(headEdge).update(tailEdge).digest('base64');
  const cacheKey=`${rollout}\0${threadId}\0${caseSensitive?1:0}\0${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}:${edgeHash}`;
  if(PERMISSION_MODE_CACHE.has(cacheKey)){
   const hit=PERMISSION_MODE_CACHE.get(cacheKey);
   cacheLru(PERMISSION_MODE_CACHE,cacheKey,hit,MAX_PERMISSION_MODE_CACHE);
   return hit;
  }
  const chunkSize=256*1024,limit=Math.max(0,info.size-32*1024*1024);
  const head=Buffer.allocUnsafe(Math.min(info.size,chunkSize));
  const first=await handle.read(head,0,head.length,0),endOfHeader=head.indexOf(10);
  if(endOfHeader<0||endOfHeader>=first.bytesRead){cacheLru(PERMISSION_MODE_CACHE,cacheKey,null,MAX_PERMISSION_MODE_CACHE);return null;}
  const header=JSON.parse(head.subarray(0,endOfHeader).toString('utf8'));
  if(header.type!=='session_meta'||header.payload?.id!==threadId){cacheLru(PERMISSION_MODE_CACHE,cacheKey,null,MAX_PERMISSION_MODE_CACHE);return null;}
  let carry=Buffer.alloc(0),skipSuffix=false;
  for(let end=info.size;end>limit;){
   const start=Math.max(limit,end-chunkSize),buf=Buffer.allocUnsafe(end-start);
   if((await handle.read(buf,0,buf.length,start)).bytesRead!==buf.length)return null;
   const chunk=carry.length?Buffer.concat([buf,carry]):buf;
   let pos=chunk.length;
   while(pos>0){
    const newline=chunk.lastIndexOf(10,pos-1);
    if(newline<0)break;
    const line=chunk.subarray(newline+1,pos);pos=newline;
    if(skipSuffix){skipSuffix=false;continue;}
    if(!line.includes('"thread_settings_applied"'))continue;
    let row;try{row=JSON.parse(line.toString('utf8'));}catch{continue;}
    const event=row.payload,settings=event?.thread_settings;
    if(row.type!=='event_msg'||event?.type!=='thread_settings_applied'||event.thread_id!==threadId)continue;
    const mode=approvalMode(settings?.approval_policy,settings?.approvals_reviewer,settings?.permission_profile?.type==='disabled'||settings?.sandbox_policy?.type==='danger-full-access');
    cacheLru(PERMISSION_MODE_CACHE,cacheKey,mode,MAX_PERMISSION_MODE_CACHE);
    return mode;
   }
   // Discard the partial suffix of large tool messages instead of retaining megabytes.
   skipSuffix=skipSuffix||pos>chunkSize;
   carry=skipSuffix?Buffer.alloc(0):chunk.subarray(0,pos);end=start;
  }
  cacheLru(PERMISSION_MODE_CACHE,cacheKey,null,MAX_PERMISSION_MODE_CACHE);
  return null;
 }finally{await handle.close();}
}

export async function readInlineHistoryImage({rollout,threadId,imagePath,roots,caseSensitive=false}){
 const samePath=caseSensitive?((a,b)=>a===b):same;
 const opened=await openThreadRollout({rollout,threadId,roots,caseSensitive});
 if(!opened)return null;
 const {handle:h,info}=opened;
 try{
  if(info.size>256*1024*1024)return null;
  const imgKey=`${rollout}\0${threadId}\0${caseSensitive?imagePath:imagePath.toLowerCase()}\0${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  if(INLINE_IMAGE_CACHE.has(imgKey)){
   const cached=INLINE_IMAGE_CACHE.get(imgKey);
   INLINE_IMAGE_CACHE.delete(imgKey);INLINE_IMAGE_CACHE.set(imgKey,cached);
   return cached;
  }
  let parts=[],partsLen=0,skip=false,verified=false,total=0;const start=Date.now();
  const processLine=line=>{
   if(!verified){
    if(!line.includes('"session_meta"'))return undefined;
    let row;try{row=JSON.parse(line.toString('utf8'));}catch{return undefined;}
    if(row.type==='session_meta'){if(row.payload?.id!==threadId)return null;verified=true;}
    return undefined;
   }
   if(!line.includes('<image name='))return undefined;
   let row;try{row=JSON.parse(line.toString('utf8'));}catch{return undefined;}
   if(row.type==='session_meta'){if(row.payload?.id!==threadId)return null;verified=true;return undefined;}
   if(row.type!=='response_item'||row.payload?.type!=='message'||row.payload?.role!=='user'||!Array.isArray(row.payload.content))return undefined;
   const items=row.payload.content;
   for(let i=0;i+1<items.length;i++){
    if(items[i]?.type!=='input_text'||typeof items[i].text!=='string')continue;
    const match=/^<image name=\[Image #\d+\] path="([^"\r\n]+)">\r?\n?$/.exec(items[i].text);
    if(!match||!samePath(match[1],imagePath)||items[i+1]?.type!=='input_image')continue;
    const uri=items[i+1].image_url;if(typeof uri!=='string'||uri.length>14*1024*1024)return null;
    const data=/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(uri);if(!data)return null;
    const bytes=Buffer.from(data[2],'base64');if(bytes.length>10*1024*1024||bytes.toString('base64')!==data[2])return null;
    return {bytes,mime:data[1]};
   }
   return undefined;
  };
  for await(const chunk of h.createReadStream({autoClose:false,highWaterMark:256*1024})){
   total+=chunk.length;if(total>256*1024*1024||Date.now()-start>8000)return null;
   let pos=0,nl;
   while((nl=chunk.indexOf(10,pos))>=0){
    const slice=chunk.subarray(pos,nl);pos=nl+1;
    if(skip){parts=[];partsLen=0;skip=false;continue;}
    const line=parts.length?Buffer.concat([...parts,slice],partsLen+slice.length):slice;
    parts=[];partsLen=0;
    const outcome=processLine(line);
    if(outcome!==undefined){
     if(outcome&&outcome.bytes.length<=MAX_INLINE_IMAGE_CACHE_BYTES){
      INLINE_IMAGE_CACHE.set(imgKey,outcome);inlineImageCacheBytes+=outcome.bytes.length;
      while(INLINE_IMAGE_CACHE.size>MAX_INLINE_IMAGE_CACHE||inlineImageCacheBytes>MAX_INLINE_IMAGE_CACHE_BYTES){
       const [oldKey,oldVal]=INLINE_IMAGE_CACHE.entries().next().value;
       INLINE_IMAGE_CACHE.delete(oldKey);inlineImageCacheBytes-=oldVal.bytes.length;
      }
     }
     return outcome;
    }
   }
   if(pos<chunk.length){
    const tail=chunk.subarray(pos);
    if(!skip){
     if(partsLen+tail.length>32*1024*1024){parts=[];partsLen=0;skip=true;}
     else{parts.push(tail);partsLen+=tail.length;}
    }
   }
  }
  return null;
 }finally{await h.close();}
}

const HISTORY_CONTEXT_HEAD=256*1024;
const HISTORY_CONTEXT_TAIL=4*1024*1024;
const fromLog = values => Object.fromEntries(contextFields.map(([key])=>[
 key,values?.[key.replace(/[A-Z]/g,letter=>'_'+letter.toLowerCase())],
]));

// Price only attributable counter differences, grouped by their recorded model and provider.
function historyCostGroups(usage,completeFile,child) {
 if(usage.attribution!=='observed-differences-only')return [];
 if(usage.receiptCoverage!==undefined)return usage.requests.map(receipt=>({
  ...receipt,responseRecord:!!receipt.responseId,coverageComplete:completeFile&&usage.receiptCoverage,
 }));
 const groups=new Map();
 for(const {model,provider,tokens,timestamp,serviceTier,turnId,codexPlan} of usage.increments){
  // The public rates can change at a specified hour, including within a turn.
  const hour=Number.isFinite(Date.parse(timestamp))?Math.floor(Date.parse(timestamp)/3600000):null;
  const key=JSON.stringify([turnId,model,provider,serviceTier,hour,codexPlan]),group=groups.get(key);
  if(!group){groups.set(key,{turnId,model,provider,serviceTier,timestamp,tokens:{...tokens},...(codexPlan&&{codexPlan})});continue;}
  for(const field of Object.keys(tokens))group.tokens[field]=group.tokens[field]===null||tokens[field]===null?null:group.tokens[field]+tokens[field];
 }
 if(child){
  const sum=usage.increments.reduce((total,row)=>total+row.tokens.totalTokens,0);
  const complete=completeFile&&sum===usage.snapshot?.totalTokens&&usage.turns.length>0&&usage.turns.every(turn=>turn.coverageComplete);
  for(const group of groups.values())group.coverageComplete=complete;
 }
 return [...groups.values()];
}

// Retain numeric observations from the bounded tail, never conversation text.
function contextRecords(bytes,position,cutoff,threadId,skipFirst){
 const rows=[];
 for(let start=0;start<bytes.length;){
  let end=bytes.indexOf(10,start);if(end<0)end=bytes.length;
  const at=position+start,line=bytes.subarray(start,end);start=end+1;
  if(skipFirst){skipFirst=false;continue;}
  if(at<=cutoff||!line.includes('"session_meta"')&&!line.includes('"thread_settings_applied"')&&
      !line.includes('"token_count"')&&!line.includes('"time_to_first_token_ms"')&&!line.includes('"content_token_count"'))continue;
  let row;try{row=JSON.parse(line.toString('utf8'));}catch{continue;}
  if(row.type==='session_meta'){rows.push({at,meta:true});continue;}
  const e=row.payload;
  if(row.type!=='event_msg'||!e)continue;
  if(e.type==='thread_settings_applied'&&e.thread_id===threadId){rows.push({at,owner:true});continue;}
  if(e.type==='token_count'&&e.info){
   const snapshot=contextSnapshot({threadId,turnId:e.turn_id,tokenUsage:{last:fromLog(e.info.last_token_usage),
    total:fromLog(e.info.total_token_usage),modelContextWindow:e.info.model_context_window}});
   if(snapshot&&(snapshot.window!==null||[...Object.values(snapshot.last),...Object.values(snapshot.total)].some(v=>v!==null)))rows.push({at,snapshot});
  }else if(e.type==='item_completed'){
   const sample=replyTiming(e,threadId,new Set());
   if(sample)rows.push({at,sample,item:e.item.id});
  }else if((e.type==='task_complete'||e.type==='turn_complete')&&typeof e.turn_id==='string'&&e.turn_id.length&&e.turn_id.length<=256&&
    Number.isSafeInteger(e.time_to_first_token_ms)&&e.time_to_first_token_ms>=0&&(!Number.isFinite(e.duration_ms)||e.time_to_first_token_ms<=e.duration_ms)){
   rows.push({at,turn:e.turn_id,ttft:e.time_to_first_token_ms});
  }
 }
 return rows;
}
function contextSummary(rows,needsOwner,owns,offset){
 const ttfts=new Map(),replies=new Map(),seen=new Set();let snapshot=null;
 for(const row of rows){
  if(row.meta){
   if(!needsOwner)return null;
   owns=false;snapshot=null;ttfts.clear();replies.clear();seen.clear();continue;
  }
  if(row.owner)owns=true;
  if(!owns)continue;
  if(row.snapshot)snapshot=row.snapshot;
  if(row.turn)ttfts.set(row.turn,row.ttft);
  if(row.sample){
   const s=row.sample,key=JSON.stringify([s.turnId,row.item]);
   if(seen.has(key))continue;
   seen.add(key);
   const previous=replies.get(s.turnId);
   if(previous){previous.decodeMs+=s.decodeMs;previous.decodeTokens+=s.decodeTokens;}
   else replies.set(s.turnId,{...s});
  }
 }
 return {snapshot:snapshot?{...snapshot,source:'history'}:null,timings:{
  ttftMs:ttfts.size?[...ttfts.values()].reduce((sum,v)=>sum+v,0)/ttfts.size:null,
  partial:offset>0||!owns,...(replies.size&&{replies:[...replies.values()]})}};
}
const digest=bytes=>createHash('sha256').update(bytes).digest('base64');
const sameFile=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.birthtimeNs===b.birthtimeNs;
const EDGE_BYTES=4096;

/** Recover only the verified thread's latest recorded token counters. */
export async function readInlineHistoryContext({rollout,threadId,roots,caseSensitive=false,onTimings,includeCost=false,cache}){
 const opened=await openThreadRollout({rollout,threadId,roots,caseSensitive});
 if(!opened)return null;
 const {handle,info}=opened;
 try{
  async function read(position,length){
   const bytes=Buffer.allocUnsafe(length);let offset=0;
   while(offset<length){
    const {bytesRead}=await handle.read(bytes,offset,length-offset,position+offset);
    if(!bytesRead)throw Error('History truncated while reading');
    offset+=bytesRead;
   }
   return bytes;
  }
  const key=JSON.stringify([rollout,threadId,caseSensitive,roots??defaultRolloutRoots()]);
  let prior=cache?.get(key);
  if(prior&&!sameFile(info,prior.info))prior=null;
  const deliver=result=>{
   if(result&&onTimings){
    const {costGroups,costThroughTokens,...speed}=result.timings;
    onTimings(includeCost?result.timings:speed);
   }
   return result?.snapshot??null;
  };
  if(prior&&info.size===prior.info.size&&info.mtimeNs===prior.info.mtimeNs&&info.ctimeNs===prior.info.ctimeNs&&(!includeCost||prior.cost)){
   cache.delete(key);cache.set(key,prior);return deliver(prior.result);
  }
  cache?.delete(key);
  const full=info.size<=MAX_RECOVERY_LOG_BYTES,offset=Math.max(0,info.size-HISTORY_CONTEXT_TAIL);
  let append=prior&&full&&prior.completeLine&&info.size>prior.info.size&&(!includeCost||prior.cost);
  if(append){
   const length=Math.min(EDGE_BYTES,prior.info.size);
   append=digest(await read(0,length))===prior.headHash&&digest(await read(prior.info.size-length,length))===prior.endHash;
  }
  let prefix,firstEnd,header,headOwner,headHash,rows,bytes,parser,completeLine;
  if(append){
   ({header,headOwner,headHash,parser}=prior);
   bytes=await read(prior.info.size,info.size-prior.info.size);
   rows=prior.rows.filter(r=>r.at>offset);
   rows.push(...contextRecords(bytes,prior.info.size,offset,threadId,false));
   // A short file's head grows along with it.
   if(prior.info.size<EDGE_BYTES)headHash=digest(await read(0,Math.min(EDGE_BYTES,info.size)));
   if(header.needsOwner&&prior.info.size<HISTORY_CONTEXT_HEAD){
    const owner=rows.find(r=>r.owner&&r.at<HISTORY_CONTEXT_HEAD);
    if(owner)headOwner=owner.at;
   }
  }else{
   prefix=await read(0,Math.min(info.size,HISTORY_CONTEXT_HEAD));
   firstEnd=prefix.indexOf(10);if(firstEnd<0)return null;
   const meta=JSON.parse(prefix.toString('utf8',0,firstEnd));
   if(meta.type!=='session_meta'||meta.payload?.id!==threadId)return null;
   const data=meta.payload;
   header={needsOwner:Boolean(data.parent_thread_id||data.forked_from_id||data.history_base||data.source?.subagent),child:Boolean(data.parent_thread_id||data.source?.subagent?.thread_spawn)};
   headHash=digest(prefix.subarray(0,EDGE_BYTES));
   if(header.needsOwner){
    const head=prefix.subarray(0,prefix.lastIndexOf(10)+1);
    headOwner=contextRecords(head,0,0,threadId,true).find(r=>r.owner)?.at;
   }
   const start=includeCost&&full?0:offset;
   bytes=info.size===prefix.length?prefix:await read(start,info.size-start);
   rows=contextRecords(bytes,start,offset,threadId,true);
   if(includeCost)parser=createLocalUsageParser({sourceId:'thread-history'});
  }
  completeLine=bytes.at(-1)===10;
  const result=contextSummary(rows,header.needsOwner,!header.needsOwner||headOwner<offset,offset);
  if(!result)return null;
  if(parser){
   if(full)parser.append(bytes);
   else{
    parser.append(prefix.subarray(0,firstEnd+1));
    const start=bytes.indexOf(10);
    if(start>=0)parser.append(bytes.subarray(start+1));
   }
   result.timings.costGroups=historyCostGroups(parser.result(),full,header.child);
   result.timings.costThroughTokens=result.snapshot?.total?.totalTokens??null;
  }
  const after=await handle.stat({bigint:true});
  if(after.size<BigInt(info.size)||after.nlink!==1n||!sameFile(info,after)||
     after.size===BigInt(info.size)&&(after.mtimeNs!==info.mtimeNs||after.ctimeNs!==info.ctimeNs))return null;
  if(cache){
   const length=Math.min(EDGE_BYTES,info.size);
   const endHash=digest(bytes.length>=length?bytes.subarray(bytes.length-length):await read(info.size-length,length));
   cache.set(key,{info,header,headOwner,headHash,endHash,rows,result,completeLine,cost:!!parser,parser:full?parser:null});
   // Keep numeric state for recent conversations under both an entry and a
   // source-size budget. Oversized sources retain only their bounded tail.
   while(cache.size>32)cache.delete(cache.keys().next().value);
   let weight=0;
   for(const [id,entry] of [...cache].reverse()){
    weight+=Math.min(entry.info.size,entry.parser?MAX_RECOVERY_LOG_BYTES:HISTORY_CONTEXT_TAIL);
    if(weight>128*1024*1024)cache.delete(id);
   }
  }
  return deliver(result);
 }finally{await handle.close();}
}
