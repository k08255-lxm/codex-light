import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {ProviderSources} from './dsh-provider-sources.mjs';
import {DshSharedProviders} from './dsh-shared-providers.mjs';
import {readModelDefaults} from '../components/dsh-bridge/src/model-defaults.mjs';

/** Use the native bridge's prepared installation, including its explicit provider source. */
export async function nativeSharedProviders(action,input,{home=os.homedir(),loadProtocols}={}) {
  const root=path.join(home,'.local','share','codecang','dsh-native');
  const configDir=path.join(root,'config'), file=path.join(configDir,'installation.json');
  const stat=fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink!==1 || stat.size>128*1024 || path.relative(file,fs.realpathSync(file))!=='') throw Error();
  const record=JSON.parse(fs.readFileSync(file,'utf8')), env=record.env;
  if (record.owner!=='codecang-wsl' || env?.CODEX_LIGHT_DSH_TARGET!=='wsl' || env.DSH_SUBAGENT_CONFIG!==configDir ||
      record.state!==path.join(root,'state') || env.DSH_SUBAGENT_STATE!==record.state || !path.isAbsolute(env.DSH_HOME) ||
      !path.isAbsolute(env.DSH_CLI) || env.DSH_CLI!==record.dsh) throw Error();
  const sources=new ProviderSources({configDir,stateDir:env.DSH_SUBAGENT_STATE,home:env.DSH_HOME,sourcePath:env.DSH_NATIVE_PROVIDER_CONFIG||undefined});
  const supportedApis=loadProtocols??(async()=>{
    const entry=createRequire(env.DSH_CLI).resolve('@deepseek-ai/dsh-llm-pi-ai');
    return (await import(pathToFileURL(entry).href)).supportedProtocols();
  });
  return new DshSharedProviders({sources,scope:'wsl',supportedApis,builtinOnly:!env.DSH_NATIVE_PROVIDER_CONFIG,
    defaultProvider:()=>readModelDefaults(configDir).selection?.provider||env.DSH_DEFAULT_PROVIDER}).execute(action,input);
}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    if (process.platform!=='linux') throw Error();
    const {action,input}=JSON.parse(fs.readFileSync(0,'utf8'));
    process.stdout.write(JSON.stringify({result:await nativeSharedProviders(action,input)}));
  } catch (error) {
    process.stdout.write(JSON.stringify({error:['notExecuted','unknown'].includes(error.outcome)?{code:error.code,message:error.message,status:error.status,outcome:error.outcome}:
      {code:'DSH_WSL_UNAVAILABLE',message:'无法读取 Linux DSH 桥的安装记录或运行时配置',status:409}}));
  }
}
