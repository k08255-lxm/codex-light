import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {isolatedWslEnvironment,wslPathToHost} from './wsl-runtime.mjs';
import {Runtime} from './dsh-host/runtime.mjs';
import {providerEnvironment} from './dsh-host/platform.mjs';
import {legacyDesktopInstallation} from './dsh-default-migration.mjs';
import {builtinModel,builtinProvider,readModelDefaults,readPermissionDefault} from './dsh-host/model-defaults.mjs';

const unavailable=message=>Object.assign(new Error(message),{code:'DSH_MAIN_UNAVAILABLE',status:503,outcome:'notExecuted'});

// The desktop installation and provider snapshots are shared with the bundled bridge.
// Electron resolves its own ASAR packages. Only paths cross the helper's stdout.
export class DshMainRuntime {
  async permissionDefault(target){
    if(target==='native-wsl'){
      const native=this.native?.();
      if(!native)throw unavailable('所选 Linux DSH 未就绪。');
      return native.permissionStatus();
    }
    const legacy=legacyDesktopInstallation(await this.registration?.());
    return readPermissionDefault(legacy?.configDir??this.bundle.configDir);
  }
  constructor(bundle,{demo=false,wsl=false,candidate=null,native=null,registration=null}={}){Object.assign(this,{bundle,demo,wsl,candidate,native,registration});}
  linuxInstalled(){
    if(!this.candidate)return false;
    const c=this.candidate;
    return fs.existsSync(wslPathToHost(path.posix.join(c.home,'.local/share/codecang/dsh-native/config/installation.json'),c.distribution));
  }
  async target(cwd){
    if(!this.wsl)return 'windows';
    const registered=await this.registration?.();
    if(registered?.env?.CODEX_LIGHT_DSH_TARGET==='wsl')return 'native-wsl';
    if(registered?.env?.CODEX_LIGHT_DSH_MODE==='windows')return 'windows';
    if(!registered&&this.candidate){
      // Codex can be offline while its selected distribution and registration are still available.
      const c=this.candidate,file=wslPathToHost(path.posix.join(c.codexHome,'config.toml'),c.distribution);
      if(fs.existsSync(file)&&fs.statSync(file).size<=1024*1024){
        const section=fs.readFileSync(file,'utf8').match(/^\s*\[mcp_servers\.(?:"dsh_subagent"|dsh_subagent)\.env\]\s*$([\s\S]*?)(?=^\s*\[|(?![\s\S]))/m)?.[1]??'';
        if(/^\s*CODEX_LIGHT_DSH_TARGET\s*=\s*["']wsl["']/m.test(section))return 'native-wsl';
        if(/^\s*CODEX_LIGHT_DSH_MODE\s*=\s*["']windows["']/m.test(section))return 'windows';
      }
    }
    if(cwd&&/^\\\\(?:wsl\$|wsl\.localhost)\\/i.test(cwd))return 'native-wsl';
    if(this.linuxInstalled()&&!this.bundle.detect().installed)return 'native-wsl';
    return 'windows';
  }
  installation(){
    const file=path.join(this.bundle.configDir,'installation.json');
    if(!fs.existsSync(file))return null;
    const record=JSON.parse(fs.readFileSync(file,'utf8'));
    if(record.owner!=='codex-light')throw unavailable('DSH 安装记录不属于当前内置桥。');
    if(path.resolve(record.root)!==this.bundle.root)return null;
    return record;
  }
  status(){
    if(this.demo)return {available:false,reason:'演示模式不启动本机 DSH。'};
    try{
      const exe=this.bundle.executable(this.installation()?.node)??this.bundle.detect().executablePath;
      return exe||this.linuxInstalled()?{available:true}:{available:false,reason:this.wsl?'未找到 Windows DSH 或已配置的 Linux DSH。':'未找到本机 DeepSeek Harness 桌面程序。'};
    }catch(error){return {available:false,reason:error.code==='DSH_MAIN_UNAVAILABLE'?error.message:'无法读取 DSH 安装记录。'};}
  }
  async open(thread,resume){
    if(this.demo)throw unavailable('演示模式不启动本机 DSH。');
    if(thread.dshTarget==='native-wsl')return this.openLinux(thread);
    if(this.wsl&&!/^[A-Za-z]:[\\/]/.test(thread.cwd))throw unavailable('Windows DSH 需要 Windows 本地盘上的目录。Linux 项目请使用所选发行版中的 DSH。');
    const bundle=this.bundle,packaged=bundle.bundled();
    if(!packaged.available||!packaged.dependenciesReady)throw unavailable('内置 DSH 组件或依赖未就绪。');
    let installed=this.installation();
    const legacy=legacyDesktopInstallation(await this.registration?.());
    const executable=bundle.executable(legacy?.executablePath??installed?.node)??bundle.detect().executablePath;
    if(!executable)throw unavailable('未找到本机 DeepSeek Harness 桌面程序。');
    const probe=await bundle.probeForDefault(executable);
    if(!installed){
      try{bundle.prepare(probe,legacy?.runtimeDefaults,legacy?.configDir);installed=this.installation();}
      catch(err){if(err?.code!=='DSH_STATE_CONFLICT')throw err;}
    }
    const configDir=legacy?.configDir??bundle.configDir;
    const fallbackEnv={...bundle.registration(executable).env,DSH_HOME:bundle.dshHome,DSH_BRIDGE_PROFILE:'codex-light-bridge',DSH_DESKTOP_EXECUTABLE:executable,DSH_DESKTOP_PROVIDER_CONFIG:path.join(bundle.dshHome,'profiles','desktop','cordis.patch.yml')};
    const env={...bundle.env,...(installed?.env??fallbackEnv),...legacy?.runtimeDefaults,DSH_SUBAGENT_CONFIG:configDir,DSH_DESKTOP_EXECUTABLE:executable,ELECTRON_RUN_AS_NODE:'1'};
    if(legacy)env.CODECANG_ROOT_PROVIDER_STATE=legacy.stateDir;
    if(env.CODECANG_LEGACY_PROVIDER_DIR)Object.assign(env,providerEnvironment(env.CODECANG_LEGACY_PROVIDER_DIR));
    const selection=readModelDefaults(configDir).selection;
    const provider=thread.modelProvider??selection?.provider??env.DSH_DEFAULT_PROVIDER??builtinProvider;
    const model=thread.model??selection?.model??env.DSH_DEFAULT_MODEL??builtinModel;
    const effort=thread.effort??(selection?.model===model&&selection.provider===provider?selection.effort:undefined)??env.DSH_DEFAULT_EFFORT;
    let config;
    try{
      const {stdout}=await bundle.runCatalog(executable,['--expose-internals',path.join(bundle.root,'src','root-runtime-config.mjs')],{env,windowsHide:true,timeout:20000,maxBuffer:8192});
      config=JSON.parse(stdout);
    }catch{throw unavailable('无法准备 DSH 供应商配置，请检查已启用的配置来源。');}
    const runtime=new Runtime({cwd:thread.cwd,preset:'standard'},{...config,desktopExecutable:executable,providerConfigDir:configDir,env});
    return {runtime,provider,model,effort};
  }
  async openLinux(thread){
    const bundle=this.native?.(),c=this.candidate;
    if(!bundle||!c)throw unavailable('当前 WSL 发行版未就绪，无法恢复 Linux DSH。');
    const registration=await this.registration?.();
    const registered=registration&&await bundle.owns(registration)?registration:null;
    const probe=await bundle.probe(registered?.env?.DSH_CLI??'');
    await bundle.prepare(probe);
    const entry=bundle.registration(probe.executablePath,probe),runtime=bundle.runtime;
    const cwd=await runtime.toLinux(thread.cwd,c),root=await runtime.toLinux(bundle.root,c);
    const selection=(await bundle.modelStatus()).selection;
    const provider=thread.modelProvider??selection?.provider??probe.defaultProvider;
    const model=thread.model??selection?.model??probe.defaultModel;
    const args=['--distribution',c.distribution,'--user',c.user,'--cd',cwd,'--exec','/bin/sh','-lc',
      'if [ -n "$1" ]; then PATH="$1:$PATH"; export PATH; fi; shift; exec "$@"','codecang-dsh-root',c.nodeDirectory||'',
      '/usr/bin/env',...Object.entries(entry.env).map(([key,value])=>key+'='+value),probe.node,path.posix.join(root,'src/root-wsl-runtime.mjs')];
    const transportLaunch={command:runtime.command,args,env:isolatedWslEnvironment(runtime.env),cwd:os.tmpdir()};
    return {runtime:new Runtime({cwd},{transportLaunch}),provider,model,effort:thread.effort??(selection?.model===model&&selection.provider===provider?selection.effort:undefined),engineCwd:cwd};
  }
}
