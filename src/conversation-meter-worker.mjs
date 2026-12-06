import {parentPort} from 'node:worker_threads';
import {stat} from 'node:fs/promises';
import {readInlineHistoryContext} from './inline-history.mjs';
import {localDshDatabasePath,withLocalDshDatabase} from './dsh-usage.mjs';
import {readAgentUsage} from '../components/dsh-bridge/src/usage.mjs';

const histories=new Map();
let database=null;
async function localDatabase({dir},read){
  const file=localDshDatabasePath(dir);
  if(!file)return null;
  let identity;
  try{const s=await stat(file,{bigint:true});identity=[file,s.dev,s.ino,s.birthtimeNs].join(':');}
  catch(error){if(['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code))return null;throw error;}
  if(database?.identity!==identity)database={identity,checkpoints:new Map(),changes:new Map()};
  return withLocalDshDatabase({env:{DSH_SUBAGENT_STATE:dir}},db=>{
    db.exec('BEGIN');
    return read(db);
  });
}
function dsh(params){
  return localDatabase(params,db=>{
    const {parents}=params;
    const agents=db.prepare("SELECT id,json_extract(data,'$.parent_thread_id') AS parent FROM agents WHERE json_extract(data,'$.parent_thread_id') IN (SELECT value FROM json_each(?))").all(JSON.stringify(parents));
    return agents.map(({id,parent})=>({id,parent,receipt:readAgentUsage(db,id,parent,database.checkpoints)}));
  });
}
async function run({method,params}){
  if(method==='dsh')return dsh(params);
  if(method==='changes'){
    const {localChangeDelta}=await import('./dsh-local-changes.mjs');
    return localDatabase(params,db=>localChangeDelta(db,database.changes,params));
  }
  let timings=null;
  const snapshot=await readInlineHistoryContext({...params,cache:histories,onTimings:value=>{timings=value;}});
  return {snapshot,timings};
}
let queue=Promise.resolve();
parentPort.on('message',({id,method,params})=>{
  queue=queue.then(()=>run({method,params})).then(value=>parentPort.postMessage({id,value}),
    error=>parentPort.postMessage({id,error:method==='changes'?(error?.code==='DSH_EDIT_EVIDENCE'?error.message:'读取本地编辑记录失败'):'读取本地会话统计失败'}));
});
