// Extend the installed SDK presentation layer; all execution stays in DSH.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolvePreset } from './preset-compat.mjs';
import {createParentMailbox} from './parent-mailbox.mjs';
const requireDsh = createRequire(process.env.DSH_CLI);
const pkg = name => import(pathToFileURL(requireDsh.resolve(name)).href);
const { HarnessSdkJsonRpcServer, inject: sdkInject } = await pkg('@deepseek-ai/dsh-sdk-jsonrpc-server');
const { JsonRpcLineTransport } = await pkg('@deepseek-ai/dsh-sdk-protocol');
const { createUserMessage } = await pkg('@deepseek-ai/dsh-llm');
const { defineTool } = await pkg('@deepseek-ai/dsh-tools');
const { Context } = await pkg('@deepseek-ai/cordis');
export const name = 'codex-subagent-rpc';
export const inject = ['agents', 'sessions', 'permissionPresets', 'sdkAppStartup', 'loader', 'workspaceRegistry', 'agentPresets', 'sessionQuery', 'sessionProjections', 'sessionTitle'];
// The current SDK requires this service in both Desktop and CLI profiles.
const usesWorkingDirectory = sdkInject?.includes('workingDirectory') || Boolean(process.env.DSH_DESKTOP_EXECUTABLE);
if (usesWorkingDirectory) inject.push('workingDirectory');

export function apply(ctx) {
  const rootFiber=(Context.root ? ctx[Context.root] : ctx.root).fiber;
  // Bridge sessions hang under one virtual parent per workspace instead of
  // sitting beside the user's own sessions: DSH Web hides a session whose
  // header says origin 'subagent' and lists it under its parent's catalog.
  const parentNote='这个会话是 Claude Code / Codex 通过 dsh-subagent-mcp 委派的子代理的挂载点。子代理不在左侧会话列表里，点上方的「N 个子代理」查看和审查它们。这里不执行任务。';
  const seedParent=async(parent,title,cwd,agentOptions)=>{
    const known=await ctx.sessionQuery.listSessions();
    if(!known.some(record=>(record.header?.id??record.id)===parent)) {
      // Created as an agent, not a bare session: the JSONL backend persists a
      // session only while an agent owns it, and a mount point that never
      // reaches disk cannot be listed or opened. Nothing ever prompts it.
      const {agent}=await ctx.agents.create({sessionId:parent,agentOptions,meta:{cwd}});
      if(title)ctx.sessionTitle.rename(agent.session,title);
      // A session with no turn counts as blank and DSH Web hides it, which
      // would leave its children unreachable. One recorded turn makes the
      // mount point visible and lets it explain itself. Message-producing
      // events must declare how they enter the surface.
      agent.session.append('turn/start',{turn:1});
      agent.session.append('user/message',createUserMessage({
        content:[{type:'text',text:parentNote}],
        source:{kind:'dsh-subagent-mount',form:'notice'},
      }),{surfaceOp:'append'});
      agent.session.append('turn/end',{turn:1,reason:{kind:'completed'}});
      await ctx.sessions.flush(agent.session);
    }
    // Reasserted whenever the mount point is seeded: the workspace record is
    // republished whole by whichever process writes it, so a membership it was
    // not holding when it loaded is otherwise lost for good.
    const workspace=await ctx.workspaceRegistry.create(cwd);
    await workspace.attachSession(parent);
  };
  const transport = new JsonRpcLineTransport(process.stdin, process.stdout);
  const mailbox=createParentMailbox((method,params)=>transport.notify(method,params));
  const canonicalCwd=async dir=>{
    const fsService=ctx.get('fs');
    if(!fsService||typeof fsService.resolve!=='function'||typeof fsService.processPath!=='function')return dir;
    try{return fsService.processPath(await fsService.resolve(dir));}catch{return dir;}
  };
  const sameCwd=async(actual,expected)=>actual===expected||(await canonicalCwd(actual))===(await canonicalCwd(expected));
  class Bridge extends HarnessSdkJsonRpcServer {
    shutdown() {
      return this.bridgeShutdown ??= this.closeOwnedSessions();
    }
    async closeOwnedSessions() {
      this.shuttingDown = true;
      await Promise.allSettled(this.sessionCreations?.values() ?? []);
      // These children have durable DSH lineage, but their live owner is this
      // bridge process. SDK root teardown drains locally registered trees only.
      const owned = [...this.sessions].filter(([,rec]) => rec.handle.agent.session.header.origin === 'subagent');
      const cleanup = await Promise.allSettled(owned.map(async ([id,rec]) => {
        this.sessions.delete(id);
        await rec.handle.dispose();
      }));
      const result = await super.shutdown();
      const failed = cleanup.find(row => row.status === 'rejected');
      if (failed) throw failed.reason;
      return result;
    }
    async createSession(id, resume = false) {
      const agentOptions = {
        provider: this.provider, model: this.model, reasoningEffort: this.reasoningEffort,
      };
      const setup = async (agentCtx, agent) => {
        if (!(await sameCwd(agent.session.header.cwd, this.cwd))) throw new Error('Stored session cwd differs from requested cwd');
        if ((agent.session.header.agentPreset ?? null) !== (this.preset ?? null)) throw new Error('Stored session preset differs from requested preset');
        if (this.preset) await ctx.agentPresets.mount(agentCtx, this.preset);
        if(!this.parent && this.rootThreadId===String(agent.session.id))agentCtx.tools.register(defineTool({
          name:'delegate_codex',description:'Delegate a task to a Codex worker in this conversation’s workspace and wait for its final answer. Use child_id to continue a previous worker.',
          parameters:{task:{type:'string',required:true,description:'Task and relevant context for the Codex worker.'},child_id:{type:'string',description:'A Codex child returned earlier in this conversation.'}},
          output:{schema:{type:'object',additionalProperties:false,properties:{child_id:{type:'string',required:true},status:{type:'string',required:true},answer:{type:'string',required:true}}},
            render:(_args,result)=>[{type:'text',text:JSON.stringify(result)}]},
          execute(args,exec){
            if(exec.agent!==agent)throw Error('仅当前 DSH 主对话可调用此工具');
            return transport.request('codecang/delegate',{sessionId:String(agent.session.id),task:args.task,...(args.child_id&&{childId:args.child_id})},exec.signal);
          },
        }));
        if(this.parentMessaging)agentCtx.tools.register(defineTool({
          name:'send_parent_message',description:'Send an explicit question or message to the owning Codex parent and wait for its reply. Use only when parent input is needed. Ordinary progress belongs in your conversation.',
          parameters:{message:{type:'string',required:true,description:'The message for the parent, up to 8000 characters.'}},
          output:{schema:{type:'object',additionalProperties:false,properties:{message_id:{type:'string',required:true},reply:{type:'string',required:true}}},
            render:(_args,result)=>[{type:'text',text:result.reply}]},
          execute(args,exec){
            if(exec.agent!==agent)throw Error('消息必须来自当前子代理');
            return mailbox.send(String(agent.session.id),args.message,exec.signal);
          },
        }));
      };
      let handle;
      if (this.resumeRequested || resume) {
        handle = await ctx.agents.resume({resumeSessionId: id, agentOptions, setup});
      } else {
        // Resolve before storing a session so invalid presets create no history.
        if (this.preset) await resolvePreset(ctx.agentPresets, this.preset);
        handle = await ctx.agents.create({sessionId: id, agentOptions,
          meta: {cwd: this.cwd, ...(this.preset ? {agentPreset: this.preset} : {}),
            ...(this.parent ? {origin: 'subagent', parentSession: this.parent, delegationDepth: 1} : {})},
          setup: async (agentCtx, agent) => {
            await setup(agentCtx, agent);
            // Enumeration reads identity from the child's own log. Without this
            // event a running child is dropped from the catalog outright and a
            // settled one degrades to a corrupt row, so it goes in before the
            // first turn. One-shot, because driving the child is the bridge's
            // job: DSH Web cannot prompt an agent living in another process.
            if (this.parent) agent.session.append('subagent/descriptor',
              {version: 3, mode: 'one-shot', provider: 'dsh-subagent-mcp', ...(this.title ? {label: this.title} : {})});
          }});
      }
      // Apply after creation, as DSH's own session factories do. Inside setup a
      // fresh session has no permission facts yet, so a request equal to the
      // inferred default appends nothing and DSH later pins the user's default.
      ctx.permissionPresets.set(handle.agent.session, this.permission);
      if (this.title && ctx.sessionTitle.get(handle.agent.session)?.title !== this.title)
        ctx.sessionTitle.rename(handle.agent.session, this.title);
      const rec = {handle};
      this.sessions.set(id, rec);
      await ctx.sessions.flush(handle.agent.session);
      // Only the mount point joins the workspace; children reach it through
      // their lineage. Reasserted on every start because any live DSH process
      // republishes the whole workspace record from whatever it loaded at
      // boot, so a membership added while it was running is otherwise lost.
      const workspace = await ctx.workspaceRegistry.create(this.cwd);
      await workspace.attachSession(this.parent ?? id);
      return rec;
    }
  }
  const bridge = new Bridge(ctx, transport);
  const streamOff = ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    // Expose visible text progress, not private reasoning deltas.
    if (frame.type === 'chunk' && frame.chunk.type === 'text-delta')
      transport.notify('session.text', {sessionId: String(agent.session.id), chunk: frame.chunk});
  });
  transport.onRequest(async (method, params) => {
    if (method === 'bridge/compatibility') {
      await ctx.get('loader')?.await();
      const presets = [];
      for (const id of ['standard', 'minimal']) {
        await resolvePreset(ctx.agentPresets, id);
        presets.push(id);
      }
      return {presets, modelCalled: false};
    }
    if (method === 'initialize') {
      await ctx.get('loader')?.await();
      bridge.resumeRequested = params.resume === true;
      bridge.preset = params.preset;
      bridge.permission = params.permission ?? 'workspace-write';
      bridge.title = params.title;
      bridge.parent = params.parent;
      bridge.rootThreadId=typeof params.rootThreadId==='string'&&!params.parent?params.rootThreadId:null;
      bridge.parentTitle = params.parentTitle;
      bridge.parentMessaging=params.parentMessaging===true;
    }
    if(method==='session/parent-reply')return mailbox.reply(params);
    if (method === 'parent/seed') {
      // Adoption needs the mount point to exist before it rewrites headers
      // that name it; seeding is otherwise a side effect of the first child.
      await seedParent(params.parent, params.parentTitle, params.cwd,
        {provider: bridge.provider, model: bridge.model, reasoningEffort: bridge.reasoningEffort});
      return {parent: params.parent};
    }
    if (method === 'session/prepare') {
      const rec = await bridge.getOrCreateSession(params.sessionId);
      const agent = rec.handle.agent;
      // A restored 0.2.3+ session can have moved to a worktree while retaining
      // its original header. Check the directory that governs workspace-write.
      const workingDirectory = ctx.get('workingDirectory');
      const cwd = workingDirectory ? await workingDirectory.ensure(agent) : agent.session.header.cwd;
      if (!(await sameCwd(cwd, bridge.cwd))) throw new Error('Active session cwd differs from requested cwd');
      const workspace = await ctx.workspaceRegistry.resolveByPath(cwd);
      return {session_id:String(agent.session.id), status:agent.status, cwd, preset: agent.session.header.agentPreset ?? null, permission: ctx.permissionPresets.current(agent.session), title: ctx.sessionTitle.get(agent.session)?.title ?? null, workspace_id: workspace.id, session_ids: [...workspace.sessionIds]};
    }
    if (method === 'session/steer') {
      const agent=bridge.sessions.get(params.sessionId)?.handle.agent;
      if(!agent || agent.status==='idle')throw new Error('DSH turn is no longer running');
      const blocks=params.contentBlocks;
      if(!Array.isArray(blocks)||!blocks.length||blocks.some(b=>b?.type!=='text'&&b?.type!=='image'))throw new Error('DSH 立即发送的输入无效。');
      let content=blocks;
      const images=blocks.filter(b=>b.type==='image');
      if(images.length){
        const attachments=ctx.get('attachments'),{admitEncodedImages}=await pkg('@deepseek-ai/dsh-attachment');
        if(!attachments||typeof admitEncodedImages!=='function')throw new Error('当前 DSH 无法为立即发送保存图片。');
        const refs=await admitEncodedImages(attachments,images.map(b=>({data:b.data,mediaType:b.mimeType})));
        let next=0;content=blocks.map(b=>b.type==='image'?{type:'image',attachment:refs[next++]}:b);
        if(agent.status==='idle')throw new Error('DSH 回合已结束，图片未发送。');
      }
      const message=createUserMessage({content,source:{kind:'user'}});
      agent.steer(message);
      return {messageId:message.id};
    }
    if (method === 'session/cancel') {
      const rec = bridge.sessions.get(params.sessionId);
      if (!rec) throw new Error('Session is not loaded');
      rec.handle.agent.cancel({kind: 'user'});
      await rec.handle.agent.whenIdle();
      await ctx.sessions.flush(rec.handle.agent.session);
      return {status: 'idle'};
    }
    if (method === 'session/rename') {
      const rec = bridge.sessions.get(params.sessionId);
      if (!rec) throw new Error('Session is not loaded');
      ctx.sessionTitle.rename(rec.handle.agent.session, params.title);
      await ctx.sessions.flush(rec.handle.agent.session);
      return {title: ctx.sessionTitle.get(rec.handle.agent.session)?.title ?? params.title};
    }
    if (method === 'session/checkpoint') {
      const rec = bridge.sessions.get(params.sessionId);
      if (!rec) throw new Error('Session is not loaded');
      await ctx.sessions.flush(rec.handle.agent.session);
      return {};
    }
    const result = await bridge.handleRequest(method, params);
    if (method === 'shutdown') setImmediate(async () => {
      await transport.flush();
      await rootFiber.dispose();
      process.exit(0);
    });
    return result;
  });
  ctx.effect(() => {
    transport.start();
    return async () => { streamOff(); await bridge.shutdown(); transport.close(); };
  }, 'codex-subagent-rpc');
}
