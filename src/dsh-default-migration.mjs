import fs from 'node:fs';
import path from 'node:path';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';

const fail=code=>Object.assign(new Error(code),{code});
export const localFilePath=value=>typeof value==='string'&&path.isAbsolute(value)&&
  !/[\x00-\x1f\x7f]/.test(value)&&!/^[/\\]{2}/.test(value)&&
  (process.platform!=='win32'||/^[A-Za-z]:[/\\]/.test(value));
const same=(left,right)=>localFilePath(left)&&localFilePath(right)&&path.relative(left,right)==='';
export function smallFile(file,max=256*1024){
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.size>max)throw fail('unsupportedExternal');
  return fs.readFileSync(file);
}
// Identify the package through its own installation record without executing external code.
export function legacyDesktopInstallation(value){
  const args=value?.args,env=value?.env,command=value?.command;
  if(typeof command!=='string'||!['node','node.exe'].includes(path.basename(command).toLowerCase())||
    (path.basename(command)!==command&&!localFilePath(command))||!Array.isArray(args)||args.length!==3||
    args[1]!=='mcp'||args[2]!=='--desktop'||!localFilePath(args[0])||!env||
    Object.keys(env).some(key=>!['DSH_SUBAGENT_CONFIG','DSH_SUBAGENT_STATE'].includes(key)))return null;
  // Codex 0.174 includes the local execution environment in effective config/read
  // responses even when the user's TOML omits it. Other environments have their own paths.
  const {environment_id,...launch}=value;
  if(environment_id!=null&&environment_id!=='local')return null;
  if(Object.entries(launch).some(([key,v])=>v!=null&&!['command','args','env','startup_timeout_sec','tool_timeout_sec','enabled','enabled_tools','disabled_tools','required','default_tools_approval_mode'].includes(key)))return null;
  const configDir=env.DSH_SUBAGENT_CONFIG,stateDir=env.DSH_SUBAGENT_STATE;
  if(!localFilePath(configDir)||!localFilePath(stateDir))return null;
  try{
    const record=smallFile(path.join(configDir,'installation.json')),installed=JSON.parse(record);
    if(typeof installed.version!=='string'||!installed.version||installed.version.length>128||
      !localFilePath(installed.root)||!same(stateDir,installed.state)||!localFilePath(installed.node)||
      !['node','node.exe'].includes(path.basename(installed.node).toLowerCase())||
      !localFilePath(installed.dsh)||!['background','task-scheduler','launchd','systemd'].includes(installed.backend)||
      (path.isAbsolute(command)&&!same(command,installed.node))||
      !same(args[0],path.join(installed.root,'src','cli.mjs'))||
      JSON.parse(smallFile(path.join(installed.root,'package.json'))).name!=='dsh-subagent-mcp'||
      !fs.lstatSync(args[0]).isFile())return null;
    const previous=installed.env,runtimeDefaults={};
    if(!previous||!same(previous.DSH_SUBAGENT_CONFIG,configDir)||!same(previous.DSH_SUBAGENT_STATE,stateDir)||
      Object.keys(previous).some(key=>!['DSH_SUBAGENT_CONFIG','DSH_SUBAGENT_STATE','DSH_HOME',
        'DSH_DESKTOP_EXECUTABLE','DSH_DESKTOP_PROVIDER_CONFIG','DSH_DEFAULT_PROVIDER','DSH_DEFAULT_MODEL',
        'DSH_DEFAULT_EFFORT','DSH_TELEMETRY_DISABLED'].includes(key)))return null;
    if(previous.DSH_TELEMETRY_DISABLED!==undefined){
      if(!['0','1','true','false'].includes(previous.DSH_TELEMETRY_DISABLED))return null;
      runtimeDefaults.DSH_TELEMETRY_DISABLED=previous.DSH_TELEMETRY_DISABLED;
    }
    for(const key of ['DSH_HOME','DSH_DESKTOP_PROVIDER_CONFIG']){
      if(previous[key]===undefined)continue;
      if(!localFilePath(previous[key]))return null;
      runtimeDefaults[key]=previous[key];
    }
    for(const key of ['DSH_DEFAULT_PROVIDER','DSH_DEFAULT_MODEL','DSH_DEFAULT_EFFORT']){
      if(previous[key]===undefined)continue;
      if(typeof previous[key]!=='string'||!/^[-\w.+:/]{1,255}$/.test(previous[key]))return null;
      runtimeDefaults[key]=previous[key];
    }
    if(!localFilePath(previous.DSH_DESKTOP_EXECUTABLE))return null;
    if(['environment','provider.json'].some(name=>fs.existsSync(path.join(configDir,name))))
      runtimeDefaults.CODECANG_LEGACY_PROVIDER_DIR=configDir;
    return {configDir,stateDir,runtimeDefaults,executablePath:previous.DSH_DESKTOP_EXECUTABLE,
      recordHash:createHash('sha256').update(record).digest('hex')};
  }catch(error){if(['ENOENT','unsupportedExternal'].includes(error.code)||error instanceof SyntaxError)return null;throw error;}
}

// SQLite scans stay off the HTTP event loop. The worker holds the source writer
// reservation through the versioned registration switch and releases it on exit.
export async function stageLegacyDesktop(legacy,bundle,original,executable,signal){
  // The app supports Node 20. SQLite runs in the verified DSH Electron host
  // on those installations, with the same protocol as the app's newer Node.
  const sqlite=await import('node:sqlite').catch(()=>null);
  signal?.throwIfAborted();
  const worker=fork(new URL('./dsh-migration-worker.mjs',import.meta.url),[],{
    execPath:sqlite?process.execPath:executable,execArgv:[],windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],
    env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},
  });
  const exited=once(worker,'exit');
  const request=async data=>{
    if(!worker.connected)throw fail('migrationUnavailable');
    const controller=new AbortController();
    try{
      const reply=once(worker,'message',{signal:controller.signal});
      worker.send(data);
      const [result]=await Promise.race([reply,exited.then(()=>{throw fail('migrationUnavailable');})]);
      if(!result?.ok)throw fail(result?.code||'migrationUnavailable');
    }finally{controller.abort();}
  };
  const release=async()=>{if(worker.connected)worker.disconnect();await exited;};
  const abort=()=>worker.kill();
  signal?.addEventListener('abort',abort,{once:true});
  try{
    await request({legacy,original,target:{configDir:bundle.configDir,stateDir:bundle.stateDir,stateRoot:bundle.stateRoot}});
    return {verify:()=>request('verify'),release};
  }catch(error){worker.kill();await exited.catch(()=>{});throw error;}
  finally{signal?.removeEventListener('abort',abort);}
}
