import {EventEmitter} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {AccountLoginService} from './account-login.mjs';
import {prepareProviderDirectory,readProviderAuthFile} from './provider-profiles.mjs';
import {RpcClient} from './rpc.mjs';
import {wslPathToHost} from './wsl-runtime.mjs';
import {isolateProviderLaunch,officialBackend} from './provider-runtime.mjs';

// The login helper has its own credential file. Signing into a second account
// must not replace the shared CLI login or the engine serving a conversation.
export async function openProviderAuthSession({command,wslRuntime,wslCandidate,initialAuth}){
 let home,launch;
 // Login and quota reads do not need the plugin marketplace. A background
 // Git clone can otherwise retain the temporary home after the engine exits.
 const overrides=['-c','features.plugins=false','-c','features.remote_plugin=false','-c','cli_auth_credentials_store="file"','-c','model_provider="openai"',
   '-c','chatgpt_base_url='+JSON.stringify(officialBackend),'-c','openai_base_url='+JSON.stringify(officialBackend+'codex')];
 const clear=['CODEX_SQLITE_HOME','CODEX_HOME'];
 if(wslCandidate){
  const base=isolateProviderLaunch(wslRuntime.launch(wslCandidate),{wsl:true,clear});
  const dir=String(await wslRuntime.invoke(['--distribution',wslCandidate.distribution,'--user',wslCandidate.user,'--exec','mktemp','-d','/tmp/codecang-auth-XXXXXXXXXX'])).trim();
  if(!/^\/tmp\/codecang-auth-[a-zA-Z0-9]{10}$/.test(dir))throw new Error('无法确定登录临时目录');
  home=wslPathToHost(dir,wslCandidate.distribution);
  const cli=base.args.lastIndexOf('app-server')-1;
  const args=[...base.args.slice(0,cli),'CODEX_HOME='+dir,...base.args.slice(cli),...overrides];
  args[args.indexOf('--cd')+1]=dir;
  launch={...base,args};
 }else{
  home=await mkdtemp(path.join(os.tmpdir(),'codecang-auth-'));
  // Native subprocesses may outlive the RPC pipe. Their working directory must
  // not keep the short-lived credential directory locked on Windows.
  const base=isolateProviderLaunch({command,cwd:os.tmpdir()},{clear});
  launch={...base,env:{...base.env,CODEX_HOME:home},args:[...base.args,...overrides]};
 }
 const rpc=new RpcClient(launch);
 const authFile=path.join(home,'auth.json');
 const close=async()=>{try{await rpc.close();}finally{await rm(home,{recursive:true,force:true,maxRetries:3});}};
 try{
  if(!wslCandidate)await prepareProviderDirectory(home);
  if(initialAuth)await writeFile(authFile,JSON.stringify(initialAuth),{encoding:'utf8',mode:0o600,flag:'wx'});
  await rpc.start();
  return {rpc,readAuth:()=>readProviderAuthFile(authFile),close};
 }catch{
  await close();
  throw new Error('无法启动独立的 Codex 登录进程，请检查当前引擎。');
 }
}

export class ProviderLogin extends EventEmitter{
 constructor({openSession,saveAuth}){
  super();
  this.openSession=openSession;
  this.saveAuth=saveAuth;
  this.status={state:'idle',loginId:null};
 }
 snapshot(){return {...this.status};}
 publish(state,extra={}){
  this.status={state,loginId:null,...extra};
  this.emit('event',{method:'bridge/providerLogin',params:this.snapshot()});
 }
 async start(input){
  if(!input||Object.keys(input).length!==1||!['chatgpt','chatgptDeviceCode'].includes(input.type))throw new Error('请选择网页登录或设备码登录');
  if(this.closed||this.attempt)throw new Error('已有账号登录进行中，请先完成或取消');
  const attempt={};
  this.attempt=attempt;
  this.publish('starting');
  attempt.starting=this.begin(attempt,input);
  return attempt.starting;
 }
 async begin(attempt,input){
  try{
   const session=await this.openSession();
   attempt.session=session;
   if(this.closed)throw new Error('登录已停止');
   const login=attempt.login=new AccountLoginService(session.rpc);
   session.rpc.on('event',event=>{
    login.observe(event);
    if(event.method==='bridge/status'&&event.params?.connected===false)void this.finish(attempt,'failed');
   });
   login.on('event',({params})=>{
    if(params.loginId)attempt.loginId=params.loginId;
    if(['completed','failed','canceled','unknown'].includes(params.state))void this.finish(attempt,params.state);
    else if(this.attempt===attempt&&!attempt.finishing)this.publish(params.state,{loginId:params.loginId??null});
   });
   const handoff=await login.start(input);
   if(!attempt.finishing){
    attempt.timer=setTimeout(()=>void this.finish(attempt,'failed'),15*60*1000);
    attempt.timer.unref();
   }
   return handoff;
  }catch{
   await this.finish(attempt,'failed');
   throw new Error('无法开始官方授权，请检查 Codex 引擎连接后重试。');
  }
 }
 finish(attempt,state){
  if(attempt.finishing)return attempt.finishing;
  clearTimeout(attempt.timer);
  attempt.finishing=Promise.resolve().then(async()=>{
   try{
    if(state==='completed')await this.saveAuth(await attempt.session.readAuth());
   }catch{state='failed';}
   try{await attempt.login?.close();await attempt.session?.close();}
   catch{state='failed';}
   if(this.attempt!==attempt)return;
   this.attempt=null;
   this.publish(state,{loginId:attempt.loginId??null,...(state==='failed'?{error:'未能完成授权并保存账号，请重新登录。'}:{})});
  });
  return attempt.finishing;
 }
 async cancel(input){
  const attempt=this.attempt;
  if(!attempt?.login||attempt.finishing)throw new Error('当前没有可取消的登录');
  const result=await attempt.login.cancel(input);
  await attempt.finishing;
  return result;
 }
 async close(){
  this.closed=true;
  const attempt=this.attempt;
  if(attempt){await attempt.starting.catch(()=>{});await this.finish(attempt,'canceled');}
 }
}
