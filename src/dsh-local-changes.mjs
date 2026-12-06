import {randomUUID} from 'node:crypto';
import {EDIT_TOOLS,recordedEdit} from './dsh-changes.mjs';
const invalid=message=>Object.assign(new Error(message),{code:'DSH_EDIT_EVIDENCE'});

// Called inside a single read transaction. Scan indexed event headers once,
// then read only the metadata of a paired successful edit. Output and command
// bodies from unrelated tools never cross SQLite's boundary.
const headers=`WITH candidates AS (
  SELECT seq,data,COALESCE(json_extract(data,'$.event.type'),type) kind,
    CASE WHEN type GLOB 'descendant/*' THEN COALESCE(json_extract(data,'$.sessionId'),'descendant') END scope,
    CASE WHEN json_type(data,'$.event.data')='object' THEN '$.event.data' ELSE '$' END base
  FROM events WHERE agent=? AND seq>? AND seq<=? AND (type IN ('tool/call','tool/result') OR type GLOB 'descendant/*'))
  SELECT seq,kind,base,scope,json_extract(data,base||'.name') name,
    CASE WHEN kind='tool/call' THEN json_extract(data,base||'.callId') ELSE
      COALESCE(NULLIF(json_extract(data,base||'.message.toolCallId'),''),json_extract(data,base||'.message.source.callId')) END callId,
    json_type(data,base||'.message.isError') errorType,json_extract(data,base||'.turn') turn,
    json_extract(data,base||'.status') status,json_extract(data,base||'.message.status') messageStatus
  FROM candidates WHERE kind IN ('tool/call','tool/result') ORDER BY seq`;

export function localChangeDelta(db,states,{parent,id,cwd,checkpoint}){
  const owner=db.prepare("SELECT json_extract(data,'$.parent_thread_id') parent FROM agents WHERE id=?").get(id);
  if(!owner?.parent)return null;
  if(owner.parent!==parent)throw invalid('DSH 任务不属于当前对话');
  const end=db.prepare('SELECT max(seq) last FROM events WHERE agent=?').get(id).last??0;
  const key=JSON.stringify([parent,id,cwd]),prior=states.get(key);
  const from=prior&&checkpoint?.version===prior.version&&checkpoint.cursor===prior.cursor&&prior.cursor<=end?prior:null;
  const version=from?.version??randomUUID();
  if(from?.cursor===end)return {version,cursor:end,events:[],reset:false,hasMore:false};
  const calls=new Map(from?.calls),events=[];
  let total=from?.total??0,cursor=from?.cursor??0,chars=0;
  const part=db.prepare('SELECT length(value) AS size,CASE WHEN length(value)<=4194304 THEN value END value FROM (SELECT json_extract(data,?) value FROM events WHERE agent=? AND seq=?)');
  const field=(row,name)=>{
    const result=part.get(row.base+'.'+name,id,row.seq);
    if(result?.size>4194304)throw invalid('这条工具记录超过详情预览上限。');
    return result?.value;
  };
  let hasMore=false;
  for(const row of db.prepare(headers).iterate(id,cursor,end)){
    if(chars>=2*1024*1024){hasMore=true;break;}
    cursor=row.seq;
    if(typeof row.callId!=='string'||!row.callId)continue;
    const callKey=JSON.stringify([row.scope,row.callId]);
    if(row.kind==='tool/call'){
      if(EDIT_TOOLS.test(row.name??'')){
        if(calls.size>=200&&!calls.has(callKey))throw invalid('子代理编辑调用尚未配对，文件汇总暂不完整');
        calls.set(callKey,{seq:row.seq,base:row.base,name:row.name});
      }else calls.delete(callKey);
      continue;
    }
    const pairing=calls.get(callKey);if(!pairing)continue;
    calls.delete(callKey);
    if(row.errorType!=='false'||!Number.isSafeInteger(row.turn)||row.turn<1)continue;
    const meta=field(row,'meta');
    const data={turn:row.turn,status:row.status,message:{toolCallId:row.callId,isError:false,status:row.messageStatus},meta};
    const edit=recordedEdit(data,{event_id:row.seq},pairing);
    let call;
    if(edit?.needsCall){
      call={name:pairing.name,callId:row.callId,arguments:field(pairing,'arguments'),
        truncated:field(pairing,'truncated')===1,argumentsTruncated:field(pairing,'argumentsTruncated')===1,
        meta:{truncated:field(pairing,'meta.truncated')===1}};
    }
    const record=edit?.finish(call,cwd);
    if(record){
      if(++total>1000)throw invalid('子代理编辑记录超过读取上限，当前汇总尚不完整');
      events.push(record);
      for(const change of record.changes)chars+=change.path.length+(change.diff?.length??0);
    }
  }
  if(!hasMore)cursor=end;
  states.delete(key);states.set(key,{version,cursor,calls,total});
  if(states.size>100)states.delete(states.keys().next().value);
  return {version,cursor,events,reset:!from,hasMore};
}
