import {isDeepStrictEqual} from 'node:util';
import {legacyDesktopInstallation,stageLegacyDesktop} from './dsh-default-migration.mjs';

const messages={
  pending:'等待 Codex 引擎就绪。',
  bundled:'当前 Codex 已注册内置 DSH 桥。',
  disabled:'已保留停用的 DSH 桥。',
  missingHost:'未检测到可用的 DSH，安装后会自动重新检查。',
  external:'当前使用自定义外部 DSH 服务，已保留其注册。',
  readOnly:'当前注册由其他配置层管理，已保留原配置。',
  activeTasks:'旧桥仍有任务在运行，任务结束后会自动迁移。',
  historyConflict:'检测到独立的桥接历史，已保留两个数据库及原注册。',
  settingsConflict:'两套桥接设置存在冲突，已保留原注册。',
  unsupportedHistory:'旧桥数据库格式无法自动迁移，已保留原注册。',
  sourceChanged:'迁移期间原配置或历史发生变化，稍后会重新检查。',
  sourceBusy:'旧桥正在写入，稍后会重新检查。',
  migrationUnavailable:'暂时无法核实旧桥历史，稍后会重新检查。',
  unavailable:'内置 DSH 桥暂未就绪，稍后会重新检查。',
  overridden:'写入后未能确认新注册生效，稍后会重新读取 Codex 配置。',
  reloadPending:'已确认内置桥注册，正在等待 Codex 刷新。',
};
const state=(name,mode)=>({state:name,message:messages[name],...(mode?{mode}:{})});
const sameConfig=(a,b)=>a.version===b.version&&a.exists===b.exists&&isDeepStrictEqual(a.value,b.value);
// config/read can return additional default fields. Compare every field we requested.
const effective=(value,desired)=>value&&Object.entries(desired).every(([key,v])=>isDeepStrictEqual(value[key],v));

export class DshDefaultConnection {
  constructor(service,{canRun=()=>true}={}){
    this.service=service;this.canRun=canRun;this.status=state('pending');
    this.reload=false;this.closed=false;this.pending=null;this.timer=null;this.cycle=0;
    this.shutdown=new AbortController();
  }
  check(){
    if(this.pending)return this.pending;
    if(this.closed||!this.canRun())return Promise.resolve(this.status);
    this.pending=this.reconcile().catch(error=>{
      const reason=Object.hasOwn(messages,error.code)?error.code:error.code==='DSH_SETTINGS_CONFLICT'?'settingsConflict':'unavailable';
      return state(reason);
    }).then(result=>this.status=result).finally(()=>{this.pending=null;});
    return this.pending;
  }
  // Checks are triggered by engine startup/reconnect. Missing prerequisites and
  // active tasks also get a timer so the user need not restart the application.
  start(){
    if(this.closed)return;
    clearTimeout(this.timer);
    const cycle=++this.cycle;
    const tick=async()=>{
      await this.check();
      if(this.closed||cycle!==this.cycle)return;
      const interval=['activeTasks','sourceBusy','sourceChanged','reloadPending'].includes(this.status.state)?15000:120000;
      this.timer=setTimeout(tick,interval).unref();
    };
    this.timer=setTimeout(tick,0).unref();
  }
  close(){this.closed=true;clearTimeout(this.timer);this.shutdown.abort();return this.pending;}
  async finish(mode){
    if(this.reload){
      try{await this.service.rpc.call('config/mcpServer/reload',{});this.reload=false;}
      catch{return state('reloadPending',mode);}
    }
    return state('bundled',mode);
  }
  async reconcile(){
    const service=this.service;
    if(service.demo||service.rpc.connected===false)return state('pending');
    const config=await service.read(),modes=service.bundles??{desktop:service.bundle};
    if(config.value?.enabled===false)return state('disabled');
    if(config.exists){
      for(const [mode,bundle] of Object.entries(modes)){
        if(await bundle.owns(config.value))return this.finish(mode);
      }
    }
    if(!config.writable||config.userRegistration===false)return state('readOnly');
    // A Windows installation record belongs to the Windows Codex profile.
    // A WSL Codex can have a similarly named service in a different user home.
    const legacy=config.exists&&!service.bundles?legacyDesktopInstallation(config.value):null;
    if(config.exists&&!legacy)return state('external');
    let mode='desktop',detected;
    if(service.bundles){
      for(const candidate of ['native-wsl','windows']){
        const result=await modes[candidate].detect();
        if(result.installed){mode=candidate;detected=result;break;}
      }
      if(!detected)return state('missingHost');
    }
    const bundle=modes[mode];
    const executable=legacy?.executablePath??(detected??await bundle.detect()).executablePath;
    if(!executable)return state('missingHost',mode);
    const packaged=await bundle.bundled();
    if(!packaged.available||!packaged.dependenciesReady)return state('unavailable',mode);
    const probe=await (bundle.probeForDefault?.(executable)??bundle.probe(executable));
    let migration;
    try{
      if(legacy)migration=await stageLegacyDesktop(legacy,bundle,config.value,probe.executablePath,this.shutdown.signal);
      if(this.closed||!this.canRun())return state('pending');
      const fresh=await service.read();
      if(!fresh.writable||fresh.userRegistration===false||!sameConfig(config,fresh)||
        (legacy&&!isDeepStrictEqual(legacyDesktopInstallation(fresh.value),legacy)))return state('sourceChanged',mode);
      await bundle.prepare(probe,legacy?.runtimeDefaults,legacy?.configDir);
      const desired=await bundle.registration(probe.executablePath,probe);
      if(legacy)for(const key of ['environment_id','startup_timeout_sec','tool_timeout_sec','enabled_tools','disabled_tools','required','default_tools_approval_mode']){
        if(config.value[key]!=null)desired[key]=config.value[key];
      }
      if(this.closed||!this.canRun())return state('pending');
      await migration?.verify();
      if(this.closed||!this.canRun())return state('pending');
      // Even a timed-out write can have succeeded. Re-read the winner before a reload or retry.
      this.reload=true;
      let write;
      try{write=await service.rpc.call('config/batchWrite',{edits:[{keyPath:'mcp_servers.dsh_subagent',value:desired,mergeStrategy:'replace'}],expectedVersion:fresh.version,reloadUserConfig:false});}
      catch{/* The effective registration below determines the outcome. */}
      const confirmed=await service.read();
      if(write?.status==='okOverridden'||!confirmed.userRegistration||!effective(confirmed.value,desired)||!await bundle.owns(confirmed.value))return state('overridden',mode);
      return await this.finish(mode);
    }finally{await migration?.release();}
  }
}
