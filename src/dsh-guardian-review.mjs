import {createHash} from 'node:crypto';
import path from 'node:path';
import {dshReviewSource,dshReviewThreads} from './dsh-review-threads.mjs';

const undetermined=rationale=>({outcome:'undetermined',rationale});
const marked=/\[已隐藏\]|…（已截断）/;
const credential=/\b(?:Bearer\s+[\w.\/=+-]{12,}|(?:sk-|ghp_)[\w-]{10,})|\b(?:api[_-]?key|password|access[_-]?token)\s*["']?\s*[:=]\s*["']?[^\s,'"]{6,}/i;
const legacyMissingCall='expected a final plaintext exec_command, apply_patch, request_permissions, or MCP call';
const knownProtocols=new WeakMap();
const message=(role,text)=>({type:'message',role,content:[{type:role==='user'?'input_text':'output_text',text}]});
const completeText=(text,max)=>typeof text==='string' && !!text.trim() && text.length<=max && !text.includes('\0') && !marked.test(text) && !credential.test(text);
const pathDialect=value=>typeof value==='string' && (/^[A-Za-z]:[\\/]/.test(value)?path.win32:value.startsWith('/')&&!value.startsWith('//')?path.posix:null);
function absolute(value) {
  return completeText(value,4096) && !!pathDialect(value) && !/[\r\n]/.test(value);
}
function verifiedEvidence(evidence) {
  if (!Array.isArray(evidence?.messages) || !evidence.messages.length || evidence.messages.length>64 ||
      typeof evidence.missingUserInstructions!=='boolean' || typeof evidence.missingAssistantContext!=='boolean') return null;
  if (!evidence.messages.every(m=>m?.role==='user' && completeText(m.text,32000)) ||
      evidence.messages.reduce((count,m)=>count+m.text.length,0)>48000) return null;
  return {messages:evidence.messages.map(({text})=>({role:'user',text})),
    missingUserInstructions:evidence.missingUserInstructions,missingAssistantContext:evidence.missingAssistantContext};
}

function recordedCommand(request) {
  const action=request.reviewAction;
  if (!['bash','pwsh'].includes(action?.tool) || request.tool!==action.tool ||
      !completeText(action.command,16000) || !absolute(action.workdir) || !absolute(request.cwd) ||
      pathDialect(action.workdir)!==pathDialect(request.cwd) || !completeText(request.reason,4096) ||
      !completeText(request.requestId,256)) return null;
  const args={cmd:action.command,workdir:action.workdir,shell:action.tool,justification:request.reason};
  if (action.requestedPermission==='danger-full-access') args.sandbox_permissions='require_escalated';
  else if (action.requestedPermission==='workspace-write' && Array.isArray(action.writableRoots) && action.writableRoots.length &&
      action.writableRoots.every(root=>absolute(root)&&pathDialect(root)===pathDialect(request.cwd))) {
    args.sandbox_permissions='with_additional_permissions';
    args.additional_permissions={file_system:{write:action.writableRoots}};
  } else return null;
  const identity=[request.account,request.threadId,request.turnId,request.taskId,request.generationId,request.requestId,args];
  const callId='dsh-'+createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return {type:'function_call',name:'exec_command',call_id:callId,arguments:JSON.stringify(args)};
}

function checkedVerdict(result,callId,evidenceSource) {
  const assessment=result?.assessment;
  if (result?.callId!==callId || (evidenceSource==='root-evidence' && result.usedRootEvidence!==true) ||
      (evidenceSource==='guardian-v3-history' && result.usedRootEvidence===true) ||
      !['allow','deny'].includes(assessment?.outcome) || !['low','medium','high','critical'].includes(assessment.riskLevel) ||
      !['unknown','low','medium','high'].includes(assessment.userAuthorization) || typeof assessment.rationale!=='string')
    return undetermined('Codex 未确认本次操作及其授权证据，需要人工审批。');
  return {outcome:assessment.outcome,rationale:assessment.rationale.slice(0,4096),callId,
    riskLevel:assessment.riskLevel,userAuthorization:assessment.userAuthorization,
    evidenceSource};
}

// Both protocol generations reject this request on a fresh, empty thread
// before inference. This also detects older servers that silently ignore new fields.
async function legacyProtocol(rpc,threadId) {
  const cached=knownProtocols.get(rpc);
  if (rpc.version && cached?.version===rpc.version) return cached.legacy;
  try { await rpc.call('thread/guardianReview',{threadId}); }
  catch (error) {
    if (error.code!==-32600) throw error;
    const legacy=error.message===legacyMissingCall;
    if (!legacy && !/missing field .toolCall./.test(error.message)) throw error;
    if (rpc.version) knownProtocols.set(rpc,{version:rpc.version,legacy});
    return legacy;
  }
  throw Error('Unrecognized Guardian protocol');
}

/** Assess a single recorded action on an idle, read-only Codex thread. No turn or tool is executed. */
export async function reviewWithCodexGuardian(rpc,request) {
  const toolCall=recordedCommand(request);
  if (!toolCall) return undetermined('此操作的工具、参数或实际权限范围无法完整交给 Codex 审查，需要人工审批。');
  if (request.task && !completeText(request.task,32000)) return undetermined('DSH 工作说明不完整，需要人工审批。');
  const openedThreads=[];
  const privateThreads=dshReviewThreads(rpc);
  async function open(temporary) {
    request.signal?.throwIfAborted();
    const opened=await rpc.call('thread/start',{cwd:request.cwd,ephemeral:temporary,...(temporary?{}:{historyMode:'paginated'}),
      sandbox:'read-only',approvalPolicy:'on-request',approvalsReviewer:'user',threadSource:dshReviewSource,
      config:{'features.hooks':false}});
    const id=opened?.thread?.id;
    if (!id || id===request.threadId || opened.thread.ephemeral!==temporary || opened.thread.threadSource!==dshReviewSource)
      throw Error('Unverified review thread');
    openedThreads.push({id,temporary});
    privateThreads.register(opened.thread);
    const dialect=pathDialect(request.cwd);
    if (opened.sandbox?.type!=='readOnly' || !absolute(opened.cwd) || pathDialect(opened.cwd)!==dialect ||
      dialect.relative(request.cwd,opened.cwd)!=='') throw Error('Review environment differs from DSH');
    return id;
  }
  try {
    request.signal?.throwIfAborted();
    // Bridge wakeups also appear as userMessage in Codex history. Only an
    // instruction captured at the verified human send boundary establishes consent.
    const evidence=verifiedEvidence(request.rootEvidence);
    if (!evidence) return undetermined('缺少本轮原始用户指令，需要人工审批。');
    request.signal?.throwIfAborted();
    let reviewThread=await open(true);
    request.signal?.throwIfAborted();
    const legacy=await legacyProtocol(rpc,reviewThread);
    const worker=request.task?[message('assistant',request.task)]:[];
    const history=[...evidence.messages.map(m=>message('user',m.text)),...worker];
    const items=legacy?[...history,toolCall]:worker;
    request.signal?.throwIfAborted();
    if (items.length) await rpc.call('thread/inject_items',{threadId:reviewThread,items});
    request.signal?.throwIfAborted();
    let result,evidenceSource=legacy?'isolated-transcript':'root-evidence';
    try {
      result=await rpc.call('thread/guardianReview',{threadId:reviewThread,...(legacy?{}:{toolCall,rootEvidence:evidence})});
    } catch (error) {
      // V3 routes the captured history on a fresh durable root instead. This
      // validation error precedes model inference. Never repeat a sent assessment.
      if (legacy || error.code!==-32600 || error.message!=='Guardian V3 recorded review does not support rootEvidence') throw error;
      reviewThread=await open(false);
      request.signal?.throwIfAborted();
      await rpc.call('thread/inject_items',{threadId:reviewThread,items:history});
      request.signal?.throwIfAborted();
      result=await rpc.call('thread/guardianReview',{threadId:reviewThread,toolCall});
      evidenceSource='guardian-v3-history';
    }
    request.signal?.throwIfAborted();
    return checkedVerdict(result,toolCall.call_id,evidenceSource);
  } catch (error) {
    if (request.signal?.aborted) return undetermined('本次 DSH 审批已取消。');
    if (error.code==='RPC_TIMEOUT') return undetermined('Codex 审查超时，需要人工审批。');
    if (error.code===-32601 || /unknown variant.*guardianReview|method not found/i.test(error.message))
      return undetermined('当前 Codex 引擎未提供 Guardian 评审接口，需要人工审批。');
    return undetermined('当前 Codex 引擎、供应商或审批策略未能完成这次审查，需要人工审批。');
  } finally {
    let cleanupFailed=false;
    for (const {id,temporary} of openedThreads.reverse()) {
      await rpc.call('thread/unsubscribe',{threadId:id}).catch(()=>{});
      try {
        if (!temporary) await rpc.call('thread/delete',{threadId:id});
        privateThreads.closed(id,!temporary);
      } catch {
        cleanupFailed=true;
      }
    }
    if (cleanupFailed) return undetermined('Codex 未确认已清理本次专用审查线程，需要人工审批。');
  }
}
