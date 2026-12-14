import {spawn} from 'node:child_process';
import {lstat,mkdir,open,rename,unlink} from 'node:fs/promises';
import path from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {tunnelEndpoint} from './lan-access.mjs';
import {windowsDpapi} from './windows-dpapi.mjs';
import {windowsEngineEnv} from './rpc.mjs';
const MAX=16384;
const failure=()=>Object.assign(new Error('无法安全读取或保存远程访问恢复设置。'),{code:'LAN_PERSISTENCE_FAILED',status:409});
function powershell(script,input){return new Promise((resolve,reject)=>{
 const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const child=spawn(exe,['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,env:windowsEngineEnv(process.env),stdio:['pipe','pipe','pipe']});let out='';let failed=false;
 const timer=setTimeout(()=>{failed=true;child.kill();reject(failure());},10000);
 child.stdout.on('data',b=>{out+=b.toString();if(out.length>MAX*2){failed=true;child.kill();reject(failure());}});child.stderr.on('data',()=>{});
 child.on('error',()=>{clearTimeout(timer);reject(failure());});child.on('close',code=>{clearTimeout(timer);if(failed)return;code===0?resolve(out.trim()):reject(failure());});child.stdin.on('error',()=>{});child.stdin.end(input);
});}
export async function dpapi(bytes,mode){
 try{return await windowsDpapi(bytes,mode,'lan');}catch{throw failure();}
}
// NLM GUID retval values cannot be safely marshalled via PowerShell's dynamic
// IDispatch binder. These typed slots follow Microsoft's netlistmgr.h vtable.
const nlmScript=`$ErrorActionPreference='Stop';
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("DCB00002-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
public interface INetworkIdentity {
 [return:MarshalAs(UnmanagedType.BStr)] string GetName();
 void SetName([MarshalAs(UnmanagedType.BStr)] string value);
 [return:MarshalAs(UnmanagedType.BStr)] string GetDescription();
 void SetDescription([MarshalAs(UnmanagedType.BStr)] string value);
 Guid GetNetworkId();
}
[ComImport, Guid("DCB00005-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
public interface IConnectionIdentity {
 [return:MarshalAs(UnmanagedType.Interface)] object GetNetwork();
 [return:MarshalAs(UnmanagedType.VariantBool)] bool IsConnectedToInternet();
 [return:MarshalAs(UnmanagedType.VariantBool)] bool IsConnected();
 int GetConnectivity();
 Guid GetConnectionId();
 Guid GetAdapterId();
}
public static class NlmIdentity {
 public static Guid Network(object value) { return ((INetworkIdentity)value).GetNetworkId(); }
 public static Guid Adapter(object value) { return ((IConnectionIdentity)value).GetAdapterId(); }
}
"@
$request=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())))
$adapters=[Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()
$manager=[Activator]::CreateInstance([type]::GetTypeFromCLSID([guid]'DCB00C01-570F-4A9B-8D69-199FDBA5723B'))
$profiles=@{}
foreach($network in $manager.GetNetworks(1)){
 foreach($connection in $network.GetNetworkConnections()){
  $adapterId=[NlmIdentity]::Adapter($connection).ToString('D')
  $id=[NlmIdentity]::Network($network)
  if($id -eq [guid]::Empty){throw 'network'}
  $profiles[$adapterId]+=@([ordered]@{id=$id.ToString('D'); category=[int]$network.GetCategory()})
 }
}
$results=@()
foreach($name in $request.names){
 $matches=@($adapters | Where-Object {$_.Name -ceq $name})
 if($matches.Count -ne 1){throw 'adapter'}
 $adapter=$matches[0]
 $adapterId=([guid]$adapter.Id).ToString('D')
 $networks=@()
 if($profiles.ContainsKey($adapterId)){$networks=@($profiles[$adapterId] | Sort-Object { $_.id })}
 if($networks.Count -eq 0 -and !$request.discovery){
  # An isolated software adapter (e.g. WSL) may have no NLM profile.
  # A physical link or an unidentified adapter with a gateway must be identified.
  $virtual=@(Get-NetAdapter -IncludeHidden | Where-Object { $_.Name -ceq $name -and $_.Virtual -eq $true -and [guid]$_.InterfaceGuid -eq [guid]$adapter.Id })
  if($virtual.Count -ne 1 -or $adapter.GetIPProperties().GatewayAddresses.Count -gt 0){throw 'unidentified network'}
 }
 $results+=@([ordered]@{adapter=$adapterId; networks=$networks})
}
[Console]::Write((ConvertTo-Json -InputObject $results -Depth 4 -Compress))`;

async function windowsProfiles(names,discovery=false){
 if(process.platform!=='win32')throw failure();
 const input=Buffer.from(JSON.stringify({names,discovery}),'utf8').toString('base64');
 const rows=JSON.parse(await powershell(nlmScript,input));
 if(!Array.isArray(rows)||rows.length!==names.length||rows.some(row=>typeof row?.adapter!=='string'||!Array.isArray(row.networks)))throw failure();
 return rows;
}
const hashNetwork=value=>createHash('sha256').update(value).digest('hex');
function trustedProfile(row){
 const [network]=row.networks;
 return row.networks.length===1&&[1,2].includes(network.category)&&/^[a-f0-9-]{36}$/i.test(network.id)?network:null;
}
export async function windowsTrustedAdapters(names){
 const rows=await windowsProfiles(names,true);
 return names.filter((name,index)=>trustedProfile(rows[index]));
}
export async function windowsNetworkIdentity(name){
 let network;
 try { network=trustedProfile((await windowsProfiles([name]))[0]); }
 catch { /* Windows can briefly report no profile while the adapter reconnects. */ }
 if(!network)throw Object.assign(new Error('Windows 未能确认该网卡处于专用或域网络，无法记住此连接。'),{code:'LAN_NETWORK_UNVERIFIED',status:409});
 // Preserve the exact version 1 fingerprint for previously paired phones.
 return hashNetwork(network.id.toLowerCase());
}
export async function windowsNetworkSnapshot(names){
 const rows=await windowsProfiles(names);
 return rows.map(row=>hashNetwork(JSON.stringify(row)));
}
export function validateLanPreference(v){
 if(v===null)return null;
 if(!v||Object.keys(v).sort().join(',')!=='address,network,port,token,version'||v.version!==1||typeof v.address!=='string'||!Number.isInteger(v.port)||v.port<1||v.port>65535||! /^[a-f0-9]{64}$/.test(v.token)||! /^[a-f0-9]{64}$/.test(v.network))throw failure();
 return {...v};
}
function validateTunnelPreference(v){
 if(v===null)return null;
 if(!v||Object.keys(v).sort().join(',')!=='port,publicOrigin,ssh,token,version'||v.version!==1||
    typeof v.ssh!=='boolean'||typeof v.token!=='string'||!/^[a-f0-9]{64}$/.test(v.token))throw failure();
 const {publicOrigin}=tunnelEndpoint({publicOrigin:v.publicOrigin,port:v.port});
 return {...v,publicOrigin};
}
async function noLinks(file){for(let p=path.resolve(file);;p=path.dirname(p)){try{if((await lstat(p)).isSymbolicLink())throw failure();}catch(e){if(e.code!=='ENOENT')throw e;}if(path.dirname(p)===p)break;}}
export class LanPreferenceStore{
 constructor({root,crypt=dpapi,tunnel=false}={}){
  if(!root||!path.isAbsolute(root))throw failure();
  this.root=root;this.file=path.join(root,tunnel?'tunnel.dpapi':'lan.dpapi');
  this.validate=tunnel?validateTunnelPreference:validateLanPreference;
  this.crypt=crypt;
 }
 async read(){
  await noLinks(this.file);
  let file;
  try{file=await open(this.file,'r');}
  catch(error){if(error.code==='ENOENT')return null;throw failure();}
  try{
   const stat=await file.stat();
   if(!stat.isFile()||stat.size>MAX)throw failure();
   const bytes=await file.readFile();
   if(bytes.length>MAX)throw failure();
   return this.validate(JSON.parse((await this.crypt(bytes,'unprotect')).toString('utf8')));
  }catch{throw failure();}
  finally{await file.close();}
 }
 async write(value){
  this.validate(value);
  const temp=path.join(this.root,'.access-'+randomBytes(16).toString('hex'));
  let file;
  try{
   await noLinks(this.file);
   await mkdir(this.root,{recursive:true,mode:0o700});
   const bytes=await this.crypt(Buffer.from(JSON.stringify(value)),'protect');
   if(bytes.length>MAX)throw failure();
   file=await open(temp,'wx',0o600);
   await file.writeFile(bytes);await file.sync();await file.close();
   await noLinks(this.file);await rename(temp,this.file);
  }catch{throw failure();}
  finally{if(file){await file.close();await unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}}
 }
}
