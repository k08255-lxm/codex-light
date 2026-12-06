import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {smallFile} from './dsh-default-migration.mjs';
import {privateDirectory} from '../components/dsh-bridge/src/platform.mjs';
import {control} from '../components/dsh-bridge/src/ipc.mjs';

const fail=code=>{throw Object.assign(new Error(code),{code});};
const sha=data=>createHash('sha256').update(data).digest('hex');
const optional=file=>{try{return smallFile(file,4*1024*1024);}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const fingerprint=bytes=>bytes===null?null:sha(bytes);
const columns={agents:'id,data',parents:'cwd,session_id,seeded',events:'seq,agent,time,type,data',sqlite_sequence:'name,seq'};
const historySchema=[
  'CREATE TABLE agents(id TEXT PRIMARY KEY,data TEXT NOT NULL)',
  'CREATE TABLE parents(cwd TEXT PRIMARY KEY,session_id TEXT NOT NULL,seeded INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,agent TEXT NOT NULL,time TEXT NOT NULL,type TEXT NOT NULL,data TEXT NOT NULL)',
  'CREATE INDEX events_agent_seq ON events(agent,seq)',
].join(';');
const markerSchema='CREATE TABLE codecang_migration(source TEXT PRIMARY KEY,digest TEXT NOT NULL,files TEXT NOT NULL)';
function inspect(db,target=false){
  const objects=db.prepare("SELECT type,name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all();
  if(target&&!objects.length)return {empty:true};
  const invalid=target?'historyConflict':'unsupportedHistory';
  if(objects.some(({type,name})=>type!=='index'&&(type!=='table'||!(Object.hasOwn(columns,name)||target&&name==='codecang_migration'))))fail(invalid);
  const shape={...columns};
  for(const table of Object.keys(shape)){
    const names=db.prepare('PRAGMA table_xinfo('+table+')').all().map(col=>col.name).join(',');
    if(table==='parents'&&names==='cwd,session_id'&&!target)shape.parents='cwd,session_id,0 AS seeded';
    else if(names!==shape[table])fail(invalid);
  }
  return {shape,marked:objects.some(row=>row.name==='codecang_migration')};
}
function idle(db){
  // An unknown/missing task state cannot establish that the old service is idle.
  if(db.prepare('SELECT 1 FROM agents WHERE NOT json_valid(data) LIMIT 1').get())fail('unsupportedHistory');
  if(db.prepare("SELECT 1 FROM agents WHERE json_extract(data,'$.status') IN ('starting','running','interrupting') LIMIT 1").get())fail('activeTasks');
  if(db.prepare("SELECT 1 FROM agents WHERE coalesce(json_extract(data,'$.status'),'') NOT IN ('completed','closed','interrupted','error','idle','context_exhausted') LIMIT 1").get())fail('unsupportedHistory');
}
async function checkLiveService(directory){
  // The legacy daemon can still own work while a client is waiting to publish
  // its next state. Query it directly without starting or stopping a service.
  const lock=optional(path.join(directory,'daemon.lock'));
  if(!lock)return;
  const {pid}=JSON.parse(lock);
  if(!Number.isSafeInteger(pid)||pid<=0)fail('migrationUnavailable');
  try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')return;throw error;}
  if(process.platform==='win32'){
    const endpoint=JSON.parse(optional(path.join(directory,'endpoint.json'))??'null');
    if(!Number.isInteger(endpoint?.port)||endpoint.port<1||endpoint.port>65535||
      typeof endpoint.token!=='string'||!endpoint.token)fail('migrationUnavailable');
  }
  const status=await control('status',{state:directory});
  if(status.pid!==pid||!Array.isArray(status.active))fail('migrationUnavailable');
  if(status.active.length)fail('activeTasks');
}
function scan(db,shape,copy){
  const hash=createHash('sha256');
  for(const [table,fields] of Object.entries(shape)){
    hash.update(table+'\n');
    const select=db.prepare('SELECT rowid AS _row,'+fields+' FROM '+table+' ORDER BY rowid');
    let insert;
    if(copy){
      copy.exec('DELETE FROM '+table);
      const targetFields=columns[table].split(',');
      insert=copy.prepare('INSERT INTO '+table+'(rowid,'+columns[table]+') VALUES ('+Array(targetFields.length+1).fill('?').join(',')+')');
    }
    // SQLite stores signed 64-bit row IDs and cursors. Never round them through Number.
    select.setReadBigInts(true);
    for(const row of select.iterate()){
      const values=Object.values(row);
      insert?.run(...values);
      hash.update(JSON.stringify(values,(_,value)=>typeof value==='bigint'?{integer:String(value)}:value)+'\n');
    }
  }
  return hash.digest('hex');
}
function publish(file,bytes,previous){
  let current=fingerprint(optional(file));
  if(current===fingerprint(bytes))return;
  if(current!==previous)fail('settingsConflict');
  if(!bytes){fs.unlinkSync(file);return;}
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const temp=file+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(temp,bytes,{mode:0o600,flag:'wx'});
    if(previous===null)fs.linkSync(temp,file);
    else{
      current=fingerprint(optional(file));
      if(current!==previous)fail('settingsConflict');
      fs.renameSync(temp,file);
    }
  }finally{fs.rmSync(temp,{force:true});}
}
function filesToImport(source,legacy,target){
  const files=[];
  function add(root,relative,required=false){
    const from=path.join(legacy[root],relative),to=path.join(target[root],relative),bytes=optional(from);
    if(required&&!bytes)fail('settingsConflict');
    files.push({from,to,bytes,key:root+'/'+relative});
    return bytes;
  }
  for(const name of ['provider-sources.json','subagent-model.json','subagent-permission.json','subagent-model-reminder-seen']){
    const bytes=add('configDir',name);
    if(name==='provider-sources.json'&&bytes){
      const {revision,autoFollow}=JSON.parse(bytes);
      if(typeof revision!=='string')fail('settingsConflict');
      add('stateDir',path.join('provider-source-revisions',sha(revision)+'.json'),autoFollow===false);
    }
  }
  const external=source.prepare("SELECT DISTINCT json_extract(data,'$.web_auth_id') AS id FROM agents WHERE json_extract(data,'$.external') AND json_extract(data,'$.status')!='closed'");
  for(const {id} of external.iterate()){
    if(typeof id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))fail('unsupportedHistory');
    add('stateDir',path.join('web-auth',id+'.json'),true);
  }
  return files;
}
function actualFile(file){
  if(!fs.lstatSync(file).isFile())fail('historyConflict');
  return fs.realpathSync(file);
}
function assertSeparate(legacy,target){
  for(const old of [legacy.configDir,legacy.stateDir]){
    for(const dest of [target.configDir,target.stateDir]){
      if(path.relative(fs.realpathSync(old),fs.realpathSync(dest))==='')fail('historyConflict');
    }
  }
}
let source,destination;
try{
  const [{legacy,target,original}]=await once(process,'message');
  const sourceFile=actualFile(path.join(legacy.stateDir,'state.sqlite')),destFile=path.join(target.stateDir,'state.sqlite');
  const originalIdentity=fs.statSync(sourceFile,{bigint:true});
  const checkPaused=()=>{if(fs.existsSync(path.join(legacy.stateDir,'paused'))||fs.existsSync(path.join(target.stateDir,'paused')))fail('disabled');};
  checkPaused();
  source=new DatabaseSync(path.toNamespacedPath(sourceFile));
  source.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; BEGIN');
  const version=()=>source.prepare('PRAGMA data_version').get().data_version;
  const firstVersion=version(),{shape}=inspect(source);
  idle(source);
  await checkLiveService(legacy.stateDir);
  const files=filesToImport(source,legacy,target);
  for(const folder of [target.stateDir,target.configDir])fs.mkdirSync(folder,{recursive:true,mode:0o700});
  assertSeparate(legacy,target);
  if(fs.existsSync(destFile)){
    const b=fs.statSync(actualFile(destFile),{bigint:true});
    if(originalIdentity.ino&&originalIdentity.dev===b.dev&&originalIdentity.ino===b.ino)fail('historyConflict');
  }
  const receipt=path.join(target.stateRoot,'external-bridge-migration.json');
  const savedReceipt=optional(receipt);
  if(savedReceipt){
    const saved=JSON.parse(savedReceipt);
    if(saved.version!==1||saved.sourceDatabase!==sourceFile||saved.targetDatabase!==destFile)fail('historyConflict');
  }
  destination=new DatabaseSync(path.toNamespacedPath(destFile));
  destination.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
  const existing=inspect(destination,true);
  let previousFiles={};
  if(existing.marked){
    const previous=destination.prepare('SELECT source,digest,files FROM codecang_migration').all();
    if(previous.length!==1||previous[0].source!==sourceFile||scan(destination,columns)!==previous[0].digest)fail('historyConflict');
    previousFiles=JSON.parse(previous[0].files);
  }else{
    if(existing.empty)destination.exec(historySchema);
    else if(Object.keys(columns).some(table=>destination.prepare('SELECT 1 FROM '+table+' LIMIT 1').get()))fail('historyConflict');
    destination.exec(markerSchema);
  }
  const filePlan={};
  for(const file of files){
    const current=fingerprint(optional(file.to)),desired=fingerprint(file.bytes);
    // A source without a preference inherits the user's existing built-in preference.
    if(!file.bytes&&!previousFiles[file.key]){file.skip=true;continue;}
    if(current!==desired&&(previousFiles[file.key]?!previousFiles[file.key].includes(current):current!==null))fail('settingsConflict');
    file.previous=current;
    filePlan[file.key]=[current,desired];
  }
  // The two databases use separate connections and independent transactions.
  // Scanning a read snapshot permits WAL writers throughout a large import.
  const digest=scan(source,shape,destination);
  if(scan(destination,columns)!==digest)fail('historyConflict');
  source.exec('COMMIT; BEGIN IMMEDIATE');
  if(version()!==firstVersion)fail('sourceChanged');
  idle(source);
  const checkSource=()=>{
    checkPaused();
    const currentIdentity=fs.statSync(path.join(legacy.stateDir,'state.sqlite'),{bigint:true});
    if(currentIdentity.dev!==originalIdentity.dev||currentIdentity.ino!==originalIdentity.ino)fail('sourceChanged');
    if(sha(smallFile(path.join(legacy.configDir,'installation.json')))!==legacy.recordHash||
      files.some(file=>fingerprint(optional(file.from))!==fingerprint(file.bytes)))fail('sourceChanged');
  };
  checkSource();
  // Record both file revisions in the same transaction as history. A process
  // exit between individual file writes can resume without replacing user edits.
  destination.prepare('INSERT OR REPLACE INTO codecang_migration VALUES (?,?,?)').run(sourceFile,digest,JSON.stringify(filePlan));
  const destinationVersion=()=>destination.prepare('PRAGMA data_version').get().data_version;
  const initialTargetVersion=destinationVersion();
  destination.exec('COMMIT');
  const secured=new Set();
  for(const file of files){
    if(file.skip)continue;
    const dir=path.dirname(file.to);
    if(!secured.has(dir)&&(file.key.startsWith('stateDir/web-auth')||file.key.startsWith('stateDir/provider-source-revisions'))){
      privateDirectory(dir);secured.add(dir);
    }
    publish(file.to,file.bytes,file.previous);
  }
  const record={version:1,originalRegistration:original,sourceDatabase:sourceFile,targetDatabase:destFile};
  publish(receipt,Buffer.from(JSON.stringify(record,null,2)+'\n'),fingerprint(savedReceipt));
  const applied=Object.fromEntries(Object.entries(filePlan).map(([key,[,desired]])=>[key,[desired]]));
  destination.prepare('UPDATE codecang_migration SET files=? WHERE source=?').run(JSON.stringify(applied),sourceFile);
  process.send({ok:true});
  // Keep the old writer reservation until the parent confirms the effective
  // configuration and requests reload (or disconnects after failure/shutdown).
  const [verify]=await once(process,'message');
  if(verify!=='verify')fail('migrationUnavailable');
  await checkLiveService(legacy.stateDir);
  checkSource();
  if(destinationVersion()!==initialTargetVersion)fail('historyConflict');
  for(const file of files)if(!file.skip&&fingerprint(optional(file.to))!==fingerprint(file.bytes))fail('settingsConflict');
  process.send({ok:true});
  await once(process,'disconnect');
}catch(error){
  const known=['unsupportedHistory','activeTasks','sourceChanged','historyConflict','settingsConflict','disabled'];
  if(process.connected)process.send({code:known.includes(error.code)?error.code:[5,6].includes(error.errcode&255)?'sourceBusy':'migrationUnavailable'});
}finally{
  destination?.close();source?.close();
  if(process.connected)process.disconnect();
}
