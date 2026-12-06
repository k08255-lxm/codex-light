import {dshEventPagePayload,dshResultError} from '../public/dsh.js';
import {projectTodoPlan} from '../components/dsh-bridge/src/todo-plan.mjs';

// Read one recorded event. Keep full MCP envelopes and runtime metadata off the web API.
export async function readDshEventData(read,id,type,{maxPages=8,listed=false}={}){
  let after,buffer='';
  for(let page=0;page<maxPages;page++){
    const reply=await read(id,after);
    const failure=dshResultError(reply);
    if(failure)throw new Error(failure);
    const batch=dshEventPagePayload(reply);
    const row=batch?.events.find(event=>event.event_id===id&&(event.type===type||listed&&event.type===undefined));
    if(!row)return null;
    if(row.truncated===true||row.summary?.truncated===true||batch.truncated===true)return null;
    if(row.data)return row.data.event?.data??row.data;
    if(typeof row.data_chunk!=='string')return null;
    buffer+=row.data_chunk;
    if(!row.continuation_cursor){
      const full=JSON.parse(buffer);
      return full.event?.data??full;
    }
    if(after===row.continuation_cursor)throw new Error('DSH 详情分页游标没有前进');
    after=row.continuation_cursor;
  }
  throw new Error('这条工具记录超过详情预览上限。');
}
function preview(value){
  if(typeof value!=='string')return '';
  return value.length>16000?value.slice(0,16000)+'\n…（预览已截断）':value;
}
export async function readDshToolDetail(read,eventId,resultIds){
  const call=await readDshEventData(read,eventId,'tool/call');
  if(!call)throw new Error('DSH 未返回这次调用的详情。');
  let args=call.arguments??call.args??call.input;
  if(typeof args==='string'){try{args=JSON.parse(args);}catch{args=null;}}
  const fields={};
  for(const key of ['command','cmd','file_path','path','pattern','include','offset','limit','description','old_string','new_string','content']){
    const value=args?.[key];
    if(typeof value==='string')fields[key]=preview(value);
    else if(Number.isFinite(value))fields[key]=value;
  }
  const result={name:call.name||call.tool,arguments:fields};
  if(result.name==='todo_write')result.todoPlan=projectTodoPlan(args?.todos,{maxSteps:128,maxChars:16000});
  const callId=call.callId||call.call_id;
  if(!callId)return result;
  for(const id of resultIds){
    const data=await readDshEventData(read,id,'tool/result'),message=data?.message;
    if((message?.toolCallId||message?.source?.callId)!==callId)continue;
    const content=message.content;
    const output=typeof content==='string'?content:(Array.isArray(content)?content:[]).filter(block=>block?.type==='text').map(block=>block.text).join('\n');
    result.output=preview(output);
    if(typeof message.isError==='boolean')result.status=message.isError?'failed':'completed';
    const exit=data.meta?.exitCode??data.meta?.exit_code;
    if(Number.isSafeInteger(exit))result.exitCode=exit;
    result.resultId=id;
    break;
  }
  return result;
}
