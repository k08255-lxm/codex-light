import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {legacyDesktopInstallation,smallFile} from './dsh-default-migration.mjs';
import {isolatedWslEnvironment} from './wsl-runtime.mjs';
import {modelSelection,permissionSelection} from '../components/dsh-bridge/src/model-defaults.mjs';

const manual='模型未能完成可验证的审批，请手动确认。';
const clean=(value,max)=>typeof value==='string'&&value.trim()!==''&&value.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\[已隐藏\]|…（已截断）/.test(value);
const absolute=value=>clean(value,4096)&&!/[\r\n]/.test(value)&&(/^[A-Za-z]:[\\/]/.test(value)||value.startsWith('/')&&!value.startsWith('//'));
function reviewData({tool,command,reason,cwd,task,permission,rootEvidence,reviewAction}){
  if(!clean(tool,256)||!absolute(cwd)||
    (reason!=null&&reason!==''&&!clean(reason,4096)))throw Error();
  let userAuthorization;
  if(typeof rootEvidence==='string'){
    if(!clean(rootEvidence,12000))throw Error();
    userAuthorization=rootEvidence;
  }else if(rootEvidence!==undefined){
    const rows=rootEvidence?.messages;
    if(!Array.isArray(rows)||!rows.length||rows.length>64||rows.some(row=>row?.role!=='user'||!clean(row.text,12000)))throw Error();
    userAuthorization=rows.map(row=>row.text).join('\n');
  }else throw Error();
  if(!clean(task,12000)||!clean(userAuthorization,12000))throw Error();
  permissionSelection(permission);
  if(typeof command!=='string'&&!(command&&typeof command==='object'))throw Error();
  if(typeof command==='string'?!clean(command,12000):!Object.keys(command).length)throw Error();
  const a=reviewAction;
  if(!a||a.tool!==tool||!['pwsh','bash'].includes(tool)||!clean(a.command,6000)||a.command!==command||
    !absolute(a.workdir)||!['workspace-write','danger-full-access'].includes(a.requestedPermission))throw Error();
  const context={tool,command,reason:reason??'',cwd,task,permission,userAuthorization,workdir:a.workdir,
    requestedPermission:a.requestedPermission,incompleteUserHistory:rootEvidence?.missingUserInstructions===true};
  if(a.requestedPermission==='workspace-write'){
    if(!Array.isArray(a.writableRoots)||!a.writableRoots.length||a.writableRoots.some(dir=>!absolute(dir)))throw Error();
    context.writableRoots=a.writableRoots;
  }
  const json=JSON.stringify(context);
  if(json.length>20000)throw Error();
  return context;
}
async function launchFor(bundle,registration){
  const packed=await bundle.bundled();
  if(!packed.available||!packed.dependenciesReady)throw Error();
  if(bundle.candidate&&bundle.runtime){
    if(registration&&!await bundle.owns(registration))throw Error();
    const c=bundle.candidate,probe=await bundle.probe(registration?.env?.DSH_CLI??bundle.lastProbe?.executablePath??'');
    const configDir=path.posix.join(c.home,'.local/share/codecang/dsh-native/config');
    if(probe.configDir!==configDir||!probe.node.startsWith('/')||!probe.root.startsWith('/'))throw Error();
    return {command:bundle.runtime.command,args:['--distribution',c.distribution,'--user',c.user,'--cd',c.home,'--exec',
      '/bin/sh','-lc','exec /usr/bin/env -u NODE_OPTIONS -u NODE_PATH "$@"','codecang-dsh-review',probe.node,
      '--conditions=import',path.posix.join(probe.root,'src/model-review-helper.mjs')],
      env:isolatedWslEnvironment(bundle.runtime.env),configDir,mode:'native-wsl'};
  }
  const windows=bundle.mode==='windows'?bundle.bundle:bundle;
  const legacy=registration&&!bundle.candidate?legacyDesktopInstallation(registration):null;
  if(registration&&!legacy&&!await bundle.owns(registration))throw Error();
  const configDir=legacy?.configDir??windows.configDir;
  const record=JSON.parse(smallFile(path.join(configDir,'installation.json')));
  if(!legacy&&(record.owner!=='codex-light'||path.resolve(record.root)!==windows.root))throw Error();
  const command=windows.executable(legacy?.executablePath??record.env?.DSH_DESKTOP_EXECUTABLE);
  if(!command)throw Error();
  const env={...windows.env,ELECTRON_RUN_AS_NODE:'1'};
  for(const key of Object.keys(env))if(['NODE_OPTIONS','NODE_PATH'].includes(key.toUpperCase()))delete env[key];
  return {command,args:['--expose-internals','--conditions=import',path.join(windows.root,'src/model-review-helper.mjs')],env,configDir,mode:'windows'};
}
function whileActive(promise,signal){
  return new Promise((resolve,reject)=>{
    signal.throwIfAborted();
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}
function run(launch,payload,signal){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const child=spawn(launch.command,launch.args,{shell:false,windowsHide:true,env:launch.env,stdio:['pipe','pipe','ignore'],signal});
    const chunks=[];let length=0;
    child.on('error',reject);
    child.stdout.on('data',chunk=>{
      length+=chunk.length;
      if(length>8192){child.kill();return;}
      chunks.push(chunk);
    });
    child.on('close',code=>{
      if(code!==0||length>8192||signal.aborted){reject(Error());return;}
      try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{reject(Error());}
    });
    child.stdin.on('error',()=>{child.kill();});
    child.stdin.write(JSON.stringify({...payload,configDir:launch.configDir,mode:launch.mode})+'\n');
  });
}
// Server-only. The caller supplies the stored owner task and route, binds the
// result to its pending request, and consumes a successful decision exactly once.
export async function reviewDshModel(bundle,options={}){
  const reviewId=randomUUID(),requestId=options.requestId??reviewId;
  let identity={reviewId},deadline;
  try{
    const {provider,model,registration,sourceRevision}=options;
    if(!clean(requestId,256)||!modelSelection({provider,model})?.provider)throw Error();
    identity={requestId,reviewId,provider,model};
    const context=reviewData(options);
    const timeoutMs=options.timeoutMs??35000;
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)throw Error();
    deadline=AbortSignal.timeout(timeoutMs);
    const signal=options.signal?AbortSignal.any([deadline,options.signal]):deadline;
    signal.throwIfAborted();
    const launch=await whileActive(launchFor(bundle,registration),signal);
    const result=await run(launch,{provider,model,requestId:reviewId,context,sourceRevision,timeoutMs},signal);
    if(signal.aborted||result.requestId!==reviewId||result.provider!==provider||result.model!==model||
      !['allow','deny','undetermined'].includes(result.outcome)||!clean(result.rationale,600))throw Error();
    return {...identity,outcome:result.outcome,rationale:result.rationale};
  }catch{return {...identity,outcome:'undetermined',rationale:options.signal?.aborted?'审批请求已取消，请手动确认。':
    deadline?.aborted?'模型审批超时，请手动确认。':manual};}
}
