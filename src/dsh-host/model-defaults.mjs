import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const filename = 'subagent-model.json';
const permissionFile = 'subagent-permission.json';
const reviewerFile='subagent-reviewer.json';
export function reviewerSelection(value){
  const invalid=()=>Object.assign(new Error('DSH 审批方式或指定模型无效'),{code:'INVALID_INPUT',status:400});
  if(!value||typeof value!=='object'||Array.isArray(value)||!['human','current-model','guardian','selected-model'].includes(value.mode))throw invalid();
  if(value.mode==='selected-model'){
    if(Object.keys(value).some(k=>!['mode','model','provider'].includes(k))||!value.provider)throw invalid();
    const model=modelSelection({provider:value.provider,model:value.model});
    return {mode:value.mode,...model};
  }
  if(Object.keys(value).length!==1)throw invalid();
  return {mode:value.mode};
}
export function readReviewerDefault(dir){
  const file=path.join(dir,reviewerFile);
  try{
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.nlink!==1||stat.size>2048)throw new Error();
    return reviewerSelection(JSON.parse(fs.readFileSync(file,'utf8')));
  }catch(error){
    if(error.code==='ENOENT')return {mode:'human'};
    throw Object.assign(new Error('无法读取已保存的 DSH 审批方式'),{code:'DSH_REVIEWER_INVALID',status:409});
  }
}
export function saveReviewerDefault(dir,value){
  const reviewer=reviewerSelection(value);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const target=path.join(dir,reviewerFile),temp=target+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(temp,JSON.stringify(reviewer)+'\n',{flag:'wx',mode:0o600});
    fs.renameSync(temp,target);
  }finally{fs.rmSync(temp,{force:true});}
  return reviewer;
}
export function permissionSelection(value){
  if(!['read-only','workspace-write','danger-full-access'].includes(value))throw Object.assign(new Error('子代理权限无效'),{code:'INVALID_INPUT',status:400});
  return value;
}
export function readPermissionDefault(dir){
  const file=path.join(dir,permissionFile);
  try{
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.nlink!==1||stat.size>512)throw new Error();
    return permissionSelection(JSON.parse(fs.readFileSync(file,'utf8')).permission);
  }catch(error){
    if(error.code==='ENOENT')return 'workspace-write';
    throw Object.assign(new Error('无法读取已保存的子代理默认权限'),{code:'DSH_PERMISSION_INVALID',status:409});
  }
}
export function savePermissionDefault(dir,value){
  const permission=permissionSelection(value);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const target=path.join(dir,permissionFile),temp=target+'.'+randomUUID()+'.tmp';
  try{
    fs.writeFileSync(temp,JSON.stringify({permission})+'\n',{flag:'wx',mode:0o600});
    fs.renameSync(temp,target);
  }finally{fs.rmSync(temp,{force:true});}
  return permission;
}
const reminderFile = 'subagent-model-reminder-seen';
const invalid = () => Object.assign(new Error('请填写有效的模型 ID 和提供商 ID。'), {code:'INVALID_INPUT',status:400});
const unreadable = () => Object.assign(new Error('无法读取已保存的子代理默认模型。'), {code:'DSH_MODEL_CONFIG_INVALID',status:409});
export const builtinProvider = 'deepseek-official';
export const builtinModel = 'deepseek-flash';
const validModel = value => typeof value === 'string' && /^[\w][\w.+:/-]{0,254}$/.test(value) && !value.includes('://');
const validProvider = value => typeof value === 'string' && /^[\w][\w.-]{0,99}$/.test(value);

export function modelSelection(value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['model','provider','effort'].includes(key)) ||
      !validModel(value.model) || (value.provider !== undefined && !validProvider(value.provider))) throw invalid();
  if(value.effort!==undefined&&!['off','minimal','low','medium','high','xhigh','max'].includes(value.effort))throw invalid();
  return {model:value.model,...(value.provider&&{provider:value.provider}),...(value.effort&&{effort:value.effort})};
}

function catalogLabel(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 160) : fallback;
}

export function modelChoices(providers, {includeBuiltin = true, catalog = {}} = {}) {
  const choices = [];
  function append(provider, label, models, overrides = {}) {
    if (!validProvider(provider)) return;
    const seen = new Set();
    for (const model of models) {
      if (!validModel(model?.id) || seen.has(model.id)) continue;
      seen.add(model.id);
      const efforts=overrides[model.id]?.reasoningEfforts??model.reasoningEfforts;
      const levels=efforts===false?[]:efforts&&typeof efforts==='object'?Object.keys(efforts).filter(key=>['off','minimal','low','medium','high','xhigh','max'].includes(key)):null;
      choices.push({provider, providerName:label, model:model.id, name:catalogLabel(overrides[model.id]?.name ?? model.name, model.id),...(levels&&{efforts:levels})});
    }
  }
  if (includeBuiltin) {
    append(builtinProvider, 'DeepSeek 官方', catalog.builtin ?? [{id:builtinModel}]);
  }
  for (const [provider, entry] of Object.entries(providers)) {
    if (includeBuiltin && provider === builtinProvider) continue;
    const declared = entry.models?.length > 0;
    append(provider, catalogLabel(entry.displayName, provider), declared ? entry.models : catalog.providers?.[provider] ?? [], declared ? {} : entry.modelOverrides);
  }
  return choices;
}

export function readModelDefaults(dir) {
  const file = path.join(dir, filename);
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return {acknowledged:fs.existsSync(path.join(dir,reminderFile)),selection:null}; throw error; }
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2048) throw unreadable();
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value.version !== 1 || value.acknowledged !== true) throw unreadable();
    return {acknowledged:true,selection:modelSelection(value.selection)};
  } catch { throw unreadable(); }
}

export function dismissModelReminder(dir) {
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  try { fs.writeFileSync(path.join(dir,reminderFile),'',{flag:'wx',mode:0o600}); }
  catch (error) { if(error.code !== 'EEXIST') throw error; }
}

export function saveModelDefaults(dir, value) {
  const result = {acknowledged:true,selection:modelSelection(value)};
  fs.mkdirSync(dir, {recursive:true,mode:0o700});
  const file = path.join(dir, filename);
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify({version:1,...result}) + '\n', {flag:'wx',mode:0o600});
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, {force:true}); }
  return result;
}

// Apply at the MCP boundary so a daemon already serving other sessions can stay live.
export function applyModelDefaults(message, dir) {
  if (message.method !== 'tools/call' || message.params?.name !== 'dsh_start') return message;
  let args = message.params.arguments;
  if (!args)return message;
  if(args.permission===undefined){
    const permission=readPermissionDefault(dir);
    if(permission!=='workspace-write'){
      args={...args,permission};message={...message,params:{...message.params,arguments:args}};
    }
  }
  if(args.provider !== undefined && args.model !== undefined && args.effort!==undefined)return message;
  const {selection} = readModelDefaults(dir);
  if (!selection || (args.provider !== undefined && args.provider !== selection.provider)) return message;
  const {effort,...model}=selection;
  const matches=!args.model||args.model===model.model;
  return {...message,params:{...message.params,arguments:{...model,...(matches&&effort&&{effort}),...args}}};
}
