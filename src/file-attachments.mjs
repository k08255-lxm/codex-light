import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {validateAttachmentMetadata, needsJsonLinesCheck, isJsonLinesContent} from './attachment-policy.mjs';

export const FILE_ATTACHMENT_LIMITS=Object.freeze({cacheBytes:200*1024*1024,instanceFiles:20,resolveFiles:5});
export {FILE_ATTACHMENT_REFERENCE_PREFIX} from '../public/file-reference.js';
const cacheFull = () => new Error('附件暂存空间不足，共可暂存 200 MiB。');
export function defaultAttachmentRoot({platform=process.platform,env=process.env,home=os.homedir()}={}){
 const base=platform==='win32'?(env.LOCALAPPDATA||path.join(home,'AppData','Local')):(env.XDG_DATA_HOME||path.join(home,'.local','share'));
 if(!path.isAbsolute(base))throw new Error('Attachment data directory must be absolute');
 return path.join(base,'CodexLight','attachments');
}
async function checkedDirectory(directory,create=false){
 const absolute=path.resolve(directory),base=path.parse(absolute).root;let current=base;
 for(const part of absolute.slice(base.length).split(path.sep).filter(Boolean)){
  current=path.join(current,part);
  let info;
  try{info=await fs.lstat(current);}catch(error){if(!create||error.code!=='ENOENT')throw error;try{await fs.mkdir(current,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}info=await fs.lstat(current);}
  if(info.isSymbolicLink()||!info.isDirectory())throw new Error('Attachment directory contains symlink or non-directory');
 }
 const canonical=await fs.realpath(absolute);
 // Windows realpath can normalize case; keep canonical root from the first initialization.
 return canonical;
}
async function cacheSize(root){
 let bytes=0,entries=0;
 async function walk(folder,depth){
  if(depth>16)throw new Error('Attachment cache nesting exceeds limit');
  if(await checkedDirectory(folder)!==folder)throw new Error('Attachment cache directory changed');
  const dir=await fs.opendir(folder);
  for await(const entry of dir){
   if(++entries>10000)throw new Error('Attachment cache entry count exceeds limit');
   const filename=path.join(folder,entry.name),stat=await fs.lstat(filename);
   if(stat.isSymbolicLink())throw new Error('Attachment cache contains symlink');
   if(stat.isDirectory())await walk(filename,depth+1);
   else if(stat.isFile()){bytes+=stat.size;if(!Number.isSafeInteger(bytes)||bytes>FILE_ATTACHMENT_LIMITS.cacheBytes)throw cacheFull();}
   else throw new Error('Attachment cache contains non-regular entry');
  }
 }
 await walk(root,0);return bytes;
}
function fileMetadata(filename,mime,size){
 const metadata=validateAttachmentMetadata({name:filename,size,mime});
 if(/^image\//i.test(mime.trim())||/\.(png|jpe?g|gif|webp|bmp|tiff?|ico|svg|avif|heic|heif)[ .]*$/i.test(filename))throw new Error('请使用图片附件入口添加图片。');
 return metadata;
}
function sameFile(item,stat){
 return stat.isFile()&&!stat.isSymbolicLink()&&stat.dev===item.dev&&stat.ino===item.ino&&stat.size===item.metadata.size&&stat.mtimeMs===item.mtimeMs&&stat.ctimeMs===item.ctimeMs;
}
export class FileAttachmentStore {
 constructor({root=defaultAttachmentRoot()}={}){
  if(typeof root!=='string'||!path.isAbsolute(root))throw new TypeError('Attachment root must be absolute');
  this.root=path.resolve(root);this.canonical=null;this.owned=new Map();this.closed=false;this.tail=Promise.resolve();
 }
 async ensureRoot(create=false){const root=await checkedDirectory(this.root,create);if(this.canonical&&this.canonical!==root)throw new Error('Attachment root changed');this.canonical=root;return root;}
 serialize(operation){const task=this.tail.then(operation);this.tail=task.catch(()=>{});return task;}
 remember(metadata,stat,cached){
  if(!metadata.size)throw new Error('文件为空。');
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==metadata.size)throw new Error('Attachment file changed');
  const {category}=metadata;
  metadata.riskWarning=category==='archive'||category==='unknown';
  metadata.warning=category==='audio'?'支持音频的模型可直接读取，其他模型仅收到文件路径。':category==='video'?'当前引擎仅发送视频路径。':category==='archive'?'压缩文件，仅发送本地路径。':category==='unknown'?'无法确认文件格式，仅发送本地路径。':'仅发送本地路径，Codex 可按当前权限读取文件。';
  this.owned.set(metadata.id,{metadata,cached,dev:stat.dev,ino:stat.ino,mtimeMs:stat.mtimeMs,ctimeMs:stat.ctimeMs});
  return {...metadata};
 }
 // Called exclusively by the native host with the selected WebView2 File object's path.
 reference(filename,mime){return this.serialize(async()=>{
  if(this.closed)throw new Error('Attachment store closed');
  if(typeof filename!=='string'||!path.isAbsolute(filename))throw new Error('附件路径无效。');
  const stat=await fs.lstat(filename),target=await fs.realpath(filename);
  if(!stat.isFile())throw new Error('请选择普通文件。');
  const metadata=fileMetadata(path.basename(filename),mime,stat.size);
  for(const item of this.owned.values())if(!item.cached&&item.metadata.path===target&&item.metadata.name===metadata.name&&item.metadata.mime===mime&&sameFile(item,stat))return {...item.metadata};
  if(this.owned.size>=FILE_ATTACHMENT_LIMITS.instanceFiles)throw new Error('At most 20 files per instance');
  if(needsJsonLinesCheck(metadata.name,mime)){
   const handle=await fs.open(target,'r');
   try{metadata.category=await isJsonLinesContent(handle,stat.size)?'text':'unknown';}
   finally{await handle.close();}
  }
  return this.remember({...metadata,id:randomUUID(),path:target},stat,false);
 });}
 add(stream,{filename,mime,contentLength}={}){return this.serialize(async()=>{
  if(this.closed)throw new Error('Attachment store closed');
  const initial=fileMetadata(filename,mime,0);
  if(this.owned.size>=FILE_ATTACHMENT_LIMITS.instanceFiles)throw new Error('At most 20 files per instance');
  if(!stream||typeof stream[Symbol.asyncIterator]!=='function')throw new TypeError('Expected async byte stream');
  const root=await this.ensureRoot(true),lock=path.join(root,'.upload-lock');let lockCreated=false,lockIdentity=null,directory=null,target=null,handle=null,identity=null;
  try{
   // Atomic cross-instance/process quota reservation. A crash leaves an explicit busy lock;
   // never guess that another process's lock is stale or remove it automatically.
   try{await fs.mkdir(lock,{mode:0o700});lockCreated=true;lockIdentity=await fs.lstat(lock);}catch(e){if(e.code==='EEXIST')throw new Error('Attachment cache busy or recovery required');throw e;}
   const used=await cacheSize(root),id=randomUUID();
   if(contentLength!==undefined&&used+contentLength>FILE_ATTACHMENT_LIMITS.cacheBytes)throw cacheFull();
   directory=path.join(root,id);await fs.mkdir(directory,{mode:0o700});identity=await fs.lstat(directory);
   const ext=/\.([a-zA-Z0-9]{1,12})$/.exec(filename)?.[1]?.toLowerCase();
   target=path.join(directory,`attachment${ext?'.'+ext:'.bin'}`);const temporary=path.join(directory,'.upload.tmp');
   const checkContents=needsJsonLinesCheck(filename,mime);
   handle=await fs.open(temporary,checkContents?'wx+':'wx',0o600);let size=0;
   for await(const chunk of stream){
    if(this.closed)throw new Error('Attachment store closed');
    if(!(chunk instanceof Uint8Array))throw new TypeError('Attachment chunks must be bytes');
    size+=chunk.byteLength;
    if(used+size>FILE_ATTACHMENT_LIMITS.cacheBytes)throw cacheFull();
    let offset=0;while(offset<chunk.length){const {bytesWritten}=await handle.write(chunk,offset,chunk.length-offset);if(!bytesWritten)throw new Error('Attachment write incomplete');offset+=bytesWritten;}
   }
   let category=initial.category;
   if(checkContents)category=await isJsonLinesContent(handle,size)?'text':'unknown';
   await handle.sync();await handle.close();handle=null;
   if(this.closed)throw new Error('Attachment store closed');
   await this.ensureRoot();const dirStat=await fs.lstat(directory);if(dirStat.isSymbolicLink()||dirStat.dev!==identity.dev||dirStat.ino!==identity.ino||await fs.realpath(directory)!==directory)throw new Error('Attachment upload directory changed');
   await fs.rename(temporary,target);
   return this.remember({...initial,size,category,id,path:target},await fs.lstat(target),true);
  }catch(error){
   if(handle)await handle.close().catch(()=>{});
   // Remove only this attempt's known directory after identity checks, never historical cache.
   if(directory&&identity){try{const s=await fs.lstat(directory);if(!s.isSymbolicLink()&&s.dev===identity.dev&&s.ino===identity.ino&&await fs.realpath(directory)===directory){for(const name of ['.upload.tmp',...(target?[path.basename(target)]:[])])await fs.unlink(path.join(directory,name)).catch(e=>{if(e.code!=='ENOENT')throw e;});await fs.rmdir(directory);}}catch{/* Leave uncertain files rather than touch replacement/user data. */}}
   throw error;
  }finally{if(lockCreated){try{await this.ensureRoot();const s=await fs.lstat(lock);if(s.isDirectory()&&!s.isSymbolicLink()&&s.dev===lockIdentity?.dev&&s.ino===lockIdentity?.ino)await fs.rmdir(lock);}catch{/* Never recursively remove a lock that changed. */}}}
 });}
 async resolve(ids){
  if(this.closed)throw new Error('Attachment store closed');
  if(!Array.isArray(ids)||ids.length>FILE_ATTACHMENT_LIMITS.resolveFiles||new Set(ids).size!==ids.length)throw new TypeError('Resolve up to 5 distinct uploaded IDs');
  const resolved=[];
  for(const id of ids){const item=this.owned.get(id);if(!item)throw new Error('Attachment ID not owned by this instance');
   if(item.cached){await this.ensureRoot();await checkedDirectory(path.dirname(item.metadata.path));}
   const stat=await fs.lstat(item.metadata.path);
   if(!sameFile(item,stat)||await fs.realpath(item.metadata.path)!==item.metadata.path)throw new Error('Attachment reference changed');
   resolved.push({...item.metadata});
  }return resolved;
 }
 listOwned(){return [...this.owned.values()].map(x=>({...x.metadata}));}
 deleteOwned(id){return this.serialize(async()=>{
  const [metadata]=await this.resolve([id]),cached=this.owned.get(id).cached;
  if(cached)await fs.unlink(metadata.path);
  this.owned.delete(id);
  if(cached)await fs.rmdir(path.dirname(metadata.path));
  return {deleted:true,id};
 });}
 async close(){this.closed=true;await this.tail;this.owned.clear();}
}
