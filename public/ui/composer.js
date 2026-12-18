// Composer submission controller: first send (draft → thread/start → turn/start), steer into a
// running turn, and the per-thread follow-up queue. Text moves immediately into a pending
// bubble; attachment cleanup waits for acknowledgement. Unknown outcomes are never replayed.
import { steerParams, threadEngine } from '../state.js';
import { outcomeFromError } from '../submissions.js';
import { reasoningParameter } from '../reasoning.js';
import { OptimisticMessages } from './optimistic-messages.js';
import { fileAttachmentCard, confirmRiskyFiles as confirmFileReferences } from '../attachments.js';
import {encodeAnnotationMessage,readAnnotationMessage,replaceAnnotationPrompt,annotationChips} from './annotation-records.js';
import {annotationSummary} from '../annotation-message.js';

/**
 * Ports (explicit dependencies, grouped by responsibility):
 * - session: shared `state`, `followUps` queue, `sessionFor(threadId)`, `engine(threadId?)`
 * - drafts: attachment drafts + previews, `clearSubmittedDraft`, `renderAttachments`, `autosizePrompt`
 * - ledger: `performMutation`, `pendingMutations`, `scopedPending`, `currentSendAvailability`, `renderPendingMutations`
 * - thread: `restoreThreadReasoning`, `loadThreads`, `syncStatus`, DSH resets and `rememberThread` after a confirmed send
 * - view: `$`, `el`, `notice`, `activity`, `updateControls`, `renderMessages`, `scheduleRender`, `scrollBottom`, `renderContext`, `openProjectDialog`, `openInlineCwd`
 */
export function createComposer({ document, session, drafts, ledger, thread, view }) {
  const { state, followUps, sessionFor, sessionControls, effectiveModel, dshStartModel } = session;
  // The engine of the current view (a draft's choice) or of a named thread (server truth).
  const engineFor = session.engine ?? (() => 'codex');
  // A DSH conversation does not need the Codex connection; its own engine has to be available.
  const availableFor = session.available ?? (() => state.connected);
  const { attachmentDraft, fileAttachmentDraft, attachmentPreviews, queuedPreviews, discardImages, clearSubmittedDraft, renderAttachments, autosizePrompt, selections } = drafts;
  const { performMutation, pendingMutations, scopedPending, currentSendAvailability, renderPendingMutations } = ledger;
  const { restoreThreadReasoning, loadThreads, syncStatus, resetThreadDsh, rememberThread, recordSubmission } = thread;
  const { $, el, notice, activity, confirm, openImage, updateControls, renderMessages, scheduleRender, scrollBottom, renderContext, openInlineCwd } = view;
  const sentPreviews = new Map();
  const optimistic=new OptimisticMessages(row=>{
    for(const url of sentPreviews.get(row.id)?.values()||[])URL.revokeObjectURL(url);
    sentPreviews.delete(row.id);
  });
  const optimisticHost=document.createElement('div');optimisticHost.id='optimistic-messages';optimisticHost.className='optimistic-messages';optimisticHost.hidden=true;
  const messages=$('messages');if(messages?.parentElement)messages.parentElement.append(optimisticHost);
  function trackSubmission(draft,method){
    const items=state.store.values();
    const row=optimistic.begin({threadId:state.thread?.id||null,generation:state.openGeneration,...draft,method,afterItemId:items.at(-1)?.id??null,beforeIds:items.filter(x=>x.type==='userMessage'&&!x._local).map(x=>x.id)});
    row.prompt=draft.prompt;row.references=draft.references||[];
    if(method==='turn/steer')row.restoreAttachments={images:draft.images,files:draft.files};
    return row;
  }
  function beginOptimistic(draft,method='turn/start',retryId=null){
    const row=trackSubmission(draft,method);
    if(draft.references.length)selections.consume(draft.references);
    if(retryId)optimistic.remove(retryId);
    $('prompt').value='';autosizePrompt();renderOptimistic();scrollBottom();return row;
  }
  function restoreUnsentText(row){
    if(row.status==='notExecuted'&&state.openGeneration===row.generation&&(state.thread?.id||null)===row.threadId){
      if(!$('prompt').value)$('prompt').value=row.prompt??row.text;
      if(row.references?.length)selections.restore(row.references);
      autosizePrompt();
    }
  }
  function resolveOptimistic(marker,response,decision){
    optimistic.resolve(marker.requestId,decision,response?.result,response?.error||'');
    for(const row of optimistic.rows.values())if(row.requestId===marker.requestId){
      restoreUnsentText(row);
      if(row.status==='accepted'&&row.method==='turn/steer')acceptSteer(row,row.turnId);
    }
    renderOptimistic();
    if(decision==='succeeded')scheduleRender();
  }
  function imagePreview(image,url){
    if(!url)return el('span','media-chip',image.name);
    const button=el('button','attachment-preview');button.type='button';button.setAttribute('aria-label','预览 '+image.name);
    const img=el('img');img.src=url;img.alt=image.name;button.append(img);
    button.addEventListener('click',()=>openImage?.({url,name:image.name}));
    return button;
  }
  function acceptSteer(row,turnId,source=attachmentPreviews){
    optimistic.patch(row.id,{status:'accepted',turnId});
    const previews=sentPreviews.get(row.id)||new Map();
    for(const image of row.images){
      const url=source.get(image.id);
      if(url){source.delete(image.id);previews.set(image.id,url);}
    }
    if(previews.size)sentPreviews.set(row.id,previews);
    while(sentPreviews.size>8){
      const oldest=sentPreviews.keys().next().value;
      for(const url of sentPreviews.get(oldest).values())URL.revokeObjectURL(url);
      sentPreviews.delete(oldest);
    }
    if(state.terminalTurns.has(turnId))optimistic.finishSteers(row.threadId,turnId);
  }
  function restoreSteer(row){
    if(state.sending||state.loadingThread||state.thread?.id!==row.threadId||hasDraft()){
      notice('请先处理当前草稿，再恢复这条补充。');return;
    }
    for(const record of row.restoreAttachments?.images||[]){
      attachmentDraft.add(record);
      const previews=sentPreviews.get(row.id),url=previews?.get(record.id);
      if(url){attachmentPreviews.set(record.id,url);previews.delete(record.id);}
    }
    for(const record of row.restoreAttachments?.files||[])fileAttachmentDraft.add(record);
    $('prompt').value=row.prompt??row.text;
    if(row.references?.length)selections.restore(row.references);
    optimistic.remove(row.id);
    autosizePrompt();renderAttachments();renderOptimistic();updateControls();
    $('prompt').focus();
  }
  function retryOptimistic(row){
    if(!['failed','notExecuted'].includes(row.status)||state.sending||state.loadingThread||!availableFor())return;
    if(row.status==='failed'&&(state.busy||row.method==='turn/steer')){notice('请先核对运行中的任务，避免重复补充。');return;}
    const current=draftSnapshot();
    const sameIds=(a,b)=>a.length===b.length&&a.every((x,i)=>x.id===b[i].id);
    if(current.text&&current.text!==row.text||!sameIds(current.images,row.images)||!sameIds(current.files,row.files)) {notice('草稿或附件已改变，请检查输入框后手动发送。原消息未重发。');return;}
    $('prompt').value=row.prompt??row.text;if(row.references?.length)selections.restore(row.references);
    autosizePrompt();send('auto',row.id);
  }
  function renderOptimistic(){
    optimistic.reconcile(state.thread?.id||null,state.store.values());
    const rows=optimistic.visible(state.thread?.id||null,state.openGeneration).filter(row=>row.status!=='accepted'||!row.turnId||row.method==='turn/steer');const fragment=document.createDocumentFragment();
    for(const row of rows){
      const article=el('article','message userMessage optimistic-message');article.dataset.submission=row.id;article.dataset.status=row.status;
      const body=el('div','message-text');
      const message=readAnnotationMessage(row.text);
      if(message.records.length)body.append(annotationChips(document,message.records));
      if(message.text)body.append(el('div','message-bubble',message.text));
      if(row.images.length){
        const media=el('div','queue-images');
        for(const image of row.images)media.append(imagePreview(image,sentPreviews.get(row.id)?.get(image.id)||attachmentPreviews.get(image.id)||queuedPreviews.get(image.id)));
        body.append(media);
      }
      if(row.files.length){const cards=el('div','message-media message-files');for(const file of row.files)cards.append(fileAttachmentCard(document,file));body.append(cards);}
      const labels={sending:'正在发送…',accepted:row.method==='turn/steer'?'已提交补充，等待写入对话…':'已发送',unconfirmed:'本轮已结束，这条补充未在对话中确认',notExecuted:'未发送',failed:'发送失败',unknown:'结果待确认，请勿重复发送'};
      const status=el('div','optimistic-status',labels[row.status]);status.setAttribute('role','status');if(row.error)status.textContent+=' · '+String(row.error).slice(0,400);
      article.append(body,status);
      if(row.status==='notExecuted'||row.status==='failed'&&row.method!=='turn/steer'){const retry=el('button','btn ghost small','重新发送');retry.type='button';retry.disabled=state.sending||!availableFor();retry.addEventListener('click',()=>retryOptimistic(row));article.append(retry);}
      if(row.status==='unconfirmed'){const restore=el('button','btn ghost small','恢复草稿');restore.type='button';restore.addEventListener('click',()=>restoreSteer(row));article.append(restore);}
      if(['failed','notExecuted'].includes(row.status)){const dismiss=el('button','btn ghost small','移除此提示');dismiss.type='button';dismiss.addEventListener('click',()=>{optimistic.remove(row.id);renderOptimistic();});article.append(dismiss);}
      fragment.append(article);
    }
    optimisticHost.replaceChildren(fragment);optimisticHost.hidden=!rows.length;
    if(rows.length)$('welcome').classList.add('hidden');
  }
  // ---------- Composer: send, steer, queue ----------
  function draftSnapshot() {
    const prompt=$('prompt').value.trim(),references=selections?.entries()||[];
    return {text:references.length?encodeAnnotationMessage(prompt,references):prompt,prompt,references, images: attachmentDraft.values(), files: fileAttachmentDraft.values() };
  }
  function hasDraft() { return !!($('prompt').value.trim()||selections?.entries().length||attachmentDraft.values().length||fileAttachmentDraft.values().length); }
  function threadBusy(threadId) {
    if (!threadId) return false;
    return (threadId === state.thread?.id && state.busy) || state.activeTurns.has(threadId) || !!sessionFor(threadId)?.activeTurnId;
  }
  /** Running-task input is possible only with a known active turn on a connected, idle-sending client. */
  function runningInputAvailable() {
    // Steer is only valid for a turn this bridge owns; reading history of someone else's task never subscribes.
    const owned = sessionFor(state.thread?.id)?.activeTurnId === state.turnId;
    return !!(owned && state.busy && state.thread && state.turnId && availableFor() && state.serverInstance && !state.sending && !state.loadingThread && !state.uploadingImages && !pendingMutations.storageError && !scopedPending('chat',{threadId:state.thread.id}).length);
  }
  const confirmRiskyFiles=files=>confirmFileReferences(files,confirm);
  function imageCapabilityError(images) {
    // Only the Codex catalog can describe a Codex model. A DSH conversation answers for its own model.
    if (!images.length || engineFor() !== 'codex') return '';
    const selectedModel = effectiveModel ? effectiveModel().model : state.models.find(model => model.model === $('model').value);
    return Array.isArray(selectedModel?.inputModalities) && !selectedModel.inputModalities.includes('image') ? '所选模型未声明图片输入能力。请选择支持图片的模型，或移除附件。' : '';
  }
  function tooLong(draft){
    if(draft.references.length && draft.text.length>$('prompt').maxLength){
      notice('选文、批注和消息合计超过长度限制，请缩短后发送。',true);return true;
    }
    return false;
  }
  async function send(mode = 'auto', retryId = null) {
    if(state.sending)return;
    if (state.busy && state.thread && mode !== 'start') return mode === 'queue' ? queueDraft() : steerDraft(retryId);
    const availability=currentSendAvailability();if(availability.disabled){notice(availability.reason);if(availability.action==='cwd')openInlineCwd();else if(availability.action==='pending')$('pending-submissions').scrollIntoView({block:'nearest'});return;}
    const draft = draftSnapshot(); if (tooLong(draft) || (!draft.text && !draft.images.length && !draft.files.length)) return;
    const capability = imageCapabilityError(draft.images); if (capability) { notice(capability, true); return; }
    const consentThread=state.thread?.id, consentTurn=state.turnId, consentServer=state.serverInstance, consentGeneration=state.openGeneration;
    const confirmed = draft.files.some(file=>file.riskWarning) ? await confirmRiskyFiles(draft.files) : []; if (confirmed === null || state.thread?.id!==consentThread || state.turnId!==consentTurn || state.serverInstance!==consentServer || state.openGeneration!==consentGeneration || state.sending || state.uploadingImages || JSON.stringify(draftSnapshot())!==JSON.stringify(draft)) return;
    // One immutable logical submission: navigation/model/cwd edits cannot retarget its second stage.
    const submission = { cwd: state.cwd, model: $('model').value, effort: reasoningParameter(state.reasoning), dshModel: engineFor() === 'dsh' ? dshStartModel?.() : undefined, text: draft.text, attachmentIds: attachmentDraft.ids(), fileAttachmentIds:fileAttachmentDraft.ids(), confirmedFileAttachmentIds:confirmed, engine: engineFor() };
    // Capture controls for Codex threads and new drafts (including DSH draft sandbox preset).
    if (submission.engine === 'codex' || !state.thread) { try { submission.controls=sessionControls.snapshot(); } catch(error){notice(error.message,true);return;} }
    state.sending = true; const optimisticRow=beginOptimistic(draft,'turn/start',retryId);updateControls(); activity('正在发送…'); const generation = state.openGeneration;
    try {
      if (!state.thread) {
        // The draft becomes a real thread only now, immediately before its first turn.
        const params = submission.cwd ? {cwd:submission.cwd} : {};
        if (submission.engine === 'codex') { if (submission.model) params.model = submission.model; Object.assign(params,sessionControls.params(submission.controls,'thread')); }
        else if (submission.controls?.permission?.dshSandbox) { params.sandbox = submission.controls.permission.dshSandbox; }
        const startPermissionMode = submission.engine === 'codex'
          ? sessionControls.mode()
          : (params.sandbox ? (params.sandbox === 'danger-full-access' ? 'full' : 'request') : undefined);
        const result = await performMutation('thread/start', params,{engine:submission.engine,dshModel:submission.dshModel,permissionMode:startPermissionMode,onRequest:envelope=>optimistic.patch(optimisticRow.id,{requestId:envelope.requestId,method:'thread/start'})}); optimistic.patch(optimisticRow.id,{threadId:result.thread.id});if (generation !== state.openGeneration) { optimistic.patch(optimisticRow.id,{status:'notExecuted',error:'已切换对话，消息未发送。'});renderOptimistic();notice('新对话已创建；你已切换页面，因此消息未继续发送。'); return; }
        sessionControls.adopt(result.thread.id, threadEngine(result.thread));
        state.thread = result.thread; restoreThreadReasoning(result, submission.effort); resetThreadDsh(state.thread.id); $('thread-title').textContent = annotationSummary(submission.text).slice(0, 55) || '附件对话'; $('welcome').classList.add('hidden'); renderContext();
      }
      const submittedThread = state.thread;
      // The created thread's engine is server truth; only a Codex thread receives Codex settings and a
      // client-side working directory. A DSH turn resolves its own workspace from the thread.
      const onCodex = threadEngine(submittedThread) === 'codex';
      const params = { threadId: submittedThread.id, ...(onCodex ? { cwd: submission.cwd || submittedThread.cwd } : {}), input: [{ type: 'text', text: submission.text }] };
      if (onCodex) { if (submission.model) params.model = submission.model; if (submission.effort) params.effort = submission.effort; Object.assign(params,sessionControls.params(submission.controls,'turn')); }
      const result = await performMutation('turn/start', params, { attachmentIds: submission.attachmentIds, fileAttachmentIds:submission.fileAttachmentIds, confirmedFileAttachmentIds:submission.confirmedFileAttachmentIds,onRequest:envelope=>optimistic.patch(optimisticRow.id,{requestId:envelope.requestId,method:'turn/start'}) });
      rememberThread({ ...submittedThread, preview: annotationSummary(submission.text).slice(0, 55) || submittedThread.preview }, result.submittedAt);
      if(result.activityWarning)notice(result.activityWarning,true);
      optimistic.patch(optimisticRow.id,{status:'accepted',turnId:result.turn?.id});renderOptimistic();
      clearSubmittedDraft({ preserveText:true, method: 'turn/start', params, attachmentIds: submission.attachmentIds, fileAttachmentIds:submission.fileAttachmentIds });
      if (generation !== state.openGeneration) { notice('消息已发送到原对话，未发送到当前页面。'); return; }
      if (onCodex && submission.effort) state.reasoning.inherited = submission.effort;
      acceptStartedTurn(params.threadId, result.turn);
      // The optimistic insertion already revealed the submitted message. A delayed
      // acknowledgement must respect any reading position chosen while it was pending.
      loadThreads().catch(() => {});
    } catch (e) {
      const outcome = outcomeFromError(e);
      optimistic.patch(optimisticRow.id,{status:outcome,error:e.message});restoreUnsentText(optimisticRow);renderOptimistic();
      // The service's own reason is the accurate one, including for a DSH conversation it cannot start.
      notice(outcome === 'unknown' ? `请求结果未知：${e.message}。正在自动同步消息状态，不会自动重发。` : `请求未完成：${e.message}。${outcome === 'notExecuted' ? '服务确认该请求未执行，草稿已保留。' : '服务返回明确失败；请检查是否有部分改动。'}没有自动重发。`, true);
      activity(outcome === 'unknown' ? '请求结果未知，请确认后再继续' : '请求未完成');
    } finally { state.sending = false; renderOptimistic(); renderPendingMutations(); updateControls(); drainAll(); }
  }
  /** Records a confirmed turn/start for whichever thread it belongs to. */
  function acceptStartedTurn(threadId, turn) {
    const id = turn?.id; const running = !!id && !state.terminalTurns.has(id) && !['completed', 'failed', 'interrupted'].includes(turn?.status);
    if (running) state.activeTurns.set(threadId, id);
    if (threadId !== state.thread?.id) return;
    if (id) state.ledger.merge(turn, { observedStartMs: Date.now() });
    state.turnId = running ? id : null; state.busy = running;
    if (running) state.ledger.activate(id, Date.now());
    activity(''); renderMessages(); updateControls();
  }
  /** Adds guidance to the running turn. Clears the draft only after the bridge confirms. */
  async function steerDraft(retryId=null) {
    if (!runningInputAvailable()) { notice('当前任务状态未确认，暂不能立即补充。可排队，或等待任务结束。'); return; }
    const draft = draftSnapshot(); if (tooLong(draft) || (!draft.text && !draft.images.length && !draft.files.length)) return;
    const capability = imageCapabilityError(draft.images); if (capability) { notice(capability, true); return; }
    const consentThread=state.thread?.id, consentTurn=state.turnId, consentServer=state.serverInstance;
    const confirmed = draft.files.some(file=>file.riskWarning) ? await confirmRiskyFiles(draft.files) : []; if (confirmed === null || state.thread?.id!==consentThread || state.turnId!==consentTurn || state.serverInstance!==consentServer || state.sending || state.uploadingImages || JSON.stringify(draftSnapshot())!==JSON.stringify(draft)) return;
    const threadId = state.thread.id, turnId = state.turnId;
    let params; try { params = steerParams(threadId, turnId, draft.text); } catch (error) { notice(error.message, true); return; }
    const extras = { attachmentIds: attachmentDraft.ids(), fileAttachmentIds: fileAttachmentDraft.ids(), confirmedFileAttachmentIds: confirmed };
    state.sending = true; const optimisticRow=beginOptimistic(draft,'turn/steer',retryId);optimistic.patch(optimisticRow.id,{turnId});updateControls(); activity('正在补充到当前任务…');
    try {
      const result = await performMutation('turn/steer', params, {...extras,onRequest:envelope=>optimistic.patch(optimisticRow.id,{requestId:envelope.requestId})});
      recordSubmission?.(threadId,result.submittedAt,result.activityWarning);
      acceptSteer(optimisticRow,result.turnId);renderOptimistic();
      clearSubmittedDraft({ preserveText:true, method: 'turn/steer', params, ...extras });
      scheduleRender();
      activity('');
    } catch (e) {
      const outcome = outcomeFromError(e);
      optimistic.patch(optimisticRow.id,{status:outcome,error:e.message});restoreUnsentText(optimisticRow);renderOptimistic();
      if (e.code === 'ACTIVE_TURN_MISMATCH') { notice('运行中的任务已经变化，补充未发送，草稿已保留。可重新选择立即补充或排队。', true); syncStatus().catch(() => {}); }
      else notice(outcome === 'unknown' ? `补充结果未知：${e.message}。正在自动同步，不会重发；草稿已保留，请先确认再决定。` : `补充未发送：${e.message}。草稿已保留。`, true);
      activity('');
    } finally { state.sending = false; renderOptimistic(); renderPendingMutations(); updateControls(); }
  }
  /** Moves the draft into this thread's ordered queue. Nothing is sent yet. */
  async function queueDraft() {
    if (!state.thread || state.sending || state.uploadingImages || pendingMutations.storageError || scopedPending('chat',{threadId:state.thread.id}).length) return;
    const draft = draftSnapshot(); if (tooLong(draft) || (!draft.text && !draft.images.length && !draft.files.length)) return;
    const capability = imageCapabilityError(draft.images); if (capability) { notice(capability, true); return; }
    const consentThread=state.thread?.id, consentTurn=state.turnId, consentServer=state.serverInstance;
    const confirmed = draft.files.some(file=>file.riskWarning) ? await confirmRiskyFiles(draft.files) : []; if (confirmed === null || state.thread?.id!==consentThread || state.turnId!==consentTurn || state.serverInstance!==consentServer || state.sending || state.uploadingImages || JSON.stringify(draftSnapshot())!==JSON.stringify(draft)) return;
    try {
      const item = followUps.add(state.thread.id, { controls:sessionControls.snapshot(), text: draft.text, images: draft.images, files: draft.files, confirmedFileAttachmentIds: confirmed, cwd: state.thread.cwd || state.cwd, model: $('model').value, effort: reasoningParameter(state.reasoning) });
      if(draft.references.length)selections.consume(draft.references);
      // Ownership of attachments and their previews moves to the queued item.
      for (const image of draft.images) { const url = attachmentPreviews.get(image.id); if (url) queuedPreviews.set(image.id, url); attachmentPreviews.delete(image.id); attachmentDraft.remove(image.id); }
      for (const file of draft.files) fileAttachmentDraft.remove(file.id);
      $('prompt').value = ''; autosizePrompt(); renderAttachments(); renderQueue(); updateControls();
      if (!threadBusy(state.thread.id)) drainQueue(state.thread.id);
      return item;
    } catch (error) { notice(error.message, true); }
  }
  function releaseQueuedPreviews(item) { for (const image of item.images || []) { const url = queuedPreviews.get(image.id); if (url) URL.revokeObjectURL(url); queuedPreviews.delete(image.id); } }
  async function removeQueued(threadId,id){
    const row=followUps.list(threadId).find(item=>item.id===id);
    if(!row||row.status==='sending'||row.status==='removing')return;
    if(row.images.length){
      followUps.update(threadId,id,{status:'removing',error:''});renderQueue();
      try{await discardImages(row.images.map(image=>image.id));}
      catch(error){
        // A lost response may already have freed the uploads. Keep the row for
        // an idempotent removal retry and out of automatic or manual dispatch.
        followUps.update(threadId,id,{status:'removeFailed',error:error.message});
        renderQueue();notice('排队图片移除未确认，可重试移除。'+error.message,true);return;
      }
    }
    const removed=followUps.remove(threadId,id);if(removed)releaseQueuedPreviews(removed);
    if(!followUps.size(threadId))followUps.resume(threadId);
    renderQueue();updateControls();void drainQueue(threadId);
  }
  const draining = new Set();
  // Threads with an explicit "send now" in flight. The automatic drain waits for it, so one row is never sent twice.
  const immediate = new Set();
  /** A queued message becomes a turn of its own thread; a DSH thread keeps its own workspace, model and permissions. */
  function queuedTurnParams(threadId, item) {
    const onCodex = engineFor(threadId) === 'codex';
    const params = { threadId, ...(onCodex ? { cwd: item.cwd } : {}), input: [{ type: 'text', text: item.text }] };
    if (onCodex) { if (item.model) params.model = item.model; if (item.effort) params.effort = item.effort; Object.assign(params, sessionControls.params(item.controls, 'turn')); }
    return params;
  }
  function drainAll() { for (const threadId of followUps.threadIds()) drainQueue(threadId); }
  /** Sends exactly the head of one thread's queue after the thread is idle. Never retries automatically. */
  async function drainQueue(threadId) {
    if (draining.has(threadId) || immediate.has(threadId) || !availableFor(threadId) || !state.serverInstance || state.sending || pendingMutations.storageError) return;
    if (threadBusy(threadId) || scopedPending('chat', { threadId }).length) return;
    const item = followUps.next(threadId); if (!item) return;
    draining.add(threadId); followUps.update(threadId, item.id, { status: 'sending', error: '' }); renderQueue();
    try {
      const result = await performMutation('turn/start', queuedTurnParams(threadId, item), { attachmentIds: item.images.map(image => image.id), fileAttachmentIds: item.files.map(file => file.id), confirmedFileAttachmentIds: item.confirmedFileAttachmentIds });
      recordSubmission?.(threadId,result.submittedAt,result.activityWarning);
      followUps.update(threadId, item.id, { status: 'sent' }); followUps.remove(threadId, item.id); releaseQueuedPreviews(item);
      acceptStartedTurn(threadId, result.turn);
    } catch (e) {
      const outcome = outcomeFromError(e);
      followUps.update(threadId, item.id, { status: outcome === 'unknown' ? 'unknown' : 'failed', error: e.message });
      followUps.pause(threadId, outcome === 'unknown' ? '上一条排队消息结果未知' : '上一条排队消息未发送');
      notice(outcome === 'unknown' ? `排队消息结果未知：${e.message}。队列已暂停，不会重发。` : `排队消息未发送：${e.message}。队列已暂停，可编辑后重试。`, true);
    } finally { draining.delete(threadId); renderQueue(); renderPendingMutations(); updateControls(); }
  }
  /**
   * Sends one queued message right now: a steer into the running turn when this window owns it,
   * otherwise a new turn. The row is claimed before any await, so the automatic drain cannot send
   * it a second time; a failed or unknown result leaves the original row in place.
   */
  async function sendQueuedNow(threadId, id) {
    const row = followUps.list(threadId).find(item => item.id === id);
    if (!row || ['sending','removing','removeFailed'].includes(row.status)) return;
    if (row.status === 'unknown') { notice('这条排队消息的结果未知，可能已发送；为避免重复，不会再次发送。', true); return; }
    if (immediate.has(threadId) || draining.has(threadId) || state.sending) { notice('这条消息正在发送，请稍候。'); return; }
    if (!availableFor(threadId) || !state.serverInstance || pendingMutations.storageError) { notice('尚未连接本地服务，排队消息没有发送。', true); return; }
    if (scopedPending('chat', { threadId }).length) { notice('这条消息的发送状态正在同步，请稍候。'); return; }
    const busy = threadBusy(threadId);
    const steer = busy && threadId === state.thread?.id && runningInputAvailable();
    if (busy && !steer) { notice('当前任务不在本窗口运行，无法立即发送；消息仍在队列中。', true); return; }
    let steerInput = null, steerRow = null;
    if (steer) { try { steerInput = steerParams(threadId, state.turnId, row.text); } catch (error) { notice(error.message, true); return; } }
    immediate.add(threadId); followUps.update(threadId, id, { status: 'sending', error: '' }); renderQueue();
    if(steer)steerRow=trackSubmission(row,'turn/steer');
    try {
      const result = await performMutation(steer ? 'turn/steer' : 'turn/start', steer ? steerInput : queuedTurnParams(threadId, row), { attachmentIds: row.images.map(image => image.id), fileAttachmentIds: row.files.map(file => file.id), confirmedFileAttachmentIds: row.confirmedFileAttachmentIds });
      recordSubmission?.(threadId,result.submittedAt,result.activityWarning);
      if(steerRow)acceptSteer(steerRow,result.turnId,queuedPreviews);
      followUps.update(threadId, id, { status: 'sent' }); followUps.remove(threadId, id); releaseQueuedPreviews(row);
      if (steer) scheduleRender(); else acceptStartedTurn(threadId, result.turn);
    } catch (e) {
      if(steerRow)optimistic.remove(steerRow.id);
      const outcome = outcomeFromError(e);
      followUps.update(threadId, id, { status: outcome === 'unknown' ? 'unknown' : 'failed', error: e.message });
      // An unknown result must not let the queue advance on its own; a confirmed failure keeps the row for a retry.
      if (outcome === 'unknown') followUps.pause(threadId, '立即发送的结果未知');
      notice(outcome === 'unknown' ? `立即发送结果未知：${e.message}。消息仍保留在队列中，不会重发。` : `立即发送未完成：${e.message}。消息仍保留在队列中，可编辑或重试。`, true);
    } finally { immediate.delete(threadId); renderQueue(); renderPendingMutations(); updateControls(); drainQueue(threadId); }
  }
  function renderQueue() {
    const host = $('queue'); const threadId = state.thread?.id;
    const rows = threadId ? followUps.list(threadId) : [];
    host.classList.toggle('hidden', !rows.length);
    if (!rows.length) { host.replaceChildren(); return; }
    const head = el('div', 'queue-head');
    const paused = followUps.pausedReason(threadId);
    head.append(el('span', 'queue-title', `已排队 ${rows.length} 条`));
    if(paused)head.append(el('span','queue-note',`已暂停 · ${paused}`));
    if (paused) {
      const resume = el('button', 'queue-action', '继续发送'); resume.type = 'button';
      resume.disabled = rows[0]?.status !== 'queued';
      resume.title = resume.disabled ? '先处理第一条（编辑、重试或移除）' : '恢复队列，任务空闲时发送第一条';
      resume.addEventListener('click', () => { followUps.resume(threadId); renderQueue(); drainQueue(threadId); });
      head.append(resume);
    }
    const list = el('ol', 'queue-list');
    for (const row of rows) {
      const li = el('li', 'queue-item'); li.dataset.status = row.status;
      const message=readAnnotationMessage(row.text);
      const body = el('div', 'queue-text', message.text || (message.records.length?'':'（仅附件）'));
      if(message.records.length)body.prepend(annotationChips(document,message.records));
      const meta = [];
      if (row.images.length) meta.push(`${row.images.length} 张图片`);
      if (row.files.length) meta.push(`${row.files.length} 个文件`);
      if (row.status === 'sending') meta.push('正在发送…');
      if (row.status === 'failed') meta.push('未发送：' + row.error);
      if (row.status === 'unknown') meta.push('结果未知，可能已发送：' + row.error);
      if (row.status === 'removing') meta.push('正在移除…');
      if (row.status === 'removeFailed') meta.push('移除未确认：' + row.error);
      li.append(body); if (meta.length) li.append(el('small', 'queue-meta', meta.join(' · ')));
      if(row.images.length){const media=el('div','queue-images');for(const image of row.images)media.append(imagePreview(image,queuedPreviews.get(image.id)));li.append(media);}
      const actions = el('div', 'queue-item-actions');
      if (row.status !== 'sending' && row.status !== 'removing') {
        // An unknown result may already have been delivered, so only a confirmed row can be sent again.
        if (row.status !== 'unknown' && row.status !== 'removeFailed') {
          const now = el('button', 'queue-action queue-action-now', '立即发送'); now.type = 'button';
          now.title = '立即发送这条排队消息：当前任务在本窗口运行时补充到该任务，否则作为新一轮发送';
          now.setAttribute('aria-label', '立即发送：' + (message.text || '仅附件').slice(0, 24));
          now.addEventListener('click', () => { sendQueuedNow(threadId, row.id); });
          actions.append(now);
        }
        const edit = el('button', 'queue-action', '编辑'); edit.type = 'button';
        edit.addEventListener('click', () => editQueued(threadId, row, li));
        const remove = el('button', 'queue-action', row.status==='removeFailed'?'重试移除':'移除'); remove.type = 'button';
        remove.addEventListener('click', () => void removeQueued(threadId,row.id));
        if(row.status!=='removeFailed')actions.append(edit);
        if (row.status === 'failed') { const retry = el('button', 'queue-action', '重试'); retry.type = 'button'; retry.addEventListener('click', () => { followUps.update(threadId, row.id, { status: 'queued', error: '' }); followUps.resume(threadId); renderQueue(); drainQueue(threadId); }); actions.append(retry); }
        actions.append(remove);
      }
      li.append(actions); list.append(li);
    }
    host.replaceChildren(head, list);
  }
  function editQueued(threadId, row, li) {
    const area = el('textarea', 'queue-edit'); area.value = readAnnotationMessage(row.text).text; area.rows = 2; area.setAttribute('aria-label', '编辑排队消息');
    const save = el('button', 'queue-action', '保存'); save.type = 'button';
    const cancel = el('button', 'queue-action', '取消'); cancel.type = 'button';
    const finish = keep => {
      if(keep){
        const text=replaceAnnotationPrompt(row.text,area.value.trim());
        if(text.length>$('prompt').maxLength){notice('选文、批注和消息合计超过长度限制。',true);return;}
        followUps.update(threadId,row.id,{text,status:row.status==='unknown'?'unknown':row.status==='failed'?'failed':'queued'});
      }
      renderQueue();
    };
    save.addEventListener('click', () => finish(true)); cancel.addEventListener('click', () => finish(false));
    area.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); finish(false); } else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); finish(true); } });
    const actions = el('div', 'queue-item-actions'); actions.append(save, cancel);
    li.replaceChildren(area, actions); area.focus();
  }


  function finishSteers(threadId,turnId){
    if(state.thread?.id===threadId)optimistic.reconcile(threadId,state.store.values());
    const changed=optimistic.finishSteers(threadId,turnId);
    if(changed&&state.thread?.id===threadId)renderOptimistic();
    return changed;
  }
  return { timelineItems:items=>optimistic.timeline(state.thread?.id,items),renderOptimistic,resolveOptimistic,finishSteers, send, steerDraft, queueDraft, hasDraft, runningInputAvailable, drainAll, drainQueue, sendQueuedNow, renderQueue, acceptStartedTurn };
}
