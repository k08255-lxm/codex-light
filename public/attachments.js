import {icon} from './icons.js';

export async function discardImageUploads(api,ids) {
  if(!ids.length)return;
  const result=await api('/api/uploads/discard',{ids});
  if(result?.ok!==true)throw new Error('本地服务未确认释放图片。');
}

export async function confirmRiskyFiles(files,confirm) {
  const risky=files.filter(file=>file.riskWarning);
  if(!risky.length)return [];
  const message='确认随本次消息发送以下文件引用？\n'+risky.map(file=>file.name+(file.warning?'：'+file.warning:'')).join('\n')+'\n\nCodex 可按当前权限读取文件。添加附件时不会执行文件或解压。';
  return await confirm(message)?risky.map(file=>file.id):null;
}

export function mediaLabel(file,model) {
  if(file.category==='video')return '视频 · 仅路径引用';
  if(file.category==='audio')return model?.inputModalities?.includes('audio')?'音频 · 直接发送':'音频 · 仅路径引用';
  return '';
}
export function fileSizeLabel(bytes) {
  if (bytes < 1024) return bytes+' B';
  const units = ['KiB','MiB','GiB','TiB','PiB'];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return Number(value.toFixed(1))+' '+units[unit];
}

export function fileAttachmentCard(document,file,detail=fileSizeLabel(file.size)) {
  const chip = document.createElement('div'); chip.className='attachment-chip attachment-file';
  const label = document.createElement('span'); label.className='attachment-label';
  const name = document.createElement('strong'); name.textContent=file.name; name.title=file.name;
  const metadata = document.createElement('small'); metadata.textContent=detail;
  label.append(name,metadata); chip.append(icon(document,'file'),label);
  return chip;
}

// Only the Windows host can extract a filesystem path from a genuine selected
// File. Constructed Files and browsers without the bridge use the HTTP upload.
export function desktopFileReference(file,bridge=globalThis.chrome?.webview) {
  if (!globalThis.codeCangFileReferences || typeof bridge?.postMessageWithAdditionalObjects !== 'function') return null;
  const requestId=globalThis.crypto.randomUUID();
  return new Promise((resolve,reject)=>{
    function cleanup(){clearTimeout(timer);bridge.removeEventListener('message',receive);}
    function receive(event){
      const data=event.data;
      if(data?.type!=='fileReferenceResult'||data.requestId!==requestId)return;
      cleanup(); if(data.error)reject(new Error(data.error));else resolve(data.record);
    }
    const timer=setTimeout(()=>{cleanup();reject(new Error('桌面文件引用登记超时，请重新选择。'));},90000);
    bridge.addEventListener('message',receive);
    try { bridge.postMessageWithAdditionalObjects({type:'fileReference',requestId,mime:file.type||'application/octet-stream'},[file]); }
    catch(error){cleanup();if(error.name==='DataCloneError')resolve(null);else reject(error);}
  });
}

export const IMAGE_LIMITS = Object.freeze({ count: 5, bytes: 6 * 1024 * 1024 });
const TYPES = new Set(['image/png','image/jpeg','image/webp','image/gif']);
export function validateImageSelection(files, existing = 0) {
  if (existing + files.length > IMAGE_LIMITS.count) throw new Error('每次最多附带 5 张图片。请减少选择后重试。');
  for (const file of files) {
    if (!Number.isFinite(file.size) || file.size <= 0 || file.size > IMAGE_LIMITS.bytes) throw new Error(`${String(file.name).slice(0,160)}：图片须大于 0 且不超过 6 MiB。`);
    if (!TYPES.has(file.type) && !(file.type === '' && /\.(png|jpe?g|webp|gif)$/i.test(file.name))) throw new Error(`${String(file.name).slice(0,160)}：只支持 PNG、JPEG、WebP、GIF 图片。`);
  }
}
export class AttachmentDraft {
  constructor() { this.records = new Map(); }
  add(record) {
    if (!record || typeof record.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(record.id) || !TYPES.has(record.mime) || !Number.isFinite(record.size) || record.size <= 0 || record.size > IMAGE_LIMITS.bytes) throw new Error('本地附件服务返回了无效的图片信息。');
    if (this.records.size >= IMAGE_LIMITS.count && !this.records.has(record.id)) throw new Error('每次最多附带 5 张图片。');
    this.records.set(record.id, { id: record.id, name: String(record.name || '图片').slice(0,160), size: record.size, mime: record.mime });
  }
  remove(id) { this.records.delete(id); }
  values() { return [...this.records.values()].map(record => ({ ...record })); }
  ids() { return [...this.records.keys()]; }
}

export function validateFileSelection(files, existing = 0) {
  if (existing + files.length > 5) throw new Error('图片和文件每次合计最多 5 个。');
  for (const file of files) if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new Error(`${String(file.name).slice(0,160)}：文件为空或大小无效。`);
}
export class FileAttachmentDraft {
  constructor() { this.records = new Map(); }
  add(record) {
    if (!record || typeof record.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(record.id) || typeof record.riskWarning !== 'boolean' || !Number.isSafeInteger(record.size) || record.size <= 0) throw new Error('本地附件服务返回了无效的文件信息。');
    if (this.records.size >= 5 && !this.records.has(record.id)) throw new Error('每次最多附带 5 个文件。');
    this.records.set(record.id, { id:record.id, name:String(record.name || '文件').slice(0,255),size:record.size,mime:String(record.mime || '').slice(0,128),category:String(record.category || 'unknown').slice(0,32),riskWarning:record.riskWarning,warning:String(record.warning || '').slice(0,1000) });
  }
  remove(id) { this.records.delete(id); }
  values() { return [...this.records.values()].map(record=>({...record})); }
  ids() { return [...this.records.keys()]; }
}
