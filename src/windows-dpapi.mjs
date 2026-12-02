import {spawn} from 'node:child_process';
import path from 'node:path';

const contexts = {
  lan: {entropy:'CodexLight.Lan.v1', max:16*1024},
  providers: {entropy:'CodeCang.ProviderProfiles.v1', max:8*1024*1024},
};
// Windows' serialized DPAPI metadata and integrity tag add a small overhead.
export const DPAPI_OVERHEAD_LIMIT = 64*1024;
const failed = () => new Error('Windows 当前用户的数据保护服务无法处理本地凭据');
export function windowsUserEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(?:SystemRoot|windir|SystemDrive|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP)$/i.test(key)));
}

export function windowsDpapi(bytes, mode, purpose) {
  const context=Object.hasOwn(contexts,purpose)?contexts[purpose]:null;
  if(process.platform!=='win32' || !context || !['protect','unprotect'].includes(mode) || !Buffer.isBuffer(bytes))throw failed();
  const protect=mode==='protect',cipherLimit=context.max+DPAPI_OVERHEAD_LIMIT;
  if(!bytes.length || bytes.length>(protect?context.max:cipherLimit))throw failed();
  const maxOutput=protect?cipherLimit:context.max,method=protect?'Protect':'Unprotect';
  // Only these fixed operations and purpose constants appear on the command
  // line. Binary input/output travel through anonymous pipes without a shell.
  const script=`$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$inputStream=[Console]::OpenStandardInput()
$memory=New-Object IO.MemoryStream
$inputStream.CopyTo($memory)
$entropy=[Text.Encoding]::UTF8.GetBytes('${context.entropy}')
$result=[Security.Cryptography.ProtectedData]::${method}($memory.ToArray(),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
$stream=[Console]::OpenStandardOutput()
$stream.Write($result,0,$result.Length)
$stream.Flush()`;
  const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  return new Promise((resolve,reject)=>{
    const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
      {shell:false,windowsHide:true,stdio:['pipe','pipe','ignore'],env:windowsUserEnvironment()});
    let size=0,aborted=false;const chunks=[];
    function abort(){if(aborted)return;aborted=true;child.kill();reject(failed());}
    const timer=setTimeout(abort,15000);
    child.stdout.on('data',chunk=>{
      size+=chunk.length;
      if(size>maxOutput)abort();else if(!aborted)chunks.push(chunk);
    });
    child.stdin.once('error',abort);child.stdout.once('error',abort);
    child.once('error',()=>{clearTimeout(timer);abort();});
    child.once('close',code=>{
      clearTimeout(timer);
      if(aborted)return;
      if(code!==0 || !size){reject(failed());return;}
      resolve(Buffer.concat(chunks,size));
    });
    child.stdin.end(bytes);
  });
}
