import {execFile} from 'node:child_process';
import {access, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {APP_SERVER_ARGS} from './rpc.mjs';

const files=fileURLToPath(new URL('./windows-mcp/',import.meta.url));
const run=promisify(execFile);
export const windowsMcpServer='codecang_windows';
const tools='ControlStatus,DisplayInventory,Snapshot,Screenshot,App,Click,Move,Type,Scroll,Shortcut,Wait,WaitFor';
const python=dir=>path.join(dir,'venv','Scripts','python.exe');
const version='0.9.1';

// Windows-MCP keeps a lease between calls. Return it even when the model
// finishes its response without issuing the final ControlStatus(release=true).
export function releaseWindowsMcpOnCompletion(rpc,onError){
 const used=new Set();
 rpc.on('event',({method,params})=>{
  if(method==='bridge/status'&&params?.connected===false){used.clear();return;}
  if(method==='item/started'&&params?.item?.type==='mcpToolCall'&&params.item.server===windowsMcpServer&&params.turnId)
   used.add(params.turnId);
  if(!['turn/completed','turn/interrupted'].includes(method)||!used.delete(params?.turn?.id??params?.turnId))return;
  void rpc.call('mcpServer/tool/call',{threadId:params.threadId,server:windowsMcpServer,tool:'ControlStatus',arguments:{release:true}})
   .then(result=>{if(result?.isError)throw new Error('release failed');}).catch(onError);
 });
}

async function install(dir){
 const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 try{
  await run(shell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(files,'install.ps1'),'-Destination',dir],
   {cwd:dir,windowsHide:true,timeout:600000,maxBuffer:4*1024*1024});
 }catch(error){
  const stage=['uv checksum mismatch','Python installation failed','Windows-MCP dependency installation failed','Windows-MCP verification failed'].find(s=>error.stderr?.includes(s));
  throw new Error('Windows-MCP 安装失败。'+(stage||'请检查下载连接、可用磁盘空间和 Windows 执行策略后重试。'));
 }
}

async function exists(file){
 try{await access(file);return true;}
 catch(error){if(error.code==='ENOENT')return false;throw error;}
}

export async function openWindowsMcp(root,{installRuntime=install}={}){
 const file=path.join(root,'provider.json');
 let enabled=true,legacy=null,invalid=false;
 try{
  const value=JSON.parse(await readFile(file,'utf8'));
  if(typeof value?.enabled==='boolean')enabled=value.enabled;
  else if(!['official','windows-mcp'].includes(value?.provider))throw new Error('无法识别电脑控制设置');
  if(value.runtime!=null){
   if(typeof value.runtime!=='string'||!/^runtime-[A-Za-z0-9]{6}$/.test(value.runtime))throw new Error('无效的组件目录');
   const dir=path.join(root,value.runtime);
   if(await exists(python(dir))&&await exists(path.join(dir,'venv','Lib','site-packages','windows_mcp-'+version+'.dist-info','METADATA')))legacy=value.runtime;
  }
 }catch(error){if(error.code!=='ENOENT'){invalid=true;enabled=false;}}
 const active=enabled,dir=path.join(root,legacy||'windows-mcp-'+version);
 const marker=path.join(dir,'installed');
 let task=null,phase='checking',detail='',saving=false;
 const installed=async()=>!!legacy||await exists(marker)&&await exists(python(dir));
 function state(){
  if(invalid)return 'settingsError';
  if(enabled&&(task||phase==='installFailed'))return phase;
  if(enabled!==active)return 'restart';
  return active?phase:'disabled';
 }
 async function prepare(reload,force){
  let needsReload=force;
  try{
   if(!await installed()){
    phase='installing';
    await mkdir(dir,{recursive:true});
    await installRuntime(dir);
    if(!await exists(marker)||!await exists(python(dir)))throw new Error('Windows-MCP 安装未完成，请重试安装。');
    needsReload=true;
   }
  }catch(error){phase='installFailed';detail=error.message;return;}
  try{
   if(needsReload&&enabled&&active){phase='connecting';await reload();}
   phase='installed';
  }catch{phase='connectionFailed';}
 }
 return {
  active,
  prepare(reload,{retry=false}={}){
   if(!enabled||invalid)return Promise.resolve();
   if(!task){
    detail='';phase='checking';
    task=prepare(reload,retry).finally(()=>{task=null;});
   }
   return task;
  },
  async status(rpc){
   const result={enabled,active,state:state(),detail,installed:await installed()};
   if(result.state!=='installed')return result;
   if(!rpc.connected)return {...result,state:'engineOffline'};
   let cursor=null;
   try{
    do{
     const page=await rpc.call('mcpServerStatus/list',{limit:100,detail:'toolsAndAuthOnly',cursor});
     const tools=page.data?.find(row=>row.name===windowsMcpServer)?.tools;
     if(tools?.ControlStatus&&tools.Click)return {...result,state:'ready'};
     cursor=page.nextCursor;
    }while(cursor);
   }catch{return {...result,state:'connectionFailed'};}
   return {...result,state:'connectionFailed'};
  },
  async setEnabled(next){
   if(typeof next!=='boolean'||saving)throw new Error('无法保存电脑控制开关，请重试。');
   saving=true;
   const temp=path.join(root,randomUUID()+'.tmp');
   try{
    await mkdir(root,{recursive:true});
    await writeFile(temp,JSON.stringify({enabled:next,runtime:legacy}),{encoding:'utf8',flag:'wx'});
    await rename(temp,file);enabled=next;invalid=false;
   }finally{saving=false;await rm(temp,{force:true});}
  },
  launch(base){
   const args=[...(base.args??APP_SERVER_ARGS)];
   const set=(key,value)=>args.push('-c',key+'='+JSON.stringify(value));
   set('features.computer_use',false);
   for(const name of ['computer-use','unified-computer-use'])set('plugins.'+name+'@openai-bundled.enabled',false);
   const server='mcp_servers.'+windowsMcpServer+'.';
   set(server+'enabled',active);
   set(server+'command',python(dir));
   set(server+'cwd',dir);
   const entry=legacy?['-m','windows_mcp']:[path.join(files,'serve.py')];
   set(server+'args',['-I',...entry,'serve','--transport','stdio','--config',path.join(files,'config.toml'),'--control','--control-policy','strict','--language','zh-CN','--tools',tools]);
   set(server+'env.ANONYMIZED_TELEMETRY','false');
   set(server+'startup_timeout_sec',60);
   return {...base,args};
  }
 };
}
