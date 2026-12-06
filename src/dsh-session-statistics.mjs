import {createReadStream} from 'node:fs';
import {lstat,readdir} from 'node:fs/promises';
import path from 'node:path';
import * as zlib from 'node:zlib';
import {dshRequestMetadata,dshUsageCounters} from '../components/dsh-bridge/src/usage.mjs';

// DSH appends independently compressed Zstandard frames. Locate their exact
// boundaries from header/block lengths so a partially written tail can resume.
function frameLength(b){
  if(b.length<5)return 0;
  if(b.readUInt32LE()!==0xfd2fb528)throw Error('DSH 日志的压缩帧无效');
  const flag=b[4],single=(flag&32)!==0,size=flag>>6;
  if(flag&8)throw Error('DSH 日志使用尚不支持的压缩帧');
  let at=5+(single?0:1)+[0,1,2,4][flag&3]+[single?1:0,2,4,8][size];
  while(at+3<=b.length){
    const header=b.readUIntLE(at,3),type=(header>>1)&3;
    if(type===3)throw Error('DSH 日志压缩块无效');
    at+=3+(type===1?1:header>>3);
    if(header&1){at+=flag&4?4:0;return at<=b.length?at:0;}
  }
  return 0;
}
const maxRecord=64*1024*1024;
const date=ms=>Number.isSafeInteger(ms)&&ms>=0&&ms<8.64e15?new Date(ms).toISOString():null;
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=256&&!/[\x00-\x20\x7f]/.test(id);
const empty=()=>({offset:0,turns:new Map(),requests:new Map(),steps:new Map(),route:null,id:null});

function observe(state,line){
  if(!line)return;
  const e=JSON.parse(line),d=e.data??{};
  if(e.type==='session'){if(validId(e.id))state.id=e.id;return;}
  if(!state.id||!Number.isSafeInteger(e.seq))return;
  const turn=d.turn,step=turn+':'+d.step;
  if(e.type==='request/context'){
    state.route=dshRequestMetadata(null,null,null,d);return;
  }
  if(!Number.isSafeInteger(turn))return;
  if(e.type==='turn/start'){
    state.turns.set(turn,{start:date(e.time),status:'inProgress',end:null});state.route=null;state.steps.clear();
  }else if(e.type==='turn/end'){
    const row=state.turns.get(turn);
    if(row){row.status=d.reason?.kind==='completed'?'completed':['cancelled','aborted','interrupted'].includes(d.reason?.kind)?'interrupted':'failed';row.end=date(e.time);}
  }else if(e.type==='step/start')state.steps.set(step,e.time);
  else if(e.type==='assistant/message'){
    const tokens=dshUsageCounters(d.usage),timestamp=date(e.time);
    if(tokens&&timestamp)state.requests.set(e.seq,{agentId:state.id,sessionSeq:e.seq,turn,tokens,timestamp,...dshRequestMetadata(d,state.steps.get(step),e.time,state.route)});
    state.steps.delete(step);
  }
}

async function append(file,state,size,compressed){
  if(size===state.offset)return;
  let buffer=Buffer.alloc(0);
  const chunks=createReadStream(file,{start:state.offset,end:size-1,highWaterMark:256*1024});
  for await(const chunk of chunks){
    buffer=buffer.length?Buffer.concat([buffer,chunk]):chunk;
    if(buffer.length>maxRecord)throw Error('DSH 日志单条记录过大');
    if(compressed){
      let n;
      while((n=frameLength(buffer))>0){
        const decoded=zlib.zstdDecompressSync(buffer.subarray(0,n),{maxOutputLength:maxRecord});
        for(const line of decoded.toString('utf8').split('\n'))observe(state,line.trimEnd());
        buffer=buffer.subarray(n);state.offset+=n;
      }
    }else{
      const last=buffer.lastIndexOf(10);
      if(last>=0){
        for(const line of buffer.subarray(0,last).toString('utf8').split('\n'))observe(state,line.trimEnd());
        state.offset+=last+1;buffer=buffer.subarray(last+1);
      }
    }
  }
}

export class DshSessionStatistics {
  constructor(){this.files=new Map();this.queue=Promise.resolve();}
  read(root,allowed){
    const next=this.queue.then(()=>this.scan(root,allowed));
    this.queue=next.catch(()=>{});return next;
  }
  async scan(root,allowed){
    const sessions=new Map(),warnings=new Set();
    if(!path.isAbsolute(root)||allowed?.size===0)return {sessions,warnings:[]};
    let projects;
    try{projects=await readdir(root,{withFileTypes:true});}
    catch(e){if(e.code!=='ENOENT')warnings.add('无法读取 DSH 会话日志目录。');return {sessions,warnings:[...warnings]};}
    for(const project of projects.filter(d=>d.isDirectory())){
      const base=path.join(root,project.name);
      let dirs;
      try{dirs=await readdir(base,{withFileTypes:true});}catch{warnings.add('部分 DSH 项目日志无法读取。');continue;}
      for(const dir of dirs.filter(d=>d.isDirectory())){
        if(allowed&&!allowed.has(dir.name)&&!allowed.has(dir.name.replace(/^session-/,'')))continue;
        for(const name of ['session.v4.jsonl.zstd','session.v4.jsonl']){
          const file=path.join(base,dir.name,name);
          try{
            const stat=await lstat(file);if(!stat.isFile())continue;
            const compressed=name.endsWith('.zstd');
            if(compressed&&!zlib.zstdDecompressSync){warnings.add('读取压缩 DSH 日志需要支持 Zstandard 的 Node 运行时。');continue;}
            let state=this.files.get(file);
            if(!state||state.ino!==stat.ino||state.size>stat.size||state.size===stat.size&&state.mtime!==stat.mtimeMs)state=empty();
            if(state.size!==stat.size||state.mtime!==stat.mtimeMs)await append(file,state,stat.size,compressed);
            Object.assign(state,{ino:stat.ino,size:stat.size,mtime:stat.mtimeMs});
            this.files.set(file,state);
            if(state.id&&(!allowed||allowed.has(state.id)))sessions.set(state.id,state);
          }catch(e){if(e.code!=='ENOENT')warnings.add('部分 DSH 会话日志暂时无法完整读取。');}
        }
      }
    }
    return {sessions,warnings:[...warnings]};
  }
}

// Preserve original bridge receipts and their stable IDs. The native journal
// can supply the exact request route and timings that older bridges omitted.
export function mergeDshStatistics(bridge,roots,native,{includeStandalone=false}={}){
  const turns=[...bridge.turns,...roots.turns],requests=[...bridge.requests,...roots.requests];
  const known=new Set([...bridge.requests.map(r=>r.agentId),...roots.turns.map(r=>r.threadId)]);
  for(const row of requests){
    const receipt=native.sessions.get(row.agentId)?.requests.get(row.sessionSeq);
    if(receipt){
      row.model=receipt.model??row.model;row.provider=receipt.provider??row.provider;
      row.performance={...row.performance,...receipt.performance};
    }
  }
  if(includeStandalone)for(const [sessionId,session] of native.sessions){
    if(known.has(sessionId))continue;
    const byTurn=new Map();
    for(const r of session.requests.values()){
      const turnId='dsh:'+sessionId+':turn:'+r.turn;
      let turn=byTurn.get(turnId);
      if(!turn){
        const life=session.turns.get(r.turn),start=life?.start??r.timestamp;
        turn={id:JSON.stringify([sessionId,turnId]),kind:'turn',source:'dsh',threadId:sessionId,turnId,model:r.model,provider:r.provider,account:null,submissionCount:1,
          timestamp:start,startedAt:start,completedAt:life?.end??null,status:life?.status??'unknown',performance:{},tokens:{...r.tokens},tokensComplete:true,outputTokensComplete:true};
        byTurn.set(turnId,turn);turns.push(turn);
      }else for(const key of Object.keys(r.tokens))turn.tokens[key]=turn.tokens[key]!=null&&r.tokens[key]!=null?turn.tokens[key]+r.tokens[key]:null;
      requests.push({...r,source:'dsh',threadId:sessionId,turnId,responseId:'dsh:'+sessionId+':sdk:'+r.sessionSeq});
    }
  }
  return {turns,requests};
}
