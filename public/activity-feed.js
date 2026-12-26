import { createAgentNoticePlacement } from './agent-notices.js';
import { historyViewport } from './history-viewport.js';
import { mountTurnTimeline } from './ui/turn-timeline.js';
import { browserCompletionTitle, renderBrowserCompletion } from './ui/browser-activity.js';
import {missingComputerUseHost} from './ui/computer-use.js';
import {createTurnActions,createTurnUsageSource} from './ui/turn-actions.js';
// Conversation view: one keyed DOM tree per turn built from state.buildTurns().
// Messages and compaction stay visible; consecutive operations form collapsible groups.
import { boundedText, itemText } from './store.js';
import { icon } from './icons.js';
import { fileAttachmentCard } from './attachments.js';
import { userMessageAttachments } from './file-reference.js';
import {annotationChip, annotationChips, readAnnotationMessage} from './ui/annotation-records.js';
import { localImageRef, markdownImageRefs, renderMarkdown, updateMarkdownSegment } from './markdown.js';
import { createConsoleCode, updateConsoleCode } from './code-format.js';
import { fileSummary, formatDuration } from './state.js';
import {absolutePath} from './delegated-changes.js';
import { reasoningTimeLabel } from './reasoning-timing.js';
import { dshToolResultAgentId, dshLifecycleEvent, isDshItem } from './dsh.js';
import { artifactCandidates } from './ui/artifacts.js';
import { asyncInputDefinition, asyncInputBodyText, createAsyncInputCard, asyncAnswerHistory } from './ui/async-input.js';
import { changeEvidence, diffLocation } from './change-stats.js';
import { renderReviewDiff } from './ui/review-lines.js';
import { createAgentAvatar } from './ui/agent-avatar.js';
import { AGENT_STATE, nativeAgents, agentLifecycle, agentGroupThreshold, agentGroupKey, agentGroupLabels } from './ui/agents.js';

const DETAIL_LIMIT = 16000;

// Chromium may serialize non-selectable text nodes crossed by a native range.
// Keep disclosure captions out of the text stream and name the actual control.
export function updateOperationSummary(summary, title, detail) {
  const [label, latest] = summary.children;
  if (label.dataset.caption !== title) label.dataset.caption = title;
  if (latest.dataset.caption !== detail) latest.dataset.caption = detail;
  const hidden = !detail;
  if (latest.hidden !== hidden) latest.hidden = hidden;
  const name = detail ? title + '，' + detail : title;
  if (summary.getAttribute('aria-label') !== name) summary.setAttribute('aria-label', name);
}

function turnAgentBatch(items) {
  const delegated = new Set(), statuses = new Map(), native = [];
  for (const item of items) {
    if (item.type === 'subAgentActivity' || item.type === 'collabAgentToolCall') {
      native.push(item);
      if (item.agentThreadId || item.receiverThreadIds?.length || item.tool === 'listAgents') delegated.add(item);
    } else if (isDshItem(item)) {
      const event = dshLifecycleEvent(item);
      if (event) {
        const tone = {started:'run',completed:'ok',closed:'idle'}[event.kind];
        statuses.set('dsh:'+event.id,agentGroupKey(tone,event.kind));
        delegated.add(item);
      } else if (/^dsh_(?:watch|wait|status|list|events|history)$/.test(item.tool) && item.status !== 'failed') {
        delegated.add(item);
      }
    }
  }
  for (const row of nativeAgents(native)) statuses.set('native:'+row.id,agentGroupKey(agentLifecycle(row).tone,row.state));
  if (statuses.size < agentGroupThreshold) return null;
  const counts = new Map();
  for (const status of statuses.values()) counts.set(status,(counts.get(status)||0)+1);
  return {items:delegated,count:statuses.size,running:counts.has('run'),detail:Object.entries(agentGroupLabels)
    .filter(([key])=>counts.has(key)).map(([key,label])=>label+' '+counts.get(key)).join(' · ')};
}

function el(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
function setText(node, value) { const text = String(value ?? ''); if (node.textContent !== text) node.textContent = text; }
function reconcile(parent, nodes) {
  const keep = new Set(nodes);
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
  nodes.forEach((node, index) => { if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] || null); });
}
// A turn whose own content is unchanged keeps its DOM, so streaming and tool updates rebuild only
// the turn they touched. Delegated records are re-wrapped on every read, so they compare by identity
// of the evidence they carry.
function sameTurnContent(before, turn) {
  if (before === turn) return true;
  if (before.status !== turn.status || before.finished !== turn.finished || before.meta !== turn.meta || before.error !== turn.error) return false;
  const items = before.items, next = turn.items;
  if (items.length !== next.length) return false;
  for (let index = 0; index < items.length; index++) if (items[index] !== next[index]) return false;
  const changes = before.delegatedChanges || [], nextChanges = turn.delegatedChanges || [];
  if (changes.length !== nextChanges.length) return false;
  for (let index = 0; index < changes.length; index++) {
    const a = changes[index], b = nextChanges[index];
    if (a !== b && (a.id !== b.id || a.turnId !== b.turnId || a.cwd !== b.cwd || a.success !== b.success || a.changes !== b.changes)) return false;
  }
  return true;
}
const firstLine = value => typeof value === 'string' ? value.slice(0, 400).split(/\r?\n/).find(line => line.trim())?.trim() || '' : '';
function listText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(part => typeof part === 'string' ? part : part?.text || '').filter(Boolean).join('\n');
  return '';
}

function reasoningSummary(item) {
  return listText(item.summary).replace(/^\s*\*\*(.+?)\*\*\s*$/gm,'$1').trim();
}

// ---------- Item descriptions ----------

export function itemState(item) {
  const raw = typeof item.status === 'string' ? item.status : '';
  if (['failed', 'error'].includes(raw) || item.error || item.success === false || item.result?.isError === true || (typeof item.exitCode === 'number' && item.exitCode !== 0)) return 'failed';
  if (['declined'].includes(raw)) return 'declined';
  if (['interrupted', 'cancelled', 'canceled'].includes(raw)) return 'stopped';
  if (raw === 'completed') return 'done';
  if (['inProgress', 'in_progress', 'running', 'pending'].includes(raw) || item._complete === false) return 'running';
  return 'done';
}
const STATE_TEXT = { failed: '失败', declined: '已拒绝', stopped: '已停止', running: '进行中', done: '' };

export function fileBatchLabel(item,cwd=''){
  if(item.type!=='fileChange'||!Array.isArray(item.changes)||item.changes.length<2)return '';
  const count=new Set(item.changes.filter(change=>change?.path).map(change=>absolutePath(change.path,cwd))).size;
  if(count<2)return '';
  const state=itemState(item);
  if(state==='done')return `已编辑 ${count} 个文件`;
  if(state==='running')return `正在编辑 ${count} 个文件`;
  return `修改 ${count} 个文件 · ${STATE_TEXT[state]}`;
}
export function createFileBatch(document,listTag='div'){
  const node=el(document,'details','file-batch');
  const head=el(document,'summary','step-summary file-batch-head');
  const symbol=el(document,'span','step-icon');symbol.append(icon(document,'edit',{size:14}));
  head.append(symbol,el(document,'span','step-verb files-title'),el(document,'span','files-stats'));
  node.append(head,el(document,listTag,'files-list'));
  return node;
}

function setFileBatchHeader(batch,label,summary){
  setText(batch.querySelector('.files-title'),label);
  const totals=batch.querySelector('.files-stats');
  totals.hidden=!summary;
  if(!summary)return;
  const key=[summary.added,summary.removed,summary.complete,summary.unknownCount,summary.binaryCount,summary.statsBasis].join('/');
  if(totals.dataset.stats!==key){
    totals.replaceChildren(statsNode(batch.ownerDocument,summary.added,summary.removed,summary));
    totals.dataset.stats=key;
  }
}
export function updateOperationBatch(batch,item,label,cwd,live){
  const state=itemState(item);
  batch.dataset.state=state;batch.dataset.running=String(live&&state==='running');
  setFileBatchHeader(batch,label,['done','running'].includes(state)?fileSummary([item],null,{cwd}):null);
}

export function collapseChildrenOnClose(group,forget){
  function collapse(){
    for(const child of group.querySelectorAll('details')){
      forget?.(child);
      if(child.open)child.open=false;
    }
  }
  // Native toggle events can coalesce across a rapid close/reopen. A summary
  // activation (including keyboard activation) records the close immediately.
  group.firstElementChild.addEventListener('click',event=>{if(group.open&&!event.defaultPrevented)collapse();});
  group.addEventListener('toggle',event=>{if(event.target===group&&!group.open)collapse();});
}

// Each changed path has its own disclosure, even when a tool edits several files at once.
export function* activityItems(items) {
  for (const item of items) {
    if (item.type !== 'fileChange' || !Array.isArray(item.changes) || !item.changes.length) { yield item; continue; }
    const occurrences = new Map();
    for (const change of item.changes) {
      const path = change?.path || '';
      const occurrence = occurrences.get(path) || 0;
      occurrences.set(path, occurrence + 1);
      yield { ...item, id: JSON.stringify([item.id, path, occurrence]), changes: [change] };
    }
  }
}

export function describeItem(item,now=Date.now()) {
  const done = itemState(item) !== 'running' && item.status !== 'recorded';
  if(item.type==='imageView'){
    const failed=itemState(item)==='failed';
    return {icon:'image',verb:failed?'查看图像失败':done?'已查看图像':'查看图像',target:firstLine(item.path?.split(/[\\/]/).pop()),title:item.path};
  }
  const images = artifactCandidates(item);
  if (images.length && ['imageView','dynamicToolCall','functionCallOutput'].includes(item.type)) return { icon: 'image', verb: done ? '已查看' : '查看', target: `${images.length} 张图像` };
  if(item.type==='functionCallOutput'&&item.toolResult)return {icon:'info',verb:'工具结果',target:''};
  if(item.fileTool)return {icon:'edit',verb:(item.status==='completed'?'已':'')+(item.fileTool.write?'写入':'编辑'),target:item.fileTool.path?.split(/[\\/]/).at(-1)||'文件',title:item.fileTool.path};
  const read = Array.isArray(item.commandActions) ? item.commandActions.find(action => action?.type === 'read' && action.path) : null;
  const search=Array.isArray(item.commandActions)?item.commandActions.find(action=>action?.type==='search'):null;
  const listing=Array.isArray(item.commandActions)?item.commandActions.find(action=>action?.type==='listFiles'):null;
  switch (item.type) {
    case 'commandExecution':
      if (read) return { icon: 'file', verb: done ? '已读取' : '读取', target: firstLine(read.name || read.path) };
      if(search)return {icon:'search',verb:done?'已搜索':'搜索',target:firstLine(search.query||search.path)};
      if(listing)return {icon:'folder',verb:done?'已查看':'查看',target:firstLine(listing.path||'文件列表')};
      return { icon: 'terminal', verb: done ? '已运行' : '运行', target: firstLine(item.command || item.commandLabel), code: true };
    case 'fileChange': {
      const change = item.changes?.length === 1 ? item.changes[0] : null;
      const kind = change?.kind?.type || change?.kind;
      const verb = change?.kind?.move_path ? '重命名' : kind === 'add' ? '创建' : kind === 'delete' ? '删除' : '编辑';
      const path = change?.path || '';
      return {icon:'edit', verb:(itemState(item)==='done'?'已':'')+verb, target:path.split(/[\\/]/).at(-1), title:change?.kind?.move_path ? path+' → '+change.kind.move_path : path};
    }
    case 'mcpToolCall':
      if(missingComputerUseHost(item))return {icon:'computer',verb:'电脑控制未连接',target:'检查本机电脑控制组件'};
      if (item.server === 'cua_repl' && item.tool === 'js') return {icon:'computer',verb:'电脑操作',target:firstLine(item.arguments?.title)};
      return { icon: 'plug', verb: done ? '已调用' : '调用', target: [firstLine(item.server), firstLine(item.tool)].filter(Boolean).join(' / ') };
    case 'dynamicToolCall': return { icon: 'plug', verb: done ? '已调用' : '调用', target: firstLine(item.target || item.tool) || '工具', title: item.target ? firstLine(item.tool) : undefined };
    case 'webSearch': return { icon: 'globe', verb: done ? '已搜索' : '搜索', target: firstLine(item.query) };
    case 'reasoning': {
      return {icon:'spark',verb:done?'已思考':reasoningSummary(item).split('\n').at(-1).replace(/^\*\*|\*{1,2}$/g,'').trim().slice(0,100)||'思考中',target:reasoningTimeLabel(item,{done,now})};
    }
    case 'plan': {
      // A plan item that reports its own state and carries its steps may say it was updated;
      // one that failed, or whose steps are not known yet, never does.
      const state=itemState(item),done=state!=='running'&&item.status!=='recorded';
      const known=Array.isArray(item.content)&&item.content.length>0;
      return { icon: 'review', verb: state==='failed' ? '更新计划失败' : (done && item.status && known ? '已更新计划' : '更新计划'), target: firstLine(item.text) };
    }
    case 'subAgentActivity': return {icon:'branch',verb:({started:'已启动子代理',interacted:'子代理有新交互',interrupted:'子代理已中断',completed:'子代理已完成'})[item.kind]||'子代理活动',target:firstLine(item.agentPath?.split('/').filter(Boolean).at(-1)||item.agentThreadId?.slice(0,12))};
    case 'collabAgentToolCall': return {icon:'branch',verb:({spawnAgent:'启动子代理',sendInput:done?'已向子代理发送消息':'向子代理发送消息',sendMessage:done?'已向子代理发送消息':'向子代理发送消息',resumeAgent:'恢复子代理',wait:'等待子代理',closeAgent:'关闭子代理',followupTask:'追加子代理任务',interruptAgent:'中断子代理',listAgents:'查看子代理'})[item.tool]||'子代理操作',target:''};
    case 'contextCompaction': return { icon: 'archive', verb: done ? '已压缩上下文' : '正在压缩上下文', target: '' };
    case 'imageGeneration': return { icon: 'image', verb: '图片', target: firstLine(item.path || item.prompt) };
    case 'enteredReviewMode': return { icon: 'review', verb: '进入审查', target: '' };
    case 'exitedReviewMode': return { icon: 'review', verb: '审查结束', target: '' };
    default: return { icon: 'info', verb: typeof item.type === 'string' ? item.type : '活动', target: '' };
  }
}

function hasDetailValue(value) {
  if (value == null) return false;
  if (typeof value === 'string') return /\S/.test(value);
  if (typeof value === 'object') return Object.values(value).some(hasDetailValue);
  return true;
}

function activityDetail(item, artifacts, includeGenerated = false) {
  const parts = []; let remaining = DETAIL_LIMIT;
  const add = (label, value) => {
    if (remaining <= 0 || !hasDetailValue(value)) return;
    const body = boundedText(typeof value === 'string' ? value : JSON.stringify(value, null, 2), Math.max(0, remaining - 80));
    const chunk = label ? `${label}\n${body}` : body; parts.push(chunk); remaining -= chunk.length + 2;
  };
  const images=artifacts&&(includeGenerated||item.type!=='imageGeneration')?artifactCandidates(item):[];
  const output=item.type==='commandExecution'&&typeof item.aggregatedOutput==='string'&&hasDetailValue(item.aggregatedOutput)?item.aggregatedOutput:'';
  const diff=item.type==='fileChange'&&hasDetailValue(item.changes?.[0]?.diff)?item.changes[0].diff:'';
  if(item.error||item.failure)add('错误', item.error || item.failure);
  if (item.type === 'commandExecution') {
    add('', commandHeading(item));
    if(item.detailArgs){const {command,cmd,...args}=item.detailArgs;add('参数',args);}
  } else if(item.fileTool){
    add('文件',item.fileTool.path);
    add('修改前',item.fileTool.before);add('修改后',item.fileTool.after);
    add('写入内容',item.fileTool.content);add('结果',item.result);
  } else if (item.type === 'reasoning') {
    const summary=reasoningSummary(item);
    add('', hasDetailValue(summary)?summary:listText(item.content));
  } else if (item.type === 'plan') {
    add('', item.text);
    if (Array.isArray(item.content)) add('', item.content.filter(step=>hasDetailValue(step?.step)).map(step => `${step.status === 'completed' ? '✓' : (step.status === 'inProgress' || step.status === 'in_progress') ? '›' : '·'} ${step.step}`).join('\n'));
  } else if (item.type === 'imageView') {
    if (!images.length) add('', item.path);
  } else if (item.type === 'imageGeneration') {
    add('',item.revisedPrompt || item.prompt);
  } else if (item.type !== 'fileChange') {
    add('参数', item.arguments ?? item.input);
    if (item.type === 'collabAgentToolCall') {
      add('任务', item.prompt); add('模型', item.model); add('思考强度', item.reasoningEffort);
      for(const [id,report] of Object.entries(item.agentsStates||{})){
        const lines=[AGENT_STATE[report?.status]?.label || report?.status, report?.message].filter(hasDetailValue);
        if(lines.length)add(id,lines.join('\n'));
      }
    }
    if(item.type==='dynamicToolCall')add('',listText(item.contentItems));
    if(item.type==='webSearch')add('',item.action);
    add('', itemText(item));
  }
  const text=parts.join('\n\n');
  return {text,output,diff,images,expandable:Boolean(text||output||diff||images.length)};
}

function commandHeading(item) {
  return [hasDetailValue(item.command) ? '$ ' + item.command : '', typeof item.exitCode === 'number' ? `退出码 ${item.exitCode}${typeof item.durationMs === 'number' ? ' · ' + formatDuration(item.durationMs) : ''}` : ''].filter(Boolean).join('\n');
}

// Shared compact tool presentation for the conversation and subagent inspector.
// Description, status and bounded detail formatting use the same canonical helpers.
function updateCompactionRecord(node, item) {
 const state=itemState(item);
 node.dataset.state=state;
 const label=({running:'正在压缩上下文',done:'上下文已压缩',failed:'上下文压缩失败',stopped:'上下文压缩已停止',declined:'上下文压缩已拒绝'})[state];
 setText(node.querySelector('.compaction-label'),label);
}
export function renderCompactionRecord(document,item){
 const node=el(document,'section','compaction-record');node.dataset.itemId=item.id;
 node.setAttribute('role','status');node.append(icon(document,'archive',{size:14}),el(document,'span','compaction-label'));
 updateCompactionRecord(node,item);return node;
}
export function renderActivityRecord(document,item,{artifacts=null,loadDetail=null,detail=null}={}){
 let content=activityDetail(item,artifacts,true);
 const expandable=content.expandable||!!loadDetail||!!detail;
 const node=el(document,expandable?'details':'div','step agent-tool-record');
 const summary=el(document,expandable?'summary':'div','step-summary');
 function drawSummary(){
  const info=describeItem(item),state=itemState(item);
  node.dataset.state=state;
  node.dataset.running=String(state==='running');
  summary.title=item.command||info.title||info.target||info.verb;
  summary.replaceChildren();
  const symbol=el(document,'span','step-icon');symbol.append(icon(document,info.icon,{size:14}));
  const target=el(document,'span','step-target'+(info.code?' code':''),info.target);
  const status=el(document,'span','step-state',[STATE_TEXT[state],Number.isFinite(item.durationMs)?formatDuration(item.durationMs):''].filter(Boolean).join(' · '));
  summary.append(symbol,el(document,'span','step-verb',info.verb),target);
  if(item.type==='fileChange') {
   node.classList.add('file-step');
   const counts=el(document,'span','step-change-stats');summary.append(counts);
   updateFileStats(counts,item);
  }
  summary.append(status);
 }
 // Whatever the record already carries is drawn first, so opening it never waits for a read.
 function fillBody(){
  const body=el(document,'div','step-detail');
  if(content.images.length)body.append(artifacts.strip(content.images));
  if(content.diff)updateFileDetail(node,item.changes[0]);
  if(item.type==='commandExecution'){
   if(content.text)body.append(createConsoleCode(document,'step-output-head',content.text,'sh'));
   if(content.output)body.append(createConsoleCode(document,'step-output',boundedText(content.output,DETAIL_LIMIT)));
  } else if(content.text){
   if(['mcpToolCall','dynamicToolCall','functionCallOutput'].includes(item.type))body.append(createConsoleCode(document,'step-output',content.text));
   else body.append(el(document,'pre','',content.text));
  }
  if(item.detailNote)body.append(el(document,'p','fine',item.detailNote));
  return body;
 }
 function mountBody(){
  const body=fillBody(),previous=node.querySelector('.step-detail');
  if(previous){if(body.childElementCount)previous.replaceWith(body);else previous.remove();}
  else if(body.childElementCount)node.append(body);
  return body;
 }
 node.append(summary);drawSummary();
 if(!expandable)return node;
 let loading=false;
 // A resolved detail is mounted at once, so an expanded record keeps its content across re-renders.
 if(detail){item=detail;content=activityDetail(item,artifacts,true);drawSummary();mountBody();if(loadDetail)void load(true);return node;}
 async function load(quiet=false){
  loading=true;
  const pending=el(document,'p','fine','正在读取工具详情…');
  if(!quiet)(node.querySelector('.step-detail')||node).append(pending);
  try{
   const next=await loadDetail();
   pending.remove();
   item=next;content=activityDetail(item,artifacts,true);loadDetail=null;
   drawSummary();mountBody();
  }catch(error){
   // A failed read never discards what the record already showed.
   const body=node.querySelector('.step-detail')||node;
   const failure=el(document,'p','fine',error.message||'工具详情读取失败');
   const retry=el(document,'button','btn ghost small','重试');retry.type='button';
   retry.addEventListener('click',()=>{failure.remove();void load(quiet);});
   failure.append(retry);body.append(failure);
  }finally{loading=false;}
 }
 node.addEventListener('toggle',()=>{
  if(!node.open||loading||node.childElementCount>1)return;
  mountBody();
  if(loadDetail)void load();
 });
 return node;
}

// ---------- Diff rendering ----------

const diffSources = new WeakMap();
export function diffViewKey(source, file) {
  return JSON.stringify([file?.fullPath || file?.path, file?.diffLocations || diffLocation(file), file?.diffs || source]);
}
export function renderDiff(document, source, file) {
  const pre = renderReviewDiff(document, source, file);
  diffSources.set(pre, diffViewKey(source, file));
  return pre;
}

function updateDiff(pre, source, file) {
  const key = diffViewKey(source, file);
  if (diffSources.get(pre) === key) return;
  const top = pre.scrollTop, left = pre.scrollLeft, next = renderReviewDiff(pre.ownerDocument, source, file);
  pre.replaceChildren(...next.children); diffSources.set(pre, key);
  pre.scrollTop = top; pre.scrollLeft = left;
}

function updateFileStats(counts, item) {
  const change = item.changes?.[0];
  counts.hidden = !change || ['failed','declined','stopped'].includes(itemState(item));
  if (counts.hidden) return;
  const {added, removed, reason} = changeEvidence(change,item);
  const key = [added, removed, reason].join('/');
  if (counts.dataset.stats === key) return;
  counts.dataset.stats = key;
  counts.replaceChildren(statsNode(counts.ownerDocument, added, removed, {statsBasis:'edits', statsReasons:reason?[reason]:[]}));
}

function updateFileDetail(node, change) {
  const previous = node.querySelector('.diff-view');
  const source = change?.diff;
  if (source && previous?.classList.contains('diff-view')) { updateDiff(previous,source,change); return; }
  if (source) node.append(renderDiff(node.ownerDocument,source,change));
  else previous?.remove();
}

export function statsNode(document, added, removed, evidence = {}) {
  const span = el(document, 'span', 'diff-stats');
  const partial=evidence.complete===false||evidence.known===false;
  if((added===null||removed===null)&&evidence.knownEdits>0){added=evidence.knownAdded;removed=evidence.knownRemoved;}
  if (added !== null && removed !== null) {
    if(partial)span.append(el(document,'span','diff-unknown','已知 '));
    span.append(el(document, 'span', 'diff-added', `+${added}`), el(document, 'span', 'diff-removed', `-${removed}`));
  }
  const reasons=evidence.statsReasons||[];
  if(evidence.unknownCount>0)span.append(el(document,'span','diff-unknown',` · ${evidence.unknownCount} 个文件行数未知${evidence.binaryCount?`（${evidence.binaryCount} 个二进制）`:''}`));
  else if(added===null||removed===null||partial)span.append(el(document,'span','diff-unknown',(added!==null?' · ':'')+(reasons.includes('binary')?'二进制':reasons.includes('truncated')?'差异不完整，行数未知':reasons.includes('limited')?'差异计算超限，行数未知':reasons.includes('malformed')?'差异格式不可统计，行数未知':'缺少差异数据，行数未知')));
  span.title=evidence.statsBasis==='edits'?'累计已应用编辑的增删行数；同一行多次修改会累计，不代表最终净差异。':'本轮最终净差异。';
  return span;
}

// ---------- Long bodies ----------
// A long body is split into ordered segments at paragraph boundaries. Only a small window of segments
// is in the DOM at once; the rest stays in the store and is reachable through the segment navigator.

export const LONG_TEXT = Object.freeze({ segment: 12000, window: 3 });
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[^\n]*/;
const lowSurrogate = (text, index) => { const code = text.charCodeAt(index); return code >= 0xdc00 && code <= 0xdfff; };
/**
 * Splits `text` into segments `{start, end, fence}` (`fence`: the code-fence line open at `start`, so a
 * segment cut inside a fenced block can be shown with its fence reopened). Cuts at a blank line outside a
 * fence once a segment reaches `size`, at any line end outside a fence at 2×size, at any line end at 3×size,
 * and inside a single over-long line at 3×size. `previous` (an earlier result for a prefix of `text`)
 * lets streaming re-split only the last, still-open segment. Segments cover the text exactly, in order.
 */
export function splitSegments(text, { size = LONG_TEXT.segment, previous = null } = {}) {
  const source = typeof text === 'string' ? text : '';
  const reuse = previous?.segments?.length > 0 && source.length >= previous.length && source.startsWith(previous.text);
  const segments = reuse ? previous.segments.slice(0, -1) : [];
  const last = reuse ? previous.segments.at(-1) : null;
  let segStart = last ? last.start : 0; let fence = last ? last.fence : null; let midLine = last ? last.mid : false;
  let startFence = fence; let startMid = midLine; let pos = segStart;
  const cut = at => { segments.push({ start: segStart, end: at, fence: startFence, mid: startMid }); segStart = at; startFence = fence; startMid = midLine; };
  while (pos < source.length) {
    const newline = source.indexOf('\n', pos); const lineEnd = newline < 0 ? source.length : newline + 1;
    if (lineEnd - segStart > 3 * size) {
      let at = segStart + 3 * size; if (lowSurrogate(source, at)) at--;
      if (at <= pos) at = Math.min(lineEnd, pos + size);
      if (at < lineEnd) { pos = at; midLine = true; cut(at); continue; }
    }
    const line = source.slice(pos, lineEnd);
    if (!midLine) {
      if (!fence) { const open = FENCE_OPEN.exec(line); if (open) fence = { line: open[0].replace(/\s+$/, ''), char: open[1][0], length: open[1].length }; }
      else if (new RegExp(`^ {0,3}${fence.char === '`' ? '`' : '~'}{${fence.length},}\\s*$`).test(line)) fence = null;
    }
    midLine = newline < 0; pos = lineEnd;
    if (newline < 0) break;
    const length = pos - segStart;
    if ((length >= size && !fence && !line.trim()) || (length >= 2 * size && !fence) || length >= 3 * size) cut(pos);
  }
  if (segStart < source.length || !segments.length) segments.push({ start: segStart, end: source.length, fence: startFence, mid: startMid });
  // `appended`: `text` extends `previous.text` unchanged, so segments before the last are identical.
  return { text: source, length: source.length, segments, appended: reuse };
}
/** Display text of one segment (a fence opened in an earlier segment is reopened). */
export function segmentSource(split, index) {
  const row = split.segments[index]; if (!row) return '';
  const body = split.text.slice(row.start, row.end);
  return row.fence ? row.fence.line + '\n' + body : body;
}
const fenceKey = fence => fence ? fence.line : '';
/** Length of the common prefix of two strings (compared in chunks, then refined). */
export function commonPrefix(a, b) {
  const limit = Math.min(a.length, b.length); let at = 0; const step = 4096;
  while (at + step <= limit && a.slice(at, at + step) === b.slice(at, at + step)) at += step;
  while (at < limit && a.charCodeAt(at) === b.charCodeAt(at)) at++;
  return at;
}

/**
 * Body view with a bounded DOM. `render(source, index)` → node for one segment.
 * Completed bodies open at the beginning; a streaming body follows its latest tail until the user
 * navigates away. Segment nodes outside the window are released.
 * Rendered segments are reused only while the body grows by appending; any replacement, edit,
 * deletion or rolling trim discards them so the new content is rendered.
 * `retention` (from the store) says whether this is the complete original body; the copy action and
 * the status line state exactly what is copied.
 */
export function retentionOf(item, keys) {
  let omitted = 0; let released = 0;
  for (const key of keys) { omitted += item?._omitted?.[key] || 0; released += item?._released?.[key] || 0; }
  return { complete: !omitted && !released, omitted, released };
}
function longTextView(document, { render, label = '正文', onCopy, scrollController, initialWindow = null, onPaint }) {
  const node = el(document, 'div', 'long-text');
  const bar = el(document, 'div', 'long-text-bar'); bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', label + '分段浏览');
  const position = el(document, 'span', 'long-text-position'); position.setAttribute('aria-live', 'polite');
  const status = el(document, 'span', 'long-text-status');
  const button = (text, title, action) => { const b = el(document, 'button', 'btn ghost small long-text-nav', text); b.type = 'button'; b.title = title; b.addEventListener('click', action); return b; };
  const first = button('开头', '跳到第一段', () => go(0, false));
  const prev = button('上一段', '显示前一段', () => go(start - 1, false));
  const next = button('下一段', '显示后一段', () => go(start + 1, false));
  const last = button('最新', '跳到最后一段，运行中时继续跟随最新内容', () => go(Infinity, true));
  const copy = button('复制全文', '', async () => {
    const text = split.text;
    try { if (onCopy) await onCopy(text); else await document.defaultView.navigator.clipboard.writeText(text); copy.textContent = retention.complete ? '已复制全文' : '已复制保留部分'; }
    catch { copy.textContent = '复制失败'; }
  });
  copy.classList.add('long-text-copy');
  bar.append(position, status, first, prev, next, last, copy);
  const body = el(document, 'div', 'long-text-body');
  const more = button('继续阅读下一段', '显示后一段', () => go(start + 1, false)); more.classList.add('long-text-more');
  node.append(body);
  let split = splitSegments(''); let start = 0; let follow = true; let streaming = false; let seen = false;
  let followHere = false;
  let retention = { complete: true, omitted: 0, released: 0 };
  const cache = new Map(); // index -> {start, end, open, fence, windowed, node}
  const copyLabel = () => retention.complete ? '复制全文' : '复制保留部分';
  function go(target, tail) {
    scrollController?.pause();
    const max = Math.max(0, split.segments.length - LONG_TEXT.window);
    start = Math.max(0, Math.min(max, target === Infinity ? max : target));
    follow = !!tail; followHere = tail && streaming;
    paint(); copy.textContent = copyLabel();
    node.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    // The output pane scrolls independently inside a tool. Subsequent transcript
    // layout changes keep that pane in place while its own contents remain scrollable.
    scrollController?.pause(node.closest('.step-command') || node, {keepVisible:false});
  }
  function paintRetention() {
    const chars = split.length.toLocaleString('zh-CN');
    if (retention.complete) {
      status.textContent = ''; status.hidden = true; delete node.dataset.retention;
      copy.title = `复制此条完整正文（${chars} 字符）`;
    } else {
      const parts = [];
      if (retention.omitted) parts.push(`中间 ${retention.omitted.toLocaleString('zh-CN')} 字符超过单条保留上限，未保留`);
      if (retention.released) parts.push(`原 ${retention.released.toLocaleString('zh-CN')} 字符的正文已从当前窗口释放，只保留开头`);
      status.textContent = '未完整保留：' + parts.join('；'); status.hidden = false; node.dataset.retention = 'partial';
      copy.title = `界面没有此条的完整原文：将复制当前保留的 ${chars} 字符（含省略提示），不是原始全文。完整内容由 Codex 保存${retention.released ? '，重新打开对话可再次读取' : ''}。`;
    }
    copy.setAttribute('aria-label', copy.title);
    if (!/^已复制|^复制失败/.test(copy.textContent)) copy.textContent = copyLabel();
  }
  function paint() {
    const count = split.segments.length; const windowed = count > LONG_TEXT.window;
    const end = Math.min(count, start + LONG_TEXT.window); const nodes = [];
    for (let index = start; index < end; index++) {
      const row = split.segments[index]; const open = index === count - 1 && streaming;
      let entry = cache.get(index);
      if (!entry || entry.start !== row.start || entry.end !== row.end || entry.open || fenceKey(entry.fence) !== fenceKey(row.fence) || entry.windowed !== windowed) {
        const segment = render(segmentSource(split, index), index, entry?.segment, open);
        if (windowed) {
          const wrap = entry?.windowed ? entry.node : el(document, 'section', 'long-text-segment');
          wrap.dataset.segment = String(index + 1);
          if (wrap.firstChild !== segment) wrap.replaceChildren(segment);
          entry = { node: wrap };
        }
        else entry = { node: segment };
        Object.assign(entry, { segment, start: row.start, end: row.end, open, fence: row.fence, windowed }); cache.set(index, entry);
      }
      nodes.push(entry.node);
    }
    for (const index of [...cache.keys()]) if (index < start || index >= end) cache.delete(index);
    paintRetention();
    // Short complete bodies keep the plain structure: just the rendered content, no navigator.
    // An incomplete body always shows its status and the accurately labelled copy action.
    if (!windowed && retention.complete) {
      if (body.childNodes.length !== nodes.length || nodes.some((child,index)=>body.childNodes[index] !== child)) body.replaceChildren(...nodes);
      bar.remove(); more.remove(); node.dataset.long = 'false'; onPaint?.(body); return;
    }
    node.dataset.long = String(windowed);
    if (bar.parentElement !== node) node.insertBefore(bar, body);
    for (const control of [first, prev, next, last]) control.hidden = !windowed;
    position.hidden = !windowed;
    if (windowed) reconcile(body, nodes); else body.replaceChildren(...nodes);
    position.textContent = `第 ${start + 1}${end - start > 1 ? '–' + end : ''} 段 / 共 ${count} 段 · ${split.length.toLocaleString('zh-CN')} 字符${streaming && follow ? ' · 跟随最新' : ''}`;
    first.disabled = start === 0; prev.disabled = start === 0;
    next.disabled = end >= count; last.disabled = end >= count && (!streaming || follow);
    last.textContent = streaming && !follow ? '跟随最新' : '最新';
    if (end < count) { if (more.parentElement !== node) node.append(more); } else more.remove();
    onPaint?.(body);
  }
  function update(text, { streaming: live = false, retention: kept = null, followTail = true } = {}) {
    const source = typeof text === 'string' ? text : '';
    const before = split.text;
    split = splitSegments(source, { previous: split });
    // Not an append (replacement, edit, deletion, rolling trim): a segment's rendered node is reused only
    // if its whole range lies inside the unchanged common prefix, so new content is always rendered.
    if (!split.appended) {
      const same = commonPrefix(before, source);
      for (const [index, entry] of cache) if (entry.end >= same) cache.delete(index);
    }
    const nextRetention = kept && !kept.complete ? kept : { complete: true, omitted: 0, released: 0 };
    if (nextRetention.complete !== retention.complete) copy.textContent = nextRetention.complete ? '复制全文' : '复制保留部分';
    retention = nextRetention;
    const wasStreaming = streaming; streaming = live;
    const max = Math.max(0, split.segments.length - LONG_TEXT.window);
    if (!seen) {
      follow = initialWindow?.follow ?? (live && followTail);
      start = initialWindow?.start ?? (follow ? max : 0);
      seen = true;
    }
    else if ((live || wasStreaming) && follow && (followTail || followHere)) start = max;
    start = Math.min(start, max);
    // The open (last) segment is re-rendered each update; a finished body re-renders it once.
    if (wasStreaming !== live) for (const entry of cache.values()) entry.open = true;
    paint();
  }
  return { node, update, resumeTail() { if(!streaming)return;followHere=false;const max=Math.max(0,split.segments.length-LONG_TEXT.window);if(start!==max||!follow){start=max;follow=true;paint();} }, get window() { return { start, end: Math.min(split.segments.length, start + LONG_TEXT.window), count: split.segments.length, follow, rendered: cache.size }; }, release() { cache.clear(); body.replaceChildren(); } };
}

// ---------- View ----------

export function mountConversation(host, { onLocalLink, getCwd = () => '', getThreadId = () => '', computerUseRecovery, onAnswerAsync, questionIgnores, onCopy, onFork, readTurnUsage, ensurePrices, costCurrency, getContext, artifacts = null, loadAgentThread, onOpenAgent, getAgentNotices = null, scrollController = null } = {}) {
  const document = host.ownerDocument;
  const turns = new Map(); // turn id -> view
  const usageSource=readTurnUsage?createTurnUsageSource(readTurnUsage):null;
  const userOpen = new Map(); // process key -> boolean chosen by the user
  const agentExpanded = new Map();
  const workChoices = new Map();
  const fileState = new Map(); // Expanded paths survive viewport unmounts.
  const galleryKey = Symbol('completed turn images');
  const longPositions = new Map(); // Reading position survives viewport-only unmounts.
  const asyncInputs = new Map(); // thread/item identity keeps unsubmitted drafts across history refreshes.
  const noticeNodes = new Map(); // lifecycle record id -> node, so a repeated render keeps the same button
  let runningClocks = [];
  const scroller = host.closest?.('#conversation');
  const rail = scroller && document.getElementById?.('turn-timeline');
  const timeline = rail ? mountTurnTimeline(rail, scroller, host, {
    jumpTo(id, index) {
      scrollController?.pause();
      render(lastList, {follow:false, jumpIndex:index, revealTurnId:id});
    },
  }) : null;
  const heights = new Map(), placeholders = new Map();
  // Turns whose own disclosure state was changed by a click since the last render; they are rebuilt
  // even when their content is the same object.
  const touchedTurns = new Set();
  let answerHistory;
  let firstEdge=null,lastEdge=null;
  let lastList = [], virtualFrame = null, rendering = false;
  function scheduleViewport() {
    if (!scroller || virtualFrame !== null) return;
    virtualFrame = document.defaultView.requestAnimationFrame(() => {
      virtualFrame = null;
      if (!lastList.length || !scroller.clientHeight) return;
      const viewport=scroller.getBoundingClientRect();
      // Render a full overscan window only when the reader approaches its edge.
      // Most native scroll frames require no history traversal or DOM reconciliation.
      if (firstEdge && firstEdge.getBoundingClientRect().top>viewport.top-300 ||
          lastEdge && lastEdge.getBoundingClientRect().bottom<viewport.bottom+300) render(lastList,{viewportOnly:true});
      else timeline?.update(lastList);
    });
  }
  scroller?.addEventListener('scroll', scheduleViewport, {passive:true});
  document.defaultView?.addEventListener('resize', () => { heights.clear();if(scroller?.clientHeight&&lastList.length)render(lastList,{viewportOnly:true}); });


  function annotationFor(item, index, id) {
    // Search backwards from this reply. Positions belong to their submission,
    // while an exact id can refer back to a previously submitted annotation.
    let beforeReply = false;
    for (let t = lastList.length - 1; t >= 0; t--) {
      const turn = lastList[t];
      if (!beforeReply && item._turnId && item._turnId !== turn.id) continue;
      const items = turn.items || turn.segments.flatMap(segment => [segment.user, ...segment.process, ...segment.answers].filter(Boolean));
      for (let i = items.length - 1; i >= 0; i--) {
        const entry = items[i];
        if (!beforeReply) { beforeReply = entry.id === item.id; continue; }
        if (entry.type !== 'userMessage') continue;
        const {text} = userMessageAttachments(entry.content || []);
        const {records} = readAnnotationMessage(text);
        if (!records.length) continue;
        const record = id ? records.find(row => row.id === id) : records[index - 1];
        if (record) return record;
        if (!id) return null;
      }
      if (beforeReply && !id) break;
    }
    return null;
  }
  const markdownSegment = (source, index, previous, streaming, item) => {
    const box = (streaming && previous) || el(document, 'div', 'markdown-segment');
    const options = {onLocalLink, onCopy, cwd:getCwd(), complete:true,
      renderAnnotation:(index,id)=>annotationChip(document,index,()=>annotationFor(item,index,id))};
    if (streaming) updateMarkdownSegment(document, box, source, options);
    else box.replaceChildren(renderMarkdown(document, source, options));
    return box;
  };
  function imageStrip(cache, key, candidates, inline = false) {
    const signature = JSON.stringify(candidates);
    let entry = cache.get(key);
    if (entry?.signature !== signature) {
      entry?.node.release();
      entry?.node.remove();
      entry = { signature, node: artifacts.strip(candidates, { inline }) };
      cache.set(key, entry);
    }
    return entry.node;
  }
  function releaseImageStrips(cache, keep) {
    for (const [key, entry] of cache || []) {
      if (keep?.has(key)) continue;
      entry.node.release();
      entry.node.remove();
      cache.delete(key);
    }
  }
  function referencedImage(id, path, alt) {
    return { key: id + ':' + path, kind: 'referenced', path, status: 'done', caption: alt, reason: '' };
  }
  function syncMessageImages(view, body) {
    if (!artifacts || (!view.inlineImages?.size && (!view.showImages || !view.text?.includes('![')))) return;
    const keys = new Set(), occurrences = new Map();
    for (const slot of view.showImages ? body.querySelectorAll('.md-image-source') : []) {
      const path = slot.getAttribute('data-path'), alt = slot.getAttribute('data-alt');
      const index = occurrences.get(path) || 0;
      occurrences.set(path, index + 1);
      const key = JSON.stringify([path, index]);
      keys.add(key);
      view.inlineImages ??= new Map();
      const card = imageStrip(view.inlineImages, key, [referencedImage(view.node.dataset.itemId, path, alt)], true);
      if (card.parentElement !== slot) slot.append(card);
    }
    releaseImageStrips(view.inlineImages, keys);
  }
  function showMessageImages(view, show) {
    if (view.showImages === show) return;
    view.showImages = show;
    syncMessageImages(view, view.body);
  }
  function messageGalleryImages(view) {
    if (!view.text?.includes('![')) return [];
    if (view.galleryText !== view.text) {
      const split = splitSegments(view.text);
      view.galleryImages = split.segments.flatMap((_, index) =>
        markdownImageRefs(segmentSource(split, index), getCwd()).map(ref => referencedImage(view.node.dataset.itemId, ref.path, ref.alt)));
      view.galleryText = view.text;
    }
    return view.galleryImages;
  }

  function messageView(item) {
    const isUser = item.type === 'userMessage';
    const node = el(document, 'article', `message ${isUser ? 'userMessage' : 'agentMessage'}`);
    node.dataset.itemId = item.id;
    const body = el(document, 'div', 'message-text');
    node.append(body);
    return { node, body, item: null, steer: null, text: null, complete: null, content: null, kept: null, long: null, showImages: true };
  }
  function updateMessage(view, item, { steer = false, confirmedAnswers } = {}) {
    if (item.type === 'userMessage') {
      const content = JSON.stringify((item.content || []).map(part => part?.type === 'text' ? { type: 'text', size: part.text?.length } : part));
      const source = (item.content || []).filter(part => part?.type === 'text').map(part => part.text).join('\n');
      const retention = retentionOf(item, (item.content || []).map((part, index) => part?.type === 'text' ? 'content.' + index : null).filter(Boolean));
      const kept = JSON.stringify(retention);
      if (view.item && view.steer === steer && view.content === content && view.source === source && view.kept === kept && view.localFiles===item._localFiles) return;
      const display=userMessageAttachments(item.content || []), files=item._localFiles || display.files;
      const {text,records} = readAnnotationMessage(display.text);
      view.item = item; view.steer = steer; view.content = content; view.source = source; view.text = text; view.kept = kept; view.localFiles=item._localFiles;
      view.node.classList.toggle('steer', steer);
      const parts = [];
      if (steer) parts.push(el(document, 'span', 'message-tag', '运行中补充'));
      for(const part of item.content||[])if(['audio','localAudio'].includes(part?.type)){
        const name=part.path?.split(/[\\/]/).pop();
        parts.push(el(document,'span','media-chip',name?'音频 · '+name:'音频'));
      }
      const media = (item.content || []).filter(part => ['image', 'localImage'].includes(part?.type));
      const bubble = el(document, 'div', 'message-bubble');
      if (text) {
        view.long ||= longTextView(document, { render: source => document.createTextNode(source), label: '消息', onCopy, scrollController, initialWindow: longPositions.get(item.id) });
        view.long.update(text, { retention }); bubble.append(view.long.node);
      }
      if (records.length) parts.push(annotationChips(document, records));
      if (text || !records.length) parts.push(bubble);
      if(item._quotes?.length){
        for(const passage of [...item._quotes].reverse()){
          const quote=el(document,'blockquote','side-chat-citation',passage);
          if(passage.length>140||passage.split('\n').length>3){
            const details=el(document,'details','side-chat-cited');
            details.append(el(document,'summary','','引用的原文'),quote);bubble.prepend(details);
          }else bubble.prepend(quote);
        }
      }
      if(files.length){
        const row=el(document,'div','message-media message-files');
        for(const file of files)row.append(fileAttachmentCard(document,file,file.type==='image'?'图片':undefined));
        parts.push(row);
      }
      view.media?.release?.();view.media=null;
      if (media.length) {
        const row = el(document, 'div', 'message-media');
        view.media=artifacts?.strip(artifactCandidates(item));
        if(view.media)row.append(view.media);
        else for (const part of media) { const chip = el(document, 'span', 'media-chip','图片'); row.append(chip); }
        parts.push(row);
      }
      view.body.replaceChildren(...parts);
      return;
    }
    const definition = asyncInputDefinition(item);
    if (definition) {
      const threadId = getThreadId(), key = JSON.stringify([threadId, item.id]);
      let input = asyncInputs.get(key);
      const options = { threadId, onAnswerAsync, questionIgnores, confirmedAnswers };
      if (!input) { input = createAsyncInputCard(document, item, options); asyncInputs.set(key, input); }
      else input.update(item, options);
      if (view.asyncInput !== input) { view.asyncInput?.node.remove(); view.asyncInput = input; view.node.append(input.node); }
    } else { view.asyncInput?.pause(); view.asyncInput?.node.remove(); view.asyncInput = null; }
    const browserTitle = browserCompletionTitle(item);
    if (browserTitle !== null) {
      if (view.browserTitle !== browserTitle) {
        releaseImageStrips(view.inlineImages);
        view.text = null; view.long = null; view.browserTitle = browserTitle;
        view.node.classList.remove('streaming');
        view.body.classList.remove('markdown-body');
        view.node.hidden = !browserTitle;
        view.body.hidden = false;
        view.body.replaceChildren(...(browserTitle ? [renderBrowserCompletion(document, browserTitle)] : []));
      }
      return;
    }
    view.browserTitle = null;
    view.node.hidden = false;
    // Full body: equal-length corrections repaint because the strings differ.
    const text = asyncInputBodyText(item, String(itemText(item) ?? ''));
    view.body.hidden = !text.trim();
    const retention = retentionOf(item, ['text']); const kept = JSON.stringify(retention);
    if (view.item && view.text === text && view.complete === item._complete && view.kept === kept) { if(scrollController?.following)view.long?.resumeTail();return; }
    view.item = item; view.text = text; view.complete = item._complete; view.kept = kept;
    view.body.classList.add('markdown-body');
    view.node.classList.toggle('streaming', item._complete === false);
    if (!view.long) { view.long = longTextView(document, { render: (...args)=>markdownSegment(...args, item), label: '答复', onCopy, scrollController, initialWindow: longPositions.get(item.id), onPaint: body => syncMessageImages(view, body) }); view.body.replaceChildren(view.long.node); }
    view.long.update(text, { streaming: item._complete === false, retention, followTail: scrollController?.following !== false });
  }

  function agentTarget(item) {
    if(!onOpenAgent)return null;
    const native=item.type==='subAgentActivity'?item.agentThreadId:item.type==='collabAgentToolCall'?item.receiverThreadIds?.[0]:null;
    if(native)return {id:native,source:'native'};
    const dsh=item.type==='mcpToolCall'&&/dsh/i.test(item.server||'')&&(item.arguments?.agent_id||dshToolResultAgentId(item.result));
    return dsh?{id:dsh,source:'dsh'}:null;
  }
  const noticePlacement = createAgentNoticePlacement(document.defaultView);
  const expandedNotices = new Set();
  function noticeButton(row) {
    let node = noticeNodes.get(row.id);
    if (!node) {
      node = el(document, 'button', 'agent-lifecycle-event'); node.type = 'button'; node.dataset.itemId = row.id;
      node.append(createAgentAvatar(document,row.agentId),el(document,'strong'),el(document,'span'),icon(document,'right',{ size:14 }));
      node.children[2].setAttribute('aria-live','polite');
      node.addEventListener('click', () => onOpenAgent?.(row.agentId,row.source,row.taskTurn));
      noticeNodes.set(row.id,node);
    }
    setText(node.children[1],row.name);
    setText(node.children[2],row.taskTurn ? `第 ${row.taskTurn} 轮 · ${row.label}` : row.label);
    if (row.task && node.title !== row.task) node.title = row.task;
    return node;
  }
  function appendNotices(group, anchor, children, turnId) {
    if (!group) return;
    const visible = expandedNotices.has(anchor) ? group : group.slice(-8);
    children.push(...visible.map(noticeButton));
    if (visible.length < group.length) {
      const more = el(document,'button','subtle agent-lifecycle-more',`显示其余 ${group.length-visible.length} 轮子代理任务`);
      more.type = 'button';
      more.addEventListener('click', () => {
        expandedNotices.add(anchor); touchedTurns.add(turnId); render(lastList,{follow:false});
      });
      children.push(more);
    }
  }

  function rowView(item, expandable) {
    const node = el(document, expandable?'details':'div', 'step');
    node.dataset.itemId = item.id;
    const summary = el(document, expandable?'summary':'div', 'step-summary');
    const symbol = el(document, 'span', 'step-icon');
    const verb = el(document, 'span', 'step-verb');
    const target = el(document, 'span', 'step-target');
    const counts = el(document, 'span', 'step-change-stats');counts.hidden=true;
    const state = el(document, 'span', 'step-state');
    summary.append(symbol, verb, target, counts, state);
    node.append(summary);
    const view = { node, summary, expandable, symbol, verb, target, counts, state, iconName: '', item, pre: null, output: null };
    if(expandable){
      summary.addEventListener('click',()=>scrollController?.pause(summary));
      node.addEventListener('toggle', () => renderRowDetail(view));
    }
    return view;
  }
  function renderRowDetail(view) {
    if (!view.node.open) return;
    const {text,output,images:candidates}=view.content;
    const openComputerUse=missingComputerUseHost(view.item)&&computerUseRecovery?.();
    if(openComputerUse&&!view.recovery){
      view.recovery=el(document,'button','subtle','检查电脑控制连接');view.recovery.type='button';
      view.recovery.addEventListener('click',openComputerUse);view.node.append(view.recovery);
    }else if(view.recovery&&!openComputerUse){view.recovery.remove();view.recovery=null;}
    if(candidates.length){
      const signature=JSON.stringify(candidates);
      if(view.imageSignature!==signature){view.images?.release?.();view.images?.remove();view.images=artifacts.strip(candidates);view.imageSignature=signature;view.node.append(view.images);}
    }else if(view.images){
      view.images.release?.();view.images.remove();view.images=null;view.imageSignature=null;
    }
    if (view.item.type === 'fileChange') updateFileDetail(view.node, view.content.diff?view.item.changes[0]:null);
    if (view.item.type === 'commandExecution') {
      // Full output (head, tail and everything retained) in bounded segments; the latest tail while running.
      if (!view.output) {
        view.pre?.remove();
        const box = el(document, 'div', 'step-detail step-command');
        const head = createConsoleCode(document, 'step-output-head');
        view.output = { box, head, long: longTextView(document, { render: source => createConsoleCode(document, 'step-output', source), label: '输出', onCopy, scrollController }) };
        box.append(head, view.output.long.node); view.pre = box; view.node.append(box);
      }
      const item = view.item;
      updateConsoleCode(view.output.head, text, 'sh'); view.output.head.hidden = !text;
      view.output.long.node.hidden=!output;
      view.output.long.update(output, { streaming: itemState(item) === 'running', retention: retentionOf(item, ['aggregatedOutput']), followTail: scrollController?.following !== false });
      if(scrollController?.following)view.output.long.resumeTail();
      return;
    }
    if(text){
      if (!view.pre) { view.pre = el(document, 'pre', 'step-detail'); view.node.append(view.pre); }
      setText(view.pre, text);
    }else if(view.pre){view.pre.remove();view.pre=null;}
  }
  function updateRow(view, item, now=Date.now(), live=view.live??false) {
    view.item = item;
    view.live = live;
    const info = describeItem(item,now); const state = itemState(item);
    if (view.iconName !== info.icon) { view.symbol.replaceChildren(icon(document, info.icon, { size: 14 })); view.iconName = info.icon; }
    setText(view.verb, info.verb);
    setText(view.target, info.target);
    view.target.classList.toggle('code', !!info.code);
    if(item.type==='fileChange'){
      view.node.classList.add('file-step');
      view.target.title = info.title || info.target;
      updateFileStats(view.counts, item);
    }else view.counts.hidden=true;
    setText(view.state, STATE_TEXT[state]);
    view.state.hidden = !STATE_TEXT[state];
    view.node.dataset.state = state;
    view.node.dataset.running = String(live && state === 'running');
    if (view.node.open) renderRowDetail(view);
  }

  function processView(key) {
    const node = el(document, 'details', 'turn-process');
    const summary = el(document, 'summary', 'turn-process-summary');
    const label = el(document, 'span', 'turn-process-label');
    const latest=el(document,'span','turn-process-latest');
    const chevron = icon(document, 'down', { size: 14 });
    summary.append(label, latest, chevron);
    const list = el(document, 'div', 'turn-process-items');
    node.append(summary, list);
    collapseChildrenOnClose(node);
    // The DOM node owns its open state after the first render. `toggle` is queued, so a render that runs
    // between the click and that event must never re-apply an older choice (that undid a collapse whenever
    // the shorter content clamped the scroll position and re-rendered). The click records the intent first.
    const view = { key, node, summary, label, latest, list, rows: new Map(), notes: new Map(), batches:new Map(), applied: false, items: [], mounted: false, intent: false };
    summary.addEventListener('click', event => {
      if (event.defaultPrevented) return;
      scrollController?.pause(summary);
      // The reader's choice is applied before the browser's queued toggle, so an opening group already
      // has its rows and a closing one has released them.
      const opening = !(view.intent || node.open);
      userOpen.set(key, opening);
      view.intent = opening;
      if (opening) mountRows(view); else releaseAfterCollapse(view);
    });
    node.addEventListener('toggle', () => {
      userOpen.set(key, node.open);
      view.intent = node.open;
      if (node.open) mountRows(view); else releaseAfterCollapse(view);
    });
    return view;
  }
  // Tool rows exist only while their group is open. Opening mounts them from the last recorded
  // items; closing releases them, so a collapsed history group keeps no off-screen nodes at all.
  function mountRows(view) {
    clearTimeout(view.releaseTimer); view.releaseTimer = null;
    if (!view.mounted) { view.mounted = true; syncRows(view); return; }
    for (const row of view.rows.values()) renderRowDetail(row);
  }
  function releaseAfterCollapse(view) {
    if (!view.mounted || view.releaseTimer) return;
    const duration = document.defaultView?.getComputedStyle?.(view.node).getPropertyValue('--disclosure-duration').trim() || '';
    const delay = parseFloat(duration) * (duration.endsWith('ms') ? 1 : 1000);
    if (!(delay > 0)) { releaseRows(view); return; }
    // Keep the intrinsic end height until the native details-content transition has painted.
    view.releaseTimer = setTimeout(() => {
      view.releaseTimer = null;
      if (!view.node.open && !view.intent) releaseRows(view);
    }, delay + 40);
  }
  function releaseRows(view) {
    if (!view.mounted) return;
    // Focus inside a released row would be dropped with it; the group summary is the control that owns it.
    if (view.list.contains(document.activeElement)) view.summary.focus({ preventScroll: true });
    for (const row of view.rows.values()) row.images?.release?.();
    view.rows.clear(); view.notes.clear(); view.batches.clear();
    view.list.replaceChildren();
    view.mounted = false;
  }
  function updateProcess(view, items, { running, first }) {
    // The last state is always recorded, so an opening group shows exactly what its summary counted.
    view.items = items; view.running = running;
    const info=items.length?describeItem(items.at(-1)):null;
    updateOperationSummary(view.summary,`${items.length} 项操作${running?' · 运行中':''}`,
      running&&info?`${info.verb}${!info.code&&info.target?' · '+info.target.slice(0,90):''}`:'');
    const runningFlag=String(running);
    if (view.node.dataset.running !== runningFlag) view.node.dataset.running = runningFlag;
    view.node.classList.toggle('first', first);
    view.node.classList.toggle('empty', !items.length);
    // Every operation group starts collapsed, including while running. A recreated group (after virtual
    // scrolling) restores the user's last choice; an existing group is never re-opened or closed by a render.
    if (!view.applied) {
      view.applied = true;
      const wanted = userOpen.has(view.key) ? userOpen.get(view.key) : false;
      if (view.node.open !== wanted) view.node.open = wanted;
    }
    if (!view.node.open && !view.intent) { if (!view.releaseTimer) releaseRows(view); return; }
    view.mounted = true;
    syncRows(view);
  }
  function syncRows(view) {
    const items = view.items;
    const nodes = [], ids = new Set(), batchIds=new Set();
    let restoreFocus;
    function record(item) {
      ids.add(item.id);
      if (item.type === 'agentMessage') {
        let note = view.notes.get(item.id);
        if (!note) { note = messageView(item); note.node.classList.add('process-note'); view.notes.set(item.id, note); }
        updateMessage(note, item); return note.node;
      } else {
        let row = view.rows.get(item.id);
        const content=activityDetail(item,artifacts);
        const agent=agentTarget(item);
        const agentFocused=row?.entry?.lastElementChild===document.activeElement;
        if (row?.expandable!==content.expandable) {
          const hadFocus=row?.node.contains(document.activeElement);
          row?.images?.release?.();
          row=rowView(item,content.expandable);view.rows.set(item.id,row);
          if(hadFocus)restoreFocus=content.expandable?row.summary:view.summary;
        }
        row.content=content;
        row.agent=agent;
        updateRow(row, item, Date.now(), view.running);
        if(!agent){
          if(agentFocused)restoreFocus=content.expandable?row.summary:view.summary;
          return row.node;
        }
        if(!row.entry){
          row.entry=el(document,'div','step-agent-row');
          const link=el(document,'button','subtle step-agent-link','查看子代理');link.type='button';
          link.addEventListener('click',()=>onOpenAgent(row.agent.id,row.agent.source));
          row.entry.append(row.node,link);
        }else if(row.node.parentElement!==row.entry)row.entry.prepend(row.node);
        if(agentFocused&&document.activeElement!==row.entry.lastElementChild)restoreFocus=row.entry.lastElementChild;
        return row.entry;
      }
    }
    for(const item of items){
      const rows=Array.from(activityItems([item]),record),label=fileBatchLabel(item,getCwd());
      if(!label){nodes.push(...rows);continue;}
      batchIds.add(item.id);
      let batch=view.batches.get(item.id);
      if(!batch){
        batch=createFileBatch(document);view.batches.set(item.id,batch);
        const head=batch.children[0];head.addEventListener('click',()=>scrollController?.pause(head));
      }
      updateOperationBatch(batch,item,label,getCwd(),view.running);
      reconcile(batch.children[1],rows);nodes.push(batch);
    }
    for(const id of view.batches.keys())if(!batchIds.has(id))view.batches.delete(id);
    for (const id of view.rows.keys()) if (!ids.has(id)) {view.rows.get(id).images?.release?.();view.rows.delete(id);}
    for (const id of view.notes.keys()) if (!ids.has(id)) view.notes.delete(id);
    reconcile(view.list, nodes);
    restoreFocus?.focus({preventScroll:true});
  }

  function filesView(turnId) {
    const node = el(document, 'section', 'files-card');
    node.setAttribute('aria-label','本轮文件变更');
    const batch=createFileBatch(document,'ul'),list=batch.children[1],head=batch.children[0];
    head.addEventListener('click',()=>scrollController?.pause(head));
    if (!fileState.has(turnId)) fileState.set(turnId, new Set());
    return {node,batch,list,rows:new Map(),open:fileState.get(turnId)};
  }
  function fileRow(path) {
    const node = el(document, 'li', 'file-row');
    const button = el(document, 'button', 'file-row-head'); button.type = 'button';
    const name = el(document, 'span', 'file-name');
    const stats = el(document, 'span', 'file-stats');
    const chevron = el(document, 'span', 'file-chevron'); chevron.append(icon(document, 'right', { size: 14 }));
    button.append(chevron, name, stats); node.append(button);
    return { node, button, name, stats, path, diffNode: null, signature: null };
  }
  function updateFiles(view, summary) {
    view.summary = summary;
    if(summary.count>1){
      setFileBatchHeader(view.batch,`已编辑 ${summary.count} 个文件`,summary);
      if(view.list.parentElement!==view.batch)view.batch.append(view.list);
      reconcile(view.node,[view.batch]);
    }else reconcile(view.node,[view.list]);
    const nodes = [];
    for (const file of summary.rows) {
      let row = view.rows.get(file.path);
      if (!row) {
        row = fileRow(file.path); view.rows.set(file.path, row);
        row.button.addEventListener('click', () => {
          scrollController?.pause(row.button);
          if (view.open.has(row.path)) view.open.delete(row.path); else view.open.add(row.path);
          updateFiles(view, view.summary);
        });
      }
      const header=JSON.stringify([file.fullPath,file.added,file.removed,file.known,file.knownEdits,file.knownAdded,file.knownRemoved,file.statsBasis,file.statsReasons]);
      if(row.header!==header){
        const slash = file.path.lastIndexOf('/');
        row.name.replaceChildren(el(document, 'span', 'file-dir', slash >= 0 ? file.path.slice(0, slash + 1) : ''), el(document, 'span', 'file-base', slash >= 0 ? file.path.slice(slash + 1) : file.path));
        row.button.title = file.fullPath;
        row.stats.replaceChildren(statsNode(document, file.added, file.removed, file));
        row.header=header;
      }
      const open = view.open.has(file.path);
      row.button.setAttribute('aria-expanded', String(open));
      row.node.classList.toggle('open', open);
      const signature = open ? diffViewKey(null, file) : null;
      if (row.signature !== signature) {
        if (open && file.diffs.length && row.diffNode?.classList.contains('diff-view')) updateDiff(row.diffNode, null, file);
        else {
          row.diffNode?.remove(); row.diffNode = null;
          if (open) { row.diffNode = file.diffs.length ? renderDiff(document, null, file) : el(document, 'p', 'diff-empty', '没有可显示的差异内容。'); row.node.append(row.diffNode); }
        }
        row.signature = signature;
      }
      nodes.push(row.node);
    }
    const shownPaths = new Set(summary.rows.map(file => file.path));
    for (const path of view.rows.keys()) if (!shownPaths.has(path)) view.rows.delete(path);
    reconcile(view.list, nodes);
  }

  function workGroup(id, key = id) {
    const work = el(document, 'details', 'turn-work');
    const summary = el(document, 'summary', 'turn-work-summary');
    const workLabel = el(document, 'span', 'turn-work-label');
    summary.append(workLabel, icon(document, 'right', { size: 14 }), el(document, 'span', 'turn-work-close-label', '收起本轮过程'));
    const workBody = el(document, 'div', 'turn-work-body'); work.append(summary, workBody);
    const closeWork = el(document, 'button', 'turn-work-close', '收起本轮过程');
    closeWork.type = 'button'; closeWork.append(icon(document, 'up', {size: 14}));
    work.append(closeWork);
    summary.addEventListener('click', () => {workChoices.set(key,!work.open);touchedTurns.add(id);scrollController?.pause(summary);});
    closeWork.addEventListener('click', () => {
      scrollController?.pause(summary);
      workChoices.set(key,false);work.open = false;touchedTurns.add(id);
      summary.focus({preventScroll: true});
      if(!scrollController)summary.scrollIntoView({block: 'nearest'});
    });
    return { work,workLabel,workBody,key };
  }

  function turnView(id) {
    const node = el(document, 'section', 'turn');
    node.dataset.turnId = id;
    const footer = el(document, 'p', 'turn-footer');
    const group = workGroup(id);
    const { work } = group;
    const view = { node, footer, ...group, noticeGroups:new Map(), segments: new Map(), messages: new Map(), compactions: new Map(), events: new Map(), files: null, images: new Map() };
    work.addEventListener('toggle', () => {
      const finalMessage = view.messages.get(view.finalAnswerId);
      if (finalMessage) showMessageImages(finalMessage, work.open);
    });
    return view;
  }

  function releaseSegment(view){clearTimeout(view.releaseTimer);for(const row of view.rows.values())row.images?.release?.();}
  function releaseMessage(message) {
    message.asyncInput?.pause();
    message.media?.release?.();
    releaseImageStrips(message.inlineImages);
  }
  function releaseTurn(view){view.actions?.release();releaseImageStrips(view.images);for(const segment of view.segments.values())releaseSegment(segment);for(const message of view.messages.values()){if(message.long)longPositions.set(message.node.dataset.itemId,{start:message.long.window.start,follow:message.long.window.follow});releaseMessage(message);}}

  function turnGallery(candidates) {
    // A later answer may link the same generated file. Keep distinct generation events,
    // but give each file only one reference card in the summary.
    const cwd = getCwd();
    const fileKey = candidate => {
      const path = candidate.path && localImageRef(candidate.path, { cwd })?.fullPath.replaceAll('\\', '/');
      const drive = path && /^\/?([a-z]:\/.*)$/i.exec(path);
      return drive ? drive[1].toLowerCase() : path;
    };
    const paths = new Set(candidates.filter(row => row.kind === 'generated' && row.status === 'done').map(fileKey));
    return candidates.filter(row => {
      if (row.kind !== 'referenced') return true;
      const path = fileKey(row);
      if (paths.has(path)) return false;
      paths.add(path);
      return true;
    });
  }

  function timingLabel(turn, now) {
    const t = turn.timing;
    if (t.kind === 'running') return t.startMs !== null ? `正在工作 · ${formatDuration(Math.max(0, now - t.startMs))}` : '正在工作';
    if (t.durationMs !== null) return `用时${t.approximate ? '约' : ''} ${formatDuration(t.durationMs)}`;
    return turn.processCount ? `已处理 ${turn.processCount} 步` : '';
  }

  function render(list, { now = Date.now(), follow = true, revealTurnId = null, jumpIndex = null, scrollSnapshot = null, restoreScroll = true, viewportOnly = false } = {}) {
    if (rendering) return;
    rendering = true;
    try {
    const previous = new Map(lastList.map(turn => [turn.id, turn]));
    const prepended = lastList.length && lastList[0].id !== list[0]?.id && list.some(turn => turn.id === lastList[0].id);
    const sameOrder = !prepended && list.length === lastList.length && list.every((turn, index) => lastList[index]?.id === turn.id);
    // Streaming and tool updates change one turn. Everything else keeps its DOM and its measured
    // height, so no full-table geometry pass and no observer-driven scroll fix-up is needed.
    const changed = new Set();
    if (sameOrder) for (const turn of list) { const before = previous.get(turn.id); if (!before || !sameTurnContent(before, turn)) changed.add(turn.id); }
    for (const id of touchedTurns) changed.add(id);
    touchedTurns.clear();
    if(!viewportOnly || !answerHistory)answerHistory=asyncAnswerHistory(list,getThreadId());
    const {answered, echoes} = answerHistory;
    const rows = getAgentNotices?.() || [];
    const notices = noticePlacement.project(list,rows,getThreadId(),echoes);
    for (const [id, view] of turns) if (view.noticeKey !== notices.turnKeys.get(id)) changed.add(id);
    const measureAll = jumpIndex !== null || revealTurnId !== null || !sameOrder;
    lastList = list;
    if (jumpIndex === null && (measureAll || viewportOnly || changed.size && scrollController?.following === false)) scrollSnapshot ??= scrollController?.capture();
    const scrollerTop = scroller?.getBoundingClientRect().top || 0;
    const atBottom = !scrollController && scroller && scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight < 2;
    // Without a scroll controller the transcript anchors itself, so its geometry is still read.
    const needsAnchor = measureAll || !!scrollSnapshot || !scrollController;
    // Prefer the visible message; earlier siblings within its turn may change height.
    const anchorItem = needsAnchor && !scrollController && scroller && [...host.querySelectorAll('[data-item-id]')].find(node => {
      const rect=node.getBoundingClientRect();return rect.height>0&&rect.bottom>scrollerTop&&rect.top<scrollerTop+scroller.clientHeight;
    });
    const anchor = needsAnchor ? (scrollSnapshot?.node?.closest?.('[data-turn-id],[data-virtual-turn-id]') || anchorItem?.closest?.('[data-turn-id]') || (scroller && [...host.children].find(node => node.getBoundingClientRect().bottom > scrollerTop))) : null;
    const anchorId = anchor?.dataset.turnId || anchor?.dataset.virtualTurnId;
    const anchorOffset = anchor ? anchor.getBoundingClientRect().top-scrollerTop : 0;
    const itemOffset = anchorItem ? anchorItem.getBoundingClientRect().top-scrollerTop : 0;
    for (const [id, view] of turns) {
      if (!measureAll && !changed.has(id) && heights.has(id)) continue;
      const height = view.node.getBoundingClientRect?.().height;
      if (height > 0) heights.set(id, height);
    }
    let viewportTop = scroller ? scrollerTop - host.getBoundingClientRect().top : 0;
    const targetIndex = jumpIndex ?? (prepended && anchorId ? list.findIndex(turn => turn.id === anchorId) : -1);
    if (targetIndex >= 0) {
      viewportTop = jumpIndex === null ? -anchorOffset : -8;
      for (let i = 0; i < targetIndex; i++) viewportTop += heights.get(list[i].id) || 320;
    }
    const layout = scroller ? historyViewport(list, heights, viewportTop, scroller.clientHeight) : null;
    let firstVisible=-1,lastVisible=-1;
    const keep = new Set(); const nodes = []; runningClocks = [];
    const visibleIds = new Set();
    const touchesAnswers = turn => (echoes.size || answered.size) ? (turn.items?.some(item => echoes.has(item.id) || answered.has(item.id)) ?? false) : false;
    for (const [index, turn] of list.entries()) {
      if(layout?.[index].visible){if(firstVisible<0)firstVisible=index;lastVisible=index;visibleIds.add(turn.id);}
      const focused = turns.get(turn.id)?.node.contains(document.activeElement);
      if (layout && !layout[index].visible && !focused && turn.id !== anchorId && turn.id !== revealTurnId) {
        let spacer = placeholders.get(turn.id);
        if (!spacer) { spacer=el(document,'div','history-turn-placeholder');spacer.dataset.virtualTurnId=turn.id;spacer.setAttribute('aria-hidden','true');placeholders.set(turn.id,spacer); }
        const height=layout[index].size+'px';
        if(spacer.style.height!==height)spacer.style.height=height;
        nodes.push(spacer); continue;
      }
      keep.add(turn.id);
      let view = turns.get(turn.id);
      if(viewportOnly && view?.turn===turn && turn.finished && !changed.has(turn.id)){nodes.push(view.node);continue;}
      if (!view) { view = turnView(turn.id); turns.set(turn.id, view); }
      // A finished turn whose content is untouched keeps its DOM, its clocks and its measured height.
      // The turn diff is stored on the ledger object itself, so its recorded value is compared too;
      // the recorded item shape catches an in-place edit of an item the reader is looking at.
      if (turn.finished && view.turn && !measureAll && !changed.has(turn.id) && view.metaDiff === (turn.meta?.diff ?? null) && !touchesAnswers(turn)
          && view.itemShape?.length === turn.items?.length
          && (turn.items?.every((item, index) => { const shape = view.itemShape[index]; return shape[0] === item.changes && shape[1] === item.status && shape[2] === item._complete; }) ?? false)) {
        view.turn = turn;
        if (view.clocks) runningClocks.push(...view.clocks);
        nodes.push(view.node); continue;
      }
      view.turn = turn;
      view.noticeKey = notices.turnKeys.get(turn.id);
      view.metaDiff = turn.meta?.diff ?? null;
      view.itemShape = turn.items?.map(item => [item.changes, item.status, item._complete]) ?? [];
      changed.add(turn.id);
      view.node.dataset.state = turn.status;
      const clocks = view.clocks = [];
      const children = []; const segmentKeys = new Set(); const messageIds = new Set();
      const chronological=turn.items||turn.segments.flatMap(segment=>[segment.user,...segment.process,...segment.answers].filter(Boolean));
      const steerIds=new Set(turn.segments.filter(segment=>segment.steer&&segment.user).map(segment=>segment.user.id));
      const finalAnswer = turn.finished ? turn.segments.flatMap(segment => segment.answers)
        .filter(answer => answer.phase !== 'partial_answer' && !asyncInputDefinition(answer)).at(-1) : null;
      view.finalAnswerId = finalAnswer?.id;
      const imageKeys = new Set(), completedImages = [];
      const outsideNotices = new Set();
      let operations=[];
      const flushOperations=tail=>{
        if(!operations.length)return;
        const items=operations;operations=[];
        const key=`${turn.id}:operations:${items[0].id}`;segmentKeys.add(key);
        let process=view.segments.get(key);
        if(!process){process=processView(key);view.segments.set(key,process);}
        const running=tail&&!turn.finished&&items.some(item=>itemState(item)==='running');
        updateProcess(process,items,{running,first:false});children.push(process.node);
        if(running&&items.some(item=>item.type==='reasoning'&&itemState(item)==='running'&&Number.isFinite(item._startedAtMs??item.startedAtMs)))clocks.push({process,items});
      };
      const lifecycleSeen=new Set(), agentNames = new Map();
      const batch = turnAgentBatch(chronological);
      const batchOpen = agentExpanded.get(turn.id) ?? (!turn.finished && batch?.running);
      let batchShown = false;
      for(const item of chronological){
        if(notices.receipts.has(item.id)){
          if (notices.after.has(item.id)) {
            flushOperations(false);
            const from = children.length;
            appendNotices(notices.after.get(item.id),item.id,children,turn.id);
            for (const node of children.slice(from)) outsideNotices.add(node);
          }
          continue;
        }
        if(batch?.items.has(item)){
          if(!batchShown){
            flushOperations(false);batchShown=true;
            if(!view.agentBatch){
              const summary=el(document,'button','agent-batch');summary.type='button';
              const title=el(document,'strong','agent-batch-title'),detail=el(document,'span','agent-batch-status');
              summary.append(icon(document,'branch',{size:16}),title,detail,icon(document,'right',{size:14}));
              summary.addEventListener('click',()=>{
                scrollController?.pause(summary);
                agentExpanded.set(turn.id,summary.getAttribute('aria-expanded')!=='true');
                touchedTurns.add(turn.id);
                render(lastList,{follow:false});
              });
              view.agentBatch={summary,title,detail};
            }
            const {summary,title,detail}=view.agentBatch;
            setText(title,batch.count+' 个子代理');setText(detail,batch.detail);
            summary.setAttribute('aria-expanded',String(batchOpen));
            summary.title=batchOpen?'收起本轮子代理活动':'展开本轮子代理活动';
            children.push(summary);
          }
          if(!batchOpen)continue;
        }
        const nativeEvent=item.type==='subAgentActivity'&&['started','completed','interrupted'].includes(item.kind)&&item.agentThreadId;
        const dshEvent=dshLifecycleEvent(item);
        if(nativeEvent||dshEvent){
          flushOperations(false);
          const agentId=nativeEvent?item.agentThreadId:dshEvent.id,kind=nativeEvent?item.kind:dshEvent.kind,source=nativeEvent?'native':'dsh';
          const identity=`${source}:${agentId}:${kind}`;
          const knownName=agentNames.get(source + ':' + agentId);
          const name=nativeEvent?item.agentPath?.split('/').filter(Boolean).at(-1)||knownName||agentId.slice(0,12)
            :dshEvent.name===agentId.slice(0,12)&&knownName?knownName:dshEvent.name;
          agentNames.set(source + ':' + agentId, name);
          if(kind==='started'){
            for(const key of lifecycleSeen)if(key.startsWith(`${source}:${agentId}:`)&&!key.endsWith(':started'))lifecycleSeen.delete(key);
          }
          if(!lifecycleSeen.has(identity)||kind==='started'){
            lifecycleSeen.add(identity);
            let event=view.events.get(item.id);
            if(!event){event=el(document,'button','agent-lifecycle-event');event.type='button';event.dataset.itemId=item.id;event.addEventListener('click',()=>onOpenAgent?.(agentId,source));view.events.set(item.id,event);}
            event.replaceChildren(createAgentAvatar(document,agentId),el(document,'strong','',name),el(document,'span','',nativeEvent?({started:'已启动',completed:'已完成',interrupted:'已中断'})[item.kind]:dshEvent.label),icon(document,'right',{size:14}));
            children.push(event);
          }
          continue;
        }
        if(item.type==='contextCompaction'){
          flushOperations(false);
          let compaction=view.compactions.get(item.id);
          if(!compaction){compaction=renderCompactionRecord(document,item);view.compactions.set(item.id,compaction);}
          updateCompactionRecord(compaction,item);children.push(compaction);continue;
        }
        if (artifacts && item.type === 'imageGeneration') {
          operations.push(item);
          flushOperations(item === chronological.at(-1));
          const candidates = artifactCandidates(item);
          for (const candidate of candidates) if (candidate.status==='running' && ['completed','failed','interrupted'].includes(turn.status)) {
            candidate.status = candidate.path || candidate.inline || candidate.historyImage ? 'done' : 'failed';
            if (candidate.status==='failed') candidate.reason = turn.status==='interrupted'?'图片生成已停止':'没有收到图片生成结果';
          }
          imageKeys.add(item.id);
          children.push(imageStrip(view.images, item.id, candidates));
          if (turn.finished) completedImages.push(...candidates);
          continue;
        }
        if(item.type!=='userMessage'&&item.type!=='agentMessage'){operations.push(item);continue;}
        if(echoes.has(item.id))continue;
        flushOperations(false);
        let message=view.messages.get(item.id);
        if(!message){message=messageView(item);view.messages.set(item.id,message);}
        if (item.type === 'agentMessage') showMessageImages(message, item.id !== view.finalAnswerId || view.work.open);
        messageIds.add(item.id);updateMessage(message,item,{steer:steerIds.has(item.id),confirmedAnswers:answered.get(item.id)});children.push(message.node);
        if (notices.after.has(item.id)) {
          const from = children.length;
          appendNotices(notices.after.get(item.id),item.id,children,turn.id);
          outsideNotices.add(message.node);
          for (const node of children.slice(from)) outsideNotices.add(node);
        }
        if (artifacts && turn.finished && item.type === 'agentMessage') completedImages.push(...messageGalleryImages(message));
      }
      flushOperations(true);
      for (const key of view.segments.keys()) if (!segmentKeys.has(key)) {releaseSegment(view.segments.get(key));view.segments.delete(key);}
      for (const [id,message] of view.messages) if (!messageIds.has(id)) {releaseMessage(message);view.messages.delete(id);}
      if (turn.files.count && ['completed','interrupted','failed','error'].includes(turn.status)) {
        if (!view.files) view.files = filesView(turn.id);
        updateFiles(view.files, turn.files); children.push(view.files.node);
      }
      let gallery = null;
      if (completedImages.length) {
        imageKeys.add(galleryKey);
        gallery = imageStrip(view.images, galleryKey, turnGallery(completedImages));
        gallery.classList.add('turn-image-gallery');
        children.push(gallery);
      }
      releaseImageStrips(view.images, imageKeys);
      const working = turn.status === 'running';
      const footer = working ? timingLabel(turn, now) : turn.status === 'interrupted' ? '已停止' : turn.status === 'failed' ? `任务失败${turn.error ? '：' + turn.error : ''}` : turn.finished&&turn.timing.durationMs!==null?timingLabel(turn,now):'';
      setText(view.footer, footer);
      view.footer.classList.toggle('turn-working', working);
      view.footer.dataset.running = String(working);
      if (working) clocks.push({ footer: view.footer, turn });
      view.footer.dataset.kind = turn.status;
      if (turn.finished) {
        // Keep the prompt and final answer outside; completed intermediate work is one disclosure
        // above the answer. Its DOM survives re-renders, preserving an explicit expansion.
        // A mid-turn partial answer or question stays where it occurred, beside its reply.
        const firstUser = view.messages.get(turn.segments[0]?.user?.id)?.node;
        const finalNode = finalAnswer && view.messages.get(finalAnswer.id)?.node;
        const outside = new Set([firstUser, finalNode, view.files?.node, gallery, ...outsideNotices]);
        const rest = [];
        if (outsideNotices.size) {
          // Keep each assignment and its status visible after the parent turn finishes.
          // Fold only the consecutive intermediate steps between those visible messages.
          let pending = [], boundary = '';
          const used = new Set();
          const flush = () => {
            if (!pending.length) return;
            const key = JSON.stringify([turn.id,boundary]);
            let group = boundary ? view.noticeGroups.get(key) : view;
            if (!group) { group = workGroup(turn.id,key); view.noticeGroups.set(key,group); }
            used.add(key);
            if (!group.work.parentElement) group.work.open = workChoices.get(group.key) ?? false;
            setText(group.workLabel, '查看本段过程');
            group.work.dataset.kind = turn.status;
            reconcile(group.workBody,pending);
            rest.push(group.work); pending = [];
          };
          for (const child of children) {
            if (!outside.has(child)) { pending.push(child); continue; }
            flush(); rest.push(child);
            if (outsideNotices.has(child) && child.dataset.itemId) boundary = child.dataset.itemId;
          }
          flush();
          for (const key of view.noticeGroups.keys()) if (!used.has(key)) view.noticeGroups.delete(key);
          if (footer) rest.push(view.footer);
        } else {
          const intermediates = children.filter(child => !outside.has(child));
          rest.push(...children.filter(child => outside.has(child)));
          const insertion = firstUser ? rest.indexOf(firstUser) + 1 : 0;
          if (intermediates.length) {
            if(!view.work.parentElement)view.work.open=workChoices.get(turn.id)??(agentExpanded.get(turn.id)===true);
            setText(view.workLabel, footer || ('已处理 ' + turn.processCount + ' 步'));
            view.work.dataset.kind = turn.status;
            reconcile(view.workBody, intermediates);
            rest.splice(insertion, 0, view.work);
          } else if (footer) { rest.splice(insertion, 0, view.footer); }
        }
        if(finalNode&&usageSource&&onFork&&getThreadId()){
          view.actions??=createTurnActions(document,{threadId:getThreadId(),turnId:turn.id,source:usageSource,onCopy,onFork,getContext,ensurePrices,costCurrency});
          view.actions.update(view.messages.get(finalAnswer.id).text||'',retentionOf(finalAnswer,['text']).complete);
          let insertion = rest.indexOf(finalNode)+1;
          while (outsideNotices.has(rest[insertion]) && !rest[insertion]?.classList.contains('message')) insertion++;
          rest.splice(insertion,0,view.actions.node);
        }
        reconcile(view.node, rest);
      } else {
        view.work.open = false; // every running → completed transition starts collapsed
        if (footer) children.push(view.footer);
        reconcile(view.node, children);
      }
      nodes.push(view.node);
      runningClocks.push(...clocks);
    }
    for (const [id, view] of turns) if (!keep.has(id)) { releaseTurn(view); turns.delete(id); }
    const present = new Set(rows.map(row => row.id));
    for (const id of noticeNodes.keys()) if (!present.has(id)) noticeNodes.delete(id);
    const focused = document.activeElement; const keepFocus = focused && host.contains(focused);
    reconcile(host, nodes);
    firstEdge=firstVisible>0?nodes[firstVisible]:null;
    lastEdge=lastVisible>=0&&lastVisible<list.length-1?nodes[lastVisible]:null;
    if (keepFocus && host.contains(focused) && document.activeElement !== focused) focused.focus?.({ preventScroll: true });
    const ids=new Set(list.map(turn=>turn.id));
    for(const id of placeholders.keys())if(!ids.has(id)){placeholders.delete(id);heights.delete(id);}
    // Only what this pass rebuilt, plus what the reader can actually see, is measured again.
    for(const [id,view] of turns){
      if(!measureAll&&!changed.has(id)&&!visibleIds.has(id))continue;
      const size=view.node.getBoundingClientRect?.().height;if(size>0)heights.set(id,size);
    }
    if (jumpIndex !== null) {
      const target = turns.get(revealTurnId).node;
      scroller.scrollTop += target.getBoundingClientRect().top - scrollerTop - 8;
      scrollController?.pause(target, {keepVisible:false});
    } else if (scrollController) {
      if (restoreScroll) scrollController.restore(scrollSnapshot,{follow});
    } else if(scroller){
      const retained=nodes.find(node=>(node.dataset.turnId||node.dataset.virtualTurnId)===anchorId);
      const retainedItem=anchorItem && [...host.querySelectorAll('[data-item-id]')].find(node=>node.dataset.itemId===anchorItem.dataset.itemId);
      if(atBottom)scroller.scrollTop=scroller.scrollHeight;
      else if(retainedItem)scroller.scrollTop+=retainedItem.getBoundingClientRect().top-scrollerTop-itemOffset;
      else if(retained)scroller.scrollTop+=retained.getBoundingClientRect().top-scrollerTop-anchorOffset;
    }
    timeline?.update(list);
    } finally { rendering = false; }
  }

  function updateStreamingAnswer(item) {
    const view = turns.get(item?._turnId);
    const turn = view?.turn || lastList.at(-1);
    const message = view?.messages.get(item?.id);
    if (!turn || turn.id !== item?._turnId || turn.finished || (view && !message) ||
        item.type !== 'agentMessage' || item._complete !== false ||
        item.delivery === 'async' || typeof item.text !== 'string') return false;
    // The virtual viewport can remount from the last projection before a structural event arrives.
    // Keep both of its item references current without mutating a store snapshot held by a history read.
    const index = turn.items.findIndex(row => row.id === item.id);
    const previous = turn.items[index];
    if (!previous || previous.type !== item.type || previous.phase !== item.phase || previous._complete !== false) return false;
    for (const segment of turn.segments) {
      for (const group of [segment.answers, segment.process]) {
        const position = group.indexOf(previous);
        if (position < 0) continue;
        turn.items[index] = item;
        group[position] = item;
        timeline?.refreshPreview(turn.id);
        if (message) {
          const snapshot = scrollController?.capture();
          updateMessage(message, item);
          scrollController?.restore(snapshot);
        }
        return true;
      }
    }
    return false;
  }

  /** Updates live elapsed labels without rebuilding the tree. */
  function tick(now = Date.now()) { for (const {process,items,footer,turn} of runningClocks) {
    if (footer) { setText(footer, timingLabel(turn, now)); continue; }
    for(const item of items)if(item.type==='reasoning'&&itemState(item)==='running'){const row=process.rows.get(item.id);if(row)updateRow(row,item,now);}
    const info=describeItem(items.at(-1),now);
    updateOperationSummary(process.summary,process.label.dataset.caption,`${info.verb}${!info.code&&info.target?' · '+info.target.slice(0,90):''}`);
  } }
  function clear({ preserveArtifacts = false } = {}) { timeline?.clear();usageSource?.clear();longPositions.clear(); lastList=[];heights.clear();placeholders.clear();touchedTurns.clear(); for(const view of turns.values())releaseTurn(view);turns.clear(); longPositions.clear(); userOpen.clear(); agentExpanded.clear(); workChoices.clear(); fileState.clear(); noticeNodes.clear(); noticePlacement.clearReceipts(); expandedNotices.clear(); runningClocks = []; host.replaceChildren(); if (!preserveArtifacts) artifacts?.clear(); }
  function revealItem(itemId) {
    const turn = lastList.find(row => row.items?.some(item => item.id === itemId));
    if (!turn) return null;
    scrollController?.pause();
    if (!turns.has(turn.id)) render(lastList, {follow:false, revealTurnId:turn.id});
    return turns.get(turn.id)?.messages.get(itemId)?.node ?? null;
  }
  return { render, updateStreamingAnswer, tick, clear, revealItem, refreshTurnUsage:(threadId,turnId)=>usageSource?.refresh(threadId,turnId), recoverTurnUsage:()=>usageSource?.recovered(), hasRunningClock: () => runningClocks.length > 0 };
}
