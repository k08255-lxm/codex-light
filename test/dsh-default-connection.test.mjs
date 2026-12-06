import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import net from 'node:net';
import {DshDefaultConnection} from '../src/dsh-default-connection.mjs';
import {BundledDshBridge,DshConnectionService} from '../src/dsh-connection.mjs';

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-default-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const target=path.join(root,'builtin'),stateDir=path.join(target,'state'),configDir=path.join(target,'config');
  const bundle={stateRoot:target,stateDir,configDir,bundled:()=>({available:true,dependenciesReady:true}),
    owns:value=>value?.env?.CODEX_LIGHT_DSH_BRIDGE==='1',
    detect:()=>({installed:true,executablePath:'verified-host'}),probe:exe=>({executablePath:exe}),
    registration:exe=>({enabled:true,command:exe,args:['entry'],env:{CODEX_LIGHT_DSH_BRIDGE:'1'}}),
    prepare:(probe,defaults)=>{bundle.defaults=defaults;}};
  const cfg={config:{mcp_servers:{}},layers:[{name:{type:'user'},version:'v1'}]};
  const calls=[];
  const rpc={connected:true,async call(method,input){
    calls.push([method,input]);
    if(method==='config/read')return structuredClone(cfg);
    if(method==='config/batchWrite'){
      assert.equal(input.expectedVersion,cfg.layers[0].version);
      if(rpc.write)return rpc.write(input);
      cfg.config.mcp_servers.dsh_subagent=input.edits[0].value;
      cfg.layers[0].version='v2';return {status:'ok'};
    }
    if(method==='config/mcpServer/reload')return rpc.reload?.()??{};
    throw Error('unexpected call');
  }};
  const service=new DshConnectionService({rpc,bundle});
  return {root,bundle,cfg,calls,rpc,service,auto:new DshDefaultConnection(service)};
}
function installLegacy(f,status='completed'){
  const root=path.join(f.root,'dsh-subagent-mcp'),state=path.join(f.root,'old-state'),config=path.join(f.root,'old-config');
  const cli=path.join(root,'src','cli.mjs');
  for(const dir of [state,config,path.dirname(cli)])fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(cli,'throw Error("never execute legacy code")');
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'dsh-subagent-mcp'}));
  const settings={DSH_HOME:path.join(f.root,'runtime-home'),DSH_DESKTOP_PROVIDER_CONFIG:path.join(f.root,'profiles','desktop','cordis.patch.yml'),DSH_DEFAULT_PROVIDER:'saved',DSH_DEFAULT_MODEL:'original-model',DSH_DEFAULT_EFFORT:'high',DSH_TELEMETRY_DISABLED:'1'};
  const record={version:'0.8.0-desktop-0.2-local',root,state,node:path.join(f.root,'node.exe'),dsh:path.join(f.root,'cli.js'),backend:'background',skill:true,
    env:{...settings,DSH_DESKTOP_EXECUTABLE:path.join(f.root,'DeepSeek Harness.exe'),DSH_SUBAGENT_CONFIG:config,DSH_SUBAGENT_STATE:state}};
  fs.writeFileSync(path.join(config,'installation.json'),JSON.stringify(record));
  fs.writeFileSync(path.join(config,'subagent-model.json'),'{"version":1,"acknowledged":true,"selection":{"model":"old-model"}}');
  const dbFile=path.join(state,'state.sqlite'),db=new DatabaseSync(dbFile);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE agents(id TEXT PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE parents(cwd TEXT PRIMARY KEY,session_id TEXT NOT NULL,seeded INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,agent TEXT NOT NULL,time TEXT NOT NULL,type TEXT NOT NULL,data TEXT NOT NULL);
    INSERT INTO parents(rowid,cwd,session_id,seeded) VALUES (3,'work','parent-session',1);
    INSERT INTO events VALUES (9,'child','now','turn/end','{}');UPDATE sqlite_sequence SET seq=12 WHERE name='events';`);
  db.prepare('INSERT INTO agents(rowid,id,data) VALUES (7,?,?)').run('child',JSON.stringify({id:'child',status,parent_thread_id:'owner'}));
  db.close();
  const registration={command:'node.exe',args:[cli,'mcp','--desktop'],env:{DSH_SUBAGENT_CONFIG:config,DSH_SUBAGENT_STATE:state},tool_timeout_sec:90};
  f.cfg.config.mcp_servers.dsh_subagent=registration;
  return {registration,settings,state,config,dbFile,target:path.join(f.bundle.stateDir,'state.sqlite')};
}
test('default connects once with versioned write, verifies actual registration, and leaves unavailable or disabled hosts alone',async t=>{
  const f=fixture(t);
  const detect=f.bundle.detect;
  f.bundle.detect=()=>({installed:false,executablePath:null});
  assert.equal((await f.auto.check()).state,'missingHost');
  f.bundle.detect=detect;
  f.cfg.config.mcp_servers.dsh_subagent={enabled:false};
  assert.equal((await f.auto.check()).state,'disabled');
  f.cfg.config.mcp_servers.dsh_subagent={url:'https://custom.invalid/'};
  assert.equal((await f.auto.check()).state,'external');
  assert.ok(f.calls.every(([m])=>m==='config/read'));
  delete f.cfg.config.mcp_servers.dsh_subagent;
  const checking=f.auto.check();assert.equal(f.auto.check(),checking);
  assert.equal((await checking).state,'bundled');
  assert.deepEqual(f.calls.slice(-3).map(([m])=>m),['config/batchWrite','config/read','config/mcpServer/reload']);
  assert.equal((await f.auto.check()).state,'bundled');
  assert.equal(f.calls.filter(([m])=>m==='config/batchWrite').length,1);
});
test('legacy active work delays migration; successful retry keeps agent ownership, row ordering, event cursor, model sources and rollback registration',async t=>{
  const f=fixture(t),old=installLegacy(f,'running');
  old.registration.environment_id='remote';
  assert.equal((await f.auto.check()).state,'external');assert.equal(fs.existsSync(old.target),false);
  old.registration.environment_id='local';
  assert.equal((await f.auto.check()).state,'activeTasks');assert.equal(fs.existsSync(old.target),false);
  const db=new DatabaseSync(old.dbFile);db.exec("UPDATE agents SET data=json_set(data,'$.status','completed')");db.close();
  const result=await f.auto.check();assert.equal(result.state,'bundled',result.message);
  const copy=new DatabaseSync(old.target,{readOnly:true});
  try{
    assert.equal(copy.prepare('SELECT rowid FROM agents').get().rowid,7);
    assert.equal(JSON.parse(copy.prepare('SELECT data FROM agents').get().data).parent_thread_id,'owner');
    assert.equal(copy.prepare('SELECT session_id FROM parents WHERE seeded=1').get().session_id,'parent-session');
    assert.equal(copy.prepare('SELECT seq FROM events').get().seq,9);
    assert.equal(copy.prepare("SELECT seq FROM sqlite_sequence WHERE name='events'").get().seq,12);
  }finally{copy.close();}
  assert.deepEqual(f.bundle.defaults,old.settings);
  assert.equal(fs.readFileSync(path.join(f.bundle.configDir,'subagent-model.json'),'utf8'),fs.readFileSync(path.join(old.config,'subagent-model.json'),'utf8'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.bundle.stateRoot,'external-bridge-migration.json'))).originalRegistration,old.registration);
  assert.equal(f.cfg.config.mcp_servers.dsh_subagent.tool_timeout_sec,90);
  assert.equal(f.cfg.config.mcp_servers.dsh_subagent.environment_id,'local');
  assert.ok(fs.existsSync(old.dbFile));
});
test('unconfirmed write never reloads and a retry copies newer source events while holding the cutover reservation',async t=>{
  const f=fixture(t),old=installLegacy(f);
  f.rpc.write=()=>{
    const competing=new DatabaseSync(old.dbFile);
    try{assert.throws(()=>competing.exec("INSERT INTO events(agent,time,type,data) VALUES ('child','r','r','{}')"),/locked|busy/i);}
    finally{competing.close();}
    return {status:'ok'};
  };
  assert.equal((await f.auto.check()).state,'overridden');
  assert.ok(!f.calls.some(([m])=>m==='config/mcpServer/reload'));
  const writer=new DatabaseSync(old.dbFile);
  writer.exec("INSERT INTO events(agent,time,type,data) VALUES ('child','later','answer','{}')");writer.close();
  delete f.rpc.write;
  assert.equal((await f.auto.check()).state,'bundled');
  const target=new DatabaseSync(old.target,{readOnly:true});
  assert.equal(target.prepare('SELECT MAX(seq) value FROM events').get().value,13);target.close();
});
test('an independent target or locally edited import is preserved',async t=>{
  for(const existing of [true,false]){
    const f=fixture(t),old=installLegacy(f);
    if(!existing){f.rpc.write=()=>({status:'okOverridden'});assert.equal((await f.auto.check()).state,'overridden');}
    fs.mkdirSync(f.bundle.stateDir,{recursive:true});
    const other=new DatabaseSync(old.target);
    other.exec(existing?"CREATE TABLE user_data(value);INSERT INTO user_data VALUES('keep')":"UPDATE events SET data='edited'");
    other.close();
    assert.equal((await f.auto.check()).state,'historyConflict');
    assert.deepEqual(f.cfg.config.mcp_servers.dsh_subagent,old.registration);
    const intact=new DatabaseSync(old.target,{readOnly:true});
    assert.equal(Object.values(intact.prepare(existing?'SELECT value FROM user_data':'SELECT data FROM events').get())[0],existing?'keep':'edited');
    intact.close();
  }
});
test('WSL prefers the native host, falls back to Windows interop, and preserves registrations in other profiles',async t=>{
  const f=fixture(t),native={...f.bundle,registration:()=>({enabled:true,command:'/linux/node',args:['/linux/bridge'],env:{CODEX_LIGHT_DSH_BRIDGE:'1'}})};
  f.service.bundles={windows:f.bundle,'native-wsl':native};
  const status=await f.auto.check();assert.equal(status.state,'bundled');assert.equal(status.mode,'native-wsl');
  assert.equal(f.cfg.config.mcp_servers.dsh_subagent.command,'/linux/node');
  assert.equal(fs.existsSync(f.bundle.stateRoot),false);
  const fallback=fixture(t);
  fallback.service.bundles={windows:fallback.bundle,'native-wsl':{...native,detect:()=>({installed:false})}};
  assert.equal((await fallback.auto.check()).mode,'windows');
  const legacy=fixture(t),old=installLegacy(legacy);
  legacy.service.bundles={windows:legacy.bundle,'native-wsl':native};
  assert.equal((await legacy.auto.check()).state,'external');
  assert.equal(fs.existsSync(old.target),false);
});

test('old writer and configuration reload serialize across process boundaries in both SQLite journal modes',async t=>{
  for(const journal of ['WAL','DELETE']){
    const f=fixture(t),old=installLegacy(f),writer=new DatabaseSync(old.dbFile);
    writer.exec('PRAGMA journal_mode='+journal+'; BEGIN IMMEDIATE');
    try{assert.equal((await f.auto.check()).state,'sourceBusy');}
    finally{writer.exec('ROLLBACK');writer.close();}
    const contend=()=>execFileSync(process.execPath,['--input-type=module','-e',
      "import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1]);try{db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE; ROLLBACK');process.stdout.write('free');}catch(e){if((e.errcode & 255)!==5)throw e;process.stdout.write('busy');}finally{db.close();}",old.dbFile],
      {windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','ignore']});
    let duringReload;
    f.rpc.reload=()=>{duringReload=contend();};
    assert.equal((await f.auto.check()).state,'bundled');
    assert.equal(duringReload,'busy');assert.equal(contend(),'free');
  }
});
test('rechecks changing source settings immediately before write and resumes its own import',async t=>{
  const f=fixture(t),old=installLegacy(f),file=path.join(old.config,'subagent-model.json');
  const updated='{"version":1,"selection":{"model":"updated"}}';
  let change=true;
  f.bundle.prepare=()=>{if(change){fs.writeFileSync(file,updated);change=false;}};
  assert.equal((await f.auto.check()).state,'sourceChanged');
  assert.deepEqual(f.cfg.config.mcp_servers.dsh_subagent,old.registration);
  assert.equal((await f.auto.check()).state,'bundled');
  assert.equal(fs.readFileSync(path.join(f.bundle.configDir,'subagent-model.json'),'utf8'),updated);
});
test('unknown status, paused services and mismatching installation records preserve the original registration',async t=>{
  const f=fixture(t),old=installLegacy(f,'waiting-for-new-runtime');
  assert.equal((await f.auto.check()).state,'unsupportedHistory');
  fs.writeFileSync(path.join(old.state,'paused'),'');
  assert.equal((await f.auto.check()).state,'disabled');
  fs.unlinkSync(path.join(old.state,'paused'));
  const file=path.join(old.config,'installation.json'),record=JSON.parse(fs.readFileSync(file));
  record.env.DSH_SUBAGENT_STATE=path.join(f.root,'other');
  fs.writeFileSync(file,JSON.stringify(record));
  assert.equal((await f.auto.check()).state,'external');
  assert.equal(fs.existsSync(old.target),false);
  assert.deepEqual(f.cfg.config.mcp_servers.dsh_subagent,old.registration);
});
test('migrates legacy parent schema, pinned provider settings, external session credentials and 64-bit cursors',async t=>{
  const f=fixture(t),old=installLegacy(f),db=new DatabaseSync(old.dbFile);
  const uuid='3b566bd5-16d2-4991-88aa-88c88c327c08';
  db.exec("ALTER TABLE parents DROP COLUMN seeded; UPDATE sqlite_sequence SET seq=9007199254740993 WHERE name='events'");
  db.prepare("UPDATE agents SET data=json_set(data,'$.external',json('true'),'$.web_auth_id',?)").run(uuid);
  db.close();
  fs.mkdirSync(path.join(old.state,'web-auth'));fs.writeFileSync(path.join(old.state,'web-auth',uuid+'.json'),'{"fixture":true}');
  const rev='pinned-provider',snapshot=path.join('provider-source-revisions',createHash('sha256').update(rev).digest('hex')+'.json');
  fs.mkdirSync(path.dirname(path.join(old.state,snapshot)));
  fs.writeFileSync(path.join(old.state,snapshot),'{"fixture":true,"provider":"saved"}');
  fs.writeFileSync(path.join(old.config,'provider-sources.json'),JSON.stringify({revision:rev,autoFollow:false}));
  assert.equal((await f.auto.check()).state,'bundled');
  for(const relative of [snapshot,path.join('web-auth',uuid+'.json')])
    assert.deepEqual(fs.readFileSync(path.join(f.bundle.stateDir,relative)),fs.readFileSync(path.join(old.state,relative)));
  const target=new DatabaseSync(old.target);
  try{
    assert.equal(target.prepare('SELECT seeded FROM parents').get().seeded,0);
    assert.equal(target.prepare("SELECT CAST(seq AS TEXT) AS seq FROM sqlite_sequence WHERE name='events'").get().seq,'9007199254740993');
  }finally{target.close();}
});

test('live legacy service can defer cutover even when persisted agent rows appear settled',async t=>{
  const f=fixture(t),old=installLegacy(f),token='fixture-token';
  let active=true,checks=0;
  const server=net.createServer(socket=>{
    let buffer='';
    socket.on('data',chunk=>{
      buffer+=chunk.toString();
      const frames=buffer.trim().split('\n');
      if(frames.length<2||!buffer.endsWith('\n'))return;
      assert.equal(JSON.parse(frames[0]).authenticate,token);
      assert.equal(JSON.parse(frames[1]).bridge_control,'status');
      checks++;
      socket.end(JSON.stringify({pid:process.pid,active:active?[{id:'busy'}]:[]})+'\n');
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  fs.writeFileSync(path.join(old.state,'daemon.lock'),JSON.stringify({pid:process.pid}));
  fs.writeFileSync(path.join(old.state,'endpoint.json'),JSON.stringify({port:server.address().port,token}));
  assert.equal((await f.auto.check()).state,'activeTasks');
  assert.equal(fs.existsSync(old.target),false);
  active=false;
  assert.equal((await f.auto.check()).state,'bundled');
  assert.equal(checks,3);
});

test('prepares the built-in installation from legacy runtime defaults and refreshes its own staged record on retry',async t=>{
  const f=fixture(t),old=installLegacy(f),file=path.join(old.config,'installation.json');
  const oldRecord=JSON.parse(fs.readFileSync(file)),exe=oldRecord.env.DSH_DESKTOP_EXECUTABLE;
  fs.mkdirSync(path.join(path.dirname(exe),'resources'),{recursive:true});
  fs.writeFileSync(exe,'synthetic executable');fs.writeFileSync(path.join(path.dirname(exe),'resources','app.asar'),'fixture');
  fs.writeFileSync(path.join(old.config,'provider.json'),'{"DEEPSEEK_API_KEY":"fixture-key"}');
  const bundle=new BundledDshBridge({stateRoot:f.bundle.stateRoot,home:f.root,env:{},
    runCatalogFn:async()=>({stdout:JSON.stringify({name:'@deepseek-ai/dsh-desktop-host',version:'0.2.2-rc.3',node:'24.21.0',sqlite:true})})});
  bundle.bundled=f.bundle.bundled;f.service.bundle=bundle;
  f.rpc.write=()=>({status:'okOverridden'});
  assert.equal((await f.auto.check()).state,'overridden');
  oldRecord.env.DSH_DEFAULT_EFFORT='max';fs.writeFileSync(file,JSON.stringify(oldRecord));
  delete f.rpc.write;
  assert.equal((await f.auto.check()).state,'bundled');
  const installed=JSON.parse(fs.readFileSync(path.join(bundle.configDir,'installation.json')));
  assert.equal(installed.env.DSH_DEFAULT_EFFORT,'max');
  assert.equal(installed.env.CODECANG_LEGACY_PROVIDER_DIR,old.config);
  for(const key of ['DSH_HOME','DSH_DESKTOP_PROVIDER_CONFIG','DSH_DEFAULT_MODEL','DSH_DEFAULT_PROVIDER','DSH_TELEMETRY_DISABLED'])
    assert.equal(installed.env[key],oldRecord.env[key]);
  assert.ok(fs.existsSync(path.join(old.settings.DSH_HOME,'profiles','codex-light-bridge','package.json')));
  assert.equal(fs.existsSync(path.join(bundle.configDir,'provider.json')),false);
  assert.ok(!JSON.stringify(installed).includes('fixture-key'));
  assert.ok(bundle.owns(f.cfg.config.mcp_servers.dsh_subagent));
});
