export const FILE_ATTACHMENT_REFERENCE_PREFIX='用户选择的本地附件（仅路径引用，内容尚未读取；请按当前权限读取，不执行或自动解包）：';

function referenceFile(line) {
  if (!line.startsWith(FILE_ATTACHMENT_REFERENCE_PREFIX)) return null;
  let file;
  try { file = JSON.parse(line.slice(FILE_ATTACHMENT_REFERENCE_PREFIX.length)); }
  catch { return null; }
  if (!file || typeof file !== 'object' || Object.keys(file).length !== 4 ||
      typeof file.name !== 'string' || !file.name || file.name.length > 255 || /[\\/:\u0000-\u001f]/.test(file.name) ||
      typeof file.path !== 'string' || !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(file.path) ||
      !['archive','unknown','text','pdf','office','code','audio','video'].includes(file.category) || !Number.isSafeInteger(file.size) || file.size < 0) return null;
  return {name:file.name,size:file.size};
}

// The engine can coalesce adjacent text inputs when restoring a turn. Only the
// exact wire records at the end of the user input are presentation metadata.
export function userMessageAttachments(parts) {
  const source = parts.filter(part => part?.type === 'text').map(part => part.text).join('\n');
  if (!source.includes(FILE_ATTACHMENT_REFERENCE_PREFIX)) return {text:source,files:[]};
  const files = [];
  let end = source.length, search = end;
  // Some engines concatenate adjacent parts without even a newline. Read back
  // only complete trailing JSON objects, bounded by the protocol's file count
  // and maximum serialized native path. A filename can itself contain the prefix.
  while (search > 0 && files.length < 5) {
    const index = source.lastIndexOf(FILE_ATTACHMENT_REFERENCE_PREFIX, search - 1);
    if (index < 0 || end - index > 65536) break;
    const file = referenceFile(source.slice(index,end));
    if (file) { files.unshift(file); end = index; }
    search = index;
  }
  return {text:files.length ? source.slice(0,end).trimEnd() : source,files};
}
