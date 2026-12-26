import {events as projectEvents,eventProjection} from './projection.mjs';
import {DshRunHistory,pageRuns,atEvent} from './run-history.mjs';

const clipHistoryText=value=>value.length>12000?`${value.slice(0,12000)}\n…〔显示已截断〕`:value;
export function settledStatus(reason) {
  if(reason?.kind==='completed')return 'completed';
  if(['cancelled','interrupted'].includes(reason?.kind))return 'interrupted';
  if(reason?.error?.code==='CONTEXT_WINDOW_EXCEEDED')return 'context_exhausted';
  return 'error';
}
// Read-only projections shared by the bridge and clients of older local bridges.
export class DshEventJournal {
  constructor(db,runHistory=new DshRunHistory()){this.db=db;this.runHistory=runHistory;}
  historyEvents(id, before, limit=80, {maxChars=48000}={}) {
    const tail=this.db.prepare('SELECT MAX(seq) AS seq FROM events WHERE agent=?').get(id).seq??0;
    const state=this.runHistory.read(this.db,id),latest=state.runs.at(-3)?.startEventId??0;
    const upper=before??tail+1,lower=before===undefined?latest:0;
    const rows=this.db.prepare('SELECT * FROM events WHERE agent=? AND seq<? AND seq>=? ORDER BY seq DESC LIMIT 512').all(id,upper,lower);
    let scanned=upper,used=512;
    const visible=[];
    for(const row of rows){
      if(visible.length===limit)break;
      const item=this.historyEvent(id,row);
      if(item){
        const run=atEvent(state,row.seq);if(run)item.taskTurn=run.taskTurn;
        const size=JSON.stringify(item).length;
        if(visible.length&&used+size>maxChars)break;
        visible.push(item);used+=size;
      }
      scanned=row.seq;
    }
    const older=!!this.db.prepare('SELECT 1 FROM events WHERE agent=? AND seq<? LIMIT 1').get(id,scanned);
    const context=[];
    if(before===undefined&&older){
      // A single busy turn can push every conversation message off the first
      // page. Include its earlier speech independently of the tool cursor.
      const speech=this.db.prepare(`SELECT * FROM events WHERE agent=? AND seq>=? AND seq<? AND
        (type IN ('bridge/prompt','bridge/parent-message','bridge/parent-reply') OR (type='assistant/message' AND length(json_extract(data,'$.text'))>0))
        ORDER BY (type='bridge/prompt') DESC,seq DESC LIMIT 80`).all(id,latest,scanned);
      let size=0;
      for(const row of speech){
        const item=this.historyEvent(id,row);
        if(!item)continue;
        if(size+item.text.length>maxChars)continue;
        context.push(item);size+=item.text.length;
      }
    }
    const runs=pageRuns(state,[...visible,...context]);
    return {agent_id:id,direction:'backward',events:visible.reverse(),...(context.length&&{context_events:context.sort((a,b)=>a.seq-b.seq)}),runs,tail_cursor:tail,before_cursor:older?scanned:null,has_older:older};
  }
  historyEvent(id,row){
    const data=JSON.parse(row.data);
    const base={event_id:row.seq,seq:row.seq,time:row.time};
    if(row.type==='bridge/dispatch')return {...base,type:'task/start',taskStatus:'starting'};
    if(row.type==='turn/start')return data.generationId?null:{...base,type:'task/start',taskStatus:'running'};
    if(row.type==='bridge/dispatch-ended')return {...base,type:'task/end',taskStatus:data.status};
    if(['bridge/prompt','bridge/parent-reply'].includes(row.type)&&typeof data.task==='string')return {...base,type:'user/message',text:clipHistoryText(data.task)};
    if(row.type==='bridge/parent-message'&&typeof data.text==='string')return {...base,type:'assistant/message',text:clipHistoryText(data.text)};
    if(row.type==='turn/end'){
      const previous=this.db.prepare("SELECT seq,type,data FROM events WHERE agent=? AND seq<? AND type IN ('assistant/message','turn/start','turn/end') ORDER BY seq DESC LIMIT 1").get(id,row.seq);
      const message=previous?.type==='assistant/message'?JSON.parse(previous.data):null;
      const taskStatus=settledStatus(data.reason);
      return message?.text&&!message.interrupted&&taskStatus==='completed'
        ?{...base,type:'assistant/final',message_event_id:previous.seq,text:clipHistoryText(message.text),taskStatus}
        :{...base,type:'task/end',taskStatus};
    }
    const item=eventProjection(row,{includeProgress:true,includeDescendants:true,includeToolEvents:true});
    if(!item||item.type==='assistant/message'&&!item.text)return null;
    if(typeof item.text==='string')item.text=clipHistoryText(item.text);
    return {...base,...item};
  }
  publicEvents(id, after=0, limit=30, options={}) {
    const cursor=typeof after==='string' ? after.split(':').map(Number) : [after,0];
    const afterSeq=cursor[0] || 0;
    const offset=cursor[2] || 0;
    const eventId=options.eventId, budget=options.maxChars ?? 12000;
    const onlyFinals=!options.includeProgress && !options.includeToolEvents;
    const scanLimit=Math.max(128,limit*3);
    const rows=eventId === undefined
      ? this.db.prepare(`SELECT * FROM events WHERE agent=? AND seq${typeof after==='string' ? '>=' : '>'}? ${onlyFinals ? "AND type='turn/end'" : ''} ORDER BY seq LIMIT ?`).all(id,afterSeq,scanLimit+1)
      : this.db.prepare('SELECT * FROM events WHERE agent=? AND seq=?').all(id,eventId);
    const moreRows=rows.length>scanLimit;
    if(moreRows)rows.pop();
    const candidate=this.db.prepare("SELECT seq,type,data FROM events WHERE agent=? AND seq<? AND type IN ('assistant/message','turn/start','turn/end') ORDER BY seq DESC LIMIT 1");
    for(const row of rows) {
      if(row.type!=='turn/end' || JSON.parse(row.data).reason?.kind!=='completed')continue;
      const previous=candidate.get(id,row.seq);
      if(previous?.type!=='assistant/message')continue;
      const data=JSON.parse(previous.data);
      if(!data.interrupted){row.finalText=data.text;row.finalMessageSeq=previous.seq;}
    }
    const state=options.includeTaskHistory?this.runHistory.read(this.db,id):null;
    const projected=rows.map(row=>{
      if(!state)return projectEvents([row],{...options,eventId,maxChars:budget})[0];
      const item=this.historyEvent(id,row),run=item&&atEvent(state,row.seq);
      return run?{...item,taskTurn:run.taskTurn,runId:run.runId,...(run.generationId&&{generationId:run.generationId})}:item;
    }).filter(item=>item && !(item.type==='assistant/message' && !item.text));
    let start=0;
    if (offset && projected[0]) start=0;
    const visible=[]; let continuation; let visibleLen=0;
    const base=()=>({events:visible,next_cursor:continuation ?? (visible.at(-1)?.event_id ?? (eventId ?? afterSeq)),has_more:false});
    const baseShellLen=JSON.stringify({...base(),events:[],has_more:true}).length;
    for (let i=start;i<projected.length && visible.length<limit;i++) {
      const original=projected[i]; let item=original;
      if (offset && i===0) {
        if (item.text!==undefined) item={...item,text:item.text.slice(offset),__total:item.text.length};
        else if (item.data!==undefined) {const s=JSON.stringify(item.data);item={...item,data_chunk:s.slice(offset),encoding:'json',__total:s.length};}
      }
      const full=JSON.stringify(item);
      const nextEst=baseShellLen+visibleLen+(visible.length?1:0)+full.length+64;
      if (visible.length && nextEst>budget && JSON.stringify({...base(),events:[...visible,item],has_more:true}).length>budget) { continuation=visible.at(-1).event_id; break; }
      if (full.length>budget || (nextEst>budget && JSON.stringify({...base(),events:[...visible,item],has_more:true}).length>budget)) {
        const field=item.text!==undefined?'text':'data_chunk'; const source=field==='text'?String(item.text):String(item.data_chunk ?? JSON.stringify(item.data));
        let n=Math.max(1,source.length); const make=n=>{const {__total,...clean}=item; return field==='text'?{...clean,text:source.slice(0,n)}:{event_id:clean.event_id,seq:clean.seq,type:clean.type,data_chunk:source.slice(0,n),encoding:'json'};};
        while(n>1 && JSON.stringify({...base(),events:[...visible,{...make(n),continuation_cursor:`${item.event_id}:0:${(offset||0)+n}`}],next_cursor:`${item.event_id}:0:${(offset||0)+n}`,has_more:true}).length>budget)n=Math.floor(n*.9);
        const total=item.__total;
        item=make(n);
        if (total === undefined || (offset||0)+n < total) { continuation=`${item.event_id}:0:${(offset||0)+n}`; item.continuation_cursor=continuation; }
        visible.push(item); break;
      }
      visibleLen+=(visible.length?1:0)+full.length;
      visible.push(item);
    }
    const consumed=continuation ? false : visible.length>=projected.length;
    const tail=eventId ?? (moreRows?rows.at(-1).seq:Math.max(afterSeq,this.db.prepare('SELECT MAX(seq) AS seq FROM events WHERE agent=?').get(id).seq ?? 0));
    const next=continuation ?? (consumed ? tail : (visible.at(-1)?.event_id ?? afterSeq));
    return {events:visible,next_cursor:next,has_more:moreRows||Boolean(continuation)||!consumed};
  }
}
