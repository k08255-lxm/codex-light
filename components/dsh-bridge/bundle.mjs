// Self-contained build-only bundling. Zero dependency on any parent repository.
// No DSH installation, account access or model execution.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';

const DSH_BUNDLE_FORMAT='codex-light-dsh-bundle-v1';
const NOTICE_MAGIC='Codecang collected notice texts v1\n';
const hashBytes=bytes=>createHash('sha256').update(bytes).digest('hex');
const ordered=value=>Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0));
const sourceDigest=files=>hashBytes(JSON.stringify(ordered(files)));
const hex=/^[a-f0-9]{64}$/;
const plain=x=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.getPrototypeOf(x)===Object.prototype;
const safePath=name=>typeof name==='string'&&name.length<1024&&!name.includes('\\')&&!name.includes(':')&&!/[\x00-\x1f]/.test(name)&&!name.startsWith('/')&&name.split('/').every(p=>p&&p!=='.'&&p!=='..');

function collectNoticeText(input){
 const names=Object.keys(input).sort(),seen=new Set(),groups=new Map(),entries=[],parts=[];let offset=0;
 if(!names.length||names.length>10000)throw Error('Invalid notice count');
 for(const name of names){
  if(!safePath(name)||seen.has(name.toLowerCase()))throw Error('Unsafe notice path');seen.add(name.toLowerCase());
  const bytes=Buffer.from(input[name]);new TextDecoder('utf-8',{fatal:true}).decode(bytes);if(!bytes.length)throw Error('Empty notice');
  const sha256=hashBytes(bytes);let section=groups.get(sha256);
  if(section&&!section.bytes.equals(bytes))throw Error('Notice hash collision');
  if(!section){const title=Buffer.from('\n\n===== '+name+' =====\n');parts.push(title,bytes);offset+=title.length;section={bytes,offset,length:bytes.length};groups.set(sha256,section);offset+=bytes.length;}
  entries.push({path:name,sha256,offset:section.offset,length:section.length});
 }
 return Buffer.concat([Buffer.from(NOTICE_MAGIC+JSON.stringify(entries)+'\n\n'),...parts]);
}
function readNoticeText(input){
 const bytes=Buffer.from(input);if(bytes.length>64*1024*1024||!bytes.subarray(0,Buffer.byteLength(NOTICE_MAGIC)).equals(Buffer.from(NOTICE_MAGIC)))throw Error('Invalid notice collection');
 const end=bytes.indexOf('\n\n',Buffer.byteLength(NOTICE_MAGIC));if(end<0||end>4*1024*1024)throw Error('Invalid notice index');
 const index=JSON.parse(bytes.subarray(Buffer.byteLength(NOTICE_MAGIC),end).toString('utf8')),body=bytes.subarray(end+2),out=Object.create(null);
 if(!Array.isArray(index)||!index.length||index.length>10000)throw Error('Invalid notice index');
 for(const item of index){if(!safePath(item.path)||Object.hasOwn(out,item.path)||!Number.isSafeInteger(item.offset)||!Number.isSafeInteger(item.length)||item.offset<0||item.length<=0||item.offset+item.length>body.length)throw Error('Invalid notice slice');const value=body.subarray(item.offset,item.offset+item.length);if(hashBytes(value)!==item.sha256)throw Error('Notice text changed');out[item.path]=value;}
 if(!collectNoticeText(out).equals(bytes))throw Error('Noncanonical notice collection');
 return out;
}
function bundleFiles(rootDir){
 const resolveRealPath=process.platform==='win32'?fs.realpathSync.native:fs.realpathSync;
 const files={};const real=resolveRealPath(rootDir);if(fs.lstatSync(rootDir).isSymbolicLink())throw Error('Bundle root is a link');
 function walk(dir){for(const item of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
  const file=path.join(dir,item.name),info=fs.lstatSync(file),rel=path.relative(rootDir,file).split(path.sep).join('/');
  if(!safePath(rel)||info.isSymbolicLink()||!resolveRealPath(file).startsWith(real+path.sep))throw Error('Unsafe bundle entry: '+rel);
  if(info.isDirectory())walk(file);else if(info.isFile())files[rel]=hashBytes(fs.readFileSync(file));else throw Error('Nonregular bundle entry: '+rel);
 }}walk(rootDir);return ordered(files);
}
function hashMap(map,label){if(!plain(map)||!Object.keys(map).length||Object.keys(map).length>10000)throw Error('Invalid '+label);const folded=new Set();for(const [name,hash] of Object.entries(map)){if(!safePath(name)||!hex.test(hash)||folded.has(name.toLowerCase()))throw Error('Invalid '+label+' path/hash');folded.add(name.toLowerCase());}}
function verifyDshBundle(rootDir){
 const manifestPath=path.join(rootDir,'manifest.json');if(fs.lstatSync(manifestPath).isSymbolicLink()||fs.statSync(manifestPath).size>4*1024*1024)throw Error('Invalid bundle manifest file');
 const m=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
 if(m.format!==DSH_BUNDLE_FORMAT||m.component!=='codex-light-dsh-bridge'||m.entry!=='src/light-entry.mjs'||m.licenses!=='licenses/manifest.json'||m.builder?.name!=='esbuild'||m.builder.version!=='0.25.12')throw Error('Unsupported bridge bundle');
 hashMap(m.files,'output manifest');hashMap(m.sourceFiles,'source manifest');
 if(!hex.test(m.lockSha256)||!hex.test(m.builder.lockSha256)||m.sourceSha256!==sourceDigest(m.sourceFiles)||Object.hasOwn(m.files,'manifest.json'))throw Error('Invalid bundle provenance');
 const actual=bundleFiles(rootDir);delete actual['manifest.json'];
 if(JSON.stringify(ordered(actual))!==JSON.stringify(ordered(m.files)))throw Error('Bundle file set or content mismatch');
 const required=['src/light-entry.mjs','src/service-runner.mjs','src/server.mjs','src/probe-desktop.cjs','src/dsh-plugin.mjs','src/config.mjs','src/manager.mjs','src/provider-sources.mjs','src/provider-sources-adapter.json','package.json','package-lock.json','LICENSE','THIRD-PARTY-NOTICES.md','assets/DeepSeek-MIT-LICENSE','licenses/manifest.json','node_modules/yaml/package.json','node_modules/yaml/dist/index.js','build-provenance/tool-package-lock.json'];
 const legal=['LICENSE','THIRD-PARTY-NOTICES.md','assets/DeepSeek-MIT-LICENSE'];
 const texts=m.noticeText===undefined?null:(m.noticeText==='THIRD-PARTY-NOTICES.txt'?readNoticeText(fs.readFileSync(path.join(rootDir,m.noticeText))):(()=>{throw Error('Unsupported notice collection')})());
 if(texts){const selected=JSON.parse(fs.readFileSync(path.join(rootDir,'licenses/manifest.json'),'utf8'));if(!Array.isArray(selected))throw Error('Invalid notice rows');const expected=[...new Set(selected.flatMap(row=>row.notices)),...legal,'node_modules/yaml/LICENSE'].sort();if(JSON.stringify(Object.keys(texts).sort())!==JSON.stringify(expected)||expected.some(n=>Object.hasOwn(actual,n)||(m.sourceFiles[n]&&hashBytes(texts[n])!==m.sourceFiles[n])))throw Error('Notice source inventory mismatch');}
 if(required.filter(n=>!texts||!legal.includes(n)).some(name=>!Object.hasOwn(actual,name)))throw Error('Missing required bundle runtime file');
 if(actual['package-lock.json']!==m.lockSha256||actual['build-provenance/tool-package-lock.json']!==m.builder.lockSha256)throw Error('Bundle lock mismatch');
 const json=name=>JSON.parse(fs.readFileSync(path.join(rootDir,name),'utf8'));
 const adapter=json('src/provider-sources-adapter.json');if(adapter.version!==1||['config.mjs','manager.mjs','server.mjs','provider-sources.mjs'].some(name=>adapter.files?.[name]!==actual['src/'+name]))throw Error('Bundle adapter hash mismatch');
 return m;
}

const root=fileURLToPath(new URL('.',import.meta.url));
export const BUNDLE_SOURCE_SCOPES=['src','assets','licenses','LICENSE','README.md','THIRD-PARTY-NOTICES.md','package.json','package-lock.json','manifest.json','build.mjs','bundle.mjs','tools/package.json','tools/package-lock.json'];
function collectSources(){const out={};for(const scope of BUNDLE_SOURCE_SCOPES){const p=path.join(root,scope);if(fs.lstatSync(p).isSymbolicLink())throw Error('Source link refused');if(fs.statSync(p).isDirectory())for(const [name,hash] of Object.entries(bundleFiles(p)))out[scope+'/'+name]=hash;else out[scope]=hashBytes(fs.readFileSync(p));}return ordered(out);}
export async function bundleBridge(){
 const esbuild=await import('./tools/node_modules/esbuild/lib/main.js');if(esbuild.version!=='0.25.12')throw Error('Unexpected esbuild version');
 const toolLock=JSON.parse(fs.readFileSync(path.join(root,'tools/package-lock.json')));if(toolLock.packages?.['node_modules/esbuild']?.version!==esbuild.version)throw Error('Bundler lock mismatch');
 for(const row of Object.values(toolLock.packages).filter(row=>row.resolved)){const url=new URL(row.resolved);if(url.hostname!=='registry.npmjs.org'||url.username||url.password||url.search)throw Error('Bundler must use locked public registry');}
 const out=path.join(root,'dist'),stage=fs.mkdtempSync(path.join(root,'.bundle-stage-'));
 try{
  for(const name of ['assets','licenses','LICENSE','README.md','THIRD-PARTY-NOTICES.md','package.json','package-lock.json'])fs.cpSync(path.join(root,name),path.join(stage,name),{recursive:true});
  fs.mkdirSync(path.join(stage,'src'));
  for(const name of fs.readdirSync(path.join(root,'src')))if(!name.endsWith('.mjs'))fs.cpSync(path.join(root,'src',name),path.join(stage,'src',name));
  const result=await esbuild.build({absWorkingDir:root,entryPoints:fs.readdirSync(path.join(root,'src')).filter(x=>x.endsWith('.mjs')).map(x=>'src/'+x),outdir:path.join(stage,'src'),outExtension:{'.js':'.mjs'},bundle:true,splitting:true,minify:false,format:'esm',platform:'node',target:'node22',metafile:true,legalComments:'eof',banner:{js:"import {createRequire as __bundleCreateRequire} from 'node:module'; const require = __bundleCreateRequire(import.meta.url);"},external:['bufferutil','utf-8-validate','yaml'],plugins:[{name:'preserve-local-source-boundaries',setup(build){build.onResolve({filter:/^\./},a=>a.importer&&path.dirname(a.importer)===path.join(root,'src')?{path:a.path,external:true}:undefined);}}]});
  // ws optional native accelerators remain optional; the tested JS fallback is
  // used. YAML stays a genuine package for runtime createRequire resolution.
  fs.mkdirSync(path.join(stage,'node_modules'));
  fs.cpSync(path.join(root,'node_modules/yaml'),path.join(stage,'node_modules/yaml'),{recursive:true,filter:p=>! /\.d\.(?:ts|mts|cts)(?:\.map)?$/.test(p)});
  const adapter=JSON.parse(fs.readFileSync(path.join(root,'src/provider-sources-adapter.json')));
  for(const name of Object.keys(adapter.files))adapter.files[name]=hashBytes(fs.readFileSync(path.join(stage,'src',name)));
  fs.writeFileSync(path.join(stage,'src/provider-sources-adapter.json'),JSON.stringify(adapter,null,2)+'\n');
  fs.mkdirSync(path.join(stage,'build-provenance'));
  fs.copyFileSync(path.join(root,'tools/package-lock.json'),path.join(stage,'build-provenance/tool-package-lock.json'));
  const sourceFiles=collectSources(),base=JSON.parse(fs.readFileSync(path.join(root,'manifest.json')));
  const dependencyLock=JSON.parse(fs.readFileSync(path.join(root,'package-lock.json')));
  const lockPaths=Object.keys(dependencyLock.packages).filter(n=>n).sort((a,b)=>b.length-a.length),included=new Set(['node_modules/yaml']);
  const emittedInputs=new Set(Object.values(result.metafile.outputs).flatMap(output=>Object.entries(output.inputs).filter(([,info])=>info.bytesInOutput>0).map(([name])=>name)));
  for(const input of emittedInputs){const normalized=input.replaceAll('\\','/');if(!normalized.startsWith('node_modules/'))continue;const owner=lockPaths.find(n=>normalized.startsWith(n+'/'));if(!owner)throw Error('Unattributed distributed module: '+input);included.add(owner);}
  const distributedPackages=Object.fromEntries([...included].sort().map(n=>[n,dependencyLock.packages[n].version]));
  const allLicenseNames=Object.keys(sourceFiles).filter(n=>n.startsWith('licenses/')&&n!=='licenses/manifest.json');
  const sourceLicenses=JSON.parse(fs.readFileSync(path.join(root,'licenses/manifest.json')));
  const selectedLicenses=sourceLicenses.filter(row=>[...included].some(n=>n.slice(n.lastIndexOf('node_modules/')+13)===row.name&&dependencyLock.packages[n].version===row.version));
  if(selectedLicenses.length!==included.size)throw Error('Distributed notice inventory ambiguous');
  fs.writeFileSync(path.join(stage,'licenses/manifest.json'),JSON.stringify(selectedLicenses,null,2)+'\n');
  const noticeNames=[...new Set(selectedLicenses.flatMap(row=>row.notices)),'LICENSE','THIRD-PARTY-NOTICES.md','assets/DeepSeek-MIT-LICENSE','node_modules/yaml/LICENSE'];
  const noticeInputs=Object.fromEntries(noticeNames.map(n=>[n,fs.readFileSync(path.join(stage,n))]));
  const noticeText='THIRD-PARTY-NOTICES.txt',noticeBytes=collectNoticeText(noticeInputs);
  const recovered=readNoticeText(noticeBytes);for(const n of noticeNames)if(!recovered[n].equals(noticeInputs[n]))throw Error('Notice consolidation mismatch');
  fs.writeFileSync(path.join(stage,noticeText),noticeBytes);
  for(const n of new Set([...allLicenseNames,...noticeNames]))fs.unlinkSync(path.join(stage,n));
  const manifest={...base,dependencyCount:included.size,distributedPackages,noticeText,format:DSH_BUNDLE_FORMAT,builder:{name:'esbuild',version:esbuild.version,lockSha256:hashBytes(fs.readFileSync(path.join(root,'tools/package-lock.json')))},sourceFiles,sourceSha256:sourceDigest(sourceFiles),files:bundleFiles(stage)};
  fs.writeFileSync(path.join(stage,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');verifyDshBundle(stage);
  if(fs.existsSync(out)){verifyDshBundle(out);fs.rmSync(out,{recursive:true});}
  fs.renameSync(stage,out);verifyDshBundle(out);
  const bytes=Object.keys(manifest.files).reduce((n,name)=>n+fs.statSync(path.join(out,name)).size,fs.statSync(path.join(out,'manifest.json')).size);
  return {output:out,files:Object.keys(manifest.files).length+1,bytes,modules:Object.keys(result.metafile.inputs).length,distributedPackages,sourceSha256:manifest.sourceSha256};
 }finally{if(fs.existsSync(stage))fs.rmSync(stage,{recursive:true});}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)console.log(JSON.stringify(await bundleBridge()));
