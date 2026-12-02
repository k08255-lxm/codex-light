import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter, once} from 'node:events';
import {ProviderLogin} from '../src/provider-login.mjs';

function fixture(saveAuth) {
 const rpc=new EventEmitter(), calls=[];
 rpc.call=async(method,params)=>{
  calls.push(method);
  if(method==='account/login/cancel')return {status:'canceled'};
  return {type:params.type,loginId:'example-login',authUrl:'https://auth.openai.com/login?state=private-handoff'};
 };
 const session={rpc,readAuth:async()=>({credential:'synthetic-secret'}),close:async()=>{calls.push('close');}};
 const login=new ProviderLogin({openSession:async()=>session,saveAuth});
 return {rpc,calls,login};
}

test('adding an official account reports completion only after the isolated credential was saved',async t=>{
 let saved,finishSave;
 const gate=new Promise(resolve=>{finishSave=resolve;});
 const {rpc,calls,login}=fixture(async auth=>{await gate;saved=auth;});
 t.after(()=>login.close());
 const states=[];
 login.on('event',e=>states.push(e));
 const handoff=await login.start({type:'chatgpt'});
 assert.match(handoff.authUrl,/private-handoff/);
 await assert.rejects(login.start({type:'chatgpt'}));
 rpc.emit('event',{method:'account/login/completed',params:{loginId:'foreign',success:true}});
 assert.equal(login.snapshot().state,'waiting');
 rpc.emit('event',{method:'account/login/completed',params:{loginId:handoff.loginId,success:true}});
 assert.equal(login.snapshot().state,'waiting');
 const done=once(login,'event');finishSave();await done;
 assert.equal(saved.credential,'synthetic-secret');
 assert.deepEqual(login.snapshot(),{state:'completed',loginId:handoff.loginId});
 assert.doesNotMatch(JSON.stringify(states),/private-handoff|synthetic-secret/);
 assert.deepEqual(calls,['account/login/start','close']);
});

test('provider login cancels only its owned attempt and a storage error never reports success',async t=>{
 const {rpc,calls,login}=fixture(async()=>{throw Error('private-error');});
 t.after(()=>login.close());
 const first=await login.start({type:'chatgpt'});
 await assert.rejects(login.cancel({loginId:'unknown'}));
 await login.cancel({loginId:first.loginId});
 assert.deepEqual(login.snapshot(),{state:'canceled',loginId:first.loginId});
 const next=await login.start({type:'chatgpt'});
 const done=once(login,'event');
 rpc.emit('event',{method:'account/login/completed',params:{loginId:next.loginId,success:true}});
 await done;assert.equal(login.snapshot().state,'failed');
 assert.doesNotMatch(JSON.stringify(login.snapshot()),/private-error/);
 assert.equal(calls.filter(c=>c==='close').length,2);
});
