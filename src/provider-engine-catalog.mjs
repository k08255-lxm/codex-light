import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const prompt=new URL('./vendor/codex-models-0.173.0/prompt.md',import.meta.url);
const fail=message=>Object.assign(new Error(message),{code:'PROVIDER_MODEL_CATALOG',status:409,outcome:'notExecuted'});

// Mirror the native generic descriptor's tool behavior. Unknown context capacity
// stays absent. Codex's default for unspecified input modalities permits a trial image.
function genericModel(slug,instructions) {
  return {slug,display_name:slug,base_instructions:instructions,supported_reasoning_levels:[],
    shell_type:'unified_exec',supported_in_api:true,include_apps_usage_instructions:false,
    support_verbosity:false,default_reasoning_summary:'auto',web_search_tool_type:'text',
    truncation_policy:{mode:'bytes',limit:10000},experimental_supported_tools:[]};
}

export function engineModelCatalog(profile,bundled,instructions) {
  const trusted=new Map(bundled.models.map(row=>[row.slug,row]));
  return {models:profile.models.map((id,priority)=>{
    const row={...(trusted.get(id) || genericModel(id,instructions)),visibility:'list',priority,
      additional_speed_tiers:[],service_tiers:[]};
    delete row.default_service_tier;
    if (profile.autoReviewModel) row.auto_review_model_override=profile.autoReviewModel;
    const meta=Object.hasOwn(profile.modelMetadata || {},id)?profile.modelMetadata[id]:{};
    if(meta.displayName) row.display_name=meta.displayName;
    if(meta.inputModalities) row.input_modalities=meta.inputModalities;
    if(meta.reasoningEfforts) {
      const descriptions=new Map(row.supported_reasoning_levels.map(level=>[level.effort,level.description]));
      row.supported_reasoning_levels=meta.reasoningEfforts.map(effort=>({effort,description:descriptions.get(effort)||effort}));
      if(!meta.reasoningEfforts.includes(row.default_reasoning_level)) delete row.default_reasoning_level;
      if(!meta.reasoningEfforts.length) {
        row.supports_reasoning_summary_parameter=false;
        row.default_reasoning_summary='none';
        row.use_responses_lite=false;
      }
    }
    if(Object.hasOwn(meta,'defaultReasoningEffort')) row.default_reasoning_level=meta.defaultReasoningEffort;
    if(meta.contextWindow) {
      row.context_window=meta.contextWindow;
      // An explicit window in the existing per-model settings may override this default.
      delete row.max_context_window;
      delete row.auto_compact_token_limit;
    }
    return row;
  })};
}

export async function installProviderCatalog(rpc,profile) {
  if(profile?.kind!=='api' || (!profile.autoReviewModel && !Object.keys(profile.modelMetadata || {}).length)) return;
  // Reuse the active executable's trusted model instructions and tool presets.
  // --bundled returns only the catalog shipped in the executable.
  const index=rpc.args.lastIndexOf('app-server');
  if(index<0) throw fail('无法确定当前引擎的模型目录入口。');
  let bundled;
  try {
    const args=[...rpc.args.slice(0,index),'debug','models','--bundled'];
    const {stdout}=await exec(rpc.command,args,{cwd:rpc.cwd,env:rpc.env,windowsHide:true,timeout:15000,maxBuffer:32*1024*1024});
    bundled=JSON.parse(stdout);
    if(!Array.isArray(bundled.models)) throw new Error();
  } catch {throw fail('当前 Codex 引擎无法读取内置模型目录，请检查运行引擎版本。');}
  const catalog=engineModelCatalog(profile,bundled,await readFile(prompt,'utf8'));
  const dir=await mkdtemp(path.join(os.tmpdir(),'codecang-models-'));
  const close=()=>rm(dir,{recursive:true,force:true,maxRetries:3});
  try {
    const filename=path.join(dir,'models.json');
    await writeFile(filename,JSON.stringify(catalog),{flag:'wx',mode:0o600});
    const enginePath=rpc.mapRequest?(await rpc.mapRequest({path:filename})).path:filename;
    rpc.args=[...rpc.args,'-c','model_catalog_json='+JSON.stringify(enginePath)];
    return close;
  } catch(error) {await close();throw error;}
}
