import test from 'node:test';
import assert from 'node:assert/strict';
import {createDocument,visibleText} from './mini-dom.mjs';
import {createAgentInspector} from '../public/ui/agent-inspector.js';
import {mergeDshEvents} from '../public/dsh.js';

const call=(event_id,summary,taskTurn=1)=>({event_id,seq:event_id,taskTurn,type:'tool/call',summary});
const result=(event_id,callId,status='completed',taskTurn=1)=>({event_id,seq:event_id,taskTurn,type:'tool/result',summary:{callId,status}});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const rows=host=>host.querySelectorAll('.agent-tool-record');

// The monitor keeps every agent it has read, exactly like the real DshLiveMonitor.
function mount({agents={},threadId='parent'}={}){
  const document=createDocument(),host=document.createElement('div');document.body.append(host);
  const el=(tag,cls,text)=>{const node=document.createElement(tag);node.className=cls||'';if(text!=null)node.textContent=text;return node;};
  const state={connected:true,serverInstance:'fixture',thread:{id:threadId},dshReadErrors:new Map(),store:{values:()=>[]}};
  const normalized=new Map(Object.entries(agents).map(([id,events])=>[id,mergeDshEvents([],events,{limit:Infinity})]));
  const dshLive={
   selectedAgentId:null,
   selectAgent(id){this.selectedAgentId=id;},
   pinVisibleHistory(){},
   snapshot(){
    const selected=this.selectedAgentId?normalized.get(this.selectedAgentId):null;
    return {selectedAgentId:this.selectedAgentId,actionable:true,selected:selected?{events:selected.map(event=>({...event})),has_more:false,syncing_history:false,event_loading:false,status_loading:false}:null};
   },
  };
  const tasks=[...normalized.keys()].map(agentId=>({threadId,agentId,name:agentId,status:'completed'}));
  const reads=[];
  const inspector=createAgentInspector({document,state,host,el,
   dshTasks:{values:()=>tasks,editChangesByCall:()=>new Map()},
   dshLive,
   readDshTask:async agentId=>{reads.push(agentId);},
   readToolDetail:async(owner,agent,eventId,resultIds)=>({name:'pwsh',arguments:{command:'git status --porcelain'},status:'completed',output:'ok',resultId:resultIds[0]}),
   rpc:async()=>({})});
  const scroller=host.parentElement;
  return {document,host,inspector,state,dshLive,scroller,normalized,reads};
}

test('returning to a subagent shows what was already read, with its expansion, position and focus',async()=>{
  const h=mount({agents:{a:[call(1,{name:'pwsh',command:'git status --porcelain',callId:'c1'}),result(2,'c1')]}});
  assert.equal(h.inspector.open('a','dsh'),true);
  const record=rows(h.host)[0];
  record.open=true;record.querySelector('summary').focus();
  h.scroller.scrollTop=420;
  await tick();
  h.inspector.back();
  assert.equal(h.inspector.isDetailOpen(),false);
  h.inspector.open('a','dsh');
  const reopened=rows(h.host)[0];
  assert.match(visibleText(h.host),/git status --porcelain/,'the cached detail is drawn at once');
  assert.doesNotMatch(visibleText(h.host),/正在读取|尚无内容/);
  assert.equal(reopened.open,true,'expansion survives leaving and returning');
  assert.equal(h.scroller.scrollTop,420,'the reading position is kept instead of jumping to the end');
  assert.equal(h.document.activeElement,reopened.querySelector('summary'),'focus returns to the same record');
});

test('each subagent keeps its own view when switching between them',()=>{
  const h=mount({agents:{
   a:[call(1,{name:'pwsh',command:'git status',callId:'c1'}),result(2,'c1')],
   b:[call(3,{name:'read',path:'src/b.js',callId:'c2'}),result(4,'c2')],
  }});
  h.inspector.open('a','dsh');
  const first=rows(h.host)[0];
  first.open=true;first.querySelector('summary').focus();
  h.scroller.scrollTop=300;
  h.inspector.open('b','dsh');
  assert.match(visibleText(h.host),/src\/b\.js/);
  assert.equal(rows(h.host)[0].open,false,'the other agent starts from its own state');
  h.inspector.open('a','dsh');
  assert.match(visibleText(h.host),/git status/);
  assert.equal(rows(h.host)[0].open,true);
  assert.equal(h.scroller.scrollTop,300);
  assert.equal(h.document.activeElement,rows(h.host)[0].querySelector('summary'));
});

test('leaving through the toolbar still restores the record the reader worked in',()=>{
  const h=mount({agents:{a:[call(1,{name:'pwsh',command:'git status',callId:'c1'}),result(2,'c1')]}});
  h.inspector.open('a','dsh');
  const record=rows(h.host)[0];
  record.open=true;
  // The browser reports focus as it happens; clicking the toolbar then moves it away before leaving.
  record.querySelector('summary').focus();
  h.host.dispatch('focusin',{target:record.querySelector('summary')});
  h.host.querySelector('[data-agent-action="back"]').focus();
  h.inspector.back();
  h.inspector.open('a','dsh');
  assert.equal(h.document.activeElement,rows(h.host)[0].querySelector('summary'),'focus returns to the record, not the toolbar');
});

test('a refresh adds content without moving the reader or collapsing what is open',async()=>{
  const h=mount({agents:{a:[call(1,{name:'pwsh',command:'git status',callId:'c1'}),result(2,'c1')]}});
  h.inspector.open('a','dsh');
  const record=rows(h.host)[0];
  record.open=true;h.scroller.scrollTop=260;
  await tick();
  h.normalized.set('a',mergeDshEvents(h.normalized.get('a'),[call(3,{name:'read',path:'src/new.js',callId:'c2'}),result(4,'c2')],{limit:Infinity}));
  h.inspector.render();
  assert.equal(rows(h.host).length,2,'the new operation is shown');
  assert.match(visibleText(h.host),/src\/new\.js/);
  assert.equal(rows(h.host)[0].open,true);
  assert.equal(h.scroller.scrollTop,260);
});

test('a failed read is reported and a later successful one replaces it',async()=>{
  const h=mount({agents:{a:[call(1,{name:'pwsh',command:'git status',callId:'c1'})]}});
  h.state.dshReadErrors.set('parent:a','读取子代理状态失败');
  h.inspector.open('a','dsh');
  assert.match(visibleText(h.host),/读取子代理状态失败/);
  h.state.dshReadErrors.delete('parent:a');
  h.inspector.render();
  assert.doesNotMatch(visibleText(h.host),/读取子代理状态失败/);
});

test('switching the server instance drops every remembered view',()=>{
  const h=mount({agents:{a:[call(1,{name:'pwsh',command:'git status',callId:'c1'}),result(2,'c1')]}});
  h.inspector.open('a','dsh');
  rows(h.host)[0].open=true;h.scroller.scrollTop=380;
  h.inspector.back();
  h.state.serverInstance='other';
  h.inspector.render();
  h.inspector.open('a','dsh');
  assert.equal(rows(h.host)[0].open,false,'expansion does not leak across a server switch');
  assert.notEqual(h.scroller.scrollTop,380,'the old reading position does not leak either');
});

test('switching the parent thread drops every remembered view',()=>{
  const h=mount({agents:{a:[call(1,{name:'pwsh',command:'git status',callId:'c1'}),result(2,'c1')]},threadId:'parent'});
  h.inspector.open('a','dsh');
  rows(h.host)[0].open=true;h.scroller.scrollTop=380;
  h.inspector.back();
  h.state.thread={id:'other'};
  h.inspector.render();
  assert.equal(h.inspector.open('a','dsh'),false,'an agent of another thread is not opened here');
  assert.equal(h.inspector.isDetailOpen(),false);
});

test('a detail with nothing read yet says it is reading instead of showing an empty state',()=>{
  const h=mount({agents:{a:[]}});
  h.inspector.open('a','dsh');
  assert.match(visibleText(h.host),/正在读取…/);
  assert.doesNotMatch(visibleText(h.host),/尚无内容/);
});
