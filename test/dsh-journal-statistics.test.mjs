import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Manager} from '../components/dsh-bridge/src/manager.mjs';
import {PricingService} from '../src/pricing.mjs';
import {StatisticsService} from '../src/statistics.mjs';
import {localDshEvents,localDshTaskList,readDshStatistics} from '../src/dsh-usage.mjs';
import {DshChangeReader} from '../src/dsh-changes.mjs';
import {dshHistoryPage} from '../public/dsh.js';

test('local old-bridge journal restores conversation, compact call targets and oversized file changes',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-journal-'));
 const m=new Manager({database:path.join(dir,'state.sqlite')});
 t.after(()=>{m.db.close();fs.rmSync(dir,{recursive:true,force:true});});
 m.save({id:'a',parent_thread_id:'p'});
 const registration={env:{DSH_SUBAGENT_STATE:dir}};
 const read=args=>localDshEvents(registration,'p',{agent_id:'a',...args});
 m.event('a','turn/start',{});
 m.event('a','bridge/prompt',{task:'First assignment'});
 m.event('a','assistant/message',{text:'I found the source'});
 for(let i=0;i<90;i++)m.event('a','tool/call',{name:'read',callId:String(i),arguments:JSON.stringify({file_path:'public/style.css'})});
 m.event('a','bridge/prompt',{task:'Follow-up',mode:'steer'});
 const content='large line\n'.repeat(16000),file='/workspace/created.css';
 m.event('a','tool/call',{turn:1,name:'write',callId:'w',arguments:JSON.stringify({file_path:file,content})});
 m.event('a','tool/result',{turn:1,message:{toolCallId:'w',isError:false},meta:{path:file,operation:'create',diffs:[]}});
 const page=await read({direction:'backward',limit:80,max_chars:48000});
 assert.ok(page.structuredContent.events.some(row=>row.summary?.path==='public/style.css'));
 assert.deepEqual(dshHistoryPage(page).events.filter(e=>e.text).map(e=>e.text),['First assignment','I found the source','Follow-up']);
 await assert.rejects(localDshEvents(registration,'another',{agent_id:'a',direction:'backward'}),/不属于/);
 const edits=await new DshChangeReader().read('p:a','a',(_,args)=>read(args),{cwd:'/workspace'});
 const change=edits.structuredContent.events[0].changes[0];
 assert.equal(change.path,file);assert.deepEqual(change.lineStats,{added:16000,removed:0});
});

test('statistics use individual DSH receipts once in the matching parent scope',()=>{
 const m=new Manager({database:':memory:'});
 try{
  const pricing=new PricingService();
  pricing.acceptCatalog({minimax:{models:{'MiniMax-M4':{cost:{input:.8,output:3.1,cache_read:.05}}}}});
  for(const [agent,parent] of [['ours','parent'],['other','elsewhere']]){
   m.save({id:agent,parent_thread_id:parent,model:'minimax-m4',provider:'wb-proxy'});
   m.event(agent,'turn/start',{});
   for(const seq of [1,1,2])m.event(agent,'assistant/message',{seq,usage:{inputTokens:10,cacheReadTokens:20,outputTokens:3,totalTokens:33}});
   m.event(agent,'turn/end',{reason:{kind:'completed'}});
  }
  const extra=readDshStatistics(m.db,['parent']);
  const s=new StatisticsService({pricing});
  for(const level of ['turn','request',undefined]){
   const page=s.query({detailLevel:level},extra);
   assert.equal(page.totals.totalTokens,66);
   assert.equal(page.dsh.available,true);
   assert.equal(page.totals.turnCount,1);
   assert.equal(page.accounts[0].label,'DSH · wb-proxy');
   assert.ok(page.totals.estimatedCost.complete);
   if(level)assert.equal(page.totals.requestCount,2);
   assert.deepEqual(page.filterOptions,{requestCount:2,models:[{model:'minimax-m4',requestCount:2}],
    providers:[{provider:'wb-proxy',requestCount:2,models:[{model:'minimax-m4',requestCount:2}]}]});
  }
  assert.equal(s.query({appType:'codex'},extra).filterOptions.requestCount,0);
  assert.equal(s.query({appType:'dsh',account:'dsh:wb-proxy',provider:'none'},extra).filterOptions.requestCount,2);
 }finally{m.db.close();}
});

test('local list discovers a delegated task without a captured spawn item and isolates its parent',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-discovery-')),m=new Manager({database:path.join(dir,'state.sqlite')});
 t.after(()=>{m.db.close();fs.rmSync(dir,{recursive:true,force:true});});
 const shared={cwd:process.cwd(),model:'minimax-m4',provider:'gateway',status:'running',name:'Layout'};
 m.save({...shared,id:'visible',parent_thread_id:'parent'});
 m.save({...shared,id:'other',parent_thread_id:'sibling'});
 const {structuredContent}=await localDshTaskList({env:{DSH_SUBAGENT_STATE:dir}},'parent');
 assert.equal(structuredContent.total,1);assert.deepEqual(structuredContent.items.map(a=>[a.agent_id,a.status,a.provider]),[['visible','running','gateway']]);
});
