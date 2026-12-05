import {createQuestionNoticeState} from '../public/ui/question-notifications.js';
import {createTurnActivity, signalsLiveTurn, taskPreview} from '../public/ui/task-phase.js';
import {MobileTaskRoutes, validTaskId as validId} from './mobile-task-routes.mjs';

const completedStates = new Set(['completed','failed','interrupted']);
const inactiveStatuses = new Set(['idle','notLoaded','systemError']);
const retentionMs = 15 * 60_000;

function noticeDetails(notice) {
  const params = notice.request?.params, question = params?.questions?.[0];
  const text = notice.kind === 'question' && !question?.isSecret
    && (notice.request?.item?.questions?.[0]?.title || question?.question || question?.header);
  const preview = taskPreview(text);
  return {noticeId:notice.id,noticeThread:notice.threadId,...(preview && {preview})};
}

export class MobileNotificationFeed {
  #finished = new Map();
  #running = new Map();
  #notices = createQuestionNoticeState({maxAsyncItems:1024});
  #retired = new Map();
  #checks = new Map();

  constructor({readThread, readLatestTurn, changed = () => {},isQuestionIgnored=()=>false}) {
    this.changed = changed;
    this.readLatestTurn = readLatestTurn;
    this.isQuestionIgnored = isQuestionIgnored;
    this.routes = new MobileTaskRoutes(readThread, changed);
  }

  reset(){
    this.#finished.clear();this.#running.clear();this.#retired.clear();this.#checks.clear();
    this.routes.reset();this.#notices.reset();this.changed();
  }

  rememberThread(thread, listed=false) {
    this.routes.remember(thread,listed);
    if (!validId(thread?.id) || this.#running.has(thread.id) || !Array.isArray(thread.turns) || thread.status?.type!=='active') return;
    const latest=thread.turns.at(-1);
    if (latest?.status==='inProgress' && validId(latest.id) && this.#track(thread.id,latest.id)) this.changed();
  }

  activeThreadIds() { return this.#running.keys(); }
  cancelReconcile() { this.#checks.clear(); }

  reconcileThread(threadId, read, current) {
    if (this.#checks.has(threadId)) return this.#checks.get(threadId).promise;
    const check = {observedActive:false};
    const isCurrent = () => this.#checks.get(threadId)===check && current();
    check.promise = Promise.resolve().then(()=>isCurrent()?read():{}).then(async ({thread, turn})=>{
      if (!isCurrent() || thread?.id!==threadId) return;
      this.routes.remember(thread);
      if (inactiveStatuses.has(thread.status?.type)) {
        if (check.observedActive) return;
        const activity = this.#running.get(threadId);
        // An idle thread description can precede the end of a live turn. Compare
        // the exact turn before retiring it, including during a quiet command.
        if (thread.status.type==='idle' && activity && this.readLatestTurn) {
          const latest = await this.readLatestTurn(threadId);
          if (isCurrent() && !check.observedActive && latest?.id===activity.turnId && completedStates.has(latest.status)) this.#stop(threadId,latest.id);
          return;
        }
        this.#stop(threadId);
      }
      else if (thread.status?.type==='active' && turn?.status==='inProgress' && validId(turn.id) && this.#track(threadId,turn.id)) this.changed();
      else if (completedStates.has(turn?.status) && validId(turn.id)) this.#stop(threadId,turn.id);
    }).finally(()=>{
      if (this.#checks.get(threadId)===check) this.#checks.delete(threadId);
    });
    this.#checks.set(threadId,check);
    return check.promise;
  }

  ignoreQuestion(threadId,itemId) {
    this.#notices.answered(threadId,itemId);
    this.changed();
  }

  #track(threadId,turnId,{live=true}={}) {
    const key = threadId + '\n' + turnId;
    const retired = this.#retired.get(key);
    if ((retired && (retired!=='inactive' || !live)) || this.#finished.has(key)) return null;
    if (retired==='inactive') this.#retired.delete(key);
    let activity = this.#running.get(threadId);
    if (activity?.turnId === turnId) return activity;
    if (activity) this.#retire(threadId,activity.turnId,'superseded');
    activity = createTurnActivity(turnId);
    this.#running.delete(threadId);
    this.#running.set(threadId,activity);
    if (this.#running.size > 128) this.#running.delete(this.#running.keys().next().value);
    return activity;
  }

  #retire(threadId,turnId,reason) {
    const key = threadId + '\n' + turnId;
    const previous = this.#retired.get(key);
    if (!previous || previous==='inactive') this.#retired.set(key,reason);
    if (this.#retired.size > 256) this.#retired.delete(this.#retired.keys().next().value);
  }

  #stop(threadId,turnId) {
    const activity = this.#running.get(threadId);
    if (validId(turnId)) this.#retire(threadId,turnId,'terminal');
    if (activity && turnId && activity.turnId!==turnId) return;
    if (activity) {
      if (!turnId) this.#retire(threadId,activity.turnId,'inactive');
      this.#running.delete(threadId);
      this.changed();
    }
    for (const parent of this.#running.values()) if (parent.collaborators.has('native:'+threadId)) {
      parent.finishChild(threadId); this.changed();
    }
  }

  #verifyInactive(threadId, activity) {
    // The thread-level notification carries no turn ID. The engine can send
    // it before turn/completed, and a later live read can refer to the same turn.
    // Leave the turn visible while checking the engine's current thread state.
    void this.reconcileThread(threadId,async()=>{
      try {return {thread:await this.routes.readThread(threadId)};}
      catch(error){
        if(error?.code===-32600&&[`thread not loaded: ${threadId}`,`thread not found: ${threadId}`].includes(error.message))
          return {thread:{id:threadId,status:{type:'notLoaded'}}};
        throw error;
      }
    },()=>this.#running.get(threadId)===activity).catch(()=>{}); // Keep verified activity until another event or successful check.
  }

  observe(message, now = Date.now()) {
    const {method, params = {}} = message;
    const {thread, turn, threadId = thread?.id} = params;
    if (method === 'bridge/status' && params.connected === false) {
      this.#finished.clear(); this.#running.clear(); this.#retired.clear(); this.#checks.clear(); this.routes.reset();
    }
    this.routes.observe(message);
    if (method === 'bridge/status' || method === 'serverRequest/resolved' || message.id !== undefined) this.changed();
    if (!validId(threadId)) return;
    const previous = this.#running.get(threadId), revision = previous?.revision;
    const turnId = turn?.id || params.turnId;
    const started = method === 'turn/started';
    const ended = method === 'turn/completed' || method === 'turn/interrupted';
    const closed = ['thread/closed','thread/archived','thread/deleted'].includes(method);
    const inactive = method === 'thread/status/changed' && inactiveStatuses.has(params.status?.type);
    const liveProgress = validId(turnId) && signalsLiveTurn(method);
    if(started || ended || closed || inactive || (liveProgress && (!previous || previous.turnId===turnId))) this.#checks.delete(threadId);
    if(method==='thread/status/changed' && params.status?.type==='active'){
      const check=this.#checks.get(threadId);
      if(check)check.observedActive=true;
    }
    if (validId(turnId) && (started || ended)) this.routes.isRoot(threadId);
    if (validId(turnId) && (started || (!previous && signalsLiveTurn(method)))) {
      this.#track(threadId,turnId);
    }
    const activity = this.#running.get(threadId);
    if (activity && activity.turnId === turnId) activity.observe(message);
    if (closed || (ended && validId(turnId))) this.#stop(threadId,closed ? null : turnId);
    if (inactive && previous) this.#verifyInactive(threadId,previous);
    if (method === 'thread/archived' || method === 'thread/deleted') {
      for (const [key, task] of this.#finished) if (task.threadId === threadId) this.#finished.delete(key);
      this.#notices.forgetThread(threadId);
    }
    if (method === 'thread/unarchived') this.#notices.restoreThread(threadId);
    if (ended && validId(turnId) && (method === 'turn/interrupted' || completedStates.has(turn?.status)) && this.#retired.get(threadId + '\n' + turnId)!=='superseded') {
      const key = `${threadId}\n${turnId}`;
      if (!this.#finished.has(key)) this.#finished.set(key,{threadId,turnId,state:method==='turn/interrupted'?'interrupted':turn.status,at:now});
      if (this.#finished.size > 128) this.#finished.delete(this.#finished.keys().next().value);
      this.changed();
    }
    if (method === 'item/started' || method === 'item/completed') {
      const item=params.item;
      const ignored=item?.type==='agentMessage' && item.delivery==='async' && validId(item.id) && this.isQuestionIgnored(threadId,item.id);
      const {fresh, removed} = ignored ? this.#notices.answered(threadId,item.id) : this.#notices.observe(message);
      if (fresh.length || removed.length) this.changed();
    }
    if (previous !== this.#running.get(threadId) || revision !== previous?.revision || ['thread/archived','thread/deleted','thread/unarchived'].includes(method)) this.changed();
  }

  snapshot({connected, serverInstance, threads, requests, details = false, companion = false, now = Date.now()}) {
    const active = connected ? new Map(this.#running) : new Map();
    if (connected) for (const row of threads) {
      if (validId(row.threadId) && validId(row.activeTurnId) && row.state === 'active') {
        const activity = this.#track(row.threadId,row.activeTurnId,{live:false});
        if (activity) active.set(row.threadId,activity);
      }
    }
    const tasks = new Map();
    if (companion) {
      const teams = new Map();
      for (const [id, activity] of active) {
        const root=this.routes.rootFor(id);
        if (!root) continue;
        const team=teams.get(root) || new Set();
        if (root!==id) team.add('native:'+id);
        for(const child of activity.collaborators) {
          if(child.startsWith('native:')){
            const childId=child.slice('native:'.length);
            if(childId===root || this.routes.rootFor(childId)!==root)continue;
          }
          team.add(child);
        }
        teams.set(root,team);
      }
      const running=[];
      for(const [threadId,activity] of active) if(this.routes.isRoot(threadId)) {
        const phase=activity.phase==='tool' && activity.details().action==='commandExecution'?'command':activity.phase==='thinking'?'thinking':'work';
        running.push({threadId,turnId:activity.turnId,name:this.routes.nameOf(threadId),phase,agents:teams.get(threadId)?.size || 0});
      }
      let backgroundAgents=0;
      for (const [root,team] of teams) if(!active.has(root)) backgroundAgents+=team.size;
      return {connected,running,backgroundAgents};
    }
    this.#notices.sync(requests,{notify:false});
    for (const [key, task] of this.#finished) if (now-task.at >= retentionMs) this.#finished.delete(key);
    const pending = connected ? this.#notices.snapshot() : [];
    for (const [threadId,activity] of active) {
      if (!this.routes.isRoot(threadId)) continue;
      tasks.set(threadId,{threadId,turnId:activity.turnId,state:'running',phase:activity.phase,...(details && {details:activity.details()})});
    }
    for (const notice of pending) {
      const threadId = this.routes.rootFor(notice.threadId);
      if (!threadId) continue;
      const task = tasks.get(threadId), requestedTurn = notice.turnId || notice.request?.params?.turnId;
      const own = threadId === notice.threadId;
      if (task?.state === 'waiting' || (!own && !task) || (own && task && requestedTurn && task.turnId !== requestedTurn)) continue;
      const turnId = task?.turnId || requestedTurn;
      if (!validId(turnId)) continue;
      tasks.set(threadId,{threadId,turnId,state:'waiting',phase:notice.kind,...(details && {details:{...task?.details,...noticeDetails(notice)}})});
    }
    const withTitle=task=>{
      const title=details && this.routes.nameOf(task.threadId);
      return title?{...task,title:Array.from(title).slice(0,40).join('')}:task;
    };
    const running = [...tasks.values()].slice(-32).map(withTitle);
    return {
      connected, serverInstance, running,
      finished:connected ? [...this.#finished.values()].filter(task => tasks.get(task.threadId)?.turnId!==task.turnId && this.routes.isRoot(task.threadId)).map(({threadId,turnId,state}) => withTitle({threadId,turnId,state})) : [],
      pending:pending.slice(-128).map(({id,threadId,kind})=>({id,threadId:threadId||'',kind})),
    };
  }
}
