import {nativeAgents,agentLifecycle,agentAvatar,agentDisplayMetadata,agentGroupThreshold,agentGroupKey,agentGroupLabels} from './agents.js';
import {dshStatusLabel,dshTodoPlan} from '../dsh.js';
import {renderMarkdown} from '../markdown.js';
import {browserCompletionTitle,renderBrowserCompletion} from './browser-activity.js';
import {boundedText,ItemStore} from '../store.js';
import {icon} from '../icons.js';
import {renderActivityRecord,activityItems,fileBatchLabel,createFileBatch,updateOperationBatch,updateOperationSummary,collapseChildrenOnClose,renderCompactionRecord,describeItem,itemState} from '../activity-feed.js';
import {AgentHistory,mergeAgentTurns} from '../agent-history.js';
import {asyncInputDefinition,asyncInputBodyText,createAsyncInputCard,asyncAnswerHistory} from './async-input.js';
import {captureHistoryAnchor,restoreHistoryAnchor,mountHistoryAutoLoad} from './history-auto-load.js';

// One list, one detail view, one scrolling parent. Reads happen only on opening or refreshing.
export function createAgentInspector({document,state,host,dshTasks,dshLive,rpc,readDshTask,readToolDetail,el,onAnswerAsync,questionIgnores,artifactFactory,onLocalLink}){
 const cache=new Map();let selected=null,scope=null,scopeServer=null,listScroll=0,olderRequest=null,requestedRun=null;
 const partKeys=new WeakMap();
 const asyncInputs=new Map(), inputByNode=new WeakMap();
 const readQueue=[];
 let readGeneration=0,activeReads=0,nextRefresh=0;
 const visible=()=>document.visibilityState!=='hidden'&&!host.closest('.hidden');
 const expandedTools=new Set();
 const toolDetails=new Map();
 const recordDetails=new Map();
 // What the reader left behind in each subagent detail: reading position and focus. Expansion is
 // already remembered per record key, so reopening an agent restores the same view at once.
 const viewStates=new Map();
 // Leaving through the toolbar moves focus before the state is saved, so the last item the reader
 // actually worked in is tracked as it happens.
 let lastFocusItem=null;
 host.addEventListener('focusin',event=>{
  const id=event.target?.closest?.('[data-item-id]')?.dataset.itemId;
  if(id)lastFocusItem=id;
 });
 function focusedItemId(){
  const focused=document.activeElement;
  return focused&&host.contains(focused)?focused.closest?.('[data-item-id]')?.dataset.itemId||null:null;
 }
 function saveViewState(id){
  if(!id||!isDetailOpen())return;
  viewStates.set(id,{scrollTop:scroller.scrollTop||0,focusItemId:lastFocusItem||focusedItemId()});
  if(viewStates.size>64)viewStates.delete(viewStates.keys().next().value);
 }
 function restoreViewState(id){
  const saved=viewStates.get(id);
  if(!saved)return false;
  // The cached detail is the same content the reader left, so the stored offset is exact; a later
  // refresh keeps it through the ordinary history anchor.
  scroller.scrollTop=saved.scrollTop;
  if(saved.focusItemId){
   const target=[...host.querySelectorAll('[data-item-id]')].find(row=>row.dataset.itemId===saved.focusItemId);
   target?.querySelector('summary,button')?.focus({preventScroll:true});
   lastFocusItem=saved.focusItemId;
  }
  return true;
 }
 const groupOpenChoices=new Map();
 const scroller=host.closest('.inspector-body')||host.parentElement;
 const earlier=el('button','btn ghost small agent-history-older','加载更早的任务');earlier.type='button';
 const historyStatus=el('p','muted agent-history-status');historyStatus.setAttribute('role','status');
 const historyControls=el('div','agent-history-controls');historyControls.append(earlier,historyStatus);
 const historyLoader=mountHistoryAutoLoad({container:scroller,button:earlier,status:historyStatus,
  label:'加载更早的任务',endLabel:'',getKey:()=>`${scopeServer}:${scope}:${selected}`,
  shouldFill:()=>scroller.clientHeight>0&&scroller.scrollHeight<=scroller.clientHeight,
  canLoad:()=>state.connected&&visible()&&!!selected&&(selected.startsWith('native:')?
   cache.get(`${scope}:${selected.slice(7)}`)?.history?.hasOlder:
   dshLive.snapshot().selected?.has_older===true),load:loadOlder});
 function renderParts(parent,draw){
  const previous=new Map([...parent.children].map(node=>[partKeys.get(node)?.key,node]));
  const next=[];let restoreFocus;const pendingScroll=[];
  const part=(key,make,version=null)=>{
   const old=previous.get(key),kept=old&&partKeys.get(old).version===version,offsets=old&&!kept?scrollOffsets(old):null;
   const node=kept?old:make();
   if(old!==node&&old?.classList.contains('agent-tool-record')&&old.firstElementChild===document.activeElement){
    restoreFocus=node.tagName==='DETAILS'?node.firstElementChild:parent.closest('details')?.firstElementChild;
   }
   if(offsets)pendingScroll.push([node,offsets]);
   partKeys.set(node,{key,version});next.push(node);return node;
  };
  draw(part);
  const retained=new Set(next);
  for(const node of [...parent.children])if(!retained.has(node)){
   inputByNode.get(node)?.pause();
   for(const card of node.querySelectorAll('.async-input-card'))inputByNode.get(card)?.pause();
   for(const strip of node.querySelectorAll('.artifact-strip'))strip.release?.();
   node.remove();
  }
  next.forEach((node,index)=>{if(parent.children[index]!==node)parent.insertBefore(node,parent.children[index]||null);});
  for(const [node,offsets] of pendingScroll)restoreScroll(node,offsets);
  restoreFocus?.focus({preventScroll:true});
 }
 // A replaced record keeps the reading position of the panes a reader scrolled inside.
 const SCROLL_PANES='.step-detail,.diff-view,pre,.step-output,.step-output-head';
 function scrollOffsets(node){return [...node.querySelectorAll(SCROLL_PANES)].map(pane=>[pane.scrollTop||0,pane.scrollLeft||0]);}
 function restoreScroll(node,offsets){const panes=[...node.querySelectorAll(SCROLL_PANES)];offsets.forEach(([top,left],index)=>{const pane=panes[index];if(pane){pane.scrollTop=top;pane.scrollLeft=left;}});}
 const name=row=>row.native?(row.path?.split('/').filter(Boolean).at(-1)||row.id.slice(0,12)):(row.name||row.agentId);
 const identity=row=>row.native?`native:${row.id}`:`dsh:${row.agentId}`;
 function metadata(row){const value=agentDisplayMetadata(row);const node=el('span','agent-model-meta',value.parts.join(' · '));node.title=value.title;return node;}
 const lifecycle=row=>row.native?agentLifecycle(row):{label:row.status?dshStatusLabel(row):'状态未知',tone:/fail|error/.test(row.status)?'fail':/complete|done|success/.test(row.status)?'ok':/run|start|pending|interrupting/.test(row.status)?'run':'idle'};
 function stamp(value){if(value===null||value===undefined||value==='')return null;const numeric=Number(value);const ms=Number.isFinite(numeric)?numeric*(Math.abs(numeric)<1e11?1000:1):Date.parse(value);return Number.isFinite(ms)?ms:null;}
 function rows(){
  const native=nativeAgents(state.store.values()).map(row=>({...row,native:true}));
  for(const row of native){const saved=cache.get(`${scope}:${row.id}`)?.thread;const last=saved?.turns?.at(-1);if(saved){row.actualModel=saved.model;row.actualEffort=saved.reasoningEffort;row.actualProvider=saved.modelProvider;}if(last&&(!row.lastSeenMs||(cache.get(`${scope}:${row.id}`)?.checkedAt||0)>=row.lastSeenMs)){const mapped={completed:'completed',interrupted:'interrupted',failed:'errored',inProgress:'running'}[last.status];if(mapped){row.state=mapped;row.life=null;row.life=agentLifecycle({...row,life:null,state:mapped});row.life={...row.life,...({completed:{label:'已完成',tone:'ok'},interrupted:{label:'已中断',tone:'stop'},errored:{label:'出错',tone:'fail'},running:{label:'运行中',tone:'run'}}[mapped])};}if(last.startedAt!=null)row.firstSeenMs=stamp(last.startedAt);if(last.completedAt!=null)row.lastSeenMs=stamp(last.completedAt);const messages=(last.items||[]).filter(item=>item.type==='agentMessage');if(messages.length)row.message=messages.at(-1).text||row.message;}}
  return [...native,...dshTasks.values().filter(row=>row.threadId===state.thread?.id&&row.agentId)].sort((a,b)=>Number(lifecycle(b).tone==='run')-Number(lifecycle(a).tone==='run')||((b.native?b.lastSeenMs:stamp(b.updated_at))||0)-((a.native?a.lastSeenMs:stamp(a.updated_at))||0));
 }
 function runStart(row){const explicit=stamp(row.started_at);if(explicit!==null)return explicit;const dispatch=Number(row.runStartedAtMs);if(Number.isFinite(dispatch)&&dispatch>0)return dispatch;return row.runStartedFromFollowup?null:stamp(row.created_at);}
 function duration(row){
  const running=lifecycle(row).tone==='run',start=row.native?row.firstSeenMs:runStart(row),end=running?Date.now():row.native?row.lastSeenMs:stamp(row.updated_at);
  const text=el('span','agent-runtime');text.title='基于已报告的开始与结束时间';
  if(start===null||start===undefined||end===null||end===undefined||end<start){text.textContent='时长不详';text.title='未提供可靠的开始或结束时间';return text;}
  text.dataset.start=String(start);text.dataset.end=String(end);text.dataset.running=String(running);updateDuration(text);return text;
 }
 function updateDuration(node){const start=Number(node.dataset.start),running=node.dataset.running==='true',end=running?Date.now():Number(node.dataset.end);const total=Math.max(0,Math.floor((end-start)/1000)),hours=Math.floor(total/3600),minutes=Math.floor(total%3600/60),seconds=total%60;node.textContent=`${running?'运行':'用时'} ${hours?hours+'h':''}${minutes||hours?minutes+'m':''}${seconds}s`;}
 // Verified change records arrive on their own schedule; the open detail follows them.
 let evidenceKey='';
 function evidenceSignature(agentId){
  if(typeof dshTasks?.editChangesByCall!=='function')return '';
  let key='';
  for(const [callId,rows] of dshTasks.editChangesByCall(agentId))key+=`${callId}:${rows.length}:${rows.map(row=>`${row.path}|${row.lineStats?.added??''}/${row.lineStats?.removed??''}|${row.diff?.length??0}`).join(',')};`;
  return key;
 }
 const clockTimer=setInterval(()=>{
  if(!visible())return;
  for(const node of host.querySelectorAll('.agent-runtime[data-running="true"]'))updateDuration(node);
  if(selected?.startsWith('dsh:')){
   const key=evidenceSignature(selected.slice(4));
   if(key!==evidenceKey){const first=evidenceKey==='';evidenceKey=key;if(!first)render();}
  }
  if(Date.now()>=nextRefresh)hydrate();
 },1000);
 clockTimer?.unref?.();
 function markdown(text,cwd,threadId=state.thread?.id){const body=el('div','agent-markdown');const directory=cwd||(threadId===state.thread?.id?state.thread?.cwd||state.cwd:'');body.append(renderMarkdown(document,boundedText(text,65536),{cwd:directory,complete:true,...(onLocalLink?{onLocalLink:(ref,node)=>onLocalLink(ref,node,threadId)}:{})}));return body;}
 function toolRecord(item,key,artifacts){
  const id=`${scope}:${key}`,owner=scope,query=item.detailQuery;
  const cacheKey=query?JSON.stringify([owner,query.agentId,query.eventId,query.resultIds]):null;
  const resolve=data=>{
   const detail=eventRecord({type:'tool/call'},data,data,{recorded:item.recordedChanges});
   detail.detailQuery=query;
   if(!data.resultId)detail.detailNote=detail.detailNote||'尚未取得与这次调用对应的结果。';
   else if(!data.output)detail.detailNote=detail.detailNote||'工具未返回文本输出。';
   return detail;
  };
  const cached=cacheKey?toolDetails.get(cacheKey):null;
  // A detail read for an earlier result of the same call stays on screen while a newer one is read.
  const known=cached||recordDetails.get(id)||null;
  const record=renderActivityRecord(document,item,{artifacts,detail:known?resolve(known):null,loadDetail:query&&readToolDetail&&!cached?async()=>{
   const data=await readToolDetail(owner,query.agentId,query.eventId,query.resultIds);
   if(owner===scope){
    if(cacheKey){toolDetails.set(cacheKey,data);if(toolDetails.size>96)toolDetails.delete(toolDetails.keys().next().value);}
    recordDetails.set(id,data);if(recordDetails.size>96)recordDetails.delete(recordDetails.keys().next().value);
   }
   return resolve(data);
  }:null});
  if(record.tagName!=='DETAILS'){expandedTools.delete(id);return record;}
  record.open=expandedTools.has(id);
  record.firstElementChild.addEventListener('click',()=>{if(record.open)expandedTools.delete(id);else expandedTools.add(id);});
  record.addEventListener('toggle',()=>{if(!record.isConnected)return;if(record.open)expandedTools.add(id);else expandedTools.delete(id);});
  return record;
 }
 function object(value){if(value&&typeof value==='object'&&!Array.isArray(value))return value;if(typeof value==='string'&&value.length<=65536){try{const parsed=JSON.parse(value);return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:null;}catch{}}return null;}
 // Tool names the DSH runtime actually records. Anything unknown stays a plain tool row.
 const TOOL_NAMES={
  read:/^(?:read|read_file|view|view_file|open_file|cat)$/i,
  search:/^(?:grep|search|ripgrep|find_in_files|codebase_search)$/i,
  list:/^(?:glob|list_files|list_dir|ls|find|find_files)$/i,
  edit:/^(?:edit|edit_file|multi_edit|multiedit|apply_patch|str_replace|str_replace_editor|patch|patch_file)$/i,
  write:/^(?:write|write_file|create_file|create|overwrite_file)$/i,
  remove:/^(?:delete_file|remove_file|rm)$/i,
  web:/^(?:web_search|search_web|fetch|url_fetch|web_fetch)$/i,
 };
 const ARGUMENT_TARGETS=['command','cmd','file_path','path','pattern','query','url','glob','include','description','prompt','text'];
 const PLAN_TOOLS=/^(?:todo_write|todowrite|write_todos|update_plan|plan|todo)$/i;
 const TASK_EVENT=/^(?:bridge\/prompt|user\/message|user\/task|task\/assignment|prompt)$/i;
 const FINAL_EVENT=/(?:^|\/)assistant\/(?:final|final_answer)$/i;
 const SPEECH_EVENT=/(?:^|\/)assistant\//i;
 const MARKER_EVENT=/^(?:step\/start|step\/end|turn\/start|turn\/end|step|turn|session\/start|session\/end)$/i;
 const SETUP_EVENT=/^(?:permission\/preset|sandbox\/mode|approval\/policy|session\.status|session\/status|workspace\/mode)$/i;
 const APPROVAL_EVENT=/^approval\//i;
 const SETUP_LABEL={'permission/preset':'权限预设','sandbox/mode':'沙箱模式','approval/policy':'审批策略','session.status':'会话状态','session/status':'会话状态','workspace/mode':'工作区模式'};
 const firstLine=value=>typeof value==='string'?value.slice(0,400).split(/\r?\n/).find(line=>line.trim())?.trim()||'':'';
 const callIdOf=(call,event)=>call?.callId||call?.call_id||event?.callId||'';
  // The projection carries the real outcome and reviewer; an unknown value is shown as it is.
  const APPROVAL_OUTCOME=new Map([['allowed-once','已允许一次'],['rejected','已拒绝'],['cancelled','已取消'],['canceled','已取消'],['undetermined','未得出结论']]);
  const APPROVAL_REVIEWER=new Map([['user','由你决定'],['guardian','Codex 审批模型'],['current-model','当前 DSH 模型'],['selected-model','指定模型']]);
 function callArguments(call){
  for(const key of ['arguments','args','input','params'])if(call?.[key]!==undefined){const parsed=object(call[key]);if(parsed)return parsed;}
  return {};
 }
 function argumentTarget(args){
  for(const key of ARGUMENT_TARGETS){
   const value=args?.[key];
   if(typeof value==='string'&&value.trim())return firstLine(value);
   if(typeof value==='number'&&Number.isFinite(value))return String(value);
  }
  return '';
 }
 function note(text,title){
  const node=el('p','muted agent-dsh-note',text);
  if(title)node.title=title;
  return node;
 }
 // Who is speaking stays visible in the transcript itself, not only in a tooltip.
 function roleLabel(text,role){
  const label=el('div','agent-role-label',text);
  label.dataset.role=role||'';
  return label;
 }
 function eventRecord(event,call,receipt,extra={}){
  const args=callArguments(call);
  const name=String(call.name||call.tool||args.name||'').toLowerCase();
  const status=receipt?.status||call.status||(event.type==='tool/call'?'recorded':/error|fail/i.test(event.type)?'failed':/start|running/i.test(event.type)?'inProgress':'completed');
  const changes=event.changes||call.changes||args.changes;
  if(Array.isArray(changes)&&changes.length)return {type:'fileChange',status,changes};
  // A todo plan reuses the native plan presentation. Each call keeps its own plan, so two agents
  // that happen to share a call id never see each other's list.
  if(PLAN_TOOLS.test(name)){
   const plan=dshTodoPlan(call.todoPlan??event.todoPlan??args.todoPlan);
   const result=receipt?.output||event.text||'';
   // A write that failed never became the plan, so it is never presented as an update.
   if(/^(?:failed|error|declined|rejected)$/i.test(String(status)))return {type:'plan',status:'failed',text:'',content:[],result,detailNote:'这次计划写入没有成功，因此不显示计划状态。'};
   if(!plan)return {type:'plan',status,text:'',content:[],result,detailNote:'这次调用没有随事件返回计划摘要，展开后读取完整计划。'};
   return {type:'plan',status,text:`已完成 ${plan.completed}/${plan.total}`,content:plan.steps,todoPlan:plan,result,
    ...(plan.truncated?{detailNote:'计划步骤较多，这里的摘要已截断；展开后读取完整计划。'}:{})};
  }
  const command=call.command||args.command||args.cmd;
  const path=call.path||args.file_path||args.path;
  if(name==='read_image')return {type:'imageView',status,path:path||'',error:status==='failed'?receipt?.output||call.output:undefined};
  const pattern=call.pattern||args.pattern||args.query||args.glob;
  if(TOOL_NAMES.edit.test(name)||TOOL_NAMES.write.test(name)||TOOL_NAMES.remove.test(name)){
   // Only records the bridge verified from this call's own result may count as file changes.
   // Arguments alone never prove what was applied (a replace_all may have matched several times),
   // and a failed call changed nothing, so neither produces a file row or a line count.
   if(extra.recorded?.length)return {type:'fileChange',status,changes:extra.recorded};
   if(path)return {type:'dynamicToolCall',status,tool:name,target:path.split(/[\\/]/).at(-1)||path,arguments:call.arguments??args,result:receipt?.output||event.text||'',
    detailNote:'这次调用还没有已核实的修改记录，因此不显示差异与增删行数。'};
  }
  let actions=call.commandActions;
  if(TOOL_NAMES.read.test(name)&&path)actions=[{type:'read',path}];
  if(TOOL_NAMES.search.test(name)&&(pattern||path))actions=[{type:'search',query:pattern||path}];
  if(TOOL_NAMES.list.test(name)&&(pattern||path))actions=[{type:'listFiles',path:pattern||path}];
  if(typeof command==='string'||actions)return {type:'commandExecution',status,command,commandLabel:name==='pwsh'?'PowerShell':name,
   detailArgs:Object.keys(args).length?args:undefined,aggregatedOutput:receipt?.output||event.text||call.output||'',exitCode:receipt?.exitCode??call.exit_code??call.exitCode,durationMs:call.durationMs,commandActions:actions};
  if(TOOL_NAMES.web.test(name)&&(pattern||args.url))return {type:'webSearch',status,query:pattern||args.url,action:receipt?.output||event.text||''};
  if(event.type==='tool/result')return {type:'functionCallOutput',status,output:event.text||event.summary||call.output||'',toolResult:true};
  const target=argumentTarget(args);
  return {type:'dynamicToolCall',status,tool:String(call.name||call.tool||event.type||'工具'),target:target||undefined,arguments:call.arguments??call.args??call.input??event.details,
   result:receipt?.output||event.text||event.summary||'',...(target?{}:{detailNote:'这次调用的参数没有随事件返回，展开可读取完整调用详情。'})};
 }
 function heading(row){const head=el('div','agent-row-head'),title=el('strong','agent-row-name',name(row)),life=lifecycle(row);title.title=row.path||row.name||row.id||row.agentId;const status=el('span','agent-state',life.label);status.dataset.tone=life.tone;head.append(title,status,duration(row));return head;}
 // The list row shows the newest real thing the subagent did, not a bare event type.
 function rowPreview(row){
  const events=row.liveEvents||[];
  for(let index=events.length-1;index>=0;index--){
   const event=events[index],type=String(event.type||'');
   if(TASK_EVENT.test(type)||SPEECH_EVENT.test(type)){if(event.text)return event.text;}
   if(/tool|command|function|file.?change/i.test(type)){
    const data=object(event.details)||object(event.summary)||{};
    const target=typeof data.command==='string'&&data.command?firstLine(data.command):argumentTarget(callArguments(data));
    if(target)return target;
   }
  }
  return row.progress||row.last_event||row.mcpProgress||row.partial_text||row.answer;
 }
 function entry(row){const button=el('button','agent-row');button.type='button';button.dataset.agentId=row.id||row.agentId;button.append(agentAvatar(document,row.id||row.agentId));const content=el('span','agent-row-copy');content.append(heading(row),metadata(row));const latest=row.native?row.message||row.prompt:rowPreview(row);if(latest){const line=el('span','agent-row-progress',String(latest).split(/\r?\n/).filter(Boolean).at(-1));line.title=boundedText(latest,1000);content.append(line);}button.append(content,icon(document,'right',{size:14}));button.addEventListener('click',()=>open(row.id||row.agentId,row.native?'native':'dsh'));return button;}
 function listGroup(row){
  const flags=row.native?cache.get(`${scope}:${row.id}`)?.thread?.status?.activeFlags:null;
  if(Array.isArray(flags)&&flags.some(flag=>flag==='waitingOnApproval'||flag==='waitingOnUserInput'))return 'waiting';
  return agentGroupKey(lifecycle(row).tone,row.native?row.state:row.status);
 }
 function renderList(list,part){
  const addRow=(emit,row)=>emit(identity(row),()=>entry(row),JSON.stringify(row));
  if(list.length<agentGroupThreshold){for(const row of list)addRow(part,row);return;}
  const groups=new Map();
  for(const row of list){
   const key=listGroup(row);
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push(row);
  }
  for(const [key,label] of Object.entries(agentGroupLabels)){
   const members=groups.get(key);
   if(!members)continue;
   const group=part('group:'+key,()=>{
    const node=el('details','agent-list-group'),summary=el('summary','');
    node.dataset.group=key;node.open=groupOpenChoices.get(key)??(key==='run');
    summary.append(icon(document,'right',{size:14}),el('strong','',label),el('span','agent-list-count'));
    node.append(summary,el('div','agent-list-members'));
    summary.addEventListener('click',event=>{
     if(!event.defaultPrevented)groupOpenChoices.set(key,!node.open);
    });
    return node;
   },readGeneration);
   group.firstElementChild.lastElementChild.textContent=String(members.length);
   renderParts(group.lastElementChild,emit=>{for(const row of members)addRow(emit,row);});
  }
 }
 function queueRead(row,force=false){
  if(!scope||!state.connected||!visible())return;
  const key=`${scope}:${row.native?row.id:'dsh:'+row.agentId}`;
  let saved=cache.get(key);
  if(!saved){saved={thread:null,loading:false,queued:false,error:'',checkedAt:0,observed:''};cache.set(key,saved);}
  if(saved.loading||saved.queued)return;
  const active=lifecycle(row).tone==='run';
  const changed=row.native?(row.lastSeenMs||0)>saved.checkedAt:String(row.updated_at||'')!==saved.observed;
  const starting=saved.waitingForRecord===true;
  const interval=starting?1000:saved.error?15000:5000;
  const refreshInterval=row.native&&identity(row)===selected?1500:5000;
  if(!force&&saved.checkedAt){
   if(starting||saved.error){if(Date.now()-saved.checkedAt<interval)return;}
   else if(!changed&&(!active||Date.now()-saved.checkedAt<refreshInterval))return;
  }
  saved.queued=true;
  readQueue.push({row,saved,scope,server:scopeServer,generation:readGeneration});
  pumpReads();
 }
 function pumpReads(){
  while(activeReads<2&&readQueue.length){
   const job=readQueue.shift();
   if(job.generation!==readGeneration||job.scope!==scope||job.server!==state.serverInstance||!state.connected||!visible()){job.saved.queued=false;continue;}
   activeReads++;job.saved.queued=false;job.saved.loading=true;
   readAgent(job).finally(()=>{activeReads--;pumpReads();});
  }
 }
 async function readAgent(job){
  const {row,saved}=job;
  try{
   if(row.native){
    saved.history??=new AgentHistory(rpc,row.id,()=>job.generation===readGeneration&&job.scope===state.thread?.id&&job.server===state.serverInstance);
    const snapshot=await saved.history.newest();
    if(job.generation!==readGeneration||job.scope!==state.thread?.id||job.server!==state.serverInstance)return;
    mergeNative(saved,row.id,snapshot.thread,snapshot.turns);
   }else{
    await readDshTask(row.agentId);
    if(job.generation!==readGeneration||job.scope!==state.thread?.id||job.server!==state.serverInstance)return;
    const failure=state.dshReadErrors.get(`${job.scope}:${row.agentId}`);
    if(failure)throw new Error(failure);
   }
   saved.error='';saved.waitingForRecord=false;saved.firstEmptyAt=null;
   saved.observed=String((!row.native?dshTasks.values().find(task=>task.agentId===row.agentId)?.updated_at:null)||row.updated_at||'');
  }catch(error){
   if(job.generation===readGeneration){
    const message=error.message||String(error);
    const emptyRollout=row.native&&!saved.thread&&/\brollout at [^\r\n]+ is empty\b/i.test(message);
    if(emptyRollout)saved.firstEmptyAt??=Date.now();
    saved.waitingForRecord=emptyRollout&&lifecycle(row).tone==='run'&&Date.now()-saved.firstEmptyAt<30000;
    saved.error=saved.waitingForRecord?'':emptyRollout?'子代理的会话记录仍为空，可点刷新重试。':message;
   }
  }finally{
   saved.loading=false;saved.checkedAt=Date.now();
   if(job.generation===readGeneration&&job.scope===state.thread?.id)render();
  }
 }
 function mergeNative(saved,id,thread,turns,older=false){
  saved.imageStore??=new ItemStore(Infinity,{preserveBodies:true});
  if(!saved.artifacts&&artifactFactory)saved.artifacts=artifactFactory({threadId:id,resolveImage:(itemId,slot)=>saved.imageStore.image(itemId,slot)});
  const clean=turns.map(turn=>({...turn,items:(turn.items||[]).filter(item=>item?.id).map(item=>{
   if(!older||!saved.imageStore.items.has(item.id))saved.imageStore.upsert(item);
   return saved.imageStore.items.get(item.id);
  }).filter(Boolean)}));
  saved.thread={...saved.thread,...thread,turns:mergeAgentTurns(saved.thread?.turns||[],clean,{older})};
 }
 async function loadOlder(){
  const active=selected,owner=scope,server=scopeServer,generation=readGeneration;
  const request={active,owner,server};olderRequest=request;
  try{
   if(active?.startsWith('native:')){
    const id=active.slice(7),saved=cache.get(`${scope}:${id}`);
    const turns=await saved.history.older();
    if(owner!==scope||server!==scopeServer||generation!==readGeneration)return;
    mergeNative(saved,id,saved.history.thread,turns,true);
   }else await dshLive.loadOlder?.();
   if(owner===scope&&server===scopeServer&&active===selected)render({older:true});
  }finally{if(olderRequest===request)olderRequest=null;}
 }
 function hydrate(){
  if(!visible()||!state.connected||scope!==state.thread?.id)return;
  const list=rows(),activeNative=selected?.startsWith('native:')&&list.some(row=>identity(row)===selected&&lifecycle(row).tone==='run');
  nextRefresh=Date.now()+(activeNative?1500:5000);
  for(const row of list){
   if(!row.native&&identity(row)===selected&&dshLive.snapshot().actionable)continue;
   queueRead(row);
  }
  if([...cache.values()].some(saved=>saved.waitingForRecord))nextRefresh=Date.now()+1000;
 }
 function appendSequence(part,items,key,cwd,running,threadId=null,artifacts=null,history=null){
  let operations=[];
  const flush=tail=>{
   if(!operations.length)return;
   const batch=operations;operations=[];
   const active=tail&&running&&batch.some(item=>itemState(item)==='running');
   const groupKey=`${key}:group:${batch[0].id}`,id=`${scope}:${groupKey}`;
   const group=part(groupKey,()=>{
    const node=el('details','agent-operation-group');node.open=expandedTools.has(id);
    node.addEventListener('toggle',()=>{if(!node.isConnected)return;if(node.open){expandedTools.add(id);if(selected?.startsWith('dsh:'))dshLive.pinVisibleHistory?.();}else expandedTools.delete(id);});
    const summary=el('summary','agent-operation-summary');
    summary.append(el('span',''),el('span','agent-operation-latest'),icon(document,'down',{size:14}));
    node.append(summary,el('div','agent-operation-items'));node.dataset.itemId=groupKey;
    const groupScope=scope;
    collapseChildrenOnClose(node,child=>{
     if(child.dataset.itemId)expandedTools.delete(`${groupScope}:${child.dataset.itemId}`);
    });
    return node;
   });
   group.dataset.running=String(active);
   const summary=group.children[0];
   const title=`${batch.length} 项操作${active?' · 运行中':''}`;
   const latest=describeItem(batch.at(-1));
   updateOperationSummary(summary,title,`${latest.verb}${latest.target?' '+latest.target:''}`);
   renderParts(group.children[1],emit=>{
    function record(emit,item){
     const itemKey=`${key}:item:${item.id}`;
     const record=emit(itemKey,()=>toolRecord(item,itemKey,artifacts),JSON.stringify(item));
     record.dataset.itemId=itemKey;record.dataset.running=String(active&&itemState(item)==='running');
    }
    for(const item of batch){
     const label=fileBatchLabel(item,cwd);
     const files=target=>{for(const row of activityItems([item]))record(target,row);};
     if(!label){files(emit);continue;}
     const group=emit(`${key}:files:${item.id}`,()=>createFileBatch(document));
     updateOperationBatch(group,item,label,cwd,active);
     renderParts(group.children[1],files);
    }
   });
  };
  for(const item of items){
   if(history?.echoes.has(item.id))continue;
   const itemKey=`${key}:item:${item.id}`;
   if(item.type==='contextCompaction'){flush(false);part(itemKey,()=>renderCompactionRecord(document,item),JSON.stringify(item));continue;}
   if(item.type==='dshNote'){flush(false);part(itemKey,()=>{const node=note(item.text,item.title);node.dataset.itemId=itemKey;return node;},JSON.stringify(item));continue;}
   if(!['agentMessage','userMessage'].includes(item.type)){operations.push(item);continue;}
   flush(false);
   const browserTitle=browserCompletionTitle(item);
   if(browserTitle!==null){
    if(browserTitle)part(itemKey,()=>renderBrowserCompletion(document,browserTitle),JSON.stringify(['browser',browserTitle]));
    continue;
   }
   const text=item.type==='agentMessage'?asyncInputBodyText(item,item.text):(item.content||[]).filter(part=>part.type==='text').map(part=>part.text).join('\n');
   if(text)part(itemKey,()=>{
    const content=markdown(text,cwd,threadId||state.thread?.id);
    if(item.type==='userMessage')content.classList.add('agent-user-input');
    content.dataset.itemId=itemKey;
    if(item.roleLabel)content.insertBefore(roleLabel(item.roleLabel,item.role),content.firstChild);
    return content;
   },JSON.stringify([item.type,cwd,text,item.roleLabel||'']));
   if(asyncInputDefinition(item)){
    const inputKey=JSON.stringify([threadId,item.id]);let input=asyncInputs.get(inputKey);
    const options={threadId,onAnswerAsync,questionIgnores,confirmedAnswers:history?.answered.get(item.id)};
    if(!input){input=createAsyncInputCard(document,item,options);asyncInputs.set(inputKey,input);inputByNode.set(input.node,input);}
    else input.update(item,options);
    part(`${itemKey}:input`,()=>input.node);
   }
  }
  flush(true);
 }
 function taskHeading(label,status,time,id){
  const head=el('header','agent-run-heading'),title=el('strong','',label);
  if(id)title.title=id;
  head.append(title);
  if(status)head.append(el('span','',status));
  const started=stamp(time);
  if(started!==null){const date=new Date(started),node=el('time','',date.toLocaleString());node.dateTime=date.toISOString();head.append(node);}
  return head;
 }
 function renderNativeDetail(row,part){
  const saved=cache.get(`${scope}:${row.id}`);
  if(saved?.error)part('native-error',()=>el('p','inline-error',saved.error),saved.error);
  if(!saved?.thread){
   if(row.prompt)part('prompt',()=>{const input=markdown(row.prompt,row.cwd,row.id);input.classList.add('agent-user-input');return input;},JSON.stringify([row.cwd,row.prompt]));
   if(row.message)part('native-preview',()=>markdown(row.message,row.cwd,row.id),JSON.stringify([row.cwd,row.message]));
   if(saved?.waitingForRecord)part('starting',()=>el('p','muted','正在等待子代理写入首条记录…'));
   else if(!row.prompt&&!row.message&&!saved?.error){const text=saved?.loading||saved?.queued?'正在读取…':'尚无内容';part('empty',()=>el('p','muted',text),text);}
   return;
  }
  const turns=saved.thread.turns,history=asyncAnswerHistory(turns,row.id);
  if(!turns.length)part('empty-native-history',()=>el('p','muted','尚未读取到任务记录'));
  for(const turn of turns){
   const visible=turn.items||[];
   const group=part(`turn:${turn.id}`,()=>{const node=el('section','agent-run');node.dataset.turnId=turn.id;return node;});
   renderParts(group,emit=>{
    emit('heading',()=>{
     return taskHeading(turn.id==='unattributed'?'任务记录':`任务 ${turn.ordinal||turn.id.slice(0,8)}`,({inProgress:'进行中',completed:'已完成',failed:'失败',interrupted:'已停止'})[turn.status],turn.startedAt,turn.id);
    },JSON.stringify([turn.ordinal,turn.status,turn.startedAt]));
    appendSequence(emit,visible,`${row.id}:${turn.id}`,saved.thread.cwd,turn.status==='inProgress',row.id,saved.artifacts,history);
   });
  }
  if(row.state==='completed'&&row.message&&!turns.some(turn=>turn.items?.some(item=>item.type==='agentMessage'&&item.text===row.message))){
   part('native-report',()=>markdown(row.message,saved.thread.cwd,row.id),JSON.stringify([saved.thread.cwd,row.message]));
  }
 }
 function renderDshDetail(row,part){
  const snapshot=dshLive.snapshot();
  const live=snapshot.selectedAgentId===row.agentId?snapshot.selected:null;
  const finalText=live?.final_text||row.finalText||live?.answer||row.answer||'';
  const events=live?.events?.length?live.events:row.liveEvents||[];
  const details=events.map(event=>{
   const data=object(event.details)||object(event.data)||object(event.summary)||object(event.content)||{};
   return object(data.call)||object(data.tool_call)||data;
  });
  // Only explicit call IDs associate results. Older bridges send empty result receipts.
  const pending=new Map(),receipts=new Map(),consumed=new Set();
  events.forEach((event,index)=>{
   const data=details[index],callId=data.callId||data.call_id||event.callId;
   const key=callId&&JSON.stringify([event.taskTurn??null,event.scope??null,callId]);
   if(key&&event.type==='tool/call')pending.set(key,index);
   if(event.type!=='tool/result')return;
   if(key&&pending.has(key)){
    receipts.set(pending.get(key),{eventId:Number(event.event_id),status:data.status,exitCode:data.exitCode??data.exit_code,output:event.text||data.output});
    pending.delete(key);consumed.add(index);
   }else if(!data.status&&!event.text&&!event.summary&&!Object.keys(data).length)consumed.add(index);
  });
  const candidates=new Map(),queries=new Map();
  for(let index=events.length-1;index>=0;index--){
   const event=events[index],eventId=Number(event.event_id);
   if(!Number.isSafeInteger(eventId)||eventId<=0)continue;
   const key=JSON.stringify([event.taskTurn??null,event.scope??null]);
   if(event.type==='tool/result'&&!details[index].callId&&!details[index].call_id){
    candidates.set(key,[eventId,...(candidates.get(key)||[]).slice(0,7)]);
   }else if(event.type==='tool/call'){
    const match=receipts.get(index);
    queries.set(index,{agentId:row.agentId,eventId,resultIds:match?[match.eventId]:candidates.get(key)||[]});
   }
  }
  // Records the bridge verified from this agent's own successful tool results.
  const recorded=typeof dshTasks?.editChangesByCall==='function'?dshTasks.editChangesByCall(row.agentId):new Map();
  const turnOf=event=>Number.isSafeInteger(event.taskTurn)&&event.taskTurn>0?event.taskTurn:null;
  const taskStatus=new Map(),taskStarted=new Map();
  for(const event of events){
   const turn=turnOf(event);
   if(event.taskStatus)taskStatus.set(turn,event.taskStatus);
   if(event.type==='task/start'&&event.time)taskStarted.set(turn,event.time);
  }
  const setup=[],items=[],taskTexts=new Set();
  const finalized=new Set(events.filter(event=>FINAL_EVENT.test(event.type)&&event.message_event_id).map(event=>String(event.message_event_id)));
  events.forEach((event,index)=>{
   const id=String(event.event_id||event.seq||index),type=String(event.type||''),data=details[index],turn=turnOf(event);
   // A result already paired with its call is shown through that call's row.
   if(consumed.has(index))return;
   // Step and turn markers carry no reader value; session configuration is summarized once.
   if(MARKER_EVENT.test(type))return;
   if(SETUP_EVENT.test(type)){
    const value=data.preset??data.mode??data.policy??data.status??data.value;
    setup.push(`${SETUP_LABEL[type.toLowerCase()]||type}${value===undefined||value===null||value===''?'':'：'+String(value)}`);
    return;
   }
   if(APPROVAL_EVENT.test(type)){
    const tool=firstLine(String(data.toolName||data.tool||data.name||''));
     const target=data.command||data.path||data.pattern||argumentTarget(callArguments(data));
     const subject=(target ? firstLine(String(target)) : '') || tool;
     const outcome=typeof data.outcome==='string'?data.outcome.trim():'';
     const reviewer=typeof data.reviewer==='string'?data.reviewer.trim():'';
     // One line per event: what was asked, then the real result. Nothing is generalised to "approved".
     let approvalText;
     if(/asked|request/i.test(type)) approvalText=`已请求审批${subject?' · '+subject:''}`;
     else{
      const result=outcome==='unavailable'||reviewer==='unavailable'?'无可用审批端':APPROVAL_OUTCOME.get(outcome)||(outcome?`结果 ${outcome}`:'结果未记录');
      const by=APPROVAL_REVIEWER.get(reviewer);
      approvalText=`审批${subject?'：'+subject:''} · ${result}${by?'（'+by+'）':''}`;
     }
    items.push({id,type:'dshNote',taskTurn:turn,text:approvalText,title:type});
    return;
   }
   if(TASK_EVENT.test(type)){
    const text=event.text||'';
    if(!text)return;
    // The same assignment repeated inside one turn is one message; a follow-up turn keeps its own.
    if(items.some(other=>other.type==='userMessage'&&other.taskTurn===turn&&other.text===text))return;
    taskTexts.add(text);
    items.push({id,type:'userMessage',role:'parent',roleLabel:items.some(other=>other.role==='parent')?'主代理追加任务':'主代理交代',taskTurn:turn,content:[{type:'text',text}]});
    return;
   }
   if(FINAL_EVENT.test(type)||SPEECH_EVENT.test(type)){
    const text=event.text||'';
    if(!text||finalized.has(id))return;
    const final=FINAL_EVENT.test(type);
    const item={id,type:'agentMessage',final,role:event.scope==='descendant'?'descendant':'subagent',roleLabel:final?'子代理最终答复':event.scope==='descendant'?'子代理（嵌套）发言':'子代理发言',taskTurn:turn,text};
    // Older bridges replay the last assistant message at turn/end without its source ID.
    if(final&&!event.message_event_id){
     const previous=items.findLast(other=>other.role===item.role&&other.taskTurn===turn);
     if(previous?.text===text&&!previous.final){Object.assign(previous,item);return;}
    }
    // A context page or a status read can report the same utterance again under another event id.
    if(items.some(other=>other.type==='agentMessage'&&other.role===item.role&&other.taskTurn===turn&&other.text===text&&other.final===final))return;
    items.push(item);
    return;
   }
   if(/tool|command|function|file.?change/i.test(type)||event.details||event.changes||object(event.text)||object(event.summary)){
    const callId=callIdOf(data,event);
    items.push({...eventRecord(event,data,receipts.get(index),{recorded:recorded.get(callId)}),id,taskTurn:turn,detailQuery:queries.get(index),recordedChanges:recorded.get(callId)});
    return;
   }
   const text=event.text||event.summary||'';
   if(text)items.push({id,type:'agentMessage',role:'subagent',roleLabel:'子代理发言',taskTurn:turn,text});
  });
  const prompt=row.prompt||row.task;
  if(prompt&&!taskTexts.has(prompt)){
   taskTexts.add(prompt);
   part('prompt',()=>{const node=markdown(prompt,row.cwd);node.classList.add('agent-user-input');node.insertBefore(roleLabel('主代理交代','parent'),node.firstChild);return node;},JSON.stringify([row.cwd,prompt]));
  }else if(!taskTexts.size)part('dsh-no-task',()=>note('未记录主代理交代的任务原文（当前事件源未提供）。'));
  if(setup.length)part('dsh-setup',()=>note('会话设置：'+setup.join(' · ')),setup.join('|'));
  const groups=[];
  for(const item of items){
   const task=Number.isSafeInteger(item.taskTurn)&&item.taskTurn>0?item.taskTurn:null;
   let group=groups.at(-1);
   if(!group||group.task!==task){
    const previous=groups.at(-1);
    group={task,id:task&&!groups.some(value=>value.task===task)?`turn:${task}`:!previous?'unattributed':`item:${item.id}`,items:[]};groups.push(group);
   }
   group.items.push(item);
  }
  for(const [index,group]of groups.entries()){
   const status=taskStatus.get(group.task)||'',started=taskStarted.get(group.task);
   const section=part(`task:${group.id}`,()=>{const node=el('section','agent-run');node.dataset.taskTurn=String(group.task??'unknown');node.dataset.turnId=`dsh:${row.agentId}:${group.id}`;return node;});
   renderParts(section,emit=>{
    emit('heading',()=>taskHeading(group.task?`任务 ${group.task}`:'任务记录',status&&dshStatusLabel({status}),started),JSON.stringify([status,started]));
    appendSequence(emit,group.items,`${row.agentId}:run:${group.id}`,row.cwd,index===groups.length-1&&lifecycle(row).tone==='run');
   });
  }
  const spoken=items.some(item=>item.type==='agentMessage');
  if(finalText&&!items.some(item=>item.type==='agentMessage'&&item.text===finalText))part('result',()=>{const node=markdown(finalText,row.cwd);node.insertBefore(roleLabel('子代理最终答复','subagent'),node.firstChild);return node;},JSON.stringify([row.cwd,finalText]));
  let progress='';
  if(lifecycle(row).tone==='run'){
   const stream=live?.partial_text??row.partial_text??'';
   // DSH accumulates public text across steps in the current task. Only show its uncommitted tail.
   const lastEvent=events.at(-1);
   const said=events.filter(event=>event.scope!=='descendant'&&event.taskTurn===lastEvent?.taskTurn&&event.type==='assistant/message'&&event.text);
   const last=said.at(-1)?.text;
   const offset=last?stream.lastIndexOf(last):-1;
   progress=offset<0?stream:stream.slice(offset+last.length);
  }
  if(!progress&&!events.length&&!finalText)progress=live?.progress||row.progress||'';
  if(progress&&progress!==finalText)part('progress',()=>{const node=markdown(progress,row.cwd);node.insertBefore(roleLabel('子代理发言（进行中）','subagent'),node.firstChild);return node;},JSON.stringify([row.cwd,progress]));
  if(!spoken&&!finalText&&!progress&&events.length)part('dsh-no-speech',()=>note('尚未记录子代理的公开发言；当前记录只有工具调用。'));
  const errors=new Set([row.error,row.callError,live?.event_error,live?.status_error,state.dshReadErrors.get(`${scope}:${row.agentId}`)].filter(Boolean));
  for(const error of errors)part(`error:${error}`,()=>el('p','inline-error',boundedText(error,2000)));
  const incomplete=live?.has_more||live?.syncing_history;
  if(incomplete)part('incomplete',()=>el('p','muted','正在同步任务事件'));
  // A detail with nothing read yet says so while it reads, instead of flashing an empty state.
  const reading=!!(live?.event_loading||live?.status_loading||cache.get(`${scope}:dsh:${row.agentId}`)?.loading||cache.get(`${scope}:dsh:${row.agentId}`)?.queued);
  if(!events.length&&!prompt&&!finalText&&!progress&&!errors.size&&!incomplete)part('empty',()=>el('p','muted',reading?'正在读取…':'尚无内容'),reading?'reading':'empty');
 }
 // A background refresh must not destroy what the reader selected: a replaced or refocused node
 // would silently empty the selection and break copying.
 function selectionPoint(node,offset){
  const element=node?.nodeType===1?node:node?.parentElement;
  const owner=element?.closest?.('[data-item-id]')||host;
  if(!owner||!host.contains(owner))return null;
  const path=[];
  for(let current=node;current&&current!==owner;current=current.parentNode){
   const parent=current.parentNode;if(!parent)return null;
   path.unshift([...parent.childNodes].indexOf(current));
  }
  return {itemId:owner.dataset?.itemId||null,path,offset,nodeType:node.nodeType,nodeName:node.nodeName};
 }
 function selectionSnapshot(){
  const selection=document.getSelection?.();
  if(!selection||!selection.rangeCount||selection.isCollapsed)return null;
  const range=selection.getRangeAt(0);
  const start=selectionPoint(range.startContainer,range.startOffset),end=selectionPoint(range.endContainer,range.endOffset);
  // Only a selection inside keyed records is restored; anything else is left alone.
  return start&&end&&start.itemId&&end.itemId?{start,end}:null;
 }
 function restoreSelection(snapshot){
  if(!snapshot)return;
  const selection=document.getSelection?.();
  if(!selection)return;
  if(selection.rangeCount&&!selection.isCollapsed)return;
  const resolve=({itemId,path,offset,nodeType,nodeName})=>{
   const owner=itemId?[...host.querySelectorAll('[data-item-id]')].find(row=>row.dataset.itemId===itemId):host;
   if(!owner)return null;
   let node=owner;
   for(const index of path){node=node?.childNodes?.[index];if(!node)return null;}
   // A rebuilt node with a different shape is never selected by accident.
   if(node.nodeType!==nodeType||node.nodeName!==nodeName)return null;
   const limit=typeof node.length==='number'?node.length:node.childNodes?.length??0;
   return {node,offset:Math.max(0,Math.min(offset,limit))};
  };
  const start=resolve(snapshot.start),end=resolve(snapshot.end);
  if(!start||!end)return;
  try{
   const range=document.createRange();
   range.setStart(start.node,start.offset);range.setEnd(end.node,end.offset);
   selection.removeAllRanges();selection.addRange(range);
  }catch{}
 }
 function render({older=false}={}){
  const selection=selectionSnapshot();
  const thread=state.thread?.id||null;
  if(scope!==thread||scopeServer!==state.serverInstance){
   scope=thread;scopeServer=state.serverInstance;selected=null;requestedRun=null;listScroll=0;readGeneration++;nextRefresh=0;historyLoader.reset();
   readQueue.length=0;for(const saved of cache.values()){saved.artifacts?.clear();saved.imageStore?.clear();}cache.clear();expandedTools.clear();toolDetails.clear();recordDetails.clear();viewStates.clear();lastFocusItem=null;groupOpenChoices.clear();evidenceKey='';
  }
  const list=rows(),row=list.find(value=>identity(value)===selected);
  const previousView=host.firstElementChild;
  const sameDetail=!!row&&partKeys.get(previousView)?.key===`toolbar:${selected}`;
  const loadingOlder=olderRequest?.active===selected&&olderRequest.owner===scope&&olderRequest.server===scopeServer;
  const follow=sameDetail&&!older&&!loadingOlder&&scroller.scrollHeight-scroller.clientHeight-scroller.scrollTop<48;
  const anchor=sameDetail&&!follow?captureHistoryAnchor(scroller):null;
  host.closest('.inspector')?.classList.toggle('agent-detail-mode',!!row);
  const focused=document.activeElement;
  const focusedItem=host.contains(focused)?focused?.closest?.('[data-item-id]')?.dataset.itemId:null;
  renderParts(host,part=>{
   if(!row){
    selected=null;
    if(!list.length)part('empty-list',()=>el('p','muted','当前对话暂无子代理'));
    renderList(list,part);
    return;
   }
   const toolbar=part(`toolbar:${selected}`,()=>{
    const node=el('header','agent-detail-toolbar');
    const previous=el('button','btn icon-only ghost');previous.type='button';
    previous.title='返回子代理列表';previous.setAttribute('aria-label',previous.title);previous.dataset.agentAction='back';
    previous.append(icon(document,'left',{size:17}));previous.addEventListener('click',back);
    const refresh=el('button','btn icon-only ghost');refresh.type='button';
    refresh.title='刷新';refresh.setAttribute('aria-label',refresh.title);refresh.dataset.agentAction='refresh';
    refresh.append(icon(document,'refresh',{size:16}));
    refresh.addEventListener('click',()=>{
     const current=rows().find(value=>identity(value)===selected);
     if(current){queueRead(current,true);if(!current.native)dshLive.selectAgent(current.agentId);}
    });
    node.append(previous,agentAvatar(document,row.id||row.agentId),heading(row),refresh);return node;
   });
   const headingVersion=JSON.stringify([name(row),row.path,lifecycle(row),row.firstSeenMs,row.lastSeenMs,row.started_at,row.updated_at,row.runStartedAtMs]);
   if(toolbar._headingVersion!==headingVersion){toolbar.children[2].replaceWith(heading(row));toolbar._headingVersion=headingVersion;}
   toolbar.children[3].disabled=!state.connected;
   const body=part(`body:${selected}`,()=>el('div','agent-detail-content'));
   renderParts(body,emit=>{
    const hasOlder=row.native?cache.get(`${scope}:${row.id}`)?.history?.hasOlder:dshLive.snapshot().selected?.has_older;
    if(hasOlder)emit('history-controls',()=>historyControls);
    emit('metadata',()=>metadata(row),JSON.stringify(agentDisplayMetadata(row)));
    if(row.native)renderNativeDetail(row,emit);else renderDshDetail(row,emit);
   });
  });
  if(anchor)restoreHistoryAnchor(scroller,anchor);else if(follow)scroller.scrollTop=scroller.scrollHeight;
  if(requestedRun && row && identity(row)===requestedRun.owner){
   const section=host.querySelector(`[data-task-turn="${requestedRun.turn}"]`);
   if(section){
    requestedRun=null;
    scroller.scrollTop+=section.getBoundingClientRect().top-scroller.getBoundingClientRect().top;
   }else{
    const live=dshLive.snapshot().selected;
    const cursor=live?.events?.[0]?.event_id;
    if(live?.has_older && cursor!=null && requestedRun.cursor!==cursor){
     requestedRun.cursor=cursor;
     // Let the history loader finish the current page before asking for its predecessor.
     setTimeout(()=>{if(requestedRun?.owner===selected)void historyLoader.request();},0);
    }
   }
  }else if(row)historyLoader.fill();
  if(focusedItem&&!host.contains(focused)){
   const replacement=[...host.querySelectorAll('[data-item-id]')].find(node=>node.dataset.itemId===focusedItem);
   replacement?.querySelector('summary,button')?.focus({preventScroll:true});
  }
  // Focus restoration above can collapse a selection, so the reader's range is put back last.
  if(row)restoreSelection(selection);
  hydrate();
 }
 function isDetailOpen(){return !!selected&&scope===(state.thread?.id||null);}
 function back(){
  if(!isDetailOpen())return false;
  const previous=selected;saveViewState(previous);lastFocusItem=null;selected=null;requestedRun=null;historyLoader.reset();
  const row=rows().find(value=>identity(value)===previous);
  if(row&&!groupOpenChoices.has(listGroup(row)))groupOpenChoices.set(listGroup(row),true);
  if(previous.startsWith('dsh:'))dshLive.selectAgent(null);
  render();scroller.scrollTop=listScroll;
  const target=[...host.querySelectorAll('.agent-row')].find(node=>partKeys.get(node)?.key===previous)||host.querySelector('button');
  const group=target?.closest('.agent-list-group');
  (group&&!group.open?group.firstElementChild:target)?.focus({preventScroll:true});return true;
 }
 function open(id,kind,taskTurn){
  if(scope!==(state.thread?.id||null))render();
  const row=rows().find(value=>(value.native?value.id:value.agentId)===id&&(!kind||(value.native?'native':'dsh')===kind));
  if(!row)return false;
  const previous=selected;if(!previous)listScroll=scroller.scrollTop;
  if(previous&&previous!==identity(row))saveViewState(previous);
  selected=identity(row);if(previous!==selected){historyLoader.reset();evidenceKey='';lastFocusItem=null;}
  const jump=!row.native && Number.isSafeInteger(taskTurn) && taskTurn>0;
  requestedRun=jump?{owner:selected,turn:taskTurn}:null;
  if(!row.native)dshLive.selectAgent(row.agentId);else if(previous?.startsWith('dsh:'))dshLive.selectAgent(null);
  // Everything already read for this agent is drawn first; the queued read only refreshes it.
  render();queueRead(row);
  if(!jump&&!restoreViewState(selected)){scroller.scrollTop=scroller.scrollHeight;host.querySelector('button')?.focus({preventScroll:true});}
  return true;
 }
 function refresh(){for(const row of rows())queueRead(row,true);}
 return {render,open,isDetailOpen,back,refresh};
}
