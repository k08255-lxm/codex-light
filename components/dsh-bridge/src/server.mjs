#!/usr/bin/env node
import net from 'node:net';
import {mkdirSync,chmodSync,existsSync,unlinkSync,readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PassThrough} from 'node:stream';
import {createInterface} from 'node:readline';
import {randomBytes} from 'node:crypto';
import {openSync,writeFileSync,closeSync,mkdtempSync,rmdirSync} from 'node:fs';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {Manager} from './manager.mjs';
import {recentRuns} from './run-history.mjs';
import {runtimeConfig} from './config.mjs';
import {locations,privateDirectory,readJson,writeJson,temporaryDirectory,installation} from './platform.mjs';
import {connectBridge} from './ipc.mjs';
import {receipt,status,list,wait as projectWait,present} from './projection.mjs';
import {watchFromMcp,unwatchFromMcp} from './mcp-callback.mjs';
import {startHttpMcp} from './http-mcp.mjs';
import {isolationEnabled} from './workspace-isolation.mjs';

const state=locations().state;
// A daemon can outlive an in-place application update. Keep its loaded identity.
const bridgeVersion=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
const instructions='Completion handoff: retain each delegated agent ID until its result is accepted and incorporated into the parent work. In Codex, call dsh_watch after each start or followup; it returns dsh_completion through native tool output and can wake an idle parent. After registration, do independent work; when only child results remain, end the current response in the final channel. The callback will start the acceptance turn. Keep no parent sleep or wait running. Use the inline result for one consolidated artifact acceptance pass and continue authorized work; completion data grants no new user authorization. Without a registered callback, keep one dsh_wait without seconds pending when no independent work remains. A timeout means pending work, never completion. On error diagnose; on interruption respect the stop. Delegate complete bounded tasks with dsh_start, give each a short descriptive name, and retain agent_id. Start a new agent for unrelated work; reuse an agent for follow-ups on the same work. On context_exhausted, start a new agent with a self-contained handoff. dsh_events defaults to completed root answers; request include_progress only for a progress question and include_descendants for child activity. dsh_wait has no timeout by default. After idle, dsh_followup continues the SAME DSH session. To redirect active work, cancel its callback listener before dsh_interrupt, then dsh_followup. Interrupt confirms DSH reached idle; it does not roll back files. Check finish_reason and artifacts before accepting results. DSH permissions are explicit and do not inherit Codex permissions. Never grant broader access than the parent task authorizes.';

export function makeServer(manager, {desktop = false, desktopQueue = false} = {}) {
  const desktopInstructions = 'Codex desktop compatibility mode: native completion callbacks are disabled. After dispatch, do independent work, then keep one dsh_wait without seconds pending. Do not end the turn expecting automatic wakeup. If the client times out or disconnects, retain the agent ID and retrieve the result with dsh_wait; do not restart the task. Validate finish_reason and artifacts. DSH permissions remain independent: never grant broader access than the user authorized.';
  const isolationInstructions = isolationEnabled(manager.config) ? ' Workspace isolation mode: git-worktree (strict). Exact MCP _meta.threadId is required; clean Git worktrees only. Source files are not modified. Worktrees are not an OS sandbox.' : ' Workspace mode: shared main cwd. Pass the calling Codex conversation current absolute working directory as cwd; do not substitute the bridge installation directory or a global default. New agents have separate session IDs and conversation histories but use the supplied directory directly, including non-Git and dirty projects. There is no file isolation or automatic conflict protection: different agents/conversations using the same cwd can affect the same files. Coordinate writes, avoid concurrent edits to the same files, inspect current contents before edits, and preserve user changes. Existing isolated agents retain their original workspaces.';

  const server=new McpServer({name:'dsh-subagent-mcp',version:bridgeVersion},{capabilities:{experimental:{codecangBridge:{version:bridgeVersion},codecangCallbackQueue:{version:1},codecangChildApprovals:{version:1}}},instructions: (desktop && !desktopQueue ? desktopInstructions : instructions) + isolationInstructions});
  const id={agent_id:z.string().min(1)};
  const permission=z.enum(['read-only','workspace-write','danger-full-access']).optional();
  const observe=async id=>{
    const a=manager.get(id);if(a.external)return manager.external.status(id);
    const pending=manager.parentRequests.get(id);
    return pending&&pending.generationId===a.callback_generation?{...a,pending_parent_message_id:pending.messageId}:a;
  };
  const register=(name,description,schema,fn,readOnlyHint=false)=>{
    if (desktop && !desktopQueue && ['dsh_watch', 'dsh_unwatch'].includes(name)) return;
    if (desktop && !desktopQueue) description = description
      .replace('In Codex, call dsh_watch after dispatch; its default turn/start.toolOutput delivery wakes an idle parent.', 'Use dsh_wait for completion; automatic parent wakeup is unavailable in desktop mode.')
      .replace('In Codex, call dsh_watch for this turn; default delivery is turn/start.toolOutput.', 'Use dsh_wait for completion in desktop mode.');
    return server.registerTool(name,{description,inputSchema:schema,annotations:{readOnlyHint,destructiveHint:!readOnlyHint,openWorldHint:true}},async (args,extra)=>{
    try {
      if (name === 'dsh_attach' && isolationEnabled(manager.config)) throw new Error('External Web sessions cannot be moved into an isolated checkout. Start a new isolated bridge agent instead; the existing session and its files were not changed.');
      if (!readOnlyHint && args.agent_id) manager.assertOwner(args.agent_id,extra?._meta?.threadId);
      return {content:[{type:'text',text:JSON.stringify(present(await fn(args,extra)))}]};
    }
    catch(e){return {isError:true,content:[{type:'text',text:e.message}]};}
  });
  };
  register('dsh_watch','Register one native Codex completion callback after dsh_start or dsh_followup. Uses the calling parent from MCP metadata, runs outside the child sandbox, and returns a watching receipt. Retain the receipt and do independent work if available; otherwise end the current response in the final channel immediately. Keep no sleep or wait tool running. Completion wakes the idle parent as dsh_completion. Do not also run the callback script for this turn.',id,(a,extra)=>{return watchFromMcp(a.agent_id,extra,{record:manager.get(a.agent_id),queueRequired:desktopQueue});});
  register('dsh_unwatch','Cancel this parent\'s registered callback before interrupting its DSH task. output_dir is the directory containing result_path from dsh_watch.',{...id,output_dir:z.string().min(1)},(a,extra)=>unwatchFromMcp(a.agent_id,a.output_dir,extra));
  register('dsh_start','Start an independent DSH agent asynchronously. Returns an agent ID immediately. In Codex, call dsh_watch after dispatch; its default turn/start.toolOutput delivery wakes an idle parent. Read the current dsh-subagent skill before delegation; it supersedes earlier polling or queue workflows. Set cwd explicitly; sessions are grouped under that workspace. Default preset standard, including automatic context compaction. Omit permission to use the configured default (workspace-write if unset); read-only enforces a sandbox. danger-full-access needs explicit task authorization. name is the session title shown in DSH Web; give a short descriptive name (defaults to the first line of task).',{
    task:z.string().min(1),cwd:z.string(),name:z.string().optional(),
    model:z.string().optional(),provider:z.string().optional(),effort:z.string().optional(),preset:z.string().min(1).optional(),
    permission,legacy:z.boolean().default(false),
  },(a,extra)=>manager.start(a,{threadId:extra?._meta?.threadId,queue:extra?._meta?.dshQueue}).then(value=>a.legacy?value:receipt(value,'start')));
  register('dsh_attach','Connect to an existing ordinary DSH Web session without creating or restarting it. Keeps its preset and permissions. Supply the exact session ID and authenticated Web launch URL. Credentials are stored privately and omitted from results.',{
    session_id:z.string().min(1),web_url:z.string().url(),
  },a=>manager.serial(a.session_id,()=>manager.external.attach(a)).then(value=>status(value)));
  register('dsh_send','Send to an attached external Web session, including while busy. Queue waits for the next turn; steer delivers at the next step. Preserves the current task and session permissions.',{
    ...id,task:z.string().min(1),mode:z.enum(['queue','steer']).default('queue'),
  },a=>manager.serial(a.agent_id,()=>{
    if(!manager.get(a.agent_id).external)throw new Error('dsh_send requires an attached external Web session; use dsh_followup for bridge agents');
    return manager.external.send(a.agent_id,a.task,a.mode).then(value=>receipt(value,'send'));
  }));
  register('dsh_status','Read compact lifecycle status. Use include_usage for cumulative model usage receipts, or legacy for the full state.',{...id,legacy:z.boolean().default(false),include_usage:z.boolean().default(false),run_parent_thread_id:z.string().max(256).optional()},async a=>{
    const agent=await observe(a.agent_id),result=status(agent,{full:a.legacy});
    if(a.run_parent_thread_id&&agent.parent_thread_id===a.run_parent_thread_id)result.runs=recentRuns(manager.journal.runHistory.read(manager.db,a.agent_id),agent);
    if(a.include_usage)result.usage=(await import('./usage.mjs')).readAgentUsage(manager.db,a.agent_id);
    return result;
  },true);
  register('dsh_list','List persistent DSH agents, active ones first and then by most recent activity, capped at limit rows and max_chars of text, whichever comes first. The response reports total stored, matched when a filter ran, and how many rows it omitted. Narrow with status, cwd or match (a substring of name or cwd, or an agent_id prefix) to find an older agent instead of raising limit. legacy:true returns the complete per-agent record, which runs several thousand characters per row and so fills the budget in a couple of rows.',{
    limit:z.number().int().min(1).max(200).default(20),
    status:z.enum(['starting','running','interrupting','idle','completed','interrupted','error','context_exhausted','closed']).optional(),
    cwd:z.string().optional(),match:z.string().optional(),
    max_chars:z.number().int().min(256).max(100000).default(12000),legacy:z.boolean().default(false),
  },async a=>list(manager.list(),{full:a.legacy,limit:a.limit,maxChars:a.max_chars,state:a.status,cwd:a.cwd,match:a.match}),true);
  register('dsh_events','Read completed root-turn final answers after a cursor (assistant/final). Intermediate text is excluded by default. Prefer dsh_wait without seconds for completion instead of polling. Set include_progress:true for assistant progress and include_descendants:true to also expose child progress/tools. Tool events are summaries only when include_tool_events:true; pass event_id to read one tool event in full. max_chars is a response budget. If a large event is split, pass continuation_cursor as after to resume without loss or duplication. The GUI can request direction:backward for the most recent task, then before for preceding events.',{...id,after:z.union([z.number().int().nonnegative(),z.string().min(1)]).default(0),direction:z.literal('backward').optional(),before:z.number().int().positive().optional(),include_task_history:z.boolean().default(false),limit:z.number().int().min(1).max(100).default(30),max_chars:z.number().int().min(256).max(100000).default(12000),include_progress:z.boolean().default(false),include_descendants:z.boolean().default(false),include_tool_events:z.boolean().default(false),event_id:z.number().int().positive().optional()},async a=>{
    if(a.direction==='backward')return manager.historyEvents(a.agent_id,a.before,a.limit,{maxChars:a.max_chars});
    await observe(a.agent_id);
    return manager.publicEvents(a.agent_id,a.after,a.limit,{maxChars:a.max_chars,includeProgress:a.include_progress,includeDescendants:a.include_descendants,includeToolEvents:a.include_tool_events,eventId:a.event_id,includeTaskHistory:a.include_task_history});
  },true);
  register('dsh_rename','Set the name of an agent and its DSH session title, as shown in DSH Web.',{...id,name:z.string().min(1).max(120)},a=>manager.rename(a.agent_id,a.name).then(value=>status(value)));
  register('dsh_followup','Continue an idle DSH agent in its original session. Omit permission to retain the existing permission. Only the owning parent may explicitly change permission on its persisted managed session; danger-full-access requires explicit user authorization. Wait for busy agents to finish. In Codex, call dsh_watch for this turn; default delivery is turn/start.toolOutput.',{...id,task:z.string().min(1),permission,legacy:z.boolean().default(false)},async(a,extra)=>{
    const value=await manager.followup(a.agent_id,a.task,{threadId:extra?._meta?.threadId,queue:extra?._meta?.dshQueue,permission:a.permission});
    if(a.legacy)return value;
    const result=receipt(value,'followup');
    if(a.permission!==undefined)result.permission=value.permission;
    return result;
  });
  register('dsh_reply','Reply to an explicit message from a waiting DSH child in this same parent conversation. Use its exact message_id. The same reply can safely be retried.',{...id,message_id:z.string().uuid(),text:z.string().min(1).max(8000)},(a,extra)=>manager.reply(a.agent_id,a.message_id,a.text,extra?._meta?.threadId));
  register('dsh_interrupt','Cancel current execution and queued input; return only after DSH reaches idle. Keeps conversation and any files already changed.',{...id,legacy:z.boolean().default(false)},a=>manager.interrupt(a.agent_id).then(value=>a.legacy?value:status(value)));
  register('dsh_close','Release an agent runtime and mark it closed. For external Web sessions, only detach the bridge observer; the Web session keeps running. Retains history and files.',{...id,legacy:z.boolean().default(false)},a=>manager.close(a.agent_id).then(value=>a.legacy?value:status(value)));
  register('dsh_release','Release an idle bridge runtime while preserving its status, history and ability to follow up. Active tasks are left running.',id,a=>manager.release(a.agent_id));
  register('dsh_wait','Await completion or an explicit child question with no timeout by default. When wait_outcome is parent_message, answer it with dsh_reply, then resume waiting. A completed settled response contains the final answer and no streaming partial text; repeated calls return the same result. Use legacy:true for the old complete state payload.',{...id,seconds:z.number().min(0).max(2147483.647).optional(),legacy:z.boolean().default(false)},async(a,extra)=>{await observe(a.agent_id);return manager.wait(a.agent_id,a.seconds,extra.signal,{parent:extra?._meta?.threadId}).then(value=>projectWait(value,{full:a.legacy}));},true);
  return server;
}

export async function main(){
  if(!process.argv.includes('--daemon')) return (await import('./stdio-proxy.mjs')).stdioProxy();
  privateDirectory(state);
  const defaultSocket=join(state,'server.sock');
  let socketPath=readJson(join(state,'endpoint.json'))?.socket || defaultSocket;
  // A live socket belongs to another daemon; never unlink it.
  if(process.platform!=='win32' && existsSync(socketPath)) {
    const live=await new Promise(resolve=>{const s=net.connect(socketPath);s.once('connect',()=>{s.destroy();resolve(true);});s.once('error',e=>{if(e.code==='ECONNREFUSED'||e.code==='ENOENT')resolve(false);else{console.error(e);resolve(true);}});});
    if(live)throw new Error('DSH subagent daemon already running');
    unlinkSync(socketPath);
    if(socketPath!==defaultSocket)rmdirSync(dirname(socketPath));
  }
  const lockPath=join(state,'daemon.lock');
  if(existsSync(lockPath)) {
    const owner=readJson(lockPath);
    let alive=true;
    try {process.kill(owner.pid,0);} catch(error) {if(error.code==='ESRCH')alive=false;else throw error;}
    if(alive)throw new Error('DSH subagent daemon already starting or running');
    unlinkSync(lockPath);
  }
  const lock=openSync(lockPath,'wx',0o600);
  writeFileSync(lock,JSON.stringify({pid:process.pid}));closeSync(lock);
  // macOS limits Unix socket paths to roughly 100 bytes. Long usernames,
  // Unicode paths and custom state directories need a short private endpoint.
  if(process.platform!=='win32'&&Buffer.byteLength(defaultSocket)>96) {
    const directory=privateDirectory(mkdtempSync(join(temporaryDirectory(),'dsh-ipc-')));
    socketPath=join(directory,'server.sock');
  } else socketPath=defaultSocket;
  let manager;
  try {manager=new Manager(runtimeConfig(state));manager.config.providerSources?.markActive();} catch(error) {unlinkSync(lockPath);throw error;}
  const token=process.platform==='win32'?randomBytes(32).toString('hex'):null;
  let http;
  const connections=new Set();
  const listener=net.createServer(socket=>{
    let buffer=Buffer.alloc(0),authenticated=!token;
    socket.on('error',()=>{});
    socket.setTimeout(10000,()=>socket.destroy());
    const header=chunk=>{
      buffer=Buffer.concat([buffer,chunk]);
      let end=buffer.indexOf(10);
      if(end<0)return;
      if(!authenticated) {
        try {if(JSON.parse(buffer.subarray(0,end)).authenticate!==token){socket.destroy();return;}}
        catch {socket.destroy();return;}
        authenticated=true;buffer=buffer.subarray(end+1);end=buffer.indexOf(10);
        if(end<0)return;
      }
      socket.pause();socket.removeListener('data',header);socket.setTimeout(0);
      let first;try {first=JSON.parse(buffer.subarray(0,end));}catch{socket.destroy();return;}
      if(first.bridge_control) {
        const active=manager.list().filter(a=>!a.external&&['starting','running','interrupting'].includes(a.status));
        if(first.bridge_control==='codex-daemon-start') {
          import('./codex-host.mjs').then(({bootstrapWindowsCodex})=>bootstrapWindowsCodex(socket,first,installation()))
            .catch(error=>socket.end(JSON.stringify({error:error.message})+'\n'));
          socket.resume();
        }
        else if(first.bridge_control==='status')socket.end(JSON.stringify(http?{pid:process.pid,active:active.map(a=>({id:a.id,name:a.name,status:a.status})),runtimes:[...manager.live].map(([id,rt])=>({id,pid:rt.child?.pid,status:manager.get(id).status})),connections:connections.size,http:http.stats(),observers:manager.eventNames().filter(name=>String(name).startsWith('state:')).reduce((sum,name)=>sum+manager.listenerCount(name),0),version:bridgeVersion}:{error:'The HTTP MCP listener is still starting.'})+'\n');
        else if(first.bridge_control==='stop') {
          if(active.length&&!first.force)socket.end(JSON.stringify({error:'Active DSH tasks are running. Finish them first, or use stop --force to interrupt them.'})+'\n');
          else socket.end('{"stopping":true}\n',()=>{stop().catch(console.error);});
        } else socket.end('{"error":"Unknown bridge control action"}\n');
        return;
      }
      const input=new PassThrough();
      const server=makeServer(manager, {desktop:first.method==='initialize'&&['desktop','desktop-queue'].includes(first.params?._meta?.dshClientProfile),desktopQueue:first.method==='initialize'&&first.params?._meta?.dshClientProfile==='desktop-queue'});connections.add(server);
      socket.on('close',()=>{input.end();connections.delete(server);server.close().catch(()=>{});});
      server.connect(new StdioServerTransport(input,socket)).then(()=>{
        input.write(buffer);socket.pipe(input);socket.resume();
      }).catch(e=>{console.error(e);socket.destroy();});
    };
    socket.on('data',header);
  });
  await new Promise((resolve,reject)=>{
    listener.once('error',reject);
    listener.listen(token?{host:'127.0.0.1',port:0}:socketPath,resolve);
  }).catch(async error=>{unlinkSync(lockPath);await manager.shutdown();throw error;});
  if(token)writeJson(join(state,'endpoint.json'),{port:listener.address().port,token});
  else {chmodSync(socketPath,0o600);if(socketPath!==defaultSocket)writeJson(join(state,'endpoint.json'),{socket:socketPath});}
  try {http=await startHttpMcp(state,()=>makeServer(manager));}
  catch(error) {
    listener.close();await manager.shutdown();
    for(const path of [socketPath,join(state,'endpoint.json'),lockPath])if(existsSync(path))unlinkSync(path);
    throw error;
  }
  console.error('DSH subagent daemon ready');
  let stopping=false;
  async function stop(){if(stopping)return;stopping=true;listener.close();await http.close();await Promise.allSettled([...connections].map(s=>s.close()));await manager.shutdown();for(const path of [socketPath,join(state,'endpoint.json'),lockPath])if(existsSync(path))unlinkSync(path);if(process.platform!=='win32'&&socketPath!==defaultSocket)rmdirSync(dirname(socketPath));process.exit(0);}
  process.on('SIGTERM',stop);process.on('SIGINT',stop);
}
if(process.argv[1]===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e);process.exitCode=1;});
