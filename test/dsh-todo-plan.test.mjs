import test from 'node:test';
import assert from 'node:assert/strict';
import {createDocument,visibleText} from './mini-dom.mjs';
import {createAgentInspector} from '../public/ui/agent-inspector.js';
import {mergeDshEvents,dshTodoPlan,dshEventsSnapshot} from '../public/dsh.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const rows=host=>host.querySelectorAll('.agent-tool-record');
const planCall=(event_id,callId,todoPlan,taskTurn=1)=>({event_id,seq:event_id,taskTurn,type:'tool/call',summary:{name:'todo_write',callId,...(todoPlan?{todoPlan}:{})}});
const result=(event_id,callId,status='completed',taskTurn=1)=>({event_id,seq:event_id,taskTurn,type:'tool/result',summary:{callId,status}});

function mount({raw=[],detail}={}){
  const document=createDocument(),host=document.createElement('div');document.body.append(host);
  const el=(tag,cls,text)=>{const node=document.createElement(tag);node.className=cls||'';if(text!=null)node.textContent=text;return node;};
  const events=mergeDshEvents([],raw,{limit:Infinity});
  const task={threadId:'parent',agentId:'child',name:'child',status:'running',liveEvents:events};
  const state={connected:true,serverInstance:'fixture',thread:{id:'parent'},dshReadErrors:new Map(),store:{values:()=>[]}};
  const live={selectedAgentId:'child',selected:{events,has_more:false,syncing_history:false}};
  const reads=[];
  const inspector=createAgentInspector({document,state,host,el,
   dshTasks:{values:()=>[task],editChangesByCall:()=>new Map()},
   dshLive:{selectAgent(){},snapshot:()=>live,pinVisibleHistory(){}},
   readDshTask:async()=>{},
   readToolDetail:async(owner,agent,eventId,resultIds)=>{reads.push({eventId,resultIds});return detail?detail(eventId,resultIds):{name:'todo_write',arguments:{},status:'completed',output:'',resultId:resultIds[0]};},
   rpc:async()=>({})});
  inspector.render();
  assert.equal(inspector.open('child','dsh'),true);
  return {document,host,inspector,live,reads,state};
}

test('a todo plan reuses the plan presentation with counts and clear step states',()=>{
  const plan={total:5,completed:2,truncated:false,steps:[{step:'读取桥接代码',status:'completed'},{step:'修 normalizer',status:'completed'},{step:'补测试',status:'in_progress'},{step:'验证',status:'pending'}]};
  const h=mount({raw:[planCall(1,'p1',plan),result(2,'p1')]});
  const row=rows(h.host)[0];
  assert.match(visibleText(row),/已更新计划/);
  assert.match(visibleText(row),/已完成 2\/5/);
  row.open=true;
  const detail=visibleText(row);
  assert.match(detail,/✓ 读取桥接代码/);
  assert.match(detail,/› 补测试/);
  assert.match(detail,/· 验证/);
});

test('a plan step reported as inProgress is shown as running just like in_progress',()=>{
  const h=mount({raw:[planCall(1,'p1',{total:2,completed:0,steps:[{step:'甲',status:'inProgress'},{step:'乙',status:'in_progress'}]}),result(2,'p1')]});
  const row=rows(h.host)[0];
  row.open=true;
  const detail=visibleText(row);
  assert.match(detail,/› 甲/);
  assert.match(detail,/› 乙/);
});

test('a failed plan write is never presented as an update',()=>{
  const plan={total:2,completed:2,steps:[{step:'甲',status:'completed'},{step:'乙',status:'completed'}]};
  const h=mount({raw:[planCall(1,'p1',plan),result(2,'p1','failed')]});
  const row=rows(h.host)[0];
  const text=visibleText(row);
  assert.match(text,/更新计划失败/);
  assert.doesNotMatch(text,/已更新计划/);
  row.open=true;
  assert.doesNotMatch(visibleText(row),/✓ 甲/,'an unapplied plan is not shown as the current plan');
  assert.match(visibleText(row),/这次计划写入没有成功/);
});

test('an older bridge without a summary still shows a plan row and loads it on expansion',async()=>{
  const full={total:3,completed:1,truncated:false,steps:[{step:'一',status:'completed'},{step:'二',status:'in_progress'},{step:'三',status:'pending'}]};
  const h=mount({raw:[planCall(1,'p1'),result(2,'p1')],detail:()=>({name:'todo_write',arguments:{},todoPlan:full,status:'completed',output:'',resultId:2})});
  const row=rows(h.host)[0];
  assert.match(visibleText(row),/更新计划/);
  assert.doesNotMatch(visibleText(row),/已更新计划/);
  assert.doesNotMatch(visibleText(row),/已完成 \d+\/\d+/);
  row.open=true;
  assert.match(visibleText(row),/这次调用没有随事件返回计划摘要/);
  await tick();await tick();
  assert.match(visibleText(rows(h.host)[0]),/已完成 1\/3/);
  assert.match(visibleText(rows(h.host)[0]),/✓ 一/);
  assert.equal(h.reads.length,1);
});

test('two agents sharing a call id keep their own plans, also after reopening',()=>{
  const document=createDocument(),host=document.createElement('div');document.body.append(host);
  const el=(tag,cls,text)=>{const node=document.createElement(tag);node.className=cls||'';if(text!=null)node.textContent=text;return node;};
  const planA={total:2,completed:2,steps:[{step:'A-1',status:'completed'},{step:'A-2',status:'completed'}]};
  const planB={total:4,completed:1,steps:[{step:'B-1',status:'completed'},{step:'B-2',status:'pending'}]};
  const eventsOf={a:mergeDshEvents([],[planCall(1,'same',planA),result(2,'same')],{limit:Infinity}),b:mergeDshEvents([],[planCall(1,'same',planB),result(2,'same')],{limit:Infinity})};
  const tasks=['a','b'].map(agentId=>({threadId:'parent',agentId,name:agentId,status:'completed'}));
  const state={connected:true,serverInstance:'fixture',thread:{id:'parent'},dshReadErrors:new Map(),store:{values:()=>[]}};
  const dshLive={selectedAgentId:null,selectAgent(id){this.selectedAgentId=id;},pinVisibleHistory(){},
   snapshot(){const events=this.selectedAgentId?eventsOf[this.selectedAgentId]:null;return {selectedAgentId:this.selectedAgentId,actionable:true,selected:events?{events:events.map(event=>({...event})),has_more:false,syncing_history:false}:null};}};
  const inspector=createAgentInspector({document,state,host,el,dshTasks:{values:()=>tasks,editChangesByCall:()=>new Map()},dshLive,
   readDshTask:async()=>{},readToolDetail:async()=>({name:'todo_write',arguments:{},status:'completed',output:'',resultId:2}),rpc:async()=>({})});
  inspector.render();
  inspector.open('a','dsh');
  rows(host)[0].open=true;
  assert.match(visibleText(host),/已完成 2\/2/);
  assert.match(visibleText(host),/A-1/);
  assert.doesNotMatch(visibleText(host),/B-1/);
  inspector.open('b','dsh');
  rows(host)[0].open=true;
  assert.match(visibleText(host),/已完成 1\/4/);
  assert.match(visibleText(host),/B-1/);
  assert.doesNotMatch(visibleText(host),/A-1/);
  inspector.back();inspector.open('a','dsh');
  rows(host)[0].open=true;
  assert.match(visibleText(host),/已完成 2\/2/);
  assert.match(visibleText(host),/A-1/);
  assert.doesNotMatch(visibleText(host),/B-1/);
});

test('the normalizer keeps a todo plan through normalization and merging',()=>{
  const plan={total:2,completed:1,truncated:true,steps:[{step:'甲',status:'in_progress'},{step:'乙',status:'completed'}]};
  const snapshot=dshEventsSnapshot({structuredContent:{events:[planCall(1,'p1',plan)]}});
  assert.equal(snapshot.events.length,1);
  assert.deepEqual(snapshot.events[0].todoPlan,dshTodoPlan(plan));
  // A second pass over an already normalized event keeps the field.
  const again=mergeDshEvents(snapshot.events,[],{limit:Infinity});
  assert.deepEqual(again[0].todoPlan,dshTodoPlan(plan));
  // An unknown step status is shown as pending rather than dropped or invented.
  assert.deepEqual(dshTodoPlan({total:1,steps:[{step:'丙',status:'weird'}]}).steps,[{step:'丙',status:'pending'}]);
  assert.equal(dshTodoPlan(null),null);
});

test('an image view keeps its file name and state instead of a generic tool row',()=>{
  const h=mount({raw:[{event_id:1,seq:1,taskTurn:1,type:'tool/call',summary:{name:'read_image',path:'C:/proj/docs/shot.png',callId:'i1'}},result(2,'i1')]});
  const text=visibleText(rows(h.host)[0]);
  assert.match(text,/已查看图像/);
  assert.match(text,/shot\.png/);
  assert.doesNotMatch(text,/已调用/);
});
