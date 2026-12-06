import { confirmApp } from '../app-confirm-dialog.js';
import {el} from './format.js';
import {icon,refreshButton} from '../icons.js';
const labels={cache:'缓存',images:'图片数据',install:'安装临时数据'};
const glyphs={cache:'storage',images:'image',install:'download'};
export const storageBytes=n=>`${(Number(n||0)/1048576).toFixed(2)} MiB`;
export function mountStorageView(host,{api,confirm=message=>confirmApp(host.ownerDocument,message)}={}){
 host.classList.add('storage-settings');
 const d=host.ownerDocument;let busy=false,generation=0,hasSnapshot=false;
 const heading=el(d,'h1','','存储空间');
 const refresh=refreshButton(d,'重新统计存储用量');
 const toolbar=el(d,'div','section-head');toolbar.append(heading,refresh);
 const rows=el(d,'div','storage-categories'),message=el(d,'p','fine');message.setAttribute('role','status');
 host.replaceChildren(toolbar,message,rows);
 const say=t=>{message.textContent=t;};
 function scanPlaceholder(id){
  const card=el(d,'section','panel settings-card storage-card');
  card.setAttribute('aria-hidden','true');
  const title=el(d,'h2','card-title',labels[id]);title.insertBefore(icon(d,glyphs[id],{size:16}),title.firstChild);
  const facts=el(d,'div','card-facts');
  for(const label of ['已识别','可处理','暂不处理']){
   const metric=el(d,'div');metric.append(el(d,'small','fine',label),el(d,'span','loading-placeholder'));facts.append(metric);
  }
  card.append(title,facts);return card;
 }
 function categoryCard(category,cleanupAvailable){
  const {category:id,impact,warnings,protectedReasons}=category;
  const panel=el(d,'section','panel settings-card storage-card');
  const header=el(d,'div','storage-card-heading'), title=el(d,'h2','card-title',labels[id]);
  const glyph=icon(d,glyphs[id],{size:16});
  title.insertBefore(glyph,title.firstChild);
  // An environment that cannot delete anything must not offer a destructive-looking action.
  if(cleanupAvailable===false){
   header.append(title,el(d,'span','fine storage-cleanup-note','暂不支持清理'));
  }else{
   const button=el(d,'button','btn danger','清理');button.type='button';
   button.disabled=!(id==='install'?category.deleteFileCount:category.fileCount);
   button.onclick=()=>prepare(id);header.append(title,button);
  }
  const facts=el(d,'dl','card-facts');
  for(const [label,bytes] of [['已识别',category.bytes],['可处理',category.cleanableBytes],['暂不处理',category.protectedBytes]]){
   const metric=el(d,'div');metric.append(el(d,'dt','',label),el(d,'dd','',storageBytes(bytes)));facts.append(metric);
  }
  panel.append(header,facts,el(d,'p','fine',impact));
  if(protectedReasons?.length){
   const details=el(d,'details','storage-protected');
   details.append(el(d,'summary','','查看暂不处理的原因'));
   for(const reason of protectedReasons){
    details.append(el(d,'p','fine',`${reason.reason} · ${reason.fileCount} 个文件 · ${storageBytes(reason.bytes)}`));
    if(reason.files?.length){
     const list=el(d,'ul','storage-protected-files');
     for(const file of reason.files)list.append(el(d,'li','fine',`${file.relative} · ${storageBytes(file.bytes)}`));
     details.append(list);
    }
   }
   panel.append(details);
  }
  if(id==='install'&&category.deleteFileCount>0){
   const scope=el(d,'details','storage-protected');
   scope.append(el(d,'summary','','安装文件清理范围'),el(d,'p','fine','清理旧安装日志和过期下载；删除旧 MSI 会单独确认。保留最近一次日志、待安装更新和恢复资料。'));
   panel.append(scope);
  }
  for(const warning of warnings)panel.append(el(d,'p','fine',warning));
  return panel;
 }
 async function activate(){
  if(busy)return;
  busy=true;rows.setAttribute('aria-busy','true');host.setAttribute('aria-busy','true');refresh.disabled=true;
  rows.inert=true;message.classList.add('loading-label');
  say(hasSnapshot?'正在重新统计，当前显示上次结果…':'正在统计存储用量…');
  if(!hasSnapshot)rows.replaceChildren(...Object.keys(labels).map(scanPlaceholder));
  try{
   // The read-only scan belongs to this device. Reopening the page can show the same in-flight result.
   const r=await api('/api/storage/scan',{});
   rows.replaceChildren(...r.categories.map(category=>categoryCard(category,r.cleanupAvailable)));
   hasSnapshot=true;
   say(r.cleanupAvailable===false?'此环境暂不支持清理：以下仅为用量统计，不会删除任何文件。':'');
  }catch(e){if(!hasSnapshot)rows.replaceChildren();say('统计失败：'+e.message+'。可重新统计。');}
  finally{busy=false;rows.inert=false;message.classList.remove('loading-label');rows.removeAttribute('aria-busy');host.setAttribute('aria-busy','false');refresh.disabled=false;}
 }
 async function prepare(category,mode='delete'){if(busy)return;busy=true;host.setAttribute('aria-busy','true');refresh.disabled=true;try{const mine=generation;const p=await api('/api/storage/plan',{category,mode});if(!p.fileCount){say('没有可安全处理的文件。');return;}const accepted=await confirm(`确认清理「${labels[category]}」？\n\n本次仅处理 ${p.fileCount} 个文件，共 ${storageBytes(p.bytes)}。\n${p.impact}\n\n本次将永久删除预览中的文件，不创建归档，删除后不可恢复。${p.partial?'\n数量较多，本次仅处理清单内的一部分。':''}\n\n是否执行本次清单？`);if(!accepted){say('已取消，没有清理文件。');return;}if(mine!==generation)return;let msiConfirmed=false;if(p.msiFileCount>0){msiConfirmed=await confirm(`单独确认删除旧 MSI 安装源\n\n本次包含 ${p.msiFileCount} 个 MSI，共 ${storageBytes(p.msiBytes)}。\n只核验码舱自有安装包及其已知产品家族，在当前用户和本机的安装记录；不检查其他用户，也不覆盖被其他产品通过自定义安装改造（transform）引用的情况。核验反映当时状态，不能保证其他安装程序此后不会改变记录；执行前会再次核验，有安装活动则拒绝清理。\n\n删除后无法恢复，今后修复或重新安装可能需要重新下载安装包。确定删除这些安装源吗？`);if(!msiConfirmed){say('已取消，未删除任何文件。');return;}}if(mine!==generation)return;const r=await api('/api/storage/apply',{id:p.id,manifestDigest:p.manifestDigest,confirmed:true,...(msiConfirmed?{msiConfirmed:true}:{})});say(`${r.outcome==='partial'?'部分完成':'处理完成'}：移出 ${r.removedFiles} 个文件，原文件 ${storageBytes(r.removedBytes)}。${r.note} ${r.failures.join('；')}`);}catch(e){say(e.message);}finally{busy=false;host.setAttribute('aria-busy','false');refresh.disabled=false;}}
 refresh.onclick=activate;return{activate,deactivate(){generation++;}};
}
