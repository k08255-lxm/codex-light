import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {discoverDshInstallation} from './dsh-config-sources.mjs';
import {ProviderSources} from './dsh-provider-sources.mjs';
import {DshSharedProviders,validateProviderRequest} from './dsh-shared-providers.mjs';
import {legacyDesktopInstallation} from './dsh-default-migration.mjs';

const error=(code,message,status=409)=>Object.assign(new Error(message),{code,status,outcome:'notExecuted'});
const unavailable=error=>({available:false,targets:[],activeTargetId:null,selectedTargetId:null,revision:null,providers:[],supportedApis:[],error:{code:error.code,message:error.message}});

/** Resolve source locations from the bridge registration / installation that will launch the next task. */
export class DshProviderManagement {
  constructor({desktop,registration,wsl,candidate,nativeBundle,windowsBundle,readCatalog,demo=false}) {
    Object.assign(this,{desktop,registration,wsl,candidate,nativeBundle,windowsBundle,readCatalog,demo});
    this.protocolCache=null;
    this.protocolPending=new Map();
  }
  async desktopProtocols(executable) {
    if (!executable) throw error('DSH_NOT_FOUND','找不到 DSH 桌面程序，请先安装或连接 DSH');
    const artifact=fs.statSync(path.join(path.dirname(executable),'resources','app.asar'));
    const key=[executable,artifact.size,artifact.mtimeMs].join('\0');
    if (this.protocolCache?.key===key) return this.protocolCache.apis;
    if (this.protocolPending.has(key)) return this.protocolPending.get(key);
    const pending=(async()=>{
      try {
        const {stdout}=await this.desktop.runCatalog(executable,['--expose-internals','--conditions=import',
          path.join(this.desktop.root,'src','model-catalog.mjs'),'--provider-protocols'],
          {env:{SystemRoot:process.env.SystemRoot,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,timeout:12000,maxBuffer:4096});
        const apis=JSON.parse(stdout);
        if (!Array.isArray(apis) || !apis.length || apis.some(api=>typeof api!=='string')) throw Error();
        this.protocolCache={key,apis};
        return apis;
      } catch { throw error('DSH_ADAPTER_MISSING','无法读取已安装 DSH 的供应商协议'); }
    })().finally(()=>{if(this.protocolPending.get(key)===pending)this.protocolPending.delete(key);});
    this.protocolPending.set(key,pending);
    return pending;
  }
  host(registration,{unknownSource=false,standalone=false}={}) {
    const desktop=this.desktop;
    const configDir=registration?.env?.DSH_SUBAGENT_CONFIG;
    const windowsInterop=this.windowsBundle?.owns(registration);
    let installation;
    const bundled=windowsInterop || desktop.owns(registration) ||
      (!registration && !standalone && !unknownSource && fs.existsSync(path.join(desktop.configDir,'installation.json')));
    if (bundled || (registration && legacyDesktopInstallation(registration))) {
      try {
        const found=discoverDshInstallation({env:{CODEX_LIGHT_DSH_CONFIG:bundled?desktop.configDir:configDir}});
        if (bundled && (found.owner!=='codex-light' || (desktop.ownsRoot ? !desktop.ownsRoot(found.root) : path.resolve(found.root)!==desktop.root))) throw Error();
        installation=found;
      } catch {
        unknownSource=true;
      }
    } else if (registration) {
      unknownSource=true;
    }
    const options=installation??{home:desktop.dshHome,configDir:desktop.configDir,stateDir:desktop.stateDir};
    const sources=new ProviderSources(options);
    const executable=desktop.executable(installation?.executablePath)??desktop.detect().executablePath;
    return new DshSharedProviders({sources,desktopHome:desktop.dshHome,configDir:options.configDir,readCatalog:this.readCatalog,standalone:!installation,unknownSource,
      supportedApis:()=>this.desktopProtocols(executable),
      defaultProvider:async()=>(await import('./dsh-host/model-defaults.mjs')).readModelDefaults(options.configDir).selection?.provider??options.defaultProvider});
  }
  async linux(action,input) {
    const candidate=this.candidate;
    const helper=await this.wsl.toLinux(fileURLToPath(new URL('./dsh-shared-providers-wsl.mjs',import.meta.url)),candidate);
    const args=['--distribution',candidate.distribution,'--user',candidate.user,'--cd',candidate.home,'--exec','/bin/sh','-lc',
      'if [ -n "$1" ]; then PATH="$1:$PATH"; export PATH; fi; exec node --conditions=import "$2"','codecang-providers',candidate.nodeDirectory||'',helper];
    let response;
    try {
      const output=await this.wsl.invoke(args,{input:JSON.stringify({action,input}),maxBuffer:2*1024*1024,timeout:20000});
      response=JSON.parse(String(output).trim());
    } catch {
      throw Object.assign(error('WSL_PROVIDER_UNAVAILABLE','未收到 Linux DSH 的结果，请刷新配置后重试'),{outcome:action==='list'?'notExecuted':'unknown'});
    }
    if (response.error) throw Object.assign(error(response.error.code,response.error.message,response.error.status),{outcome:response.error.outcome??'notExecuted'});
    return response.result;
  }
  async execute(action,input) {
    validateProviderRequest(action,input);
    try {
      if (this.demo) throw error('DSH_DEMO_DISABLED','演示模式不读取或修改本机 DSH 配置');
      let registration;
      try { registration=await this.registration(); }
      catch { return await this.host(null,{unknownSource:true}).execute(action,input); }
      const native=registration?.env?.CODEX_LIGHT_DSH_TARGET==='wsl';
      if (!native) return await this.host(registration).execute(action,input);
      if (!this.candidate || !await this.nativeBundle?.owns(registration)) return await this.host(null,{unknownSource:true}).execute(action,input);
      const host=this.host(null,{standalone:true});
      const hostSelected=typeof input?.targetId==='string' && input.targetId.startsWith('host:');
      if (hostSelected) {
        const [linux,hostResult]=await Promise.all([
          this.linux('list',{}).catch(()=>({activeTargetId:null,targets:[]})),
          host.execute(action,input),
        ]);
        return {...hostResult,bridgeFollowsDesktop:false,activeTargetId:linux.activeTargetId,targets:[...linux.targets,...hostResult.targets.map(row=>({...row,active:false}))]};
      }
      const local=await host.targets().catch(()=>({targets:[]}));
      let result;
      try { result=await this.linux(action,input); }
      catch (cause) {
        if (action!=='list' || ['INVALID_INPUT','INVALID_TARGET'].includes(cause.code)) throw cause;
        result=unavailable(cause);
      }
      return {...result,bridgeFollowsDesktop:false,targets:[...result.targets,...local.targets.map(row=>({...row,active:false}))]};
    } catch (cause) {
      const safe=cause.outcome?cause:error('DSH_PROVIDER_UNAVAILABLE','无法定位当前 DSH 的供应商配置');
      if (action!=='list' || ['INVALID_INPUT','INVALID_TARGET'].includes(safe.code)) throw safe;
      return unavailable(safe);
    }
  }
}
