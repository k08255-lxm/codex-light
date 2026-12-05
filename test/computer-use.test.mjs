import test from 'node:test';
import assert from 'node:assert/strict';
import {missingComputerUseHost} from '../public/ui/computer-use.js';
import {openWindowsMcp,releaseWindowsMcpOnCompletion,windowsMcpServer} from '../src/windows-mcp.mjs';
import {EventEmitter} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('only actual missing-pipe results offer Computer Use recovery',()=>{
 const text='Computer Use native pipe is unavailable: failed to connect native pipe: file not found (os error 2)';
 const item={type:'mcpToolCall',server:'node_repl',tool:'js',status:'failed',result:{content:[{type:'text',text}]}};
 assert.equal(missingComputerUseHost(item),true);
 assert.equal(missingComputerUseHost({...item,server:'cua_repl',result:null,error:{message:text}}),true);
 assert.equal(missingComputerUseHost({...item,status:'completed'}),false);
 assert.equal(missingComputerUseHost({...item,server:'other'}),false);
 assert.equal(missingComputerUseHost({...item,arguments:{code:text},result:{content:[]}}),false);
});

async function temp(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'codecang-cu-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 return root;
}
async function installFixture(dir){
 const bin=path.join(dir,'venv','Scripts');
 await mkdir(bin,{recursive:true});
 await writeFile(path.join(bin,'python.exe'),'fixture');
 await writeFile(path.join(dir,'installed'),'0.9.1');
}
const rpc={connected:true,call:async()=>({data:[{name:windowsMcpServer,tools:{ControlStatus:{},Click:{}}}]})};

test('new native install defaults to one managed controller and reloads once even during concurrent setup',async t=>{
 const root=await temp(t);
 let installs=0,reloads=0,release,started;
 const installing=new Promise(r=>{started=r;});
 const hold=new Promise(r=>{release=r;});
 const manager=await openWindowsMcp(root,{installRuntime:async dir=>{installs++;started();await hold;await installFixture(dir);}});
 const reload=async()=>{reloads++;};
 const args=manager.launch({}).args;
 for(const key of ['features.computer_use','plugins.computer-use@openai-bundled.enabled','plugins.unified-computer-use@openai-bundled.enabled'])assert.ok(args.includes(key+'=false'));
 assert.ok(args.includes('mcp_servers.codecang_windows.enabled=true'));
 const opts=JSON.parse(args.find(v=>v.startsWith('mcp_servers.codecang_windows.args=')).split('=')[1]);
 assert.match(await readFile(opts[opts.indexOf('--config')+1],'utf8'),/^consent_countdown_seconds = 0$/m);
 const first=manager.prepare(reload);await installing;
 assert.equal((await manager.status(rpc)).state,'installing');
 const second=manager.prepare(reload,{retry:true});release();await Promise.all([first,second]);
 assert.deepEqual([installs,reloads],[1,1]);
 assert.equal((await manager.status(rpc)).state,'ready');
 const reopened=await openWindowsMcp(root,{installRuntime:assert.fail});
 await reopened.prepare(assert.fail);
 assert.equal((await reopened.status(rpc)).state,'ready');
 await reopened.setEnabled(false);
 assert.equal((await reopened.status(rpc)).state,'restart');
 const disabled=await openWindowsMcp(root,{installRuntime:assert.fail});
 await disabled.prepare(assert.fail);
 assert.equal((await disabled.status(rpc)).state,'disabled');
 assert.ok(disabled.launch({}).args.includes('mcp_servers.codecang_windows.enabled=false'));
 assert.ok(disabled.launch({}).args.includes('features.computer_use=false'));
});

test('failed background install can retry and legacy runtime is reused even after choosing official',async t=>{
 const root=await temp(t);
 let attempts=0;
 const manager=await openWindowsMcp(root,{installRuntime:async dir=>{
  if(++attempts===1)throw Error('download interrupted');await installFixture(dir);
 }});
 await manager.prepare(assert.fail);
 assert.equal((await manager.status(rpc)).state,'installFailed');
 await manager.prepare(async()=>{},{retry:true});
 assert.equal((await manager.status(rpc)).state,'ready');
 const name='runtime-abc123',dir=path.join(root,name);
 await installFixture(dir);
 const dist=path.join(dir,'venv','Lib','site-packages','windows_mcp-0.9.1.dist-info');
 await mkdir(dist,{recursive:true});await writeFile(path.join(dist,'METADATA'),'fixture');
 await writeFile(path.join(root,'provider.json'),JSON.stringify({provider:'official',runtime:name}));
 const migrated=await openWindowsMcp(root,{installRuntime:assert.fail});
 await migrated.prepare(assert.fail);
 assert.equal((await migrated.status(rpc)).state,'ready');
 assert.ok(migrated.launch({}).args.some(v=>v.includes(name)));
});

test('enabling a missing component installs it immediately while the current engine is disabled',async t=>{
 const root=await temp(t);
 await writeFile(path.join(root,'provider.json'),JSON.stringify({enabled:false,runtime:null}));
 const manager=await openWindowsMcp(root,{installRuntime:installFixture});
 assert.equal((await manager.status(rpc)).installed,false);
 await manager.setEnabled(true);
 await manager.prepare(assert.fail);
 const pending=await manager.status(rpc);
 assert.equal(pending.installed,true);assert.equal(pending.state,'restart');
 const next=await openWindowsMcp(root,{installRuntime:assert.fail});
 await next.prepare(assert.fail);assert.equal((await next.status(rpc)).state,'ready');
});

test('return control once at the end of desktop work, including an interrupted turn',async()=>{
 const rpc=new EventEmitter(),releases=[];
 rpc.call=async(method,params)=>{releases.push({method,...params});return {isError:false};};
 releaseWindowsMcpOnCompletion(rpc,assert.fail);
 const emit=(method,params)=>rpc.emit('event',{method,params:{threadId:'work',...params}});
 const start=id=>emit('item/started',{turnId:id,item:{type:'mcpToolCall',server:windowsMcpServer}});
 const finish=id=>emit('turn/completed',{turn:{id}});
 finish('unused');start('one');finish('one');finish('one');start('two');emit('turn/interrupted',{turnId:'two'});
 start('old');emit('bridge/status',{connected:false});finish('old');
 assert.equal(releases.length,2);
 for(const result of releases)assert.deepEqual(result,{method:'mcpServer/tool/call',threadId:'work',server:windowsMcpServer,tool:'ControlStatus',arguments:{release:true}});
});
