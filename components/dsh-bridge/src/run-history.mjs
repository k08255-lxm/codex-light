// The bridge journal is append-only. Reconstruct old releases from their
// actual prompt/start/end receipts and use explicit dispatch generations when available.
const terminal=new Set(['completed','interrupted','error','failed','context_exhausted','closed','cancelled']);
const validGeneration=s=>typeof s==='string'&&s.length>0&&s.length<=256&&!/[\x00-\x1f\x7f]/.test(s);
const clip=(s,n)=>typeof s==='string'&&s.length>n?s.slice(0,n-1)+'…':s;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const endStatus=(kind,code)=>kind==='completed'?'completed':['cancelled','interrupted','aborted'].includes(kind)?'interrupted':code==='CONTEXT_WINDOW_EXCEEDED'?'context_exhausted':'error';
const types="'bridge/dispatch','bridge/prompt','turn/start','turn/end','bridge/dispatch-ended','runtime/exit','error'";
function createState(){return {runs:[],generations:new Map(),native:new Map(),events:new Map(),unpairedStarts:[],unpairedPrompts:[],tail:null};}
function newRun(s,id,e,generationId){
  const run={agentId:id,runId:generationId??'event:'+e.seq,taskTurn:s.runs.length+1,startEventId:e.seq,startedAt:e.time,status:'starting'};
  if(generationId){run.generationId=generationId;s.generations.set(generationId,run);}
  s.runs.push(run);return run;
}
function read(db,id,s,tail){
  const rows=db.prepare(`SELECT seq,time,type,json_extract(data,'$.generationId') generation,
    json_extract(data,'$.turn') nativeTurn,json_extract(data,'$.mode') mode,substr(json_extract(data,'$.task'),1,241) task,
    json_extract(data,'$.reason.kind') reason,json_extract(data,'$.reason.error.code') code,json_extract(data,'$.status') status
    FROM events WHERE agent=? AND seq>? AND seq<=? AND type IN (${types}) ORDER BY seq`).iterate(id,s.tail?.seq??0,tail.seq);
  const finalText=db.prepare(`SELECT type,substr(json_extract(data,'$.text'),1,321) text,json_extract(data,'$.interrupted') interrupted
    FROM events WHERE agent=? AND seq<? AND seq>=? AND type IN ('assistant/message','turn/start','turn/end') ORDER BY seq DESC LIMIT 1`);
  for(const e of rows){
    const gen=validGeneration(e.generation)?e.generation:null;
    let run=gen?s.generations.get(gen):null;
    if(e.type==='bridge/dispatch'){
      run??=newRun(s,id,e,gen);if(e.task)run.task=clip(e.task,240);
    }else if(e.type==='bridge/prompt'){
      if(!gen&&e.mode==='steer'&&s.runs.length&&!terminal.has(s.runs.at(-1).status)){s.events.set(e.seq,s.runs.at(-1));continue;}
      if(!run&&gen)run=newRun(s,id,e,gen);
      if(!run){
        run=s.unpairedStarts.pop();
        if(!run){run=newRun(s,id,e,null);s.unpairedPrompts.push(run);}
      }
      if(e.task)run.task=clip(e.task,240);
    }else if(e.type==='turn/start'){
      if(!run&&gen)run=newRun(s,id,e,gen);
      if(!run){
        run=s.unpairedPrompts.shift();
        if(!run){run=newRun(s,id,e,null);s.unpairedStarts=[run];}
      }
      run.status='running';delete run.endEventId;delete run.endedAt;delete run.answer;
      if(e.nativeTurn!=null)s.native.set(e.nativeTurn,run);
    }else{
      const last=s.runs.at(-1);
      run??=(e.nativeTurn!=null?s.native.get(e.nativeTurn):null)??(!gen||!last?.generationId?last:null);
      if(!run)continue;
      if(e.type==='turn/end'){
        if(run.endEventId)continue;
        run.status=endStatus(e.reason,e.code);
        if(run.status==='completed'){
          const answer=finalText.get(id,e.seq,run.startEventId);
          if(answer?.type==='assistant/message'&&!answer.interrupted&&answer.text)run.answer=clip(answer.text,320);
        }
      }else{
        if(terminal.has(run.status))continue; // Normal shutdown after a completed SDK turn is not a new failure.
        run.status=e.type==='bridge/dispatch-ended'&&terminal.has(e.status)?e.status:'error';
      }
      run.endEventId=e.seq;run.endedAt=e.time;
    }
    s.events.set(e.seq,run);
  }
  s.tail=tail;
}
export class DshRunHistory {
  constructor(){this.cache=new Map();}
  read(db,id){
    const tail=db.prepare('SELECT seq,time,type FROM events WHERE agent=? ORDER BY seq DESC LIMIT 1').get(id);
    if(!tail){this.cache.delete(id);return createState();}
    let state=this.cache.get(id);
    if(state?.tail){
      const last=state.tail,anchor=tail.seq===last.seq?tail:db.prepare('SELECT time,type FROM events WHERE seq=? AND agent=?').get(last.seq,id);
      if(tail.seq<last.seq||anchor?.time!==last.time||anchor?.type!==last.type)state=null;
    }
    state??=createState();
    if(state.tail?.seq!==tail.seq)read(db,id,state,tail);
    this.cache.delete(id);this.cache.set(id,state);
    while(this.cache.size>128)this.cache.delete(this.cache.keys().next().value);
    return state;
  }
}
export function atEvent(state,seq){
  const exact=state.events.get(seq);if(exact)return exact;
  let lo=0,hi=state.runs.length;
  while(lo<hi){const mid=(lo+hi)>>>1;if(state.runs[mid].startEventId<=seq)lo=mid+1;else hi=mid;}
  return state.runs[lo-1];
}
export function recentRuns(state,agent,limit=16){
  const runs=state.runs.slice(-limit).map(r=>({...r})),last=runs.at(-1);
  if(last&&agent){
    if(!terminal.has(last.status)&&terminal.has(agent.status))last.status=agent.status;
    if(!last.generationId&&validGeneration(agent.callback_generation)&&last.status===agent.status)last.generationId=agent.callback_generation;
  }
  return runs;
}
export function pageRuns(state,events){
  const visible=new Map();
  for(const e of events){
    const run=atEvent(state,e.seq);
    if(!run)continue;
    e.runId=run.runId;e.taskTurn=run.taskTurn;
    if(run.generationId)e.generationId=run.generationId;
    visible.set(run.runId,run);
  }
  return [...visible.values()].sort((a,b)=>a.taskTurn-b.taskTurn).map(r=>({...r}));
}
