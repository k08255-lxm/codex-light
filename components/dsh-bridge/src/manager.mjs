import {EventEmitter} from 'node:events';
import {openDatabase} from './sqlite.mjs';
import {randomUUID} from 'node:crypto';
import {existsSync,statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {Runtime} from './runtime.mjs';
import {dshRequestMetadata} from './usage.mjs';
import {ExternalSessions} from './external-sessions.mjs';
import {DshEventJournal, settledStatus} from './event-journal.mjs';
import {queueCallbackEvent} from './callback-queue.mjs';
import {ChildApprovals,SdkApprovalEvidence} from './approval-channel.mjs';
import {validParentText} from './parent-mailbox.mjs';
export {settledStatus} from './event-journal.mjs';
import {contextLimitTokens} from './config.mjs';
import {builtinModel,builtinProvider,permissionSelection} from './model-defaults.mjs';
import {isolationEnabled, prepareWorkspace, assertWorkspaceOwner, validateAgentWorkspace, isolatedPrompt} from './workspace-isolation.mjs';

const ACTIVE=['starting','running','interrupting'];
// The session DSH Web shows in place of the individual bridge agents.
export const PARENT_TITLE='Claude Code / Codex 子代理';
// A turn that overflowed the model window cannot succeed on the same
// conversation; report it apart from ordinary errors so the parent hands off.
export function titleFromTask(task) {
  const line=String(task).split('\n').map(x=>x.replace(/\s+/g,' ').trim()).find(Boolean)??'';
  return [...line].length>60?[...line].slice(0,59).join('')+'…':line;
}

export class Manager extends EventEmitter {
  constructor(config, RuntimeClass = Runtime) {
    super();
    this.config = config; this.RuntimeClass = RuntimeClass; this.live = new Map(); this.locks = new Map();
    this.parentQueues=new Map();this.parentRequests=new Map();
    this.approvals=new ChildApprovals();
    this.stepStarts=new Map();
    this.db = openDatabase(config.database);
    this.journal = new DshEventJournal(this.db);
    this.external = new ExternalSessions(this);
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS agents(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS parents(cwd TEXT PRIMARY KEY, session_id TEXT NOT NULL, seeded INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, time TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_agent_seq ON events(agent,seq);`);
    if(!this.db.prepare("SELECT * FROM pragma_table_info('parents') WHERE name='seeded'").get())
      this.db.exec('ALTER TABLE parents ADD COLUMN seeded INTEGER NOT NULL DEFAULT 0');
    for (const a of this.list()) {
      if (!a.external && ACTIVE.includes(a.status)) {
        a.status = 'interrupted'; a.error = 'Service restarted; work was not automatically replayed.';this.endDispatch(a,'interrupted'); this.save(a);
      } else if (a.status==='error' && settledStatus(a.finish_reason)==='context_exhausted') {
        a.status = 'context_exhausted'; this.save(a);
      }
    }
  }
  save(a,dispatch) {
    a.updated_at=new Date().toISOString();
    const persist=()=>this.db.prepare('INSERT OR REPLACE INTO agents VALUES (?,?)').run(a.id,JSON.stringify(a));
    if(dispatch===undefined)persist();
    else{
      // An immediately returned start receipt and a daemon restart must see the same generation.
      a.run_started_at=a.updated_at;delete a.run_ended_at;delete a.message_id;
      a.answer='';a.partial_text='';a.finish_reason=null;a.error=null;a.last_event='bridge/dispatch';
      this.db.exec('BEGIN IMMEDIATE');
      try{persist();this.event(a.id,'bridge/dispatch',{generationId:a.callback_generation,task:dispatch.slice(0,241)},a.run_started_at);this.db.exec('COMMIT');}
      catch(error){this.db.exec('ROLLBACK');throw error;}
    }
    this.emit('state:'+a.id,a);
  }
  endDispatch(a,status){
    if(a.run_ended_at)return;
    a.run_ended_at=new Date().toISOString();
    this.event(a.id,'bridge/dispatch-ended',{generationId:a.callback_generation,status},a.run_ended_at);
  }
  get(id) {const r = this.db.prepare('SELECT data FROM agents WHERE id=?').get(id); if (!r) throw new Error('Unknown agent: '+id); return JSON.parse(r.data);}
  list() {return this.db.prepare('SELECT data FROM agents ORDER BY rowid DESC').all().map(r=>JSON.parse(r.data));}
  // One virtual parent session per workspace. Its children are hidden from the
  // DSH Web session list and reviewed through its subagent catalog, so the
  // user's own sessions stay unmixed. The id is minted here, where a single
  // process decides it, and the DSH side seeds the session on first use.
  parentFor(cwd) {
    const existing=this.db.prepare('SELECT session_id FROM parents WHERE cwd=?').get(cwd);
    if(existing)return existing.session_id;
    const id='session-'+randomUUID();
    this.db.prepare('INSERT INTO parents(cwd,session_id) VALUES (?,?)').run(cwd,id);
    return id;
  }
  // The mount point is created by a runtime that exits immediately afterwards.
  // A DSH process persists a session only while it owns it, and an owner that
  // stays alive holds the write lease that DSH Web needs to open the session
  // the user reviews from. Boot order is already serialized by runtime().
  async ensureParent(a, runtimeConfig=this.config) {
    const parent=this.parentFor(a.cwd);
    // The cache belongs to the bridge database, not the selected DSH home.
    // Desktop provider reuse can switch homes while retaining this database.
    // Recheck the idempotent mount point in the active persistence store.
    if(!this.config.revalidateParents && this.db.prepare('SELECT seeded FROM parents WHERE cwd=?').get(a.cwd).seeded)return parent;
    const rt=new this.RuntimeClass({id:parent,cwd:a.cwd,preset:a.preset},runtimeConfig);
    try {
      await rt.request('initialize',{cwd:a.cwd,provider:a.provider,model:a.model,reasoningEffort:a.effort,permission:a.permission,preset:a.preset,resume:false});
      await rt.request('parent/seed',{cwd:a.cwd,parent,parentTitle:PARENT_TITLE},120000);
      this.db.prepare('UPDATE parents SET seeded=1 WHERE cwd=?').run(a.cwd);
    } finally {await rt.close().catch(()=>{});}
    return parent;
  }
  event(id,type,data,time=new Date().toISOString()) {this.db.prepare('INSERT INTO events(agent,time,type,data) VALUES (?,?,?,?)').run(id,time,type,JSON.stringify(data));}
  events(id,after=0,limit=50) {
    this.get(id);
    const rows=this.db.prepare('SELECT * FROM events WHERE agent=? AND seq>? ORDER BY seq LIMIT ?').all(id,after,limit);
    return {events:rows.map(r=>({...r,data:JSON.parse(r.data)})),next_cursor:rows.at(-1)?.seq ?? after};
  }
  historyEvents(id,before,limit,options) {
    this.get(id);
    return this.journal.historyEvents(id,before,limit,options);
  }
  publicEvents(id,after,limit,options) {
    this.get(id);
    return this.journal.publicEvents(id,after,limit,options);
  }
  wait(id,seconds,signal,{parent}={}) {
    const active=a=>['starting','running','interrupting'].includes(a.status);
    const result=(a,outcome)=>({...a,wait_outcome:outcome,next_action:active(a)?'continue_waiting':a.status==='completed'?'review_and_continue':a.status==='context_exhausted'?'start_new_agent':a.status==='error'?'handle_error':'respect_stop'});
    const question=a=>{
      const q=this.parentRequests.get(id);
      if(!q||!parent||parent!==a.parent_thread_id||q.generationId!==a.callback_generation)return null;
      return {...a,wait_outcome:'parent_message',next_action:'reply_with_dsh_reply',parent_message:{message_id:q.messageId,text:q.text}};
    };
    const initial=this.get(id);
    if(signal?.aborted)return Promise.reject(signal.reason??new Error('Wait cancelled'));
    if(!active(initial))return Promise.resolve(result(initial,'settled'));
    if(question(initial))return Promise.resolve(question(initial));
    return new Promise((resolve,reject)=>{
      const event='state:'+id;
      const cleanup=()=>{clearTimeout(timer);this.off(event,onState);signal?.removeEventListener('abort',onAbort);};
      const onState=a=>{const message=question(a);if(message||!active(a)){cleanup();resolve(message||result(a,'settled'));}};
      const onAbort=()=>{cleanup();reject(signal.reason??new Error('Wait cancelled'));};
      const timer=seconds===undefined?undefined:setTimeout(()=>{cleanup();resolve(result(this.get(id),'timeout'));},seconds*1000);
      this.on(event,onState);
      signal?.addEventListener('abort',onAbort,{once:true});
    });
  }
  async serial(id, fn) {
    const previous=this.locks.get(id) ?? Promise.resolve();
    const task=previous.catch(()=>{}).then(fn); this.locks.set(id,task);
    try {return await task;} finally {if(this.locks.get(id)===task)this.locks.delete(id);}
  }
  runtime(a) {
    // DSH's JSON workspace registry caches its state in each process.
    // Boot and attach in order so concurrent starts cannot overwrite membership.
    return this.serial('workspace-registration',()=>this.bootRuntime(a));
  }
  async bootRuntime(a) {
    validateAgentWorkspace(this.config,a);
    if(this.live.has(a.id))return this.live.get(a.id);
    const runtimeConfig=this.config.providerSources?.prepare(this.config)??this.config;
    const parent=await this.ensureParent(a,runtimeConfig);
    const rt=new this.RuntimeClass(a,runtimeConfig); this.live.set(a.id,rt);
    rt.approvalEnabled=!!(a.parent_thread_id&&this.parentQueues.get(a.id));
    rt.approvalEvidence=new SdkApprovalEvidence();
    const handleRequest=async wire=>{
      if(wire.method!=='approval/request'){rt.reply(wire.id,null,{code:-32601,message:'Unsupported DSH host request'});return;}
      const current=this.get(a.id),p=wire.params,approvalQueue=this.parentQueues.get(a.id),generation=rt.approvalGeneration;
      if(!rt.approvalEnabled||!approvalQueue||!p||p.sessionId!==a.id||this.live.get(a.id)!==rt||!ACTIVE.includes(current.status)||current.callback_generation!==generation){
        rt.reply(wire.id,null,{code:-32001,message:'No bound CodeCang approval host'});return;
      }
      const evidence=await rt.approvalEvidence.read(rt,a.id,a.permission,p);
      if(!evidence||this.live.get(a.id)!==rt||rt.approvalGeneration!==generation){rt.reply(wire.id,null,{code:-32001,message:'DSH approval expired or unverified'});return;}
      await this.approvals.request({file:approvalQueue,scope:{threadId:current.parent_thread_id,taskId:a.id,generationId:generation},
        runtime:rt,wire,...evidence,cwd:evidence.cwd??a.cwd,model:a.model,provider:a.provider,permission:a.permission});
    };
    rt.on('request',wire=>{void handleRequest(wire).catch(()=>rt.reply(wire.id,null,{code:-32001,message:'DSH approval host unavailable'}));});
    rt.on('notification',(method,params)=>{if(this.live.get(a.id)===rt)this.notification(a.id,method,params);});
    rt.on('diagnostic',message=>this.event(a.id,'diagnostic',{message}));
    rt.on('exit',error=>{
      this.approvals.cancel(rt);
      if(this.live.get(a.id)!==rt)return;
      this.live.delete(a.id);
      this.parentRequests.delete(a.id);
      const current=this.get(a.id);
      if(['running','starting','interrupting'].includes(current.status)){current.status='error';current.error=error.message;this.endDispatch(current,'error');this.save(current);}
      this.event(a.id,'runtime/exit',{message:error.message});
    });
    try {
      await rt.request('initialize',{cwd:a.cwd,provider:a.provider,model:a.model,reasoningEffort:a.effort,permission:a.permission,preset:a.preset,title:a.name||undefined,resume:a.persisted===true,parent,parentTitle:PARENT_TITLE,parentMessaging:!!a.parent_thread_id,approvalRequests:rt.approvalEnabled});
      const identity=await rt.request('session/prepare',{sessionId:a.id});
      if(identity.session_id!==undefined&&identity.session_id!==a.id)throw new Error('DSH resumed a different session; runtime stopped.');
      // DSH composes permission defaults from user settings; refuse to run a
      // session under a different preset than the parent requested.
      if(a.permission&&identity.permission!==a.permission)
        throw new Error(`DSH applied permission ${identity.permission} instead of requested ${a.permission}; runtime stopped`);
      const current=this.get(a.id);
      current.provider_config_revision=runtimeConfig.providerRevision??null;
      current.workspace_id=identity.workspace_id;
      current.preset=identity.preset;
      current.persisted=true;
      this.save(current);
      return rt;
    } catch(e) {await rt.close().catch(()=>{});this.live.delete(a.id);throw e;}
  }
  notification(id,method,p) {
    // Child activity is kept separate from the root answer/state.
    if(p.sessionId && p.sessionId!==id) {this.event(id,'descendant/'+method,p);return;}
    const a=this.get(id);
    if(method==='session.parent-message'){
      if(p.sessionId!==id||!a.parent_thread_id||!validParentText(p.text)||!/^[-a-f0-9]{36}$/.test(p.messageId)||this.parentRequests.has(id))return;
      const q={messageId:p.messageId,text:p.text,generationId:a.callback_generation};
      this.parentRequests.set(id,q);
      this.event(id,'bridge/parent-message',q);
      const route=this.parentQueues.get(id);
      if(route){
        try{queueCallbackEvent(route,{eventType:'message',threadId:a.parent_thread_id,taskId:id,generationId:q.generationId,messageId:q.messageId,output:{text:q.text}});}
        catch{this.event(id,'bridge/message-delivery-error',{messageId:q.messageId});}
      }
      this.emit('state:'+id,a);return;
    }
    if(method==='session.parent-cancel'){
      if(this.parentRequests.get(id)?.messageId===p.messageId){this.parentRequests.delete(id);this.event(id,'bridge/parent-cancel',{messageId:p.messageId});}
      return;
    }
    if(method==='session.text') {
      const text=p.chunk.text ?? p.chunk.delta ?? '';
      a.partial_text=(a.partial_text+text).slice(-16000);this.save(a);
      return;
    }
    if(method==='session.event') {
      const e=p.event;
      let reviewer;
      const rt=this.live.get(id);
      if(rt&&p.sessionId===id){
        rt.approvalEvidence?.observe(e);
        if(e.type==='approval/decided'){
          try{reviewer=this.approvals.decided(rt,e.data.id,e.data.outcome);}catch{this.event(id,'bridge/approval-delivery-error',{id:e.data.id,message:'DSH 已记录决定，无法确认回执送达码舱。'});}
        }
        if(e.type==='turn/end')this.approvals.cancel(rt);
      }
      // Durable assistant text is enough for progress; avoid duplicating hidden reasoning streams.
      if(e.type==='turn/start') {
          this.stepStarts.delete(id);
        a.status='running';a.answer='';a.partial_text='';a.finish_reason=null;delete a.run_ended_at;
        this.event(id,e.type,{...e.data,session_seq:e.seq,generationId:a.callback_generation});
      } else if(e.type==='assistant/message') {
        const blocks=e.data.message.content;
        a.answer=blocks.filter(b=>b.type==='text').map(b=>b.text).join('\n');
          const step=this.stepStarts.get(id);
          const started=step&&step.turn===e.data.turn&&step.step===e.data.step?step.time:null;
          this.event(id,e.type,{seq:e.seq,text:a.answer,usage:e.data.usage,interrupted:e.data.interrupted,...dshRequestMetadata(e.data,started,e.time,a)});
          this.stepStarts.delete(id);
        if(e.data.usage?.totalTokens)a.context_tokens=e.data.usage.totalTokens;
      } else if(e.type==='turn/end') {a.finish_reason=e.data.reason;a.run_ended_at=new Date().toISOString();this.parentRequests.delete(id);this.parentQueues.delete(id);this.event(id,e.type,{...e.data,generationId:a.callback_generation},a.run_ended_at);}
      else if(e.type==='request/context') {
        const window=Number.isSafeInteger(e.data?.contextWindow)&&e.data.contextWindow>0?e.data.contextWindow:null;
        if(window===null)delete a.context_window;else a.context_window=window;
        this.event(id,e.type,{...e.data,session_seq:e.seq});
      }
      else if(/^(tool\/|turn\/|step\/|permission\/|sandbox\/|approval\/)/.test(e.type)) {
          if(e.type==='step/start')this.stepStarts.set(id,{turn:e.data.turn,step:e.data.step,time:e.time});
        this.event(id,e.type,{...e.data,session_seq:e.seq,...reviewer});
      }
      a.last_event=e.type;
      this.save(a);
    }
    if(method==='session.status') {
      if(p.status==='running') a.status='running';
      else if(a.status==='interrupting' || a.finish_reason?.kind==='cancelled' || a.finish_reason?.kind==='interrupted') a.status='interrupted';
      else a.status=settledStatus(a.finish_reason);
      if(a.status==='completed')a.last_completed_answer=a.answer;
      if(p.status==='idle'&&!a.run_ended_at)this.endDispatch(a,a.status);
      this.save(a); this.event(id,method,p);
      if(p.status==='idle') this.release(id).catch(e=>this.event(id,'runtime/release-error',{message:e.message}));
    }
  }
  async start({task,cwd,name,model=this.config.defaultModel??builtinModel,provider=this.config.defaultProvider??builtinProvider,effort=this.config.defaultEffort??'max',permission='workspace-write',preset='standard'}, {threadId,queue}={}) {
    if(!isAbsolute(cwd)||!statSync(cwd).isDirectory())throw new Error('cwd must be an existing absolute directory');
    const workspace=isolationEnabled(this.config)?prepareWorkspace(this.config,{cwd,threadId,permission}):{cwd,source_cwd:cwd,workspace_mode:'shared',...(threadId?{parent_thread_id:threadId}:{})};
    const a={id:randomUUID(),callback_generation:randomUUID(),name:name?.trim()||titleFromTask(task),...workspace,model,provider,effort,permission,preset,status:'starting',created_at:new Date().toISOString(),answer:'',partial_text:'',persisted:false};
    this.save(a,task);
    if(threadId&&queue)this.parentQueues.set(a.id,queue);
    // Return the ID immediately. Boot and prompt errors remain observable by status.
    this.serial(a.id,()=>this.submit(a.id,task)).catch(e=>{const b=this.get(a.id);b.status='error';b.error=e.message;this.endDispatch(b,'error');this.save(b);this.event(a.id,'error',{message:e.message});});
    return a;
  }
  async submit(id,task) {
    let a=this.get(id);
    a.status='starting';a.answer='';a.partial_text='';a.finish_reason=null;a.error=null;this.save(a);
    let rt;
    try {validateAgentWorkspace(this.config,a);rt=await this.runtime(a);} catch(e) {a=this.get(id);a.status='error';a.error=e.message;this.endDispatch(a,'error');this.save(a);throw e;}
    a=this.get(id);rt.approvalGeneration=a.callback_generation;a.status='running';this.save(a);
    let receipt;
    try {receipt=await rt.request('session/prompt',{sessionId:id,contentBlocks:[{type:'text',text:isolatedPrompt(a,task)}]});}
    catch(e){a=this.get(id);a.status='error';a.error=e.message;this.endDispatch(a,'error');this.save(a);try{await rt.close();}finally{this.live.delete(id);}throw e;}
    a=this.get(id);a.persisted=true;a.message_id=receipt.messageId;this.save(a);
    this.event(id,'bridge/prompt',{message_id:receipt.messageId,task,generationId:a.callback_generation});
    return a;
  }
  assertOwner(id,threadId) {assertWorkspaceOwner(this.config,this.get(id),threadId);}
  followup(id,task,{threadId,queue,permission}={}) {return this.serial(id,async()=>{
    let a=this.get(id);
    assertWorkspaceOwner(this.config,a,threadId);
    if(permission!==undefined){
      permissionSelection(permission);
      if(a.external||typeof threadId!=='string'||!threadId||threadId!==(a.parent_thread_id??a.isolation?.thread_id))
        throw new Error('Only the owning parent conversation can change a managed agent permission.');
    }
    if(a.external)return this.external.send(id,task,'queue',true);
    if(a.status==='closed')throw new Error('Agent is closed');
    if(['running','starting','interrupting'].includes(a.status))throw new Error('Agent is busy; interrupt it before redirecting, or wait until idle.');
    if(a.status==='context_exhausted')throw new Error('Agent exhausted its model context; start a new agent with a self-contained handoff (last_completed_answer is in dsh_wait/dsh_status legacy output).');
    const limit=a.context_window??contextLimitTokens(a.provider);
    if(a.preset==='minimal'&&limit&&a.context_tokens>=limit*.75)
      throw new Error(`Agent context is ${a.context_tokens} of ${limit} tokens and the minimal preset does not compact; start a new agent for this task.`);
    if(permission!==undefined&&permission!==a.permission){
      if(!a.persisted||!['completed','interrupted','error','idle'].includes(a.status))
        throw new Error('An idle, persisted DSH session is required to change permissions on a follow-up.');
      const requested={...a,permission};
      validateAgentWorkspace(this.config,requested);
      const live=this.live.get(id);
      if(live){
        const loaded=await live.request('session/prepare',{sessionId:id});
        if(loaded.session_id!==id||loaded.status!=='idle')throw new Error('The loaded DSH session has not confirmed it is idle.');
      }
      await this.releaseIdleRuntime(id);
      // bootRuntime resumes the same SDK session and verifies its applied
      // permission before we persist it or dispatch the next prompt.
      await this.runtime(requested);
      a=this.get(id);a.permission=permission;
    }
    const retained=this.live.get(id);
    if(retained&&!!retained.approvalEnabled!==!!(queue&&threadId&&threadId===a.parent_thread_id))await this.releaseIdleRuntime(id);
    a.callback_generation=randomUUID();a.status='starting';this.save(a,task);this.parentRequests.delete(id);this.parentQueues.delete(id);
    if(threadId===a.parent_thread_id&&queue)this.parentQueues.set(id,queue);
    return this.submit(id,task);
  });}
  reply(id,messageId,text,threadId){return this.serial(id,async()=>{
    const a=this.get(id);
    if(!threadId||threadId!==a.parent_thread_id||!validParentText(text))throw Error('主代理回复的归属或内容无效');
    const prior=this.db.prepare("SELECT data FROM events WHERE agent=? AND type='bridge/parent-reply' AND json_extract(data,'$.messageId')=? LIMIT 1").get(id,messageId);
    if(prior){
      if(JSON.parse(prior.data).task!==text)throw Error('这条消息已经收到不同的回复');
      return {agent_id:id,message_id:messageId,status:'delivered'};
    }
    const q=this.parentRequests.get(id),rt=this.live.get(id);
    if(!rt||!q||q.messageId!==messageId||q.generationId!==a.callback_generation||!ACTIVE.includes(a.status))throw Error('子代理当前没有等待这条回复');
    const result=await rt.request('session/parent-reply',{sessionId:id,messageId,text});
    if(result?.status!=='delivered'||result.message_id!==messageId)throw Error('未确认回复送达');
    this.event(id,'bridge/parent-reply',{messageId,task:text});this.parentRequests.delete(id);
    return {agent_id:id,message_id:messageId,status:'delivered'};
  });}
  rename(id,name) {return this.serial(id,async()=>{
    const title=name.trim();
    if(!title)throw new Error('name must not be blank');
    const a=this.get(id);
    if(a.external)return this.external.rename(id,title);
    a.name=title;this.save(a);
    if(!a.persisted)return a;
    let rt=this.live.get(id);
    if(rt)await rt.request('session/rename',{sessionId:id,title});
    else if(existsSync(a.cwd)) {
      // Booting applies the stored name; release a runtime nobody was using.
      rt=await this.runtime(a);
      if(!ACTIVE.includes(this.get(id).status)){await rt.close();this.live.delete(id);}
    } else throw new Error('Stored name updated, but the session cwd no longer exists so DSH was not renamed');
    return this.get(id);
  });}
  interrupt(id) {return this.serial(id,async()=>{
    if(this.get(id).external)return this.external.interrupt(id);
    const a=this.get(id),rt=this.live.get(id);
    if(!rt || !['running','starting','interrupting'].includes(a.status))return a;
    a.status='interrupting';this.save(a);
      this.approvals.cancel(rt);
    await rt.request('session/cancel',{sessionId:id});
    const b=this.get(id);b.status='interrupted';this.save(b);return b;
  });}
  close(id) {return this.serial(id,async()=>{
    if(this.get(id).external)return this.external.close(id);
      const rt=this.live.get(id);if(rt){this.approvals.cancel(rt);await rt.close();}
    this.live.delete(id);const a=this.get(id);a.status='closed';this.save(a);return a;
  });}
  release(id) {return this.serial(id,()=>this.releaseIdleRuntime(id));}
  async releaseIdleRuntime(id) {
    const a=this.get(id);
    if(a.external)throw new Error('External Web sessions own their runtimes; use close to detach the observer.');
    if(ACTIVE.includes(a.status))return {agent_id:id,released:false,status:a.status};
    const rt=this.live.get(id);
    if(rt) {
      try {await rt.request('session/checkpoint',{sessionId:id},1000);}
      finally {
        try {await rt.close();}
        finally {this.live.delete(id);}
      }
      this.event(id,'runtime/released',{});
    }
    return {agent_id:id,released:Boolean(rt),status:this.get(id).status};
  }
  async shutdown() {
    if(this.shutdownTask)return this.shutdownTask;
    this.shutdownTask=(async()=>{
      for(const rt of this.live.values())this.approvals.cancel(rt);
      await Promise.allSettled([...this.locks.values()]);
      await this.external.shutdown();
      for(const id of this.live.keys()) {
        const a=this.get(id);
        if(['running','starting','interrupting'].includes(a.status)){a.status='interrupted';a.error='Service stopped; follow up explicitly to resume.';this.endDispatch(a,'interrupted');this.save(a);}
      }
      await Promise.allSettled([...this.live.values()].map(rt=>rt.close()));this.live.clear();this.db.close();
    })();
    return this.shutdownTask;
  }
}
