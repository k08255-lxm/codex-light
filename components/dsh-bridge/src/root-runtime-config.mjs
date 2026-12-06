// Electron's ASAR-aware filesystem resolves the installed SDK and preset patches.
// Only runtime paths cross stdout. Provider credentials stay in the private patch.
import {runtimeConfig} from './config.mjs';
import {desktopCli} from './runtime-launch.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {ProviderSources} from './provider-sources.mjs';

const state=process.env.DSH_SUBAGENT_STATE,cli=desktopCli(process.execPath);
const scratch=fs.mkdtempSync(path.join(state,'root-config-'));
try{
  const config=runtimeConfig(scratch,cli);
  const sources=new ProviderSources({configDir:process.env.DSH_SUBAGENT_CONFIG,stateDir:process.env.CODECANG_ROOT_PROVIDER_STATE??state,
    home:process.env.DSH_HOME,sourcePath:process.env.DSH_DESKTOP_PROVIDER_CONFIG,cli});
  const {patch,legacyPatch,profile,installedPresetPatches}=sources.prepare(config);
  process.stdout.write(JSON.stringify({patch,legacyPatch,profile,installedPresetPatches}));
}finally{
  for(const file of ['bridge.patch.yml','bridge-legacy.patch.yml'])fs.rmSync(path.join(scratch,file),{force:true});
  fs.rmdirSync(scratch);
}
