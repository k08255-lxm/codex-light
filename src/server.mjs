import {createStatisticsRecovery} from './statistics-recovery.mjs';
import {NativeStorageMaintenance} from './native-storage-maintenance.mjs';
import {StorageOperationReservation} from './storage-operation-reservation.mjs';
import {DshWakeup} from './dsh-wakeup.mjs';
import {DshMain,dshStartChoice} from './dsh-main.mjs';
import {DshMainRuntime} from './dsh-main-runtime.mjs';
import {DshCodexDelegation} from './dsh-codex-delegation.mjs';
import {localDshEvents,localDshTaskList,localDshRunSources,priceDshUsage,dshRootCost,readDshStatistics,withLocalDshDatabase} from './dsh-usage.mjs';
import {ConversationMeter} from './conversation-meter.mjs';
import {DshSessionStatistics,mergeDshStatistics} from './dsh-session-statistics.mjs';
import {reviewDshApproval} from './dsh-approval-review.mjs';
import {WslNativeDshBridge} from './dsh-wsl-native.mjs';
import {WslWindowsDshBridge} from './dsh-wsl-windows.mjs';
import {StorageMaintenance} from './storage-maintenance.mjs';
import http from 'node:http';
import {gzip} from 'node:zlib';
import {promisify} from 'node:util';
import {VISUAL_STYLES} from '../public/preferences.js';
import {ConfigSettingsService} from './config-settings.mjs';
import {ModelContextWindows,readModelWindowCatalog} from './model-context-windows.mjs';
import {createSkillsManagement} from './skills-management.mjs';
import {createSkillImporter} from './skill-import.mjs';
import {EngineOnboarding,EngineSetupStore} from './engine-onboarding.mjs';
import {DesktopState} from './desktop-state.mjs';
import {DesktopSleep} from './desktop-sleep.mjs';
import {ProjectStore,openProjectDirectory,projectListSnapshot} from './projects.mjs';
import {projectPathKey} from '../public/projects.js';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, stat, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import {GitCommandActions} from './git-command-actions.mjs';
import {nativeCodex,resolveCodexRuntime,resolveCodexRuntimeAsync,probeCodexVersion,probeCodexVersionAsync,parseCodexVersion} from './runtime-path.mjs';
import {WslRuntime,WslSelectionStore,validateWslSelection,wslProfileId,wslPathToHost,hostPathToWsl,mapWslRequest,mapWslResponse} from './wsl-runtime.mjs';
import {RuntimeManager,windowsRuntimeOccupied} from './runtime-manager.mjs';
import {RuntimeAutomation,RuntimeAutomationStore} from './runtime-automation.mjs';
import {NodeUpdateCheck} from './node-update.mjs';
import {AppUpdateService} from './app-update.mjs';
import {startUpdateChecks} from '../public/ui/auto-update.js';
import {assertUpdateIdle,updateBlockReason,reconcileUpdateWork,UpdateReservation} from './app-update-safety.mjs';
import {PluginActionService} from './plugin-actions.mjs';
import {openWindowsMcp,releaseWindowsMcpOnCompletion} from './windows-mcp.mjs';
import {FileAttachmentStore,FILE_ATTACHMENT_REFERENCE_PREFIX} from './file-attachments.mjs';
import {AccountLoginService} from './account-login.mjs';
import {ProviderProfiles} from './provider-profiles.mjs';
import {availableProviderModels,matchProviderModelIds,prepareProviderSave,testProviderConnection} from './provider-catalog.mjs';
import {metadataFields} from './model-capabilities.mjs';
import {parseProviderImport} from './provider-import.mjs';
import {ProviderQuota} from './provider-quota.mjs';
import {ConversationChildUsage} from './conversation-child-usage.mjs';
import {ProviderRuntime,providerLaunchOptions,providerEngineId} from './provider-runtime.mjs';
import {providerSessionDefaults} from './provider-models.mjs';
import {ProviderLogin,openProviderAuthSession} from './provider-login.mjs';
import {scanLocalCodexUsage,discoverLocalCodexUsageDirectories} from './local-usage-scan.mjs';
import {defaultRolloutRoots,readInlineHistoryContext,readRecordedPermissionMode} from './inline-history.mjs';
import {contextSnapshot} from '../public/context-usage.js';
import {PricingService} from './pricing.mjs';
import {ExchangeRates} from './exchange-rates.mjs';
import {TitleSummaryService} from './title-summary.mjs';
import {StatisticsService,defaultStatisticsRoot} from './statistics.mjs';
import {ArtifactPreviewService} from './artifacts.mjs';
import {HistoryImages} from './history-images.mjs';
import {createRelaySourceCheck} from './ssh-relay-script.mjs';
import {FilePreviewService} from './file-preview.mjs';
import {LanAccess} from './lan-access.mjs';
import {TunnelSettings} from './tunnel-settings.mjs';
import {LanPreferenceStore,windowsNetworkIdentity,windowsNetworkSnapshot,windowsTrustedAdapters} from './lan-preferences.mjs';
import {loadRemoteHostId} from './remote-host-identity.mjs';
import {SshRelay} from './ssh-relay.mjs';
import {GitService} from './git.mjs';
import {TerminalService} from './terminal.mjs';
import { RpcClient } from './rpc.mjs';
import {validServerRequestId,findServerRequest,serverRequestThread} from './server-requests.mjs';
import {dshReviewThreads} from './dsh-review-threads.mjs';
import {ThreadSessions} from './thread-sessions.mjs';
import {ThreadReads} from './thread-reads.mjs';
import {MobileNotificationFeed} from './mobile-notification-feed.mjs';
import {IgnoredQuestions} from './ignored-questions.mjs';
import {validTaskId} from './mobile-task-routes.mjs';
import {SelectionSideChats} from './selection-side-chat.mjs';
import {ThreadListService} from './thread-list.mjs';
import { DemoClient } from './demo.mjs';
import {providerBalance} from './provider-balance.mjs';
import {browserTool,browserResult,isBrowserRequest} from './browser-preview.mjs';
import { validateRpc, validateResponse } from './security.mjs';
import { OperationStore, MUTATING_METHODS } from './operations.mjs';
import { UploadStore } from './uploads.mjs';
import { DshReadService } from './dsh-read.mjs';
import {DshConfigSourcesService,discoverDshInstallation} from './dsh-config-sources.mjs';
import {DshProviderManagement} from './dsh-provider-management.mjs';
import {BundledDshBridge,DshConnectionService} from './dsh-connection.mjs';
import {DshBridgeManager} from './dsh-bridge-manager.mjs';
import {DshDefaultConnection} from './dsh-default-connection.mjs';
import {PrReviewService} from './pr-review.mjs';
import {SessionDefaultsService} from './session-defaults.mjs';
import {SessionPermissions,validPermissionMode,validReasoningChoice} from './session-permissions.mjs';
import {accountIdentityKey} from '../public/account-identity.js';
import {REMOTE_METHODS,validateRemote} from './remote.mjs';
import { createReopener } from './reopen.mjs';

const sharedAccountMethods=new Set(['account/read','account/usage/read','account/rateLimits/read','account/rateLimitResetCredit/consume','account/updated','account/rateLimits/updated']);
function localManagement(method) {
 return typeof method==='string'&&(method.startsWith('remoteControl/')||method==='bridge/accountLogin'
  ||(method.startsWith('account/')&&!sharedAccountMethods.has(method)));
}
function requireLocalManagement(access) {
 if(access!=='local')throw Object.assign(new Error('账号和设备管理请在电脑上操作'),{status:403,code:'LOCAL_ONLY',outcome:'notExecuted'});
}
const publicDir=fileURLToPath(new URL('../public/',import.meta.url));
const trustedExternalHosts=(await readFile(path.join(publicDir,'trusted-external-hosts.txt'),'utf8')).trim().split(/\s+/).join(' ');
const publicFiles={'/config-settings-panel.js':'config-settings-panel.js','/preferences.js':'preferences.js','/plugin-actions-panel.js':'plugin-actions-panel.js','/account-login-panel.js':'account-login-panel.js','/local-usage-panel.js':'local-usage-panel.js','/usage-statistics.js':'usage-statistics.js','/token-pricing.js':'token-pricing.js','/plugins.js':'plugins.js','/plugins.css':'plugins.css','/pr-review-panel.js':'pr-review-panel.js','/terminal.js':'terminal.js','/vendor/xterm.mjs':'vendor/xterm.mjs','/vendor/addon-fit.mjs':'vendor/addon-fit.mjs','/vendor/xterm.css':'vendor/xterm.css','/approval-schemas.js':'approval-schemas.js','/':'index.html','/index.html':'index.html','/app.js':'app.js','/styles.css':'styles.css','/style.css':'style.css','/store.js':'store.js','/dsh.js':'dsh.js','/dsh-live.js':'dsh-live.js','/runtime-panel.js':'runtime-panel.js','/markdown.js':'markdown.js','/submissions.js':'submissions.js','/attachments.js':'attachments.js','/account.js':'account.js','/reasoning.js':'reasoning.js','/remote.js':'remote.js','/icons.js':'icons.js','/state.js':'state.js','/icon.svg':'icon.svg'};
publicFiles['/code-format.js']='code-format.js';
publicFiles['/turn-file-cache.js']='turn-file-cache.js';
publicFiles['/file-reference.js']='file-reference.js';
publicFiles['/ui/select.css']='ui/select.css';publicFiles['/ui/select.js']='ui/select.js';
publicFiles['/vendor/qrcode.js']='vendor/qrcode.js';publicFiles['/ui/pairing.js']='ui/pairing.js';publicFiles['/ui/back-navigation.js']='ui/back-navigation.js';publicFiles['/ui/auto-update.js']='ui/auto-update.js';publicFiles['/ui/welcome-greeting.js']='ui/welcome-greeting.js';
publicFiles['/ui/update-indicator.js']='ui/update-indicator.js';
publicFiles['/ui/desktop-close-preference.js']='ui/desktop-close-preference.js';
publicFiles['/ui/desktop-companion.js']='ui/desktop-companion.js';
publicFiles['/ui/computer-use.js']='ui/computer-use.js';
for(const character of ['nailong','lulu'])publicFiles['/ui/companions/'+character+'.webp']='ui/companions/'+character+'.webp';
publicFiles['/ui/navigation-history.js']='ui/navigation-history.js';publicFiles['/ui/shell-polish.css']='ui/shell-polish.css';
publicFiles['/ui/thread-completion.js']='ui/thread-completion.js';publicFiles['/ui/mobile-layout.js']='ui/mobile-layout.js';
publicFiles['/ui/task-notifications.js']='ui/task-notifications.js';
publicFiles['/ui/task-phase.js']='ui/task-phase.js';
publicFiles['/ui/question-notifications.js']='ui/question-notifications.js';
publicFiles['/ui/skills-view.js']='ui/skills-view.js';
publicFiles['/context-usage.js']='context-usage.js';
publicFiles['/ui/context-details.js']='ui/context-details.js';
publicFiles['/ui/conversation-scroll.js']='ui/conversation-scroll.js';
publicFiles['/ui/turn-timeline.js']='ui/turn-timeline.js';
publicFiles['/ui/offline-snapshot.js']='ui/offline-snapshot.js';
publicFiles['/ui/file-preview.js']='ui/file-preview.js';publicFiles['/ui/file-preview.css']='ui/file-preview.css';
for(const file of ['selection-actions.js','selection-actions.css','message-selection.js','selection-side-chat.js','selection-side-chat.css','side-chat-composer.js','review-lines.js','annotation-records.js','annotation-records.css'])publicFiles['/ui/'+file]='ui/'+file;
publicFiles['/annotation-message.js']='annotation-message.js';
publicFiles['/vendor/primer-octicons/mark-github-16.svg']='vendor/primer-octicons/mark-github-16.svg';
publicFiles['/ui/turn-actions.js']='ui/turn-actions.js';
publicFiles['/ui/cost-currency.js']='ui/cost-currency.js';
publicFiles['/ui/dsh-theme.css']='ui/dsh-theme.css';
const types={'.mjs':'text/javascript; charset=utf-8','.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.webp':'image/webp'};
const gzipStatic=promisify(gzip);
const staticAssetCache=new Map();
async function loadStaticAsset(filename){
 const fullPath=path.join(publicDir,filename);
 const info=await stat(fullPath,{bigint:true});
 const sig=`${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`;
 const cached=staticAssetCache.get(filename);
 if(cached&&cached.sig===sig)return cached;
 const raw=await readFile(fullPath);
 const extension=path.extname(filename),html=filename==='index.html';
 const entry={
  sig,raw,extension,html,
  htmlText:html?raw.toString('utf8'):null,
  rawTag:html?null:`"${createHash('sha256').update(raw).digest('base64url')}"`,
  gz:null,gzTag:null,gzPromise:null,
 };
 staticAssetCache.set(filename,entry);
 return entry;
}
async function getStaticGzip(entry){
 if(entry.gz)return entry;
 if(!entry.gzPromise){
  entry.gzPromise=gzipStatic(entry.raw,{level:1}).then(gz=>{
   entry.gz=gz;
   entry.gzTag=entry.rawTag?entry.rawTag.slice(0,-1)+'-gzip"':null;
   entry.gzPromise=null;
   return entry;
  },error=>{entry.gzPromise=null;throw error;});
 }
 return entry.gzPromise;
}
function acceptsGzip(value) {
 const encodings=new Map(String(value??'').toLowerCase().split(',').map(part=>{
  const [encoding,...params]=part.trim().split(';');
  const quality=params.map(param=>param.trim()).find(param=>param.startsWith('q='));
  return [encoding.trim(),quality?Number(quality.slice(2)):1];
 }));
 return (encodings.get('gzip')??encodings.get('*')??0)>0;
}
publicFiles['/session-controls.js']='session-controls.js';publicFiles['/session-controls.css']='session-controls.css';
publicFiles['/permission-mode.js']='permission-mode.js';
publicFiles['/ui/agent-inspector.js']='ui/agent-inspector.js';
publicFiles['/account-quota.js']='account-quota.js';publicFiles['/ui/account-view.css']='ui/account-view.css';
publicFiles['/delegated-changes.js']='delegated-changes.js';publicFiles['/agent-changes.js']='agent-changes.js';
publicFiles['/change-stats.js']='change-stats.js';
publicFiles['/delegation-monitor.js']='delegation-monitor.js';
publicFiles['/agent-history.js']='agent-history.js';
publicFiles['/wsl-runtime-panel.js']='wsl-runtime-panel.js';
publicFiles['/reasoning-timing.js']='reasoning-timing.js';
publicFiles['/async-answer.js']='async-answer.js';
publicFiles['/ui/async-input.js']='ui/async-input.js';
publicFiles['/ui/browser-preview.js']='ui/browser-preview.js';
publicFiles['/ui/browser-activity.js']='ui/browser-activity.js';
publicFiles['/ui/settings-cards.css']='ui/settings-cards.css';
publicFiles['/ui/loading.css']='ui/loading.css';
publicFiles['/ui/agent-avatar.js']='ui/agent-avatar.js';
publicFiles['/account-identity.js']='account-identity.js';
publicFiles['/ui/title-settings.js']='ui/title-settings.js';
publicFiles['/ui/settings-search.js']='ui/settings-search.js';
publicFiles['/ui/update-indicator.js']='ui/update-indicator.js';
publicFiles['/ui/optimistic-messages.js']='ui/optimistic-messages.js';
for(const file of ['about-view.js','about-view.css','notifications.js'])publicFiles['/ui/'+file]='ui/'+file;
publicFiles['/ui/storage-view.js']='ui/storage-view.js';
for(const file of ['providers-view.js','providers-view.css','provider-quota.js','provider-model-editor.js','dsh-providers.js','dsh-providers.css'])publicFiles['/ui/'+file]='ui/'+file;
for(const file of ['stat-popover.js','usage-filter.js','usage-filter.css','session-speed.js','session-usage.js','usage-range.js','mobile-about.js','question-ignores.js','effort-slider.js','effort-effects.js'])publicFiles['/ui/'+file]='ui/'+file;
publicFiles['/ui/panel-resize.js']='ui/panel-resize.js';publicFiles['/ui/panel-resize.css']='ui/panel-resize.css';publicFiles['/project-name-dialog.js']='project-name-dialog.js';
for(const file of ['history-auto-load.js','format.js','chart.js','stats-view.js','account-view.js','live-changes.js','views.css','paste.js','artifacts.js','agents.js','access.js','lan-view.js','tunnel-view.js','access-pairing-view.js','viewport.js','approvals-view.js','composer.js','dsh-view.js','preferences-view.js','remote-view.js','slash-menu.js','dsh-config-view.js','dsh-connection-view.js','dsh-bridge-view.js'])publicFiles['/ui/'+file]='ui/'+file;
for(const file of ['app-confirm-dialog.js','lan-confirm-dialog.js','history-viewport.js','engine-onboarding.js','engine-onboarding.css','activity-feed.js','activity-feed.css','agent-notices.js','projects.js','project-navigation.js','project-navigation.css'])publicFiles['/'+file]=file;
async function body(req,limit=512*1024){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw new Error('请求太大');chunks.push(chunk);}try{return JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch{throw new Error('无效 JSON');}}
export async function createServer({client,cwd='',command='codex',demo=false,port=0,reopen=false,desktop=false,desktopUpdateTransport='msi',onDesktopTheme,onDesktopKeepAwake,onDesktopPickFolder,desktopBrowser=false,onDesktopLaunchInstaller,desktopStateRoot,nativeStorage,storageMaintenance,storageRoot,projectStore,projectsRoot,openProjectFolder=openProjectDirectory,fileAttachmentRoot,token=randomBytes(32).toString('hex'),prReviewService,runtimeManager,appUpdateService,contextHistoryReader=readInlineHistoryContext,statisticsRoot,lanOptions,tunnelPreferenceStore,sshRelayService,dshConfigSourcesService,dshSharedProvidersService,dshConnectionService,dshBridgeManager,dshMainLauncher,reviewChildApproval,dshCallbackRoot,wslRuntimeService,wslSelectionStore:providedWslSelectionStore,engineNativeCandidate}={}){
 let runtimeSource='configured',wslCandidate=null,wslLaunch=null,runtimeStartupError=null,initialDiscovery=null;
 const wslRuntime=wslRuntimeService||new WslRuntime();
 const wslSelectionStore=providedWslSelectionStore||new WslSelectionStore(desktopStateRoot?{root:desktopStateRoot}:{});
 const runtimeAutomation=desktop&&!demo&&!client&&process.platform==='win32'?new RuntimeAutomation({store:new RuntimeAutomationStore(wslSelectionStore.root)}):null;
 if(runtimeAutomation){
  runtimeAutomation.explicit=!!process.env.CODEX_LIGHT_CODEX||!!command&&!['codex','codex.exe'].includes(command);
 }
 const detectSetupNative=engineNativeCandidate||(async()=>{let candidate;try{candidate=await resolveCodexRuntimeAsync();}catch(error){if(error.code==='CODEX_NOT_FOUND')return null;throw error;}const version=candidate[candidate.source]?.version||candidate.version||(candidate.source==='env'?await probeCodexVersionAsync(candidate.path):null);if(!version)throw new Error('Windows Codex exists but its version could not be verified');return {available:true,version,path:candidate.path,source:candidate.source};});
 const engineSetup=new EngineOnboarding({store:new EngineSetupStore(wslSelectionStore.root),supported:desktop&&!demo&&wslRuntime.platform==='win32',nativeCandidate:detectSetupNative,listDistributions:()=>wslRuntime.distributions(),discoverRunning:typeof wslRuntime.discoverRunning==='function'?()=>wslRuntime.discoverRunning():null,probeDistribution:distribution=>wslRuntime.probe({distribution}),saveSelection:async selection=>{if(selection.target==='native'&&!(await detectSetupNative())?.available)throw new Error('Windows runtime is no longer available');return saveRuntimeSelection(selection);},current:()=>wslCurrent,busy:()=>runtime.upgrading||sessions.queues.size>0||sessions.snapshot().threads.some(t=>t.state!=='idle')});
 const shouldCheckWsl=(!client||wslRuntimeService)&&!demo&&wslRuntime.platform==='win32';
 const [,,readWslSelection,packageJsonRaw]=await Promise.all([
  runtimeAutomation?runtimeAutomation.load():null,
  engineSetup.initialize(),
  shouldCheckWsl?wslSelectionStore.read().catch(error=>{runtimeStartupError=error;return null;}):null,
  readFile(new URL('../package.json',import.meta.url),'utf8'),
 ]);
 const appVersion=JSON.parse(packageJsonRaw).version;
 let wslSelection=readWslSelection,nativeResolvePromise=null;
 if((!client||wslRuntimeService)&&!demo){
  try{
   if(wslSelection){wslCandidate=await wslRuntime.probe(wslSelection);wslPathToHost(wslCandidate.home,wslCandidate.distribution);wslPathToHost(wslCandidate.codexHome,wslCandidate.distribution);wslLaunch=wslRuntime.launch(wslCandidate);command=wslLaunch.command;runtimeSource='wsl';}
   else if(!runtimeStartupError&&!client&&(!command||command==='codex'||command==='codex.exe')){
    nativeResolvePromise=resolveCodexRuntimeAsync({preferredSource:runtimeAutomation?.state.source}).then(resolved=>{
     command=resolved.path;runtimeSource=resolved.source;initialDiscovery=resolved;
    },error=>{runtimeStartupError=error;});
   }
   else if(!runtimeStartupError&&!client){command=nativeCodex({env:{...process.env,CODEX_LIGHT_CODEX:command}});runtimeSource='configured';}
  }catch(error){runtimeStartupError=error;wslCandidate=null;wslLaunch=null;}
 }else runtimeSource=demo?'demo':(client?'client':'configured');
 const wslActive=!!wslSelection;
 const runtimeProfile=wslActive?wslProfileId(wslCandidate||wslSelection):null;
 const runtimeDescriptor={kind:wslActive?'wsl':'native',distribution:wslSelection?.distribution||null};
 const wslCurrent=wslActive?{target:'wsl',distribution:wslSelection.distribution,user:wslCandidate?.user||wslSelection.user,...(wslSelection.codexPath?{codexPath:wslSelection.codexPath}:{})}:{target:'native'};
 const wslLimitations=['WSL 模式可读取所选发行版的 Git 状态和差异；暂存、提交和推送请在 WSL 终端操作。','DSH 必须显式选择所在环境；Windows DSH 仅支持 Windows 盘目录，自动唤醒仅投递到原父对话，失败时可通过 dsh_wait 获取结果。'];
 async function wslStatus(canSelect=true){const selected=wslRuntime.platform==='win32'&&!demo?await wslSelectionStore.read():null;const next=selected?{target:'wsl',...selected}:{target:'native'};return {supported:wslRuntime.platform==='win32'&&!demo,canSelect:canSelect&&wslRuntime.platform==='win32'&&!demo,current:wslCurrent,selected:next,restartRequired:JSON.stringify(next)!==JSON.stringify(wslCurrent),limitations:wslLimitations,...(wslActive?{engineVersion:parseCodexVersion(rpc.version)}:{})};}
 function assertEngineSelectionIdle(){if(runtime.upgrading||sessions.queues.size||dshMain.queues.size||threadSnapshot().threads.some(t=>t.state!=='idle'))throw Object.assign(new Error('Finish active work before changing runtime'),{code:'RUNTIME_BUSY',outcome:'notExecuted'});}
 async function saveRuntimeSelection(selection){
  assertEngineSelectionIdle();
       if(!selection||Array.isArray(selection)||Object.keys(selection).some(key=>!['target','distribution','user','codexPath'].includes(key)))throw new Error('Invalid WSL selection');
       if(selection.target==='native'){if(Object.keys(selection).length!==1)throw new Error('Native selection accepts no WSL parameters');assertEngineSelectionIdle();await wslSelectionStore.save(null);}
       else if(selection.target==='wsl'){const candidate=await wslRuntime.probe(validateWslSelection({distribution:selection.distribution,...(selection.user!==undefined?{user:selection.user}:{}),...(selection.codexPath!==undefined?{codexPath:selection.codexPath}:{})}));if(!candidate.available)throw new Error('无法确定所选非交互环境中的 Linux Codex，请检查诊断或指定 Linux 绝对路径');assertEngineSelectionIdle();await wslSelectionStore.save({distribution:candidate.distribution,user:candidate.user,...(selection.codexPath?{codexPath:selection.codexPath}:{})});}
       else throw new Error('Unknown runtime target');
  return wslStatus();
 }
 const configuredStateRoot=desktopStateRoot||projectStore?.root||projectsRoot;
 if(runtimeProfile){
  const profileBase=path.join(wslSelectionStore.root,'wsl-profiles',runtimeProfile);
  statisticsRoot??=path.join(profileBase,'statistics');projectsRoot??=path.join(profileBase,'projects');fileAttachmentRoot??=path.join(profileBase,'attachments');
 }
 const temporaryState=desktop&&demo&&!desktopStateRoot?await mkdtemp(path.join(os.tmpdir(),'codex-light-demo-state-')):null;
 const desktopState=desktop?new DesktopState({root:desktopStateRoot||temporaryState||undefined}):null;
 const temporaryProjects=demo&&!projectStore?.root&&!projectsRoot?await mkdtemp(path.join(os.tmpdir(),'codex-light-demo-projects-')):null;
 const projects=projectStore||new ProjectStore({root:projectsRoot||temporaryProjects||undefined,...(wslCandidate?{wslDistribution:wslCandidate.distribution}:{})});
 const projectHistory=typeof projects.submitted==='function'?projects:new ProjectStore({root:projectsRoot||temporaryProjects||undefined});
 const dshProjects=new ProjectStore({root:projectHistory.root,platform:projects.platform,wslDistribution:wslCandidate?.distribution??projects.wsl?.distribution,engine:'dsh'});
 // The app's user data outlives an update and is shared by the Windows and WSL engines.
 const remoteDirectory=path.join(desktopState?.root||configuredStateRoot||(runtimeProfile?wslSelectionStore.root:projectHistory.root),'remote-access');
 const tunnelSettings=new TunnelSettings(remoteDirectory);
 let hostIdPromise;
 function hostId(){
  hostIdPromise??=loadRemoteHostId(remoteDirectory).catch(()=>{
   hostIdPromise=null;
   throw Object.assign(new Error('无法安全读取或保存此电脑的远控 ID，请检查用户数据目录。'),{code:'REMOTE_ID_UNAVAILABLE',status:503,outcome:'notExecuted'});
  });
  return hostIdPromise;
 }
 async function remoteIdentity(required){
  try{return {remoteHostId:await hostId(),remoteHostName:os.hostname()};}
  catch(error){if(required)throw error;return {remoteHostId:null,remoteHostName:os.hostname(),remoteIdentityWarning:error.message};}
 }
 const linuxProjectlessRoot=wslCandidate?path.posix.join(wslCandidate.home,'.local','share','codecang','projectless-threads'):null;
 const projectlessRoot=linuxProjectlessRoot?wslPathToHost(linuxProjectlessRoot,wslCandidate.distribution):path.join(projectHistory.root,'projectless-threads');
 const projectlessKeys=[...new Set([projectlessRoot,path.join(projectHistory.root,'projectless-threads')].map(p=>projectPathKey(p)+'/'))];
 const isProjectless=cwd=>{const key=projectPathKey(cwd);return projectlessKeys.some(prefix=>key.startsWith(prefix)&&/^[a-f0-9]{32}$/.test(key.slice(prefix.length)));};
 const projectlessWslCommand=(...args)=>wslRuntime.invoke(['--distribution',wslCandidate.distribution,'--user',wslCandidate.user,'--exec',...args]);
 async function newProjectlessDirectory(host=false){
  const id=randomBytes(16).toString('hex');
  if(!wslCandidate||host)return projectHistory.createProjectlessDirectory(id);
  const directory=path.posix.join(linuxProjectlessRoot,id);
  await projectlessWslCommand('/bin/mkdir','-p','-m','700','--',directory);
  return wslPathToHost(directory,wslCandidate.distribution);
 }
 async function withConversationMetadata(method,output){
  if(!output?.thread&&(method!=='thread/list'||!Array.isArray(output?.data)))return output;
  const hasDsh=(output.thread?[output.thread]:output.data).some(t=>t?.engine==='dsh');
  const [submitted,dshSubmitted]=await Promise.all([projectHistory.submitted().catch(()=>({})),hasDsh?dshProjects.submitted().catch(()=>({})):{}]);
  const apply=thread=>{
   if(!thread?.id)return thread;
   // Earlier versions stored DSH submission timestamps alongside Codex. Read only the verified thread's own entry.
   const activity=thread.engine==='dsh'&&Object.hasOwn(dshSubmitted,thread.id)?dshSubmitted:submitted;
   const submittedAt=Object.hasOwn(activity,thread.id)?activity[thread.id]:null;
   return {...thread,...(isProjectless(thread.cwd)?{projectless:true}:{}),...(submittedAt?{submittedAt}:{})};
  };
  return output.thread?{...output,thread:apply(output.thread)}:{...output,data:output.data.map(apply)};
 }
 const providerHome=wslCandidate?wslPathToHost(wslCandidate.codexHome,wslCandidate.distribution):process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
 const profiles=new ProviderProfiles({
  root:demo||client?null:runtimeProfile?path.join(wslSelectionStore.root,'wsl-profiles',runtimeProfile):desktopState?.root||projectHistory.root,
  runtimeId:!demo&&!client?()=>rpc.activeProfile?.id??null:null,
  authPath:demo||client||(wslActive&&!wslCandidate)?null:path.join(providerHome,'auth.json'),
  applyActive:(profile,commit)=>{
   if(runtimeStartupError)throw new Error('当前运行环境不可用，请先在引擎设置中恢复连接。');
   if(!rpc.switchProvider)throw new Error('切换供应商需要已连接的 Codex 引擎');
   return rpc.switchProvider(profile,commit);
  },
 });
 function createAuthSession(initialAuth){
  if(demo||client||runtimeStartupError)throw new Error('请先连接本机 Codex 引擎，再开始授权。');
  return openProviderAuthSession({command,wslCandidate,wslRuntime,initialAuth});
 }
 const providerLogin=new ProviderLogin({openSession:()=>createAuthSession(),saveAuth:data=>profiles.importData(data)});
 let windowsMcp=null;
 const windowsMcpPromise=desktop&&!demo&&!client&&!wslActive&&process.platform==='win32'
  ?openWindowsMcp(path.join(desktopState.root,'computer-use')).then(value=>{windowsMcp=value;}):Promise.resolve();
 const rpc=client || (demo?new DemoClient():new ProviderRuntime({store:profiles,assertIdle:assertProviderIdle,createAuthSession,
  createClient:profile=>{
   const base=wslLaunch?{...wslLaunch,mapRequest:params=>mapWslRequest(params,value=>wslRuntime.toLinux(value,wslCandidate)),mapResponse:value=>mapWslResponse(value,wslCandidate.distribution)}:{command,cwd:cwd||os.homedir()};
   return new RpcClient(providerLaunchOptions(windowsMcp?.launch(base)??base,profile,{wsl:wslActive}));
  }}));
 let balanceRead=null;
 async function activeBalance(fresh=false){
  const profile=rpc.activeProfile;
  if(profile?.kind!=='api'||!profile.apiKey)return {applicable:false};
  if(!balanceRead||balanceRead.profile!==profile||!balanceRead.pending&&(fresh||Date.now()-balanceRead.at>60000)){
   const entry={profile,pending:true,at:Date.now()};
   balanceRead=entry;
   entry.promise=providerBalance(profiles,profile.id).finally(()=>{entry.pending=false;});
  }
  const result=await balanceRead.promise;
  return profile===rpc.activeProfile?{applicable:false,...result}:{applicable:false};
 }
 const providerQuota=new ProviderQuota({store:profiles,rpc,openSession:()=>createAuthSession()});
 const metadataRoot=statisticsRoot??(!demo&&!client?defaultStatisticsRoot():null);
 const ignoredQuestions=new IgnoredQuestions(metadataRoot,runtimeProfile||['native',process.env.CODEX_HOME||os.homedir()]);
 const contextWindows=new ModelContextWindows(metadataRoot,runtimeProfile||['native',process.env.CODEX_HOME||os.homedir()]);
 const modelWindowCatalog=()=>readModelWindowCatalog(wslActive
  ? (wslCandidate?wslPathToHost(wslCandidate.codexHome,wslCandidate.distribution):null) : rpc.codexHome);
 const dshBridge=dshBridgeManager||new DshBridgeManager({demo});
 const desktopBridge=new BundledDshBridge({bridgeManager:dshBridge});
 const dshMain=new DshMain({root:path.join(projectHistory.root,'dsh-main'),launcher:dshMainLauncher||new DshMainRuntime(desktopBridge,{demo,wsl:wslActive,candidate:wslCandidate,native:()=>dshConnection.bundles?.['native-wsl'],registration:localDshRegistration}),onEvent:observeEngine,onDelegate:(...args)=>delegation.run(...args),reviewApproval:reviewChildApproval??reviewDshChildApproval});
 const privateReviews=dshReviewThreads(rpc,projectHistory.root);
 const nativeVisiblePage=(method,params,options)=>privateReviews.page(p=>rpc.call(method,p,options),params);
 async function routeRead(method,params) {
  privateReviews.guard(params.threadId,params.ancestorThreadId);
  if(method==='thread/loaded/list')return dshMain.loaded(params,rpc.connected?p=>nativeVisiblePage(method,p):null);
  if(method==='thread/list')return nativeVisiblePage(method,params);
  return privateReviews.guardResult(await (dshMain.has(params.threadId)?dshMain.call(method,params):rpc.call(method,params)));
 }
 const sessions=new ThreadSessions(rpc,{contextWindows,onEvent:message=>{desktopSleep?.update();broadcast(message);scheduleMobileTasks();},onThreadLoaded:result=>{statistics.thread(result?.thread,result);mobileNotifications.rememberThread(result?.thread);}});
 const delegation=new DshCodexDelegation({rpc,sessions});
 function threadSnapshot(){return {threads:[...sessions.snapshot().threads,...dshMain.snapshot()]};}
 const sideChats=new SelectionSideChats({rpc,sessions,contextWindows,toEnginePath:wslCandidate?dir=>wslRuntime.toLinux(dir,wslCandidate):undefined,
  changed:(child,revision)=>broadcast({method:'bridge/selectionSideChat',params:{child,revision}})});
 let accountRead=null,sideAccountKey,sideAccountNeedsRead=true;
 function resetSideAccount(){
  accountRead=null;sideAccountKey=undefined;sideAccountNeedsRead=true;
  sideChats.reset();broadcast({method:'bridge/selectionSideChatReset',params:{}});
 }
 function readCurrentAccount(){
  if(accountRead)return accountRead;
  const generation=sideChats.generation;
  // Some engines emit account/updated inside account/read. Share the existing
  // read and compare its identity, independently of the notification's plan.
  const pending=Promise.resolve().then(()=>rpc.call('account/read',{refreshToken:false})).then(result=>{
   if(generation!==sideChats.generation)throw Object.assign(new Error('账户连接已切换，请重新读取。'),{outcome:'notExecuted'});
   const key=accountIdentityKey(result)??result?.account?.type??null;
   if(sideAccountKey!==undefined&&key!==sideAccountKey){
    sideChats.reset();broadcast({method:'bridge/selectionSideChatReset',params:{}});
   }
   sideAccountKey=key;sideAccountNeedsRead=false;
   return result;
  }).finally(()=>{if(accountRead===pending)accountRead=null;});
  accountRead=pending;return pending;
 }
 async function verifySideAccount(){if(accountRead||sideAccountNeedsRead)await readCurrentAccount();}
 const threadReads=new ThreadReads();
 const latestTurnParams=threadId=>({threadId,limit:1,sortDirection:'desc',itemsView:'notLoaded'});
 const mobileNotifications=new MobileNotificationFeed({
  isQuestionIgnored:(threadId,itemId)=>ignoredQuestions.has(threadId,itemId),
  readThread:async threadId=>(await routeRead('thread/read',{threadId,includeTurns:false})).thread,
  readLatestTurn:async threadId=>(await routeRead('thread/turns/list',latestTurnParams(threadId))).data[0],
  changed:scheduleMobileTasks,
 });
 const mobileTaskStreams=new Map();
 const companionStreams=new Set();
 let companionFeedEnabled=false,preferenceWrites=0;
 let companionTurnScan=null,companionTurnDiagnostic=null,companionBaselineReady=false;
 let mobileTaskUpdate=null;
 function mobileSnapshot(details=false,companion=false){
  return mobileNotifications.snapshot({connected:(rpc.connected===true||dshMain.live.size>0)&&!stopping,serverInstance:operations.serverInstance,details,companion,
    threads:threadSnapshot().threads,requests:companion?null:new Map(availableRequests('lan').map(([id,request])=>[id,presentRequest(request)]))});
 }
 function resetCompanionTurnScan(){
  companionTurnScan=null;companionTurnDiagnostic=null;companionBaselineReady=false;mobileNotifications.cancelReconcile();
 }
 function refreshCompanionTurns(threadId){
  const available=()=>companionFeedEnabled&&companionStreams.size>0&&(rpc.connected||dshMain.live.size>0)&&!stopping;
  const visible=id=>validTaskId(id)&&!privateReviews.has(id)&&!sideChats.chats.has(id)&&!titleSummary.isInternal(id)&&!dsh.isReaderThread(id);
  if(!available()||(threadId!==undefined&&!visible(threadId)))return;
  if(companionTurnScan){
   if(threadId!==undefined&&!companionTurnScan.announced.has(threadId)){
    companionTurnScan.announced.add(threadId);
    companionTurnScan.pending.add(threadId);
   }
   return;
  }
  const requested=threadId===undefined?[]:[threadId];
  const scan=companionTurnScan={pending:new Set(requested),announced:new Set(requested),diagnostic:null,awaitingTurn:false};
  const current=()=>companionTurnScan===scan&&available();
  const absent=Symbol();
  async function read(method,params){
   try{return await routeRead(method,params);}
   catch(error){
    const code=error?.code,message=error?.message;
    if(code===-32600&&params.threadId&&[`thread not loaded: ${params.threadId}`,`thread not found: ${params.threadId}`].includes(message))return absent;
    // Keep live events usable when a metadata method fails or is unsupported.
    scan.diagnostic??=method;
    return null;
   }
  }
  async function reconcile(id){
   if(!visible(id))return;
   try{
    const unloaded={thread:{id,status:{type:'notLoaded'}}};
    await mobileNotifications.reconcileThread(id,async()=>{
     const result=await read('thread/read',{threadId:id,includeTurns:false});
     if(result===absent)return unloaded;
     if(!result)return {};
     const {thread}=result;
     if(thread?.id!==id){scan.diagnostic??='thread/read';return {};}
     if(thread.status?.type!=='active'||!current())return {thread};
     const latest=await read('thread/turns/list',latestTurnParams(id));
     if(latest===absent)return unloaded;
     if(latest&&!Array.isArray(latest.data))scan.diagnostic??='thread/turns/list';
     const turn=latest?.data?.[0];
     // Live status can advance before the current turn is present in history.
     if(latest && (!validTaskId(turn?.id) || turn.status!=='inProgress'))scan.awaitingTurn=true;
     return {thread,turn};
    },()=>current()&&visible(id));
   }catch{scan.diagnostic??='reconcile';}
  }
  void (async()=>{
   try{
    if(threadId===undefined){
     // A rollout may end in inProgress after a shutdown. Start with threads
     // loaded by this engine and verify their live status before restoring turns.
     const cursors=new Set();
     let cursor;
     for(let page=0;page<8&&current();page++){
      const result=await read('thread/loaded/list',{limit:100,...(cursor&&{cursor})});
      if(!result)break;
      if(!Array.isArray(result.data)){scan.diagnostic??='thread/loaded/list';break;}
      for(const id of result.data)if(visible(id))scan.pending.add(id);
      cursor=result.nextCursor;
      if(typeof cursor!=='string'||!cursor)break;
      if(cursors.has(cursor)||page===7){scan.diagnostic??='thread/loaded/list';break;}
      cursors.add(cursor);
     }
     // Recheck known turns which may have unloaded without a subscribed event.
     for(const id of mobileNotifications.activeThreadIds())if(visible(id))scan.pending.add(id);
    }
    while(current()&&scan.pending.size){
     const batch=[...scan.pending].slice(0,4);
     for(const id of batch)scan.pending.delete(id);
     await Promise.all(batch.map(reconcile));
    }
   }catch{scan.diagnostic??='reconcile';}
   finally{
    if(companionTurnScan===scan){
     if(current()){
      if(threadId===undefined || scan.awaitingTurn)companionBaselineReady=!scan.diagnostic&&!scan.awaitingTurn;
      companionTurnDiagnostic=scan.diagnostic;
      scheduleMobileTasks();
     }
     companionTurnScan=null;
    }
   }
  })();
 }
 function taskEvent(baseline,mode){
  const {connected,running,finished,backgroundAgents}=mobileSnapshot(mode!=='basic',mode==='companion');
  if(mode==='companion'){
   const diagnostic=companionTurnDiagnostic;
   return 'data: '+JSON.stringify({method:'bridge/companionTasks',params:{connected,running,backgroundAgents,...(connected&&!companionBaselineReady&&{syncing:true}),...(connected&&diagnostic&&{diagnostic:{code:'COMPANION_ACTIVITY_READ_FAILED',stage:diagnostic}})}})+'\n\n';
  }
  return 'data: '+JSON.stringify({method:'bridge/mobileTasks',params:{connected,running,finished,baseline}})+'\n\n';
 }
 function subscribeTasks(res,mode){
  const event=taskEvent(true,mode);
  mobileTaskStreams.set(res,{mode,previous:event});
  res.write(event);
 }
 function configureCompanionFeed(preferences){
  const enabled=preferences.desktopCompanion!=='off';
  if(companionFeedEnabled===enabled)return;
  companionFeedEnabled=enabled;
  for(const res of companionStreams){
   if(enabled&&!res.destroyed)mobileTaskStreams.set(res,{mode:'companion',previous:null});
   else mobileTaskStreams.delete(res);
  }
  if(enabled){scheduleMobileTasks();refreshCompanionTurns();}
  else resetCompanionTurnScan();
 }
 function scheduleMobileTasks(){
  if(!mobileTaskStreams.size||mobileTaskUpdate)return;
  mobileTaskUpdate=setImmediate(()=>{
   mobileTaskUpdate=null;
   if(!mobileTaskStreams.size)return;
   const events=new Map();
   for(const [res,stream] of mobileTaskStreams) {
    if(!events.has(stream.mode))events.set(stream.mode,taskEvent(false,stream.mode));
    const event=events.get(stream.mode);
    if(event===stream.previous)continue;
    if(res.destroyed||res.writableLength>4*1024*1024)res.destroy();
    else {res.write(event);stream.previous=event;}
   }
  });
 }
 const threadList=new ThreadListService({call:nativeVisiblePage});
 const historyImages=new HistoryImages(routeRead);
 const artifacts=new ArtifactPreviewService({projects,readHistoryImage:input=>historyImages.read(input),...(wslCandidate?{wslDistribution:wslCandidate.distribution,rolloutRoots:['sessions','archived_sessions'].map(part=>wslPathToHost(wslCandidate.codexHome+'/'+part,wslCandidate.distribution))}:{})});
 const files=new FilePreviewService({projects,...(wslCandidate?{wslDistribution:wslCandidate.distribution}:{})});
 const git=new GitService(wslCandidate?{run:(directory,args)=>wslRuntime.gitRead(directory,args,wslCandidate),validateDirectory:async directory=>{await wslRuntime.toLinux(directory,wslCandidate);await projects.directory(directory);}}:{});
 const gitActions=new GitCommandActions();
 const sessionPermissions=new SessionPermissions(metadataRoot,runtimeProfile||['native',process.env.CODEX_HOME||os.homedir()]);
 let observedPermissionIdentity;
 async function permissionIdentity(){
  if(demo)return 'demo';
  if(!rpc.connected)throw new Error('Codex 尚未连接，无法读取对话批准方式。');
  if(observedPermissionIdentity!==undefined)return observedPermissionIdentity;
  const generation=accountIdentityGeneration;
  const result=await readCurrentAccount();
  if(generation!==accountIdentityGeneration||!rpc.connected)throw new Error('Codex 账户已变化，请重新读取对话批准方式。');
  return observedPermissionIdentity=accountIdentityKey(result);
 }
 const pricing=new PricingService({root:metadataRoot});
 const exchangeRates=new ExchangeRates({root:metadataRoot});
 let ratesLoaded=null;
 const recentModelDiscovery=new Map();
 function providerCatalogSources(){
  return {
   codexHome:!demo&&!client?providerHome:null,
   readNativePage:rpc.activeProfile?.kind==='api'||!rpc.connected?undefined:params=>rpc.call('model/list',params),
   readCatalog:async()=>{if(!demo&&!client)await pricing.ensureFresh({metadata:true});return pricing.catalog;},
  };
 }
 async function activateProvider(id){
  const profile=id==null||demo?null:await profiles.resolve(id);
  if(profile?.kind!=='api')return profiles.activate(id);
  const incomplete=profile.models.some(model=>{
   const known=profile.modelMetadata?.[model]??{},overrides=profile.modelMetadataOverrides?.[model]??[];
   return metadataFields.some(field=>!Object.hasOwn(known,field)&&!overrides.includes(field)&&
    !(field==='defaultReasoningEffort'&&known.reasoningEfforts?.length===0));
  });
  if(!incomplete||Date.now()-(recentModelDiscovery.get(id)??0)<300000)return profiles.activate(id);
  assertProviderIdle();
  // Older and share-link profiles may contain IDs only. An explicitly
  // configured Responses service can work even when it has no /models route.
  let metadata,warning;
  const sources=providerCatalogSources();
  try{({modelMetadata:metadata}=await availableProviderModels(profiles,{id,baseUrl:profile.baseUrl},fetch,sources));}
  catch{
   ({modelMetadata:metadata}=await matchProviderModelIds(profile.models,profile.baseUrl,sources));
   warning='接口未返回模型列表，已保留原模型菜单。可在编辑中刷新或修正模型数据。';
  }
  const snapshot=await profiles.activate(id,{enrichment:{profile,modelMetadata:metadata??{}}});
  recentModelDiscovery.set(id,Date.now());
  if(warning)snapshot.warning=[snapshot.warning,warning].filter(Boolean).join(' ');
  return snapshot;
 }
 const statistics=new StatisticsService({pricing,root:metadataRoot,getActiveProvider:threadId=>rpc.statisticsProvider?.(threadId)});
 const nativeDshUsage=new DshSessionStatistics();
 async function queryStatistics(input){
  if(demo||input?.cursor||input?.appType==='codex')return statistics.query(input);
   const local=input?.scope==='local';
   const parents=new Set(Array.from(local?statistics.localRows:statistics.rows.values(),row=>row.threadId));
   const roots=await dshMain.statistics();
  const generation=accountIdentityGeneration,registration=await localDshRegistration();
   // A custom Codex import is scoped to its selected log directory. Only
   // a DSH registration or an owned root establishes a DSH profile here.
   if(!registration&&!roots.turns.length)return statistics.query(input);
   const interop=registration?.env?.CODEX_LIGHT_DSH_MODE==='windows'&&wslCandidate;
   const bridgeRegistration=interop?{env:{DSH_SUBAGENT_STATE:desktopBridge.stateDir}}:registration;
   const bridge=parents.size&&await withLocalDshDatabase(bridgeRegistration,db=>readDshStatistics(db,parents))||{turns:[],requests:[]};
   const allowed=local?null:new Set([...bridge.requests.map(r=>r.agentId),...roots.turns.map(r=>r.threadId)]);
   let home=desktopBridge.dshHome;
   if(wslCandidate&&!interop)home=wslPathToHost(registration?.env?.DSH_HOME??wslCandidate.home+'/.dsh',wslCandidate.distribution);
   else if(registration?.env?.DSH_HOME&&path.isAbsolute(registration.env.DSH_HOME))home=registration.env.DSH_HOME;
   else if((local||allowed.size)&&process.platform==='win32'){
     const config=interop?desktopBridge.configDir:registration?.env?.DSH_SUBAGENT_CONFIG;
     if(config&&path.win32.isAbsolute(config)&&!config.startsWith('\\\\')){
       try{const installed=JSON.parse(await readFile(path.join(config,'installation.json'),'utf8'));
         if(typeof installed.env?.DSH_HOME==='string'&&path.isAbsolute(installed.env.DSH_HOME))home=installed.env.DSH_HOME;
       }catch(e){if(e.code!=='ENOENT'&&e.code!=='EACCES')throw e;}
     }
   }
   const native=home?await nativeDshUsage.read(path.join(home,'sessions'),allowed):{sessions:new Map(),warnings:[]};
   const usage=mergeDshStatistics(bridge,roots,native,{includeStandalone:local});
  if(generation!==accountIdentityGeneration)throw new Error('账户已改变，请刷新统计。');
   const result=statistics.query(input,usage);
   result.coverage.notes.push(...native.warnings);
   return result;
 }
 let statisticsNamesRead;
 function rememberStatisticsProviders(entries){
  let changed=false;
  for(const profile of entries)if(profile.kind==='api'&&statistics.rememberProvider(providerEngineId(profile),profile.name))changed=true;
  if(changed)statistics.changed();
 }
 async function statisticsProviderNames(){
  if(!statisticsNamesRead&&![...statistics.rows.values(),...statistics.localRows].some(row=>
   row.managedRoute&&row.provider!=='openai'&&!statistics.providerNames.has(row.provider)))return null;
  statisticsNamesRead??=profiles.apiProfileNames().then(rememberStatisticsProviders);
  try{await statisticsNamesRead;return null;}
  catch{statisticsNamesRead=null;return '暂时无法读取已保存的供应商名称，使用记录中的名称或路由标识。';}
 }
 const contextLive=new Map(),contextFiles=new Map(),contextReads=new Map(),timingCache=new Map();
 const conversationMeter=new ConversationMeter();
 const contextRoots=wslActive?(wslCandidate?['sessions','archived_sessions'].map(dir=>wslPathToHost(wslCandidate.codexHome+'/'+dir,wslCandidate.distribution)):[]):defaultRolloutRoots();
 const meteringRpc={call(method,params){
   if(method==='thread/list'&&dshMain.has(params.ancestorThreadId))return Promise.resolve({data:[],nextCursor:null});
   return routeRead(method,params);
 }};
 const childUsage=new ConversationChildUsage({rpc:meteringRpc,readDshOwner:(parent,id)=>dsh.historicalOwner(parent,id),onChanged:threadId=>broadcast({method:'bridge/childUsageChanged',params:{threadId}}),
  dshSource:async parents=>{
   const config=await dshConnection.read();
   if(!config.exists||config.value?.enabled===false)return null;
   const env=config.value?.env;
   const dir=wslCandidate&&env?.CODEX_LIGHT_DSH_MODE==='windows'?desktopBridge.stateDir:env?.DSH_SUBAGENT_STATE;
   const rows=await conversationMeter.request('dsh',{dir,parents});
   const agents=new Map((rows??[]).map(row=>[row.id,row]));
   return {agents,read:async(parent,id)=>{
    const row=agents.get(id);
    const receipt=row?(row.parent===parent?row.receipt:null):await dsh.usage(parent,id);
    return priceDshUsage(receipt,pricing);
   }};
  },
  readUsage:async thread=>{
   if(thread.path)bindContextFile(thread.id,thread.path);
   await readThreadContext(thread.id,true,true);
   const entry=timingCache.get(thread.id);
   const history=entry?.file===contextFiles.get(thread.id)?entry?.cost:null;
   return statistics.childThreadUsage(thread.id,history?.groups,history?.through);
  }});
 function rememberContext(map,id,value){map.delete(id);map.set(id,value);if(map.size>512)map.delete(map.keys().next().value);}
 function bindContextFile(id,file){
  if(contextFiles.has(id)&&contextFiles.get(id)!==file){
   contextLive.delete(id);contextReads.delete(id);timingCache.delete(id);
  }
  rememberContext(contextFiles,id,file);
 }
 async function readThreadContext(threadId,needTiming=false,includeCost=false){
  if(!contextFiles.has(threadId))return null;
  const live=contextLive.get(threadId);
  const timing=timingCache.get(threadId);
  const fresh=timing?.file===contextFiles.get(threadId)&&Date.now()-timing.at<5000;
  const liveThrough=live?.total?.totalTokens;
  const costFresh=timing?.cost&&Date.now()-timing.cost.at<5000&&
   (!(liveThrough>timing.cost.through)||timing.cost.checkedLiveThrough===liveThrough);
  if(needTiming?fresh&&(!includeCost||costFresh):live)return live;
  const pending=contextReads.get(threadId);
  if(pending){
   const generation=accountIdentityGeneration;
   const result=await pending;
   if(includeCost&&!pending.includeCost&&generation===accountIdentityGeneration)return readThreadContext(threadId,true,true);
   return result;
  }
  const generation=accountIdentityGeneration,wirePath=contextFiles.get(threadId);
  if(typeof wirePath!=='string'||contextReads.size>=4)return null;
  const reading=Promise.resolve().then(async()=>{
   let saved=null,timings=null;
   try{
    const rollout=wslCandidate?wslPathToHost(hostPathToWsl(wirePath,wslCandidate.distribution),wslCandidate.distribution):wirePath;
    const options={rollout,threadId,roots:contextRoots,caseSensitive:wslActive,includeCost,onTimings:value=>{timings=value;}};
    saved=contextHistoryReader===readInlineHistoryContext?await conversationMeter.history(options):await contextHistoryReader(options);
   }catch{/* An unavailable source leaves the thread's context metrics unknown. */}
   if(generation!==accountIdentityGeneration||contextFiles.get(threadId)!==wirePath)return null;
   if(contextReads.get(threadId)===reading){
    const at=Date.now();
    // Live receipts extend this verified prefix even after a timing-only refresh.
    let cost=timing?.file===wirePath?timing.cost:null;
    if(includeCost)cost=timings?.costGroups?{groups:timings.costGroups,through:timings.costThroughTokens,checkedLiveThrough:liveThrough,at}:null;
    rememberContext(timingCache,threadId,{file:wirePath,at,timings,cost});
   }
   return contextLive.get(threadId)||saved;
  });
  reading.includeCost=includeCost;
  contextReads.set(threadId,reading);
  try{return await reading;}finally{if(contextReads.get(threadId)===reading)contextReads.delete(threadId);}
 }
 const titleSummary=new TitleSummaryService(rpc,{root:metadataRoot,demo,...(wslCandidate?{
  codexHome:wslCandidate.codexHome,scratchRoot:wslPathToHost('/tmp',wslCandidate.distribution),toHost:value=>wslPathToHost(value,wslCandidate.distribution),
 }:{ }),onEvent:message=>{mobileNotifications.observe(message);broadcast(message);}});
 let accountIdentityGeneration=0,accountIdentityPending=null;
 let quotaEstimateRead=null;
 async function readQuotaEstimate(){
  if(rpc.activeProfile?.kind==='api')return {applicable:false};
  const generation=accountIdentityGeneration;
  if(quotaEstimateRead?.generation!==generation||Date.now()-quotaEstimateRead.at>=30000){
   const promise=readCurrentAccount().then(async account=>{
    if(account?.account?.type!=='chatgpt'||generation!==accountIdentityGeneration)return {};
    const limits=await rpc.call('account/rateLimits/read',{excludeResetCreditDetails:true});
    return {account,limits,at:Date.now()};
   });
   quotaEstimateRead={generation,at:Date.now(),promise};
  }
  const pending=quotaEstimateRead;
  try{
   const {account,limits,at}=await pending.promise;
   if(generation!==accountIdentityGeneration)throw new Error('账户已改变，请刷新用量。');
   if(!account)return {applicable:false};
   return statistics.quotaEstimate(account,limits,at);
  }catch(error){if(quotaEstimateRead===pending)quotaEstimateRead=null;throw error;}
 }
 function clearStatisticsAccount(){accountIdentityGeneration++;childUsage.reset();void conversationMeter.clear();historyImages.clear();statistics.setAccount(null);accountIdentityPending=null;observedPermissionIdentity=undefined;sessionPermissions.resetAnonymous();contextLive.clear();contextFiles.clear();contextReads.clear();timingCache.clear();}
 async function readStatisticsAccount(){
  if(demo||!rpc.connected)return;
  if(accountIdentityPending)return accountIdentityPending;
  const generation=accountIdentityGeneration;
  const task=(async()=>{try{const result=await readCurrentAccount();if(generation===accountIdentityGeneration)statistics.setAccount(result);}catch{if(generation===accountIdentityGeneration)statistics.setAccount(null);}})();
  accountIdentityPending=task;try{await task;}finally{if(accountIdentityPending===task)accountIdentityPending=null;}
 }
 let usageScan=null,usageScanPromise=null,usageScanDirectory=null,publishLocalScan=false,modelRecovery=createStatisticsRecovery(),modelRecoveryError=null,dshResetError=null;
 function importUsageDirectory(directory,{recoveryOnly=false,range}={}){
  if(wslActive){
   if(!wslCandidate)throw new Error('WSL environment is unavailable');
   const linux=hostPathToWsl(directory,wslCandidate.distribution),relative=path.posix.relative(wslCandidate.codexHome,linux);
   if(relative==='..'||relative.startsWith('../')||path.posix.isAbsolute(relative))throw new Error('Select history inside the active WSL Codex home');
   directory=wslPathToHost(linux,wslCandidate.distribution);
  }
  if(usageScanPromise){
   const exact=wslActive||process.platform!=='win32';
   if(exact?path.resolve(directory)===path.resolve(usageScanDirectory):path.resolve(directory).toLowerCase()===path.resolve(usageScanDirectory).toLowerCase()){
    if(recoveryOnly||publishLocalScan)return usageScanPromise;
   }
   if(!recoveryOnly&&!publishLocalScan)return usageScanPromise.catch(()=>{}).then(()=>{
    if(stopping)throw new Error('应用正在关闭。');
    return importUsageDirectory(directory);
   });
   throw new Error('已有其他目录的扫描正在进行');
  }
  const controller=new AbortController();usageScan=controller;usageScanDirectory=directory;publishLocalScan=!recoveryOnly;
  const timeout=setTimeout(()=>controller.abort(),60000);
  usageScanPromise=(async()=>{
   const priorityThreads=recoveryOnly?statistics.recoveryThreads(range):undefined;
   const scan=await scanLocalCodexUsage(directory,{signal:controller.signal,cacheRoot:metadataRoot,priorityThreads,onlyPriority:recoveryOnly,relatedRange:range});
   if(controller.signal.aborted)throw new Error('扫描已取消，请重试');
   if(!scan.filesRead&&(scan.partial||scan.candidates))throw new Error(scan.diagnosticCounts?.['access-denied']?'无法读取 Codex 日志目录':scan.diagnosticCounts?.cancelled?'扫描已取消，请重试':'目录中没有可读取的 Codex 日志');
   const {recovered}=statistics.importLocal(scan,{publishLocal:publishLocalScan});modelRecoveryError=null;
   if(recovered.updatedRows||recovered.tokenRows||recovered.speedRows||recovered.requestRows)broadcast({method:'bridge/statisticsRecovered',params:{}},{localOnly:true});
   return scan;
  })().finally(()=>{clearTimeout(timeout);usageScan=null;usageScanPromise=null;usageScanDirectory=null;});
  return usageScanPromise;
 }
 function recoverUsage(range){
  return modelRecovery.run(async()=>{
   try{
    const location=wslCandidate?{env:{CODEX_HOME:wslPathToHost(wslCandidate.codexHome,wslCandidate.distribution)},home:wslPathToHost(wslCandidate.home,wslCandidate.distribution)}:wslActive?{env:{},home:''}:{};
    const found=await discoverLocalCodexUsageDirectories(location);
    if(found.directory&&!stopping){
     const before=statistics.recoveryThreads(range);
     if(!before.size)return;
     const first=await importUsageDirectory(found.directory,{recoveryOnly:true,range});
     const after=statistics.recoveryThreads(range);
     // Move newly resolved threads behind the remaining ones on a single bounded
     // follow-up. A fixed budget must not permanently starve older large sessions.
     const limited=['total-size-limit','expanded-total-size-limit','expanded-size-limit','file-count-limit'].some(code=>first.diagnosticCounts[code]);
     const progressed=[...before].some(([thread,rank])=>(after.get(thread)??0)<rank);
     if(!stopping&&limited&&after.size&&progressed)await importUsageDirectory(found.directory,{recoveryOnly:true,range});
    }
    modelRecoveryError=null;
   }catch(error){modelRecoveryError=error.message;}
  });
 }
 const terminal=new TerminalService(rpc,wslActive?{shellCommand:['/bin/sh']}:{});
 const accountLogin=new AccountLoginService(rpc);
 const pluginActions=new PluginActionService({rpc});
 const configSettings=new ConfigSettingsService({rpc});
 const skillsManagement=createSkillsManagement(rpc,{wsl:wslActive});
 const skillImporter=desktop&&!demo&&!wslActive&&typeof onDesktopPickFolder==='function'?createSkillImporter({chooseFolder:onDesktopPickFolder}):null;
 const sessionDefaults=new SessionDefaultsService({rpc,demo});
 const dshConfigSources=dshConfigSourcesService||new DshConfigSourcesService({demo,
  discover:()=>discoverDshInstallation({bundledConfigDir:desktopBridge.configDir})});
 let dshWakeup=null,dshWakeupError=null;
 const callbackDir=dshCallbackRoot??(wslCandidate?path.join(wslSelectionStore.root,'wsl-profiles',runtimeProfile,'callbacks'):path.join(desktopBridge.stateRoot,'callbacks'));
 if(!demo&&(dshCallbackRoot||wslCandidate||desktop&&!client)){try{dshWakeup=new DshWakeup({root:callbackDir,targetIdentity:runtimeProfile||'desktop',rpc,sessions,reviewChildApproval:reviewChildApproval??reviewDshChildApproval,verifyParentMessage:p=>dsh.pendingParentMessage(p),onEvent:message=>{broadcast(message);scheduleMobileTasks();},beforeSend:()=>{if(stopping||engineStopped)throw Object.assign(new Error('Application is stopping'),{code:'CLIENT_CLOSING',outcome:'notExecuted'});updateReservation.assertOpen();if(storage.running)throw Object.assign(new Error('Storage maintenance is active'),{code:'STORAGE_BUSY',outcome:'notExecuted'});if(runtime.upgrading)throw Object.assign(new Error('Runtime upgrade is active'),{code:'RUNTIME_BUSY',outcome:'notExecuted'});}});}catch{dshWakeupError='Automatic DSH wakeup could not initialize; use dsh_wait until callback state is repaired.';}}
 async function localDshRegistration(){
  if(!rpc.connected)return null;
  try{
   const config=await dshConnection.read();
   return config.exists&&config.value?.enabled!==false?config.value:null;
  }catch(error){
   if(error.code==='CODEX_CONFIG_UNAVAILABLE')return null;
   throw error;
  }
 }
 async function reviewDshChildApproval(request){
   const generation=accountIdentityGeneration;
   const registration=request.engine==='dsh'?null:await localDshRegistration();
   let mode;
   if(wslCandidate&&request.engine==='dsh'&&['native-wsl','windows'].includes(request.dshTarget))mode=request.dshTarget;
   else if(wslCandidate){
     if(registration?.env?.CODEX_LIGHT_DSH_TARGET==='wsl')mode='native-wsl';
     else if(registration?.env?.CODEX_LIGHT_DSH_MODE==='windows')mode='windows';
     else return null;
   }
   const bundle=dshConnection.selectBundle(mode);
   const reviewer=await bundle.reviewerStatus();
   if(generation!==accountIdentityGeneration)throw Error('审批期间账户已切换，请手动确认。');
   const answer=await reviewDshApproval({rpc,bundle,reviewer,request:{...request,...(registration&&{registration})}});
   if(generation!==accountIdentityGeneration)throw Error('审批期间账户已切换，请手动确认。');
   return answer;
 }
 const runSources=localDshRunSources();
 const dsh=new DshReadService(rpc,{localChanges:async(parent,id,cwd)=>{
  const registration=await localDshRegistration(),env=registration?.env;
  const dir=wslCandidate&&env?.CODEX_LIGHT_DSH_MODE==='windows'?desktopBridge.stateDir:env?.DSH_SUBAGENT_STATE;
  return dir?checkpoint=>conversationMeter.request('changes',{dir,parent,id,cwd,checkpoint}):null;
 },localList:async parent=>{
  const registration=await localDshRegistration();
   const effective=wslCandidate&&registration?.env?.CODEX_LIGHT_DSH_MODE==='windows'?{env:{DSH_SUBAGENT_STATE:desktopBridge.stateDir}}:registration;
   return localDshTaskList(effective,parent,runSources.for(effective));
 },localEvents:async parent=>{
  const registration=await localDshRegistration();
   const effective=wslCandidate&&registration?.env?.CODEX_LIGHT_DSH_MODE==='windows'?{env:{DSH_SUBAGENT_STATE:desktopBridge.stateDir}}:registration;
   return args=>localDshEvents(effective,parent,args,runSources.for(effective));
 }});
 const probeConnection=()=>dsh.probeConnection(wslCandidate?.home||cwd||os.homedir());
 const dshConnection=dshConnectionService||new DshConnectionService({rpc,demo,bundle:desktopBridge,probeConnection,callbackStatus:()=>dshWakeup?{...dshWakeup.status(),...(dshWakeupError?{error:dshWakeupError}:{})}:null,...(wslCandidate?{bundles:{'native-wsl':new WslNativeDshBridge({candidate:wslCandidate,runtime:wslRuntime,bundle:desktopBridge,queueDescriptor:dshWakeup?.descriptorPath}),windows:new WslWindowsDshBridge({candidate:wslCandidate,wsl:wslRuntime,bundle:desktopBridge,queueDescriptor:dshWakeup?.descriptorPath})}}:{})});
 const dshProviders=dshSharedProvidersService||new DshProviderManagement({desktop:desktopBridge,readCatalog:async()=>{if(!demo&&!client)await pricing.ensureFresh({metadata:true});return pricing.catalog;},registration:async()=>{
  if(!rpc.connected){if(wslActive)throw new Error('DSH registration unavailable');return null;}
  const config=await dshConnection.read();
  return config.exists&&config.value?.enabled!==false?config.value:null;
 },wsl:wslRuntime,candidate:wslCandidate,nativeBundle:dshConnection.bundles?.['native-wsl'],windowsBundle:dshConnection.bundles?.windows,demo});
 const defaultDsh=desktop&&!demo&&!client&&process.platform==='win32'&&(!wslActive||wslCandidate)
  ?new DshDefaultConnection(dshConnection,{canRun:()=>!stopping&&!engineStopped&&rpc.connected&&!runtime.upgrading&&!storage.running&&!updateReservation.reserved}):null;
 const requestTokens=new WeakMap();
 function availableRequests(access){return [...rpc.requests,...dshMain.requests,...(dshWakeup?.approvals.requests??[])].filter(([,request])=>!privateReviews.has(serverRequestThread(request))&&(access==='local'||!localManagement(request.method)&&!isBrowserRequest(request)));}
 function presentRequest(request){let bridgeRequestToken=requestTokens.get(request);if(!bridgeRequestToken){bridgeRequestToken=randomBytes(24).toString('hex');requestTokens.set(request,bridgeRequestToken);}return {...request,bridgeRequestToken};}
 const prReview=prReviewService||new PrReviewService();
 const fileUploads=new FileAttachmentStore(fileAttachmentRoot?{root:fileAttachmentRoot}:{});
 const loginTimers=new Set();
 const updateReservation=new UpdateReservation();
 const storageReservation=new StorageOperationReservation();
 const nodeUpdates=desktop&&!demo&&process.platform==='win32'?new NodeUpdateCheck():null;
 let stopNodeUpdates;
 let stopDshBridgeUpdates;
 const appUpdates=appUpdateService||new AppUpdateService({currentVersion:appVersion,updateTransport:desktop?desktopUpdateTransport:'msi',...(desktop?{launchFn:async(file,metadata)=>{
  if(typeof onDesktopLaunchInstaller!=='function')throw Object.assign(new Error('当前桌面宿主不支持启动应用安装程序'),{outcome:'notExecuted',code:'APP_UPDATE_HOST_UNAVAILABLE'});
  return onDesktopLaunchInstaller(file,metadata);
 }}:{})});
 let initialDesktopPreferences=null,desktopPreferencesError=false;
 await Promise.all([
  nativeResolvePromise,
  windowsMcpPromise,
  ignoredQuestions.load(),
  contextWindows.load(),
  pricing.load(),
  statistics.load(),
  titleSummary.load(),
  desktopState?desktopState.preferences().then(value=>{initialDesktopPreferences=value;},()=>{desktopPreferencesError=true;}):null,
 ]);
 if(runtimeStartupError){if(client)rpc.connected=false;rpc.start=async()=>{throw runtimeStartupError;};}
 const uploads=new UploadStore();const streams=new Map();const operations=new OperationStore();const runtime=runtimeManager||new RuntimeManager({currentPath:runtimeStartupError?'':command,currentSource:runtimeSource,initialDiscovery,operations,rpc,...(process.platform==='win32'&&!client?{occupancy:windowsRuntimeOccupied}:{})});let origin;let stopping=false;let closing;let serviceShutdown;let shutdownError=null;let engineStopped=false;let reopener;let reopenError=null;let remoteEnvironment=null;const remoteClients=new Set();let remotePairing=null;let pairingTimer;let stopAutomaticUpdates;
 const desktopSleep=desktop&&onDesktopKeepAwake?new DesktopSleep({apply:onDesktopKeepAwake,sessions:{entries:sessions.entries,snapshot:threadSnapshot},streams,readDsh:(threadId,agentId)=>dsh.read({threadId,agentId,kind:'status'})}):null;
 async function resolveMessageAttachments(input,{hostPaths=false,model,threadId,dshThread=false}={}){
  const images=input.attachmentIds===undefined?[]:await uploads.resolveInline(input.attachmentIds);
  const files=input.fileAttachmentIds===undefined?[]:await fileUploads.resolve(input.fileAttachmentIds);
  if(files.length+images.length>5)throw new Error('每次最多五个图片和文件附件');
  const accepted=input.confirmedFileAttachmentIds??[];
  if(!Array.isArray(accepted)||new Set(accepted).size!==accepted.length||accepted.some(id=>!files.some(file=>file.id===id)))throw new Error('附件风险确认无效');
  if(files.some(file=>file.riskWarning&&!accepted.includes(file.id)))throw new Error('请确认未知或压缩附件仅作为本地引用，不自动执行或解包');
  const inputs=[...images],descriptions=[];
  let nativeAudio=false;
  if(!dshThread&&files.some(file=>file.category==='audio')){
   const selected=model||sessions.entries.get(threadId)?.model||providerSessionDefaults(rpc.activeProfile,await sessionDefaults.read({})).model;
   if(selected){
    let cursor;
    const seen=new Set();
    do{
     const page=await rpc.call('model/list',{limit:100,...(cursor?{cursor}:{})});
     const row=page.data?.find(row=>row.model===selected);
     if(row){nativeAudio=row.inputModalities?.includes('audio')===true;break;}
     cursor=page.nextCursor;
     if(seen.has(cursor))break;
     seen.add(cursor);
    }while(cursor&&seen.size<20);
   }
  }
  for(const id of input.attachmentIds||[]){
   const {name,size,mime}=uploads.records.get(id);
   descriptions.push({type:'image',name,size,mime});
  }
  for(const file of files){
   const path=wslCandidate&&!hostPaths?await wslRuntime.toLinux(file.path,wslCandidate):file.path;
   if(nativeAudio&&file.category==='audio')inputs.push({type:'localAudio',path});
   else inputs.push({type:'text',text:FILE_ATTACHMENT_REFERENCE_PREFIX+JSON.stringify({name:file.name,path,category:file.category,size:file.size}),text_elements:[]});
   descriptions.push({type:'file',name:file.name,size:file.size,mime:file.mime});
  }
  return {inputs,descriptions};
 }
 const updateWork={rpc,sessions,terminal,dsh,dshMain,dshApprovals:dshWakeup?.approvals,operations,runtime};
 function assertProviderIdle(){
  const reason=rpc.connected?updateBlockReason(updateWork):null;
  if(reason)throw Object.assign(new Error(reason),{status:409,code:'PROVIDER_BUSY'});
  if(stopping||runtime.upgrading||storage.running||updateReservation.reserved||['starting','waiting','canceling','loggingOut'].includes(accountLogin.state)
     ||[...sessions.entries.values()].some(entry=>entry.unpersisted))
   throw Object.assign(new Error('请等待当前操作结束后再切换供应商。'),{status:409,code:'PROVIDER_BUSY'});
 }
 let checkingUpdateWork=null;
 function recheckUpdateWork(requestId){
  if(!checkingUpdateWork)checkingUpdateWork=reconcileUpdateWork({...updateWork,requestId}).finally(()=>{checkingUpdateWork=null;});
  return checkingUpdateWork;
 }
 const sleepPreferenceWarning='无法读取本机偏好，任务与远控防休眠尚未启用。';
 function applySleepPreferences(preferences){
  desktopSleep?.configure(preferences);
  if(desktopState?.persistenceWarning===sleepPreferenceWarning)desktopState.persistenceWarning=null;
 }
 if(desktopState){
  if(!desktopPreferencesError&&initialDesktopPreferences){applySleepPreferences(initialDesktopPreferences);configureCompanionFeed(initialDesktopPreferences);}
  else if(desktopPreferencesError&&desktopSleep)desktopState.persistenceWarning=sleepPreferenceWarning;
 }
 if(runtimeAutomation)runtimeAutomation.emit=()=>broadcast({method:'bridge/runtimeUpdate',params:runtimeAutomation.snapshot()},{localOnly:true});
 let automaticStartup;
 function runtimeView(status){
  if(!runtimeAutomation)return status;
  return {...status,automatic:{...runtimeAutomation.snapshot(),explicit:runtimeAutomation.explicit},startupError:runtimeStartupError?.message||null};
 }
 function clearPairing(){clearTimeout(pairingTimer);remotePairing=null;for(const entry of operations.entries.values())if(entry.method==='remoteControl/pairing/start'&&entry.result){delete entry.result.pairingCode;delete entry.result.manualPairingCode;entry.result.expired=true;}}
 const storage=storageMaintenance||new NativeStorageMaintenance({native:nativeStorage,reservation:storageReservation,root:storageRoot||(process.platform==='win32'&&process.env.LOCALAPPDATA?path.join(process.env.LOCALAPPDATA,'CodexLight'):null),activeProfile:process.env.CODEX_LIGHT_ACTIVE_WEBVIEW_PROFILE||null,imageFiles:()=>uploads.storageFiles?.()||[...uploads.records.values()].map(r=>({path:r.path,size:r.size,ownedTemp:true,cleanupEligible:false})),imageLease:fn=>uploads.withMaintenance?uploads.withMaintenance(fn):fn(),busy:()=>!!(uploads.reserved||uploads.writes?.size||appUpdates.downloading||appUpdates.installing||sessions.queues.size||dshMain.queues.size||rpc.requests.size||threadSnapshot().threads.some(t=>t.state!=='idle')||[...terminal.sessions.values()].some(t=>!['exited','error','disconnected'].includes(t.state))||[...dsh.threads.values()].some(t=>[...t.tasks.values()].some(x=>!['completed','failed','cancelled','canceled','interrupted','context_exhausted'].includes(String(x.status).toLowerCase()))))});
 const json=(res,status,data)=>{
  if(res.destroyed || res.writableEnded)return;
  const payload=Buffer.from(JSON.stringify(data));
  if(res._compressApi&&payload.length>=4096){
   gzipStatic(payload,{level:1}).then(gz=>{
    if(res.destroyed||res.writableEnded)return;
    res.setHeader('Vary','Accept-Encoding');
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Content-Encoding':'gzip','Content-Length':gz.length});
    res.end(gz);
   },()=>{
    if(res.destroyed||res.writableEnded)return;
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Content-Length':payload.length});
    res.end(payload);
   });
   return;
  }
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Content-Length':payload.length});
  res.end(payload);
 };
 const handle=async(req,res,context)=>{
  const requestOrigin=context?.origin??origin,requestToken=context?.token??token,requestAccess=context?.access==='lan'?'lan':'local',requestDesktop=desktop&&requestAccess==='local';
  res._compressApi=requestAccess==='lan'&&acceptsGzip(req.headers['accept-encoding']);
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
  const styleNonce=randomBytes(24).toString('base64');
  res.setHeader('Content-Security-Policy',`default-src 'self'; script-src 'self'; style-src 'self' 'nonce-${styleNonce}'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
  if(req.headers.host!==new URL(requestOrigin).host || (req.headers.origin && req.headers.origin!==requestOrigin)){json(res,403,{error:'拒绝外部来源'});return;}
  let url;try{url=new URL(req.url,requestOrigin);}catch{json(res,400,{error:'无效请求地址'});return;}
  if(url.origin!==requestOrigin){json(res,403,{error:'拒绝外部来源'});return;}
  if(url.pathname==='/health' && req.method==='GET'){json(res,200,{app:'codex-light',serverInstance:operations.serverInstance,pid:process.pid});return;}
  if(url.pathname.startsWith('/api/')){
   const auth=req.headers.authorization||'';const expected=`Bearer ${requestToken}`;
   if(Buffer.byteLength(auth)!==Buffer.byteLength(expected)||!timingSafeEqual(Buffer.from(auth),Buffer.from(expected))){json(res,401,{error:'访问凭据已失效，请重新启动 GUI'});return;}
   try{
    const scopedProjectRoute=url.pathname==='/api/config'||url.pathname==='/api/projects'||url.pathname.startsWith('/api/projects/')||['/api/files/preview','/api/files/download','/api/artifacts/preview'].includes(url.pathname);
    const selectors=scopedProjectRoute?url.searchParams.getAll('engine'):[];
    if(selectors.length>1||selectors.length===1&&!['codex','dsh'].includes(selectors[0]))throw new Error('项目引擎参数无效。');
    const projectEngine=selectors[0]??'codex',requestProjects=projectEngine==='dsh'?dshProjects:projects;
    const initialProjectCwd=projectEngine==='dsh'?'':cwd;
    if(url.pathname.startsWith('/api/providers/'))requireLocalManagement(requestAccess);
    if(wslActive&&(url.pathname.startsWith('/api/dsh/config-sources/')||url.pathname.startsWith('/api/git/')&&url.pathname!=='/api/git/read')){json(res,409,{error:url.pathname.startsWith('/api/git/')?'WSL 模式暂不提供 Git 写操作；可读取状态和差异，暂存、提交和推送请在 WSL 终端操作。':'WSL 模式暂不支持编辑 Windows DSH 配置来源；可在 DSH 连接中选择 Windows DSH。',code:'WSL_UNSUPPORTED',outcome:'notExecuted'});return;}
    if(wslActive&&!wslCandidate&&url.pathname==='/api/git/read')throw Object.assign(new Error('所选 WSL 运行环境不可用，请恢复连接后读取 Git。'),{code:'WSL_RUNTIME_UNAVAILABLE',status:409,outcome:'notExecuted'});
    if(['/api/dsh/config-sources/','/api/dsh/connection/','/api/dsh/providers/','/api/dsh/bridge/'].some(prefix=>url.pathname.startsWith(prefix))&&requestAccess!=='local'){json(res,403,{error:'DSH 配置和连接管理仅限本机',code:'LOCAL_ONLY',outcome:'notExecuted'});return;}
    if(url.pathname.startsWith('/api/storage/')&&requestAccess!=='local'){json(res,403,{error:'存储清理仅限本机，远程设备不能清理宿主数据',code:'LOCAL_ONLY',outcome:'notExecuted'});return;}
    if(storage.running&&req.method==='POST')throw Object.assign(new Error('本机存储维护中，请稍后再试'),{code:'STORAGE_BUSY',status:409,outcome:'notExecuted'});
    if(url.pathname.startsWith('/api/app-update/')&&requestAccess!=='local'){json(res,403,{error:'应用更新仅限本机操作',code:'LOCAL_ONLY',outcome:'notExecuted'});return;}
    if(desktopUpdateTransport==='velopack'&&req.method==='POST'&&!['/api/app-update/status','/api/shutdown'].includes(url.pathname))updateReservation.assertOpen();
    if(stopping&&req.method==='POST'&&url.pathname!=='/api/shutdown')throw Object.assign(new Error('Light 正在关闭，此请求未发送'),{code:'CLIENT_CLOSING',outcome:'notExecuted',status:409});
    if(url.pathname==='/api/events' && req.method==='GET'){
     res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});res.write(': connected\n\n');streams.set(res,requestAccess);
     if(requestAccess==='lan')desktopSleep?.update();
     res.write(`data: ${JSON.stringify({method:'bridge/threadReads',params:threadReads.snapshot()})}\n\n`);
     if(requestDesktop&&url.searchParams.get('companion')==='1'){
      companionStreams.add(res);
      if(companionFeedEnabled){subscribeTasks(res,'companion');refreshCompanionTurns();}
     }else if(url.searchParams.get('mobileTasks')==='1')subscribeTasks(res,url.searchParams.get('details')==='1'?'details':'basic');
     const heartbeat=setInterval(()=>{if(res.writableLength>4*1024*1024)res.destroy();else res.write(': keepalive\n\n');if(mobileTaskStreams.has(res))scheduleMobileTasks();if(companionStreams.has(res))refreshCompanionTurns();},15000);
     res.once('close',()=>{streams.delete(res);mobileTaskStreams.delete(res);if(companionStreams.delete(res)&&!companionStreams.size)resetCompanionTurnScan();clearInterval(heartbeat);if(requestAccess==='lan')desktopSleep?.update();});return;
    }
    if(url.pathname==='/api/mobile/notification-state'){
     if(requestAccess!=='lan'){json(res,403,{error:'仅配对设备可读取手机通知状态',code:'LAN_ONLY'});return;}
     if(req.method!=='GET'){res.setHeader('Allow','GET');json(res,405,{error:'不支持的操作'});return;}
     json(res,200,mobileSnapshot(url.searchParams.get('details')==='1'));return;
    }
    if(url.pathname==='/api/release-notes' && req.method==='GET'){
     const version=url.searchParams.get('version')??appVersion;
     if(!/^\d{1,9}(?:\.\d{1,9}){2}$/.test(version)){json(res,400,{error:'版本号无效'});return;}
     try{json(res,200,{version,notes:await readFile(new URL('../releases/'+version+'.md',import.meta.url),'utf8')});}
     catch(error){if(error.code!=='ENOENT')throw error;json(res,404,{error:'工作台未收录此版本的更新日志'});}
     return;
    }
    if(url.pathname==='/api/status' && req.method==='GET'){
     const identity=await remoteIdentity(requestAccess!=='local');
     if(identity.remoteHostId)res.setHeader('X-CodeCang-Remote-Host-Id',identity.remoteHostId);
     json(res,200,{...identity,appVersion,...(requestAccess==='local'&&rpc.activeProfile?.kind==='api'&&{activeApiId:rpc.activeProfile.id}),connected:rpc.connected,dshMain:dshMain.status(),runtimeTarget:wslActive?'wsl':'native',runtimeUnsupported:wslActive?['gitWrite','dshConfigSources','runtimeUpgrade',...(!wslCandidate?['dshConnection','gitRead']:[])]:[],demo,desktop:requestDesktop,canSyncNativeTheme:requestDesktop&&typeof onDesktopTheme==='function',access:requestAccess,canImportSkill:requestDesktop&&!!skillImporter,stopping,engineStopped,shutdownError,threadSessions:threadSnapshot(),persistenceWarning:desktopState?.persistenceWarning||null,version:rpc.version||null,error:rpc.lastError||null,dshError:dsh.releaseError||dshResetError,dshWakeup:dshWakeup?.status()||{automaticWakeup:false,error:dshWakeupError},pendingRequests:availableRequests(requestAccess).map(([,request])=>presentRequest(request)),serverInstance:operations.serverInstance,operationRetentionMs:operations.retentionMs,reopenAvailable:requestAccess==='local'&&!!reopener,reopenError:requestAccess==='local'?reopenError:null,...(requestAccess==='local'&&!demo?{dshBridge:dshBridge.status()}:{}),...(requestDesktop?{appUpdate:{...appUpdates.status(),demo},nodeUpdate:nodeUpdates?.status}:{})});return;
    }
    if(url.pathname==='/api/lan/tunnel/status'&&req.method==='GET'){
     if(requestAccess!=='local')throw Object.assign(new Error('此操作仅限本机窗口'),{status:403});
     json(res,200,await tunnelStatus());return;
    }
    if(url.pathname==='/api/operations' && req.method==='GET'){
     const operation=operations.get(url.searchParams.get('requestId'));
     if(localManagement(operation.method)||/^(?:app-update|runtime)\//.test(operation.method))requireLocalManagement(requestAccess);
     json(res,200,operation);return;
    }
    if(url.pathname==='/api/config' && req.method==='GET'){json(res,200,{cwd:initialProjectCwd,codexCommand:command});return;}
    if(url.pathname==='/api/projects'&&req.method==='GET'){json(res,200,{...await requestProjects.list({initialCwd:initialProjectCwd}),canPickFolder:requestDesktop&&typeof onDesktopPickFolder==='function'});return;}
    if(url.pathname==='/api/desktop/preferences'&&req.method==='GET'){
     if(!desktopState)throw new Error('仅桌面模式支持本机状态');
     const revision=preferenceWrites;
     const snapshot=await desktopState.preferenceSnapshot();
     if(revision===preferenceWrites)configureCompanionFeed(snapshot.preferences);
     if(desktopSleep&&!desktopSleep.preferences)applySleepPreferences(snapshot.preferences);
     json(res,200,snapshot);return;
    }
    if(req.method!=='POST'){json(res,405,{error:'不支持的操作'});return;}
    if(url.pathname==='/api/questions/ignored'||url.pathname==='/api/questions/ignore'){
     const input=await body(req),{threadId,itemId,itemIds}=input||{};
     privateReviews.guard(threadId);
     if(url.pathname.endsWith('/ignored')){
      if(!Array.isArray(itemIds)||itemIds.length<1||itemIds.length>64)throw Object.assign(new Error('提问列表无效'),{status:400});
      json(res,200,{ignored:itemIds.filter(id=>ignoredQuestions.has(threadId,id))});return;
     }
     if(input?.serverInstance!==operations.serverInstance)throw Object.assign(new Error('连接环境已变化，请重新打开提问'),{status:409});
     await ignoredQuestions.ignore(threadId,itemId);
     mobileNotifications.ignoreQuestion(threadId,itemId);
     broadcast({method:'bridge/questionIgnored',params:{threadId,itemId}});
     json(res,200,{threadId,itemId});return;
    }
    if(url.pathname==='/api/thread-reads'){
     if(requestAccess!=='lan'){json(res,403,{error:'仅配对设备可上报对话已读',code:'LAN_ONLY'});return;}
     const input=await body(req);
     privateReviews.guard(input?.threadId);
     const reads=threadReads.read(input);
     if(reads)broadcast({method:'bridge/threadReads',params:reads});
     json(res,200,{});return;
    }
    if(url.pathname.startsWith('/api/dsh/connection/')){
     const action=url.pathname.slice('/api/dsh/connection/'.length),input=await body(req);
     if(action!=='modelReminder'&&wslActive&&!wslCandidate)throw Object.assign(new Error('The selected WSL runtime is unavailable; reconnect it before configuring DSH.'),{code:'WSL_RUNTIME_UNAVAILABLE',status:409,outcome:'notExecuted'});
     if(!['status','plan','connect','testConnection','modelStatus','saveModel','modelReminder','permissionStatus','savePermission','reviewerStatus','saveReviewer'].includes(action))throw Object.assign(new Error('未知 DSH 连接操作'),{code:'INVALID_INPUT',status:400});
     const result=await dshConnection[action](input);
     if(action==='status'&&defaultDsh)result.defaultConnection=defaultDsh.status;
     if(action==='status'&&!demo&&!result.selectionRequired&&dshConnection.modelStatus)result.modelStatusAvailable=true;
     if(action==='status')result.bridge=dshBridge.status();
     json(res,200,result);return;
    }
    if(url.pathname.startsWith('/api/dsh/bridge/')){
     const action=url.pathname.slice('/api/dsh/bridge/'.length);
     if(!['status','check','install','installLocal','rollback'].includes(action))throw Object.assign(new Error('未知 DSH 桥管理操作'),{code:'INVALID_INPUT',status:400});
     const input=await body(req,action==='installLocal'?34*1024*1024:512*1024);
     if(action==='status'){json(res,200,dshBridge.status());return;}
     if(action==='check'){const next=await dshBridge.check();broadcast({method:'bridge/dshBridgeUpdate',params:next},{localOnly:true});json(res,200,next);return;}
     const next=action==='install'?await dshBridge.install(input):action==='installLocal'?dshBridge.installLocal(input):dshBridge.rollback();
     dshConnection.invalidateCache?.();
     const registrationSync=await dshConnection.syncManagedRegistration();
     broadcast({method:'bridge/dshBridgeUpdate',params:next},{localOnly:true});
     json(res,200,{...next,registrationSync});return;
    }
    if(url.pathname.startsWith('/api/dsh/providers/')){
     const action=url.pathname.slice('/api/dsh/providers/'.length);
     if(!['list','save','remove','models','test','balance','activate','export','import'].includes(action))throw Object.assign(new Error('未知 DSH 供应商操作'),{code:'INVALID_INPUT',status:400});
     const result=await dshProviders.execute(action,await body(req));
     if(['save','remove','activate','import'].includes(action))dshConnection.invalidateCache?.();
     json(res,200,result);return;
    }
    if(url.pathname.startsWith('/api/dsh/config-sources/')){
     const action=url.pathname.slice('/api/dsh/config-sources/'.length),input=await body(req);
     const result=action==='status'?dshConfigSources.status(input):await dshConfigSources.execute(action,input);
     if(action!=='status')dshConnection.invalidateCache?.();
     json(res,200,result);return;
    }
    if(url.pathname==='/api/desktop/theme'){
     if(!desktop||typeof onDesktopTheme!=='function'){json(res,409,{error:'当前窗口不支持原生主题同步'});return;}
     const value=await body(req);
     if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['theme','visualStyle'].includes(key))||!['light','dark'].includes(value.theme)||(Object.hasOwn(value,'visualStyle')&&!VISUAL_STYLES.includes(value.visualStyle)))throw new Error('无效主题');
     if(Object.hasOwn(value,'visualStyle'))onDesktopTheme(value.theme,value.visualStyle);else onDesktopTheme(value.theme);
     json(res,200,{theme:value.theme,...(Object.hasOwn(value,'visualStyle')?{visualStyle:value.visualStyle}:{})});return;
    }
    if(url.pathname==='/api/file-uploads'){
     const filename=decodeURIComponent(String(req.headers['x-filename']||''));const mime=String(req.headers['x-file-mime']||'application/octet-stream');
     const record=await fileUploads.add(req,{filename,mime,contentLength:Number(req.headers['content-length']||0)});const {path:privatePath,...visible}=record;json(res,200,visible);return;
    }
    if(url.pathname==='/api/uploads'){
     const header=req.headers['x-filename'];const filename=header?decodeURIComponent(String(header)):'image';
     if(Number(req.headers['content-length'])>uploads.maxFile)throw new Error('单张图片不能超过 6 MiB');
     json(res,200,await uploads.add(req,{filename}));return;
    }
    const input=await body(req,url.pathname==='/api/providers/import'?9*1024*1024:requestDesktop&&url.pathname==='/api/respond'?4*1024*1024:undefined);
    if(url.pathname==='/api/uploads/discard'){
     if(!input||Array.isArray(input)||Object.keys(input).length!==1||!Object.hasOwn(input,'ids'))throw new Error('待移除的图片标识无效');
     json(res,200,await uploads.discard(input.ids));return;
    }
    privateReviews.guard(input?.threadId,input?.parentThreadId,input?.child,input?.params?.threadId,input?.params?.ancestorThreadId);
    if(url.pathname==='/api/mobile/task-target'){
     if(!validTaskId(input?.threadId)||Object.keys(input).length!==1)throw new Error('通知对话标识无效');
     json(res,200,{threadId:await mobileNotifications.routes.target(input.threadId)});return;
    }
    if(desktopUpdateTransport==='velopack'&&!['/api/app-update/status','/api/shutdown'].includes(url.pathname))updateReservation.assertOpen();
    if(storage.running)throw Object.assign(new Error('本机存储维护中，请稍后再试'),{code:'STORAGE_BUSY',status:409,outcome:'notExecuted'});
    if(url.pathname.startsWith('/api/storage/')){
     const action=url.pathname.slice('/api/storage/'.length);
     const keys={scan:'',plan:'category',apply:'confirmed,id,manifestDigest',restore:'confirmed,recoveryId'};
     if(!Object.hasOwn(keys,action)||!input||typeof input!=='object'||Array.isArray(input)||(!(action==='plan'&&['category','category,mode'].includes(Object.keys(input).sort().join(',')))&&!(action==='apply'&&Object.keys(input).sort().join(',')==='confirmed,id,manifestDigest,msiConfirmed'&&typeof input.msiConfirmed==='boolean')&&Object.keys(input).sort().join(',')!==keys[action]))throw Object.assign(new Error('存储操作参数无效'),{code:'STORAGE_INVALID',status:400,outcome:'notExecuted'});
     if(demo&&action!=='scan')throw Object.assign(new Error('演示模式不能清理真实文件'),{code:'STORAGE_DEMO',status:409,outcome:'notExecuted'});
     json(res,200,await storage[action](input));return;
    }
    if(url.pathname.startsWith('/api/app-update/')){
     const action=url.pathname.slice('/api/app-update/'.length);
     if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('应用更新参数无效');
     if(action==='node-check'&&requestDesktop&&nodeUpdates){
      if(Object.keys(input).length)throw new Error('Node.js 更新参数无效');
      await nodeUpdates.check().catch(()=>{ /* The status includes the concrete lookup failure. */ });
      json(res,200,nodeUpdates.status);return;
     }
     if(action==='network-restored'&&requestDesktop&&(stopAutomaticUpdates||stopNodeUpdates||stopDshBridgeUpdates)){
      if(Object.keys(input).length)throw new Error('应用更新参数无效');
      stopAutomaticUpdates?.reconnect();stopNodeUpdates?.reconnect();stopDshBridgeUpdates?.reconnect();json(res,200,{});return;
     }
     if(action==='status'||action==='check'){
      const recheck=action==='status'&&input.recheckWork===true&&Object.keys(input).length===1;
      if(Object.keys(input).length&&!recheck)throw new Error('应用更新参数无效');
      if(recheck&&appUpdates.status().phase==='ready'&&desktopUpdateTransport==='velopack'&&!updateReservation.reserved)await recheckUpdateWork();
      const result=action==='status'?appUpdates.status():await appUpdates.check();
      const guard=result.phase==='ready'&&desktopUpdateTransport==='velopack'
       ? {installBlocker:updateBlockReason(updateWork)} : {};
      json(res,200,{...result,...guard,demo});return;
     }
     if(!['download','install'].includes(action)){json(res,404,{error:'未知应用更新操作',outcome:'notExecuted'});return;}
     if(demo)throw Object.assign(new Error('演示模式不能下载或安装真实应用更新'),{code:'APP_UPDATE_DEMO',outcome:'notExecuted'});
     const keys=action==='download'?'requestId,version':'confirmed,requestId,version';
     if(Object.keys(input).sort().join(',')!==keys)throw Object.assign(new Error('应用更新参数无效'),{code:'APP_UPDATE_INPUT_INVALID',outcome:'notExecuted'});
     const {requestId,...params}=input;
     const runUpdate=()=>storageReservation.run('update',()=>appUpdates[action](params));
     const result=await operations.execute(requestId,'app-update/'+action,params,async()=>{
      if(action!=='install'||desktopUpdateTransport!=='velopack')return runUpdate();
      return updateReservation.run(()=>assertUpdateIdle({...updateWork,requestId}),runUpdate,()=>recheckUpdateWork(requestId));
     });json(res,200,{...result,demo});return;
    }
    if(url.pathname.startsWith('/api/lan/')){
     if(requestAccess!=='local')throw Object.assign(new Error('此操作仅限本机窗口'),{status:403});
     const isTunnel=url.pathname.startsWith('/api/lan/tunnel/');
     const manager=isTunnel?tunnel:lan;
     const action=url.pathname.slice((isTunnel?'/api/lan/tunnel/':'/api/lan/').length);
     if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('远程访问参数无效');
     if(isTunnel){
      if(action==='settings'){json(res,200,await queueTunnel(()=>tunnelSettings.save(input)));return;}
      if(action==='enable'){json(res,200,await queueTunnel(()=>tunnel.enable(input)));return;}
      if(action==='status'&&!Object.keys(input).length){json(res,200,await tunnelStatus());return;}
      if(['ssh/connect','ssh/prepare','ssh/installer'].includes(action)){
       const fields=Object.keys(input).sort().join(',');
       const draft=action==='ssh/installer' && fields==='port,publicOrigin,randomPorts';
       const connecting=action==='ssh/connect';
       if(connecting ? fields!=='port,previousOrigin,publicOrigin' :
         fields && !draft && !(action==='ssh/installer' && fields==='randomPorts'))throw new Error('公网入口操作参数无效');
       if('randomPorts' in input && typeof input.randomPorts!=='boolean')throw new Error('随机端口选项无效');
       const result=await queueTunnel(async()=>{
        const settings={publicOrigin:input.publicOrigin,port:input.port};
        const id=await hostId();
        if(stopping)throw Object.assign(new Error('公网入口已关闭。'),{status:409});
        const endpoint=connecting?await tunnel.configureTunnel(settings,input.previousOrigin):tunnel.status();
        if(!draft&&!endpoint.enabled)throw Object.assign(new Error('请先开启这台电脑的公网入口。'),{status:409});
        const target={...(draft?settings:{publicOrigin:endpoint.origin,port:endpoint.port}),hostId:id};
        if(action==='ssh/installer')return relay().installer({...target,randomPorts:input.randomPorts});
        await tunnel.setTunnelSsh(true);
        const prepared=await connectRelay(target);
        return connecting?tunnelStatus():prepared;
       });
       if(action==='ssh/installer'){
        const online=await relaySourceAvailable();
        json(res,200,{...result,online,command:online?result.command:'bash ./codecang-relay-setup.sh'});
       }else json(res,200,result);
       return;
      }
      if(Object.keys(input).length)throw new Error('公网入口操作参数无效');
      if(action==='ssh/stop'){
       await queueTunnel(async()=>{try{await tunnel.setTunnelSsh(false);}finally{await sshRelay?.stop();}});
       json(res,200,relayStatus());return;
      }
      if(action==='disable'){json(res,200,await queueTunnel(()=>tunnel.disable()));return;}
      if(action==='rotate'){json(res,200,await queueTunnel(()=>tunnel.rotate()));return;}
     }
     if(action==='enable'){json(res,200,await manager.enable(input));return;}
     if(action==='pairing'&&!isTunnel){json(res,200,await lan.pairing(input));return;}
     const allowed=['status','disable','rotate','pairing','cancelPairing'];
     if(!isTunnel)allowed.push('restore');
     if(!allowed.includes(action)||Object.keys(input).length)throw new Error('远程访问操作参数无效');
     const result=await manager[action]();
     json(res,200,!isTunnel&&['status','disable','restore'].includes(action)?await lan.settingsStatus(result):result);return;
    }
    if(url.pathname==='/api/desktop/pick-folder'){
     if(!desktop||typeof onDesktopPickFolder!=='function'){json(res,409,{error:'当前窗口不支持原生文件夹选择'});return;}
     if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length)throw new Error('文件夹选择参数无效');
     const selected=await onDesktopPickFolder();
     if(selected!==null&&(typeof selected!=='string'||selected.length>4096||selected.includes('\0')||!path.isAbsolute(selected)))throw new Error('原生文件夹选择返回了无效路径');
     json(res,200,{path:selected});return;
    }
    if(url.pathname==='/api/projects/open'){
     if(requestAccess!=='local')throw Object.assign(new Error('在资源管理器中打开仅限本机'),{status:403});
     const field=input&&typeof input==='object'&&!Array.isArray(input)?Object.keys(input).join(','):'';
     if(!['id','path'].includes(field)||typeof input[field]!=='string'||!input[field])throw new Error('项目参数无效');
     let folder=input.path;
     if(field==='id'){
      const project=(await requestProjects.list()).projects.find(item=>item.id===input.id);
      if(!project)throw new Error('找不到该项目，请刷新项目列表。');
      folder=project.path;
     }
     if(/^\/(?!\/)/.test(folder)){
      if(wslCandidate)folder=wslPathToHost(folder,wslCandidate.distribution);
      else if(process.platform==='win32')throw new Error('此项目使用 Linux 路径，请先连接对应的 WSL 发行版。');
     }
     if(process.platform==='win32'&&!/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(folder))throw new Error('项目文件夹路径无效');
     await openProjectFolder(await requestProjects.directory(folder));
     json(res,200,{opened:true});return;
    }
    if(url.pathname==='/api/projects/navigation'){
     if(requestAccess!=='local')throw Object.assign(new Error('项目排列仅由本机保存'),{status:403});
     if(!Array.isArray(input?.order)||Object.keys(input).some(key=>!['order','depth'].includes(key)))throw new Error('项目排列参数无效');
     await requestProjects.saveNavigationOrder(input.order,input.depth);json(res,200,{});return;
    }
    if(url.pathname==='/api/projects/update'){
     if(!input||typeof input!=='object'||Array.isArray(input)||typeof input.id!=='string'||Object.keys(input).some(key=>!['id','name','pinned'].includes(key)))throw new Error('项目参数无效');
     const {id,...changes}=input;json(res,200,projectListSnapshot(await requestProjects.updateMetadata(id,changes),initialProjectCwd));return;
    }
    if(['/api/projects/add','/api/projects/select','/api/projects/remove'].includes(url.pathname)){
     const action=url.pathname.slice('/api/projects/'.length),field=action==='add'?'path':'id';
     if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>key!==field&&(action!=='add'||!['recent','select'].includes(key)))||
        (typeof input[field]!=='string'&&(action!=='select'||input[field]!==null))||(input.recent!==undefined&&typeof input.recent!=='boolean')||(input.select!==undefined&&typeof input.select!=='boolean'))throw new Error('项目参数无效');
     if(action==='add'&&isProjectless(input.path))throw new Error('无项目对话的专用目录不能添加为项目。');
     json(res,200,projectListSnapshot(await requestProjects[action](input[field],input.recent,input.select),initialProjectCwd));return;
    }
    if(url.pathname==='/api/session/defaults'){
     const profile=rpc.activeProfile;
     json(res,200,providerSessionDefaults(profile,await sessionDefaults.read(input)));return;
    }
    if(url.pathname==='/api/thread/context'){
     if(!input||Object.keys(input).join(',')!=='threadId'||typeof input.threadId!=='string'||!input.threadId||input.threadId.length>256||/[\x00-\x20\x7f]/.test(input.threadId))throw new Error('上下文用量参数无效');
     json(res,200,{snapshot:dshMain.has(input.threadId)?dshMain.context(input.threadId):await readThreadContext(input.threadId)});return;
    }
    if(url.pathname==='/api/session/permission'){
     const keys=Object.keys(input||{}).sort().join(',');
     if(!['threadId','mode,scope,threadId'].includes(keys))throw new Error('对话批准方式参数无效');
     if(dshMain.has(input.threadId)){
      const t=dshMain.history.threads.get(input.threadId);
      if(!t||keys!=='threadId')throw Object.assign(new Error('DSH 使用创建会话时的权限预设。'),{code:'DSH_UNSUPPORTED'});
      json(res,200,{scope:'dsh-main',mode:t.permission==='danger-full-access'?'full':'request',sandbox:t.permission});return;
     }
     const identity=await permissionIdentity();
     const writing=keys!=='threadId';
     const saved=await sessionPermissions.access(identity,input.threadId,writing?input:null);
     const wirePath=contextFiles.get(input.threadId);
     if(!writing&&!saved.mode&&wirePath){
      try{
       const rollout=wslCandidate?wslPathToHost(hostPathToWsl(wirePath,wslCandidate.distribution),wslCandidate.distribution):wirePath;
       saved.observedMode=await readRecordedPermissionMode({rollout,threadId:input.threadId,roots:contextRoots,caseSensitive:wslActive});
      }catch{saved.observedMode=null;} // Missing or inaccessible history carries no permission evidence.
     }
     if(writing)broadcast({method:'bridge/sessionPermissionChanged',params:{threadId:input.threadId,scope:saved.scope}});
     json(res,200,saved);return;
    }
    if(url.pathname==='/api/session/reasoning'){
     if(!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).some(key=>!['threadId','scope','provider','model','effort'].includes(key)))throw new Error('对话模型设置参数无效。');
     const {threadId,scope,...patch}=input;
     if(dshMain.has(threadId)){
      const t=dshMain.history.threads.get(threadId);
      if(scope===undefined){
       if(Object.keys(patch).length)throw new Error('缺少对话设置标识。');
       json(res,200,{scope:'dsh-main',provider:t.modelProvider??null,model:t.model??null,effort:t.effort??null});return;
      }
      if(scope!=='dsh-main')throw Object.assign(new Error('DSH 对话设置标识无效。'),{code:'INVALID_INPUT',status:400});
      if(patch.effort!==undefined&&patch.effort!==null&&!['off','minimal','low','medium','high','xhigh','max'].includes(patch.effort))throw Object.assign(new Error('请选择有效的 DSH 思考强度。'),{code:'INVALID_INPUT',status:400});
      if(patch.provider!==undefined&&patch.provider!==null&&(typeof patch.provider!=='string'||patch.provider.length>128))throw Object.assign(new Error('请选择有效的 DSH 供应商。'),{code:'INVALID_INPUT',status:400});
      if(patch.model!==undefined&&patch.model!==null&&(typeof patch.model!=='string'||patch.model.length>256))throw Object.assign(new Error('请选择有效的 DSH 模型。'),{code:'INVALID_INPUT',status:400});
      json(res,200,await dshMain.updateReasoning(threadId,patch));return;
     }
     const identity=await permissionIdentity(),generation=accountIdentityGeneration;
     const checkScope=()=>{if(generation!==accountIdentityGeneration || scope!==sessionPermissions.scope(identity))throw new Error('账户已变化，请重新打开此对话。');};
     if(scope===undefined){
      if(Object.keys(patch).length)throw new Error('缺少对话设置账户标识。');
      json(res,200,await sessionPermissions.reasoning(identity,threadId));return;
     }
     checkScope();
     const fields=Object.keys(patch);
     if(!validReasoningChoice(patch,{allowInherit:true}))throw new Error('请选择有效的对话模型或思考强度。');
     const saved=await sessions.serial(threadId,async()=>{
      checkScope();
      const previous=await sessionPermissions.reasoning(identity,threadId);
      const native=Object.fromEntries(Object.entries(patch).filter(([,value])=>value!==null));
      const applied=!Object.keys(native).length || await sessions.saveReasoning(threadId,native,checkScope);
      checkScope();
      const choice={...previous.choice};
      for(const field of fields){
       if(applied||patch[field]===null)delete choice[field];else choice[field]=patch[field];
      }
      const fallback=Object.keys(choice).length?choice:null;
      if(previous.choice||fallback)await sessionPermissions.reasoning(identity,threadId,fallback);
      checkScope();
      const result={scope,choice:fallback};
      broadcast({method:'bridge/threadReasoningChanged',params:{threadId,...result,patch}});
      return result;
     });
     json(res,200,saved);return;
    }
    if(url.pathname.startsWith('/api/pr/')){
     if(demo)throw new Error('演示模式不读取真实 GitHub 数据，也不调用 GitHub CLI');
     if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('PR 参数无效');
     const action=url.pathname.slice('/api/pr/'.length);
     const allow=fields=>{for(const key of Object.keys(input))if(!fields.includes(key))throw new Error(`不支持参数 ${key}`);};
     const pick=fields=>Object.fromEntries(fields.filter(key=>Object.hasOwn(input,key)).map(key=>[key,input[key]]));
     if(action==='status'){allow([]);json(res,200,await prReview.status());return;}
     if(action==='list'){allow(['filter','state','page','repository']);json(res,200,await prReview.list(pick(['filter','state','page','repository'])));return;}
     if(action==='detail'){allow(['url']);if(typeof input.url!=='string')throw new Error('PR 链接参数无效');json(res,200,await prReview.detail({url:input.url}));return;}
     if(action==='section'){allow(['url','kind','page']);if(typeof input.url!=='string'||typeof input.kind!=='string')throw new Error('PR 内容参数无效');json(res,200,await prReview.section(pick(['url','kind','page'])));return;}
     throw new Error('未知 PR 操作');
    }
    if(url.pathname==='/api/desktop/preferences'){
     if(!desktopState||!input||Object.keys(input).join(',')!=='preferences')throw new Error('本机偏好参数无效');
     const preferences=await desktopState.preferences(input.preferences);
     preferenceWrites++;applySleepPreferences(preferences);configureCompanionFeed(preferences);json(res,200,{preferences});return;
    }
    if(url.pathname.startsWith('/api/skills/import/')){
     if(!requestDesktop)throw Object.assign(new Error('技能导入仅限本机桌面'),{status:403,outcome:'notExecuted'});
     if(!skillImporter)throw Object.assign(new Error(wslActive?'WSL 引擎暂不支持从 Windows 文件夹导入技能':'当前窗口不支持导入技能'),{status:409,outcome:'notExecuted'});
     if(!rpc.connected)throw Object.assign(new Error('请先连接 Codex 引擎'),{status:409,outcome:'notExecuted'});
     if(url.pathname==='/api/skills/import/pick'){
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length)throw Object.assign(new Error('技能选择参数无效'),{status:400,outcome:'notExecuted'});
      json(res,200,await skillImporter.pick());return;
     }
     if(url.pathname==='/api/skills/import/install'){
      const result=await skillImporter.install(input);
      broadcast({method:'skills/changed',params:{}});
      json(res,200,result);return;
     }
     json(res,404,{error:'未知的技能导入操作',outcome:'notExecuted'});return;
    }
    if(url.pathname==='/api/skills/list'){
     json(res,200,await skillsManagement.list(input));return;
    }
    if(url.pathname==='/api/skills/set-enabled'){
     const {requestId,...params}=input;
     const result=await operations.execute(requestId,'skills/config/write',params,async()=>{
      const saved=await skillsManagement.setEnabled(params);
      broadcast({method:'skills/changed',params:{}});
      return saved;
     });
     json(res,200,result);return;
    }
    if(url.pathname.startsWith('/api/config-settings/')){
     if(demo)throw new Error('演示模式不读取或更改真实配置');if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('配置参数无效');
     const action=url.pathname.slice('/api/config-settings/'.length);
     if(action==='read'){
      if(Object.keys(input).some(k=>k!=='cwd'))throw new Error('配置读取参数无效');
      const [settings,windowCatalog]=await Promise.all([configSettings.read(input),modelWindowCatalog()]);
      json(res,200,{...settings,contextWindows:contextWindows.snapshot(),windowCatalog});return;
     }
     if(action==='window-catalog'){if(Object.keys(input).length)throw new Error('模型目录读取参数无效');json(res,200,await modelWindowCatalog());return;}
     if(action==='context-window'){json(res,200,{contextWindows:await contextWindows.update(input)});return;}
     if(action==='plan'){if(Object.keys(input).some(k=>k!=='edits'))throw new Error('配置计划参数无效');json(res,200,configSettings.plan(input.edits));return;}
     if(action==='apply'){const {requestId,...params}=input;json(res,200,await operations.execute(requestId,'config/apply',params,async()=>{
      const result=await configSettings.apply(params);
      if(result.outcome==='succeeded'){dshConnection.invalidateCache?.();broadcast({method:'bridge/configDefaultsChanged',params:{}}); }
      return result;
     }));return;}
     throw new Error('未知配置操作');
    }
    if(url.pathname.startsWith('/api/computer-use/')){
     requireLocalManagement(requestAccess);
     const action=url.pathname.slice('/api/computer-use/'.length);
     if(!windowsMcp||!input||Array.isArray(input)||typeof input!=='object')throw new Error('当前环境不支持此电脑控制操作。');
     if(action==='enable'&&Object.keys(input).join(',')==='enabled'){
      await windowsMcp.setEnabled(input.enabled);
      if(input.enabled)void windowsMcp.prepare(reloadComputerTools);
     }
     else if(action==='retry'&&!Object.keys(input).length)void windowsMcp.prepare(reloadComputerTools,{retry:true});
     else if(action!=='status'||Object.keys(input).length)throw new Error('当前环境不支持此电脑控制操作。');
     json(res,200,await windowsMcp.status(rpc));return;
    }
    if(url.pathname==='/api/plugins/status'){
     if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||typeof input.handle!=='string'||!/^[a-f0-9-]{36}$/i.test(input.handle))throw new Error('插件状态查询参数无效');
     if(demo)throw new Error('演示模式不读取真实插件状态');
     json(res,200,await pluginActions.checkStatus(input.handle,{allowToggle:requestAccess==='local'}));return;
    }
    if(url.pathname==='/api/plugins/plan'){
     if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['handle','action'].includes(k)))throw new Error('插件计划参数无效');
     if(demo)throw new Error('演示模式不安装真实插件');json(res,200,await pluginActions.plan(input.handle,input.action,{allowToggle:requestAccess==='local'}));return;
    }
    if(url.pathname==='/api/plugins/apply'){
     if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('插件参数无效');if(demo)throw new Error('演示模式不修改真实插件');
     const {requestId,...params}=input;json(res,200,await operations.execute(requestId,'plugin/apply',params,()=>pluginActions.apply(params,{allowToggle:requestAccess==='local'})));return;
    }
    if(url.pathname.startsWith('/api/providers/')){
     const action=url.pathname.slice('/api/providers/'.length);
     if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('供应商操作参数无效');
     const fields=Object.keys(input).sort().join(',');
     let result;
     if(action==='list'&&!fields){
      result=await profiles.list();
      if(!demo&&!rpc.activeProfile&&rpc.connected&&!result.profiles.some(row=>row.currentLogin)){
       // A keyring-backed login has no auth.json to copy. The native profile
       // still represents that account and the engine can report its identity.
       try{
        const {account}=await readCurrentAccount();
        if(account?.type==='chatgpt')result.defaultAccount={email:account.email??null,planType:account.planType??null};
       }catch{result.warning??='暂时无法读取本机登录信息。';}
      }
     }
     else if(action==='save')result=await profiles.save(await prepareProviderSave(profiles,input,providerCatalogSources()));
     else if(action==='models')result=await availableProviderModels(profiles,input,fetch,providerCatalogSources());
     else if(action==='test')result=input.mode==='account'&&fields==='id,mode'
       ? await providerQuota.read(input.id,{fresh:true}) : await testProviderConnection(profiles,input);
     else if(action==='balance'&&fields==='id')result=input.id===rpc.activeProfile?.id?await activeBalance(true):await providerBalance(profiles,input.id);
     else if(action==='active-balance'&&!fields)result=await activeBalance();
     else if(action==='quota'&&(fields==='id'||(fields==='fresh,id'&&input.fresh===true)))result=await providerQuota.read(input.id,{fresh:input.fresh===true});
     else if(action==='activate'&&fields==='id')result=await activateProvider(input.id);
     else if(action==='remove'&&fields==='id')result=await profiles.remove(input.id);
     else if(action==='import'&&fields==='data')result=await profiles.importData(parseProviderImport(input.data));
     else if(action==='import'&&fields==='data,type'&&['backup','official'].includes(input.type))result=await profiles.importData(input.data,input.type);
     else if(action==='export'&&fields==='confirmed,id'&&input.confirmed===true){
      const profile=await profiles.resolve(input.id);
      if(profile?.kind!=='official')throw new Error('请选择已保存的官方账号。');
      result=profile.auth;
     }
     else if(action==='export'&&fields==='confirmed'&&input.confirmed===true)result=await profiles.exportData();
     else if(action==='login/start')result=await providerLogin.start(input);
     else if(action==='login/cancel')result=await providerLogin.cancel(input);
     else if(action==='login/snapshot'&&!fields)result=providerLogin.snapshot();
     else throw new Error('供应商操作参数无效');
     if(['save','import','remove'].includes(action))recentModelDiscovery.clear();
     if(['list','save','import','activate'].includes(action)&&Array.isArray(result.profiles))rememberStatisticsProviders(result.profiles);
     json(res,200,result);return;
    }
    if(url.pathname.startsWith('/api/account/')){
     requireLocalManagement(requestAccess);
     const action=url.pathname.slice('/api/account/'.length);if(!['start','cancel','logout','snapshot'].includes(action))throw new Error('未知账号操作');
     if(action!=='snapshot'&&rpc.activeProfile)throw new Error('当前正在使用已保存的供应商。请在供应商页面管理账号，或先切换到本机配置。');
     if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('账号参数无效');if(demo)throw new Error('演示模式不更改真实账号');
     if(action==='snapshot'){if(Object.keys(input).length)throw new Error('账号参数无效');json(res,200,accountLogin.snapshot());return;}
      const {requestId,...params}=input;
      const result=await operations.execute(requestId,`account/${action}`,params,async()=>{
       if(action==='start'||action==='logout'&&params.confirmed===true)await profiles.list();
       return accountLogin[action](params);
      });
     if(action==='start'){
      const scrub=()=>{const entry=operations.entries.get(requestId);if(entry?.result){delete entry.result.authUrl;delete entry.result.verificationUrl;delete entry.result.userCode;entry.result.redacted=true;}};
      if(accountLogin.snapshot().state!=='waiting')scrub();else{const timer=setTimeout(()=>{scrub();loginTimers.delete(timer);},600000);timer.unref();loginTimers.add(timer);}
     }json(res,200,result);return;
    }
    let fileProjects;
    if(['/api/files/preview','/api/files/download','/api/artifacts/preview'].includes(url.pathname)){
     if(selectors.length){
      if(input?.threadId&&projectEngine!==(dshMain.has(input.threadId)?'dsh':'codex'))throw Object.assign(new Error('对话不属于所选引擎。'),{status:403});
      fileProjects=requestProjects;
     }else if(typeof input?.projectId==='string'&&/^[a-f0-9]{32}$/.test(input.projectId)){
      // Installed Android clients send the saved ID to a fixed download URL.
      const native=(await projects.list()).projects.find(p=>p.id===input.projectId);
      if(!native&&(await dshProjects.list()).projects.some(p=>p.id===input.projectId))fileProjects=dshProjects;
     }
    }
    if(url.pathname==='/api/files/preview'){json(res,200,await files.preview(input,fileProjects));return;}
    if(url.pathname==='/api/files/download'){
     const file=await files.download(input,fileProjects);
     if(res.destroyed||res.writableEnded)return;
     const name=encodeURIComponent(file.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
     res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':file.bytes.length,'Content-Disposition':"attachment; filename=\"download\"; filename*=UTF-8''"+name});
     res.end(file.bytes);return;
    }
    if(url.pathname==='/api/artifacts/preview'){
     const image=await artifacts.preview(input,fileProjects);
     if(res.destroyed||res.writableEnded)return;
     if(requestAccess==='local'&&image.localPath){const header=encodeURIComponent(image.localPath);if(header.length<=7000)res.setHeader('X-Artifact-Local-Path',header);}
     res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'");
     res.writeHead(200,{'Content-Type':image.mime,'Content-Length':image.bytes.length,'Content-Disposition':'attachment; filename="artifact.'+({'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif','image/vnd.microsoft.icon':'ico','image/svg+xml':'svg'})[image.mime]+'"','X-Artifact-Width':String(image.width),'X-Artifact-Height':String(image.height)});res.end(image.bytes);return;
    }
    if(url.pathname==='/api/statistics/quota-estimate'){
     if(!input||Object.keys(input).length)throw new Error('额度估算参数无效');
     json(res,200,await readQuotaEstimate());return;
    }
    if(url.pathname==='/api/statistics/session-speed'){
     if(!input || Object.keys(input).some(key=>key!=='threadId'&&key!=='liveOnly') || typeof input.threadId!=='string' || !input.threadId || input.threadId.length>256 || /[\x00-\x20\x7f]/.test(input.threadId) || (input.liveOnly!==undefined&&typeof input.liveOnly!=='boolean'))throw new Error('对话速度查询参数无效');
     const generation=accountIdentityGeneration;
      if(dshMain.has(input.threadId)){
       const {requests}=dshMain.statistics(input.threadId);
       const timed=requests.filter(r=>r.performance?.requestTokensPerSecond>0&&r.tokens.outputTokens>0);
       const count=timed.reduce((sum,r)=>sum+r.tokens.outputTokens,0),seconds=timed.reduce((sum,r)=>sum+r.tokens.outputTokens/r.performance.requestTokensPerSecond,0);
       json(res,200,{replyMs:null,toolMs:null,ttftMs:requests.findLast(r=>r.performance?.firstTextLatencyMs!=null)?.performance.firstTextLatencyMs??null,tps:seconds?count/seconds:null,turnTps:null,partialHistory:timed.length!==requests.length});return;
      }
      if(!input.liveOnly)await readThreadContext(input.threadId,true);
     if(generation!==accountIdentityGeneration)throw new Error('账户已改变，请重新打开对话。');
     json(res,200,statistics.sessionSpeed(input.threadId,timingCache.get(input.threadId)?.timings));return;
    }
    if(url.pathname==='/api/statistics/session-cost'){
     if(!input||Object.keys(input).some(key=>key!=='threadId'&&key!=='preferCachedHistory')||typeof input.threadId!=='string'||!input.threadId||input.threadId.length>256||(input.preferCachedHistory!==undefined&&typeof input.preferCachedHistory!=='boolean'))throw new Error('会话费用参数无效');
     const generation=accountIdentityGeneration;
      if(dshMain.has(input.threadId)){
       if(!demo)await pricing.ensureFresh();
       const own=dshRootCost(dshMain.statistics(input.threadId),pricing),children=await childUsage.read(input.threadId);
       if(generation!==accountIdentityGeneration)throw new Error('账户已改变，请重新打开对话。');
       const usd=children.usd==null?own.usd:(own.usd??0)+children.usd;
       json(res,200,{...own,usd,coveredTokens:own.coveredTokens+children.coveredTokens,partial:own.partial||children.partial,childUsage:children});return;
      }
      const cached=timingCache.get(input.threadId);
     if(!input.preferCachedHistory||!cached?.cost||cached.file!==contextFiles.get(input.threadId)){
      await Promise.all([readThreadContext(input.threadId,true,true),demo?null:pricing.ensureFresh()]);
     }
     if(generation!==accountIdentityGeneration)throw new Error('账户已改变，请重新打开对话。');
     const currentHistory=()=>{
      const entry=timingCache.get(input.threadId);
      return entry?.file===contextFiles.get(input.threadId)?entry?.cost:null;
     };
     let cost=currentHistory(),own=statistics.sessionCost(input.threadId,cost?.groups,cost?.through);
     if(input.preferCachedHistory && own.tokenPartial && cost){
      await readThreadContext(input.threadId,true,true);
      if(generation!==accountIdentityGeneration)throw new Error('账户已改变，请重新打开对话。');
      const refreshed=currentHistory();
      if(refreshed!==cost){cost=refreshed;own=statistics.sessionCost(input.threadId,cost?.groups,cost?.through);}
     }
     const children=await childUsage.read(input.threadId);
     if(generation!==accountIdentityGeneration)throw new Error('账户已改变，请重新打开对话。');
     const usd=children.usd==null?own.usd:(own.usd??0)+children.usd;
     json(res,200,{...own,usd,coveredTokens:own.coveredTokens+children.coveredTokens,partial:own.partial||children.partial||(children.usd!=null&&own.usd==null),childUsage:children});return;
    }
    if(url.pathname==='/api/statistics/turns'){
      const result=statistics.turnUsage(input,dshMain.has(input?.threadId)?dshMain.statistics(input.threadId):null);
     if(!demo&&!stopping&&requestAccess==='local'&&result.turns.some(turn=>!turn.model||!turn.tokensComplete))void recoverUsage();
     json(res,200,result);return;
    }
    if(url.pathname==='/api/statistics/query'){
     // Account RPC must not stall local usage rendering while the engine is slow.
     await Promise.race([readStatisticsAccount(),new Promise(resolve=>{const timer=setTimeout(resolve,200);timer.unref?.();})]);
     const nameWarning=await statisticsProviderNames();
     const result=await queryStatistics(input);
     if(nameWarning)result.coverage.notes.push(nameWarning);
     if(!demo&&!stopping&&requestAccess==='local'&&!input.cursor&&input.scope!=='local'&&(input.detailLevel==='request'||result.coverage?.unknownModelRows>0||result.coverage?.completeTokenRows<result.coverage?.observedTurns)){
      // Serve committed observations immediately. A completed reconciliation notifies the visible first page.
      void recoverUsage({from:input.from,to:input.to});
      if(modelRecoveryError)result.coverage.modelRecoveryError=modelRecoveryError;
     }
     json(res,200,result);return;
    }
    if(url.pathname==='/api/statistics/directories'){
     if(Object.keys(input).length)throw new Error('目录发现参数无效');
     if(requestAccess!=='local')throw Object.assign(new Error('本机日志目录仅限本机访问'),{status:403});
     json(res,200,demo?{directory:null,directories:[]}:await discoverLocalCodexUsageDirectories(wslCandidate?{env:{CODEX_HOME:wslPathToHost(wslCandidate.codexHome,wslCandidate.distribution)},home:wslPathToHost(wslCandidate.home,wslCandidate.distribution)}:wslActive?{env:{},home:''}:{}));return;
    }
    if(['/api/local-usage/scan','/api/statistics/import'].includes(url.pathname)){
     if(requestAccess!=='local')throw Object.assign(new Error('本机日志导入仅限本机操作'),{status:403});
     if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>k!=='directory')||typeof input.directory!=='string'||input.directory.length>4096)throw new Error('扫描目录参数无效');
     if(demo)throw new Error('演示模式不读取本机历史');
     const scan=await importUsageDirectory(input.directory);
     if(url.pathname==='/api/statistics/import')await statisticsProviderNames();
     json(res,200,url.pathname==='/api/statistics/import'?{imported:true,scan:{filesRead:scan.filesRead,bytesRead:scan.bytesRead,diskBytesRead:scan.diskBytesRead,cacheHits:scan.cacheHits,partial:scan.partial,diagnosticCounts:scan.diagnosticCounts},statistics:await queryStatistics({scope:'local'})}:scan);return;
    }
    if(url.pathname==='/api/pricing/exchange-rates'){
     if(!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).length)throw new Error('汇率查询参数无效');
     ratesLoaded??=exchangeRates.load();await ratesLoaded;
     json(res,200,await exchangeRates.read());return;
    }
    if(url.pathname==='/api/pricing/ensure'){if(Object.keys(input).length)throw new Error('价格参数无效');json(res,200,demo?pricing.status():await pricing.ensureFresh());return;}
    if(url.pathname==='/api/pricing/status'){if(Object.keys(input).length)throw new Error('价格参数无效');json(res,200,pricing.status());return;}
    if(url.pathname==='/api/pricing/refresh'){
     if(Object.keys(input).length)throw new Error('价格参数无效');if(demo)throw new Error('演示模式不请求真实价格服务');
     const result=await pricing.refresh();broadcast({method:'bridge/pricingChanged',params:{}});json(res,200,result);return;
    }
    if(url.pathname==='/api/pricing/model'){if(Object.keys(input).some(k=>!['model','provider'].includes(k)))throw new Error('价格参数无效');json(res,200,{...pricing.get(input.model,input.provider??null),candidates:pricing.candidates(input.model)});return;}
    if(url.pathname==='/api/pricing/configure'){
     const result=await pricing.configure(input);broadcast({method:'bridge/pricingChanged',params:{}});json(res,200,result);return;
    }
    if(url.pathname.startsWith('/api/title-summary/')){
     if(requestAccess!=='local')throw Object.assign(new Error('标题设置仅限本机访问'),{status:403});
     const action=url.pathname.slice('/api/title-summary/'.length);
     if(['status','models'].includes(action)&&Object.keys(input).length)throw new Error('标题设置参数无效');
     if(action==='test')json(res,200,await titleSummary.testModel(input));
     else if(action==='configure')json(res,200,await titleSummary.configure(input));
     else if(action==='models')json(res,200,await titleSummary.models());
     else if(action==='status')json(res,200,titleSummary.status());
     else throw new Error('未知标题设置操作');
     return;
    }
    if(url.pathname.startsWith('/api/runtime/onboarding/')){
     if(requestAccess!=='local'||!requestDesktop)throw Object.assign(new Error('Engine setup is local desktop only'),{status:403,code:'LOCAL_ONLY'});
     if(!engineSetup.supported)throw new Error('Engine setup is unavailable');
     const action=url.pathname.slice('/api/runtime/onboarding/'.length);
     if(action!=='complete'&&Object.keys(input).length)throw new Error('Invalid engine setup parameters');
     if(action==='status'){json(res,200,await engineSetup.inventory());return;}
     if(action==='discover'){json(res,200,await engineSetup.discover());return;}
     if(action==='complete'){json(res,200,await engineSetup.complete(input));return;}
     throw new Error('Unknown engine setup action');
    }
    if(url.pathname.startsWith('/api/runtime/')){
     if(url.pathname.startsWith('/api/runtime/wsl/')){
      const action=url.pathname.slice('/api/runtime/wsl/'.length);
      if(action==='status'){if(Object.keys(input).length)throw new Error('Invalid WSL status parameters');json(res,200,await wslStatus(requestAccess==='local'));return;}
      if(requestAccess!=='local')throw Object.assign(new Error('WSL runtime selection is local-only'),{status:403,code:'LOCAL_ONLY'});
      if(demo||wslRuntime.platform!=='win32')throw new Error('WSL is unavailable in this runtime');
      if(action==='discover-running'){if(Object.keys(input).length)throw new Error('Invalid discovery parameters');json(res,200,{...await wslStatus(),...await wslRuntime.discoverRunning()});return;}
      if(action==='discover'){if(Object.keys(input).length)throw new Error('Invalid discovery parameters');json(res,200,{...await wslStatus(),...await wslRuntime.discover()});return;}
      if(action==='select'){
       json(res,200,await saveRuntimeSelection(input));return;
      }
      throw new Error('Unknown WSL action');
     }
     if(requestAccess!=='local')throw Object.assign(new Error('Windows 运行引擎管理仅限本机'),{status:403,code:'LOCAL_ONLY'});
     if(wslActive){
      if(!['/api/runtime/status','/api/runtime/check'].includes(url.pathname))throw Object.assign(new Error('Manage the WSL Codex CLI inside its Linux distribution'),{code:'WSL_UNSUPPORTED',outcome:'notExecuted'});
      json(res,200,{current:{source:'wsl',path:wslCandidate?.codexPath||null,version:parseCodexVersion(rpc.version)},npm:{available:false,path:null,version:null},desktop:{available:false,path:null,version:null},latest:null,canUpgrade:false,blockedReason:'请在所选 WSL 发行版内更新 Codex',upgrading:false});return;
     }
     if(demo)throw new Error('演示模式不读取真实运行引擎，也不联网或升级');
     const action=url.pathname.slice('/api/runtime/'.length);
     if(action==='status'||action==='check'){
      const keys=input&&typeof input==='object'&&!Array.isArray(input)?Object.keys(input):null;
      const validStatus=action==='status'&&keys&&keys.length===0;
      const validCheck=action==='check'&&keys&&(keys.length===0||(keys.length===1&&keys[0]==='ifStale'&&typeof input.ifStale==='boolean'));
      if(!validStatus&&!validCheck)throw new Error('运行引擎参数无效');
      const status=action==='check'?await runtime.check({ifStale:input.ifStale===true}):await runtime.status();
      if(action==='check'&&runtimeAutomation){runtimeAutomation.checkError=null;await runtimeAutomation.consider(status);}
      json(res,200,runtimeView(status));return;
     }
     if(action==='preferences'){
      if(!requestDesktop||!runtimeAutomation)throw Object.assign(new Error('持久化引擎设置仅限 Windows 桌面应用'),{status:403,code:'LOCAL_ONLY'});
      const status=await runtime.status();await runtimeAutomation.configure(input,status);
      json(res,200,runtimeView(status));return;
     }
     if(action==='upgrade'){
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).sort().join(',')!=='confirmed,requestId,version')throw new Error('升级参数无效');
      const {requestId,...params}=input;
      const result=await operations.execute(requestId,'runtime/upgrade',params,()=>runtime.upgrade(params,{requestId}));
      json(res,200,result);return;
     }
     throw new Error('未知运行引擎操作');
    }
    if(url.pathname==='/api/git/plan'){if(demo)throw new Error('演示模式不修改真实仓库');json(res,200,await gitActions.plan(input));return;}
    if(url.pathname==='/api/git/apply'){
     if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Git 参数无效');if(demo)throw new Error('演示模式不修改真实仓库');
     const {requestId,...params}=input;json(res,200,await operations.execute(requestId,'git/apply',params,()=>gitActions.apply(params)));return;
    }
    if(url.pathname.startsWith('/api/side-chat/')){
     const action=url.pathname.slice('/api/side-chat/'.length);
     const settings=['model','effort','serviceTier','permission'];
     const allowed={start:['requestId','threadId','cwd',...settings],send:['requestId','child','question','quotes',...settings,'attachmentIds','fileAttachmentIds','confirmedFileAttachmentIds'],read:['child'],close:['child'],interrupt:['child','turnId']};
     if(!Object.hasOwn(allowed,action)||!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!allowed[action].includes(key)))throw new Error('辅助对话参数无效');
     const {requestId,...params}=input;
     if(action==='read'){await verifySideAccount();json(res,200,sideChats.snapshot(params.child));return;}
     if(action==='interrupt'){
      await verifySideAccount();
      const chat=sideChats.get(params.child);
      if(chat.status!=='running'||params.turnId!==chat.turnId)throw new Error('侧边聊天任务已变化，请刷新。');
      await sessions.call('turn/interrupt',{threadId:chat.child,turnId:chat.turnId});json(res,200,{});return;
     }
     if(action==='close'){await sideChats.release(params.child);json(res,200,{});return;}
     const result=await operations.execute(requestId,'sideChat/'+action,params,async()=>{
      if(!rpc.connected||runtime.upgrading)throw Object.assign(new Error('Codex 引擎尚未就绪。'),{outcome:'notExecuted'});
      if(action==='start'){
       await verifySideAccount();
       if(params.threadId===null&&!params.cwd)params.cwd=await newProjectlessDirectory(false);
       return sideChats.start(params);
      }
      const account=await readCurrentAccount();
      if(!demo)statistics.setAccount(account);
      const attachments=await resolveMessageAttachments(params,{model:params.model||sideChats.get(params.child).settings.model,threadId:params.child});
      const sent=await sideChats.send(params,attachments);
      if(sent?.turnId)uploads.confirmSent(params.attachmentIds);
      return sent;
     });
     json(res,200,result);return;
    }
    if(url.pathname==='/api/git/read'){json(res,200,await git.read(input));return;}
    if(url.pathname.startsWith('/api/terminal/')){
     const action=url.pathname.slice('/api/terminal/'.length);
     if(!['open','write','resize','terminate','snapshot'].includes(action))throw new Error('未知终端操作');
     if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('终端参数无效');
     if(demo)throw new Error('演示模式不启动真实终端');
     if(action==='open'){
      const {requestId,...params}=input;
      const result=await operations.execute(requestId,'terminal/open',params,()=>terminal.open(params));json(res,200,result);return;
     }
     try{json(res,200,await terminal[action](input));}catch(error){if(action==='write')error.outcome='unknown';throw error;}return;
    }
    if(url.pathname==='/api/rpc'){
     if(localManagement(input?.method))requireLocalManagement(requestAccess);
     if(stopping)throw Object.assign(new Error('Light 正在关闭，此请求未发送'),{code:'CLIENT_CLOSING',outcome:'notExecuted',status:409});
     if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['method','params','requestId','attachmentIds','fileAttachmentIds','confirmedFileAttachmentIds','confirmed','permissionMode','historyImages','engine','dshModel'].includes(key)))throw new Error('RPC 请求格式无效');
     if(input.historyImages!==undefined&&(input.historyImages!=='deferred'||!['thread/read','thread/items/list','thread/turns/list'].includes(input.method)))throw new Error('历史图片读取方式无效');
     dshStartChoice(input);
     const historyGeneration=accountIdentityGeneration;
     if(input.permissionMode!==undefined&&(input.method!=='thread/start'||!validPermissionMode(input.permissionMode)))throw new Error('对话批准方式无效');
     if(input.engine==='dsh'&&input.permissionMode!==undefined&&input.permissionMode!==(input.params?.sandbox==='danger-full-access'?'full':'request'))throw new Error('DSH 批准方式与实际权限预设不一致。');
     if(MUTATING_METHODS.has(input.method))operations.validate(input.requestId);
     let params,titleInput,humanText;
     try {
      if(input.method==='thread/delete'&&input.confirmed!==true)throw new Error('删除对话需要明确确认');
      if(requestAccess==='lan' && input.method==='account/rateLimitResetCredit/consume' && input.confirmed!==true)throw new Error('使用重置卡需要明确确认');
      if((input.attachmentIds!==undefined||input.fileAttachmentIds!==undefined||input.confirmedFileAttachmentIds!==undefined) && !['turn/start','turn/steer'].includes(input.method))throw new Error('此操作不接受附件');
      const hostPaths=dshMain.has(input.params?.threadId)&&dshMain.history.threads.get(input.params.threadId)?.dshTarget!=='native-wsl';
      const {inputs:attachmentInputs}=await resolveMessageAttachments(input,{hostPaths,model:input.params?.model,threadId:input.params?.threadId,dshThread:dshMain.has(input.params?.threadId)});
      const savedRoot=input.method==='turn/start'&&input.params?.cwd===undefined?dshMain.history.threads.get(input.params?.threadId):null;
      const rpcParams=savedRoot?{...input.params,cwd:savedRoot.cwd}:input.params||{};
      params=REMOTE_METHODS.has(input.method)?validateRemote(input.method,rpcParams,{confirmed:input.confirmed,activeEnvironmentId:remoteEnvironment,allowedClientIds:remoteClients}):validateRpc(input.method,rpcParams,{hasAttachments:attachmentInputs.length>0});
      if(input.method==='turn/start'||input.method==='turn/steer'){
       const textItems=params.input.filter(item=>item.type==='text').map(item=>({type:'text',text:item.text}));
       humanText=textItems.map(item=>item.text).join('\n');
       if(input.method==='turn/start')titleInput=textItems;
      }
      if(input.method==='remoteControl/pairing/status'&&(!remotePairing||!Object.entries(params).some(([key,value])=>value&&remotePairing[key]===value)))throw new Error('配对码不属于本界面当前请求或已过期，请重新创建配对码');
      if(attachmentInputs.length)params={...params,input:[...params.input.filter(item=>item.text.trim()),...attachmentInputs]};
     } catch(error) {
      if(operations.entries.has(input.requestId))Object.assign(error,{outcome:'unknown',code:'REQUEST_ID_CONFLICT'});
      throw error;
     }
     const rootCall=input.method==='thread/start'&&input.engine==='dsh'||dshMain.has(params.threadId);
     const rootList=['thread/list','thread/loaded/list'].includes(input.method)&&input.engine!=='codex'&&(input.engine==='dsh'||rpc.connected||dshMain.history.threads.size||dshMain.status().available);
     const run=async(currentThread)=>{
      if(params.cwd){try{
       if(wslCandidate&&isProjectless(params.cwd)&&!/^\w:[\\/]/.test(params.cwd))await projectlessWslCommand('/bin/test','-d',hostPathToWsl(params.cwd,wslCandidate.distribution));
       else if(!(await stat(params.cwd)).isDirectory())throw new Error('工作目录不是文件夹');
      }catch(error){error.outcome='notExecuted';throw error;}}
      if(!rootCall&&!rootList&&!rpc.connected)throw Object.assign(new Error(rpc.lastError || 'Codex 正在连接，请稍后重试'),{code:'NOT_CONNECTED',outcome:'notExecuted'});
      let effective=params;
      if(!rootCall&&input.method==='thread/fork'&&params.lastTurnId){
       const toEnginePath=wslCandidate?dir=>wslRuntime.toLinux(dir,wslCandidate):undefined;
       if(!await rpc.supportsTurnFork?.(toEnginePath))throw Object.assign(new Error('当前引擎未提供按回合分支，请更新 Codex 引擎后重试。'),{code:'TURN_FORK_UNSUPPORTED',outcome:'notExecuted'});
      }
      if(input.method==='thread/start'&&!params.cwd){
       try{const host=rootCall&&wslActive&&await dshMain.launcher.target?.()==='windows';effective={...params,cwd:await newProjectlessDirectory(host)};}
       catch{throw Object.assign(new Error('无法创建无项目对话的独立工作目录。'),{outcome:'notExecuted'});}
      }
      if(input.method==='thread/start'&&!rootCall&&requestDesktop&&desktopBrowser){
       const [major,minor]=(parseCodexVersion(rpc.version)||'').split('.').map(Number);
       if(major>0||minor>=177)effective={...effective,dynamicTools:[browserTool]};
      }
      if(input.method==='remoteControl/pairing/start')clearPairing();
      if(!rootCall&&['turn/start','review/start','thread/compact/start'].includes(input.method))await readStatisticsAccount();
      if(!rootCall)await titleSummary.beforeRpc(input.method,titleInput?{...params,input:titleInput}:params);
      const identity=input.permissionMode&&!rootCall?await permissionIdentity():null;
      const identityGeneration=accountIdentityGeneration;
      const confirmSteer=!rootCall&&input.method==='turn/steer'?dshWakeup?.beginHumanSteer(params.threadId,params.expectedTurnId):null;
      const forward=()=>rootCall?(input.method==='thread/start'?dshMain.start(effective,input.dshModel):dshMain.call(input.method,effective,{userEvidence:humanText})):input.method==='thread/loaded/list'?routeRead(input.method,effective):input.method==='thread/summary'?titleSummary.summarizeSavedThread(currentThread):input.method==='account/read'?readCurrentAccount():sessions.call(input.method,effective);
      const output=input.method==='thread/list'?await dshMain.list(params,rpc.connected?p=>threadList.http(req,res,p):null,input.engine):MUTATING_METHODS.has(input.method)?await threadList.mutate(forward):await forward();
       if(input.method==='turn/steer'&&output?.turnId!==params.expectedTurnId)
        throw Object.assign(new Error('引擎尚未确认补充消息对应的任务。'),{code:'STEER_UNCONFIRMED',outcome:'unknown'});
       if((input.method==='turn/start'&&output?.turn?.id)||
         (input.method==='turn/steer'&&output?.turnId&&output.turnId===params.expectedTurnId))uploads.confirmSent(input.attachmentIds);
      privateReviews.guardResult(output);
      if(!rootCall)statistics.acknowledge(input.method,effective,output);if(output?.thread){artifacts.bindThread(output.thread);files.bindThread(output.thread);}
      if(identityGeneration===accountIdentityGeneration){
       if(output?.thread)childUsage.remember(output.thread);
       if(input.method==='thread/name/set')mobileNotifications.routes.rename(params.threadId,params.name);
       if(input.method==='account/rateLimitResetCredit/consume')providerQuota.invalidate();
       if(input.method==='thread/list'&&!params.archived)for(const thread of output?.data||[])mobileNotifications.rememberThread(thread,true);
       else if(output?.thread)mobileNotifications.rememberThread(output.thread,['thread/start','thread/fork'].includes(input.method));
      }
      if(output?.thread?.id&&identityGeneration===accountIdentityGeneration)bindContextFile(output.thread.id,output.thread.path||contextFiles.get(output.thread.id)||null);
      if(input.method==='account/read'&&identityGeneration===accountIdentityGeneration)observedPermissionIdentity=accountIdentityKey(output);
      if(input.permissionMode&&rootCall)output.sessionPermission={scope:'dsh-main',mode:input.permissionMode};
      if(input.permissionMode&&!rootCall&&output?.thread?.id){
       const choice={scope:sessionPermissions.scope(identity),mode:input.permissionMode};
       try{output.sessionPermission=await sessionPermissions.access(identity,output.thread.id,choice);}
       catch{output.sessionPermission={...choice,warning:'对话已创建，但批准方式未能保存。'};}
      }
      if(!rootCall)titleSummary.acknowledge(input.method,params,output);
      if(['turn/start','turn/steer'].includes(input.method))artifacts.observe(params.threadId,{type:'userMessage',content:params.input});
      if(!rootCall&&identityGeneration===accountIdentityGeneration&&input.method==='turn/start'&&output?.turn?.id)dshWakeup?.recordHumanTurn(params.threadId,output.turn.id,humanText);
      if(confirmSteer&&identityGeneration===accountIdentityGeneration&&output?.turnId===params.expectedTurnId)confirmSteer(humanText);
      if((input.method==='turn/start'&&output?.turn?.id)||(input.method==='turn/steer'&&output?.turnId)){
       const submittedAt=Date.now();let activityWarning;
       try{await (rootCall?dshProjects:projectHistory).recordSubmission(params.threadId,submittedAt);}
       catch{activityWarning='消息已发送，但最近活动未能保存。';}
       broadcast({method:'bridge/threadSubmission',params:{threadId:params.threadId,submittedAt}});
       const receipt={...output,submittedAt,...(activityWarning?{activityWarning}:{})};
       // Some engines echo full image inputs. Keep retry receipts lightweight and
       // reuse the signed history references to access the original image.
       if(input.attachmentIds?.length&&output.turn?.items?.length){
        const page=historyImages.project('thread/items/list',{threadId:params.threadId,turnId:output.turn.id,limit:100},{data:output.turn.items});
        receipt.turn={...output.turn,items:page.data};
       }
       return receipt;
      }
      observeRemote(input.method,params,output);
      if(input.method==='thread/delete'){
       if(!output||typeof output!=='object'||Array.isArray(output))throw Object.assign(new Error('运行引擎未确认删除结果'),{outcome:'unknown'});
       return {threadId:params.threadId};
      }
      return withConversationMetadata(input.method,output);
     };
     const dshGeneration=dsh.generation;
     const result = MUTATING_METHODS.has(input.method)
       ? await operations.execute(input.requestId,input.method,{...params,...(input.permissionMode?{permissionMode:input.permissionMode}:{}),...(input.engine?{engine:input.engine}:{}),...(input.dshModel?{dshModel:input.dshModel}:{})},()=>{
        if(!rootCall&&['thread/name/set','thread/archive','thread/delete','thread/summary'].includes(input.method))return sessions.manage(params.threadId,run,{allowActive:input.method==='thread/name/set'});
        return run();
       })
       : await run();
     if(input.method==='plugin/list')result.actionHandles=pluginActions.observeCatalog(params,result,{allowToggle:requestAccess==='local'});
     if(dshGeneration===dsh.generation && input.method.startsWith('thread/'))dsh.bindThread(result?.thread);
     const historyThread=result?.thread?.id || params.threadId;
     if(input.method==='thread/items/list')for(const row of [...(result?.data||[])].reverse()){dsh.observe(historyThread,row.item||row,{older:true});artifacts.observe(historyThread,row.item||row);}
     if(input.method==='thread/turns/list')for(const turn of result?.data||[])for(const item of turn.items||[])artifacts.observe(historyThread,item);
     if(result?.thread?.turns)for(const turn of result.thread.turns)for(const item of turn.items||[]){dsh.observe(historyThread,item,{older:true});artifacts.observe(historyThread,item);}
     if(input.historyImages==='deferred'&&historyGeneration!==accountIdentityGeneration)throw new Error('账户已变化，请重新打开对话。');
     json(res,200,input.historyImages==='deferred'?historyImages.project(input.method,params,result):result);return;
    }
    if(url.pathname==='/api/dsh/monitor'){
     if(demo)throw new Error('演示模式不读取真实 DSH 任务');
     if(!rpc.connected)throw new Error('Codex 尚未连接');
     json(res,200,await dsh.monitor(input));return;
    }
    if(url.pathname==='/api/dsh/read'){
     if(demo)throw new Error('演示模式不读取真实 DSH 任务');
     if(!rpc.connected)throw new Error('Codex 尚未连接');
     const snapshot=await dsh.read(input);
     if(input.kind==='events'||input.kind==='status')broadcast({method:'bridge/dshSnapshot',params:snapshot});json(res,200,snapshot);return;
    }
    if(url.pathname==='/api/respond'){
     if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['id','bridgeRequestToken','result','error'].includes(key))||!validServerRequestId(input.id)||Object.hasOwn(input,'error')===Object.hasOwn(input,'result'))throw new Error('审批响应参数无效');
     const owner=dshMain.requests.has(input.id)?dshMain:dshWakeup?.approvals.requests.has(input.id)?dshWakeup.approvals:rpc;
     const request=findServerRequest(owner.requests,input.id);
     if(request)privateReviews.guard(serverRequestThread(request));
      if(localManagement(request?.method)||isBrowserRequest(request))requireLocalManagement(requestAccess);
      if(!request||typeof input.bridgeRequestToken!=='string'||input.bridgeRequestToken!==presentRequest(request).bridgeRequestToken)throw Object.assign(new Error('该审批已结束或已更新，请刷新待处理请求'),{code:'STALE_APPROVAL',status:409});
     if(input.error){if(typeof input.error!=='object'||Array.isArray(input.error)||Object.keys(input.error).some(key=>!['code','message'].includes(key))||input.error.code!==-32601||(input.error.message!==undefined&&typeof input.error.message!=='string'))throw new Error('仅支持拒绝未知请求');await owner.respond(input.id,null,{code:-32601,message:'This GUI does not support this request.'});}
     else await owner.respond(input.id,isBrowserRequest(request)&&desktopBrowser&&requestDesktop?browserResult(input.result):validateResponse(request,input.result));
     json(res,200,{ok:true});return;
    }
    if(url.pathname==='/api/shutdown'){
     if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length)throw new Error('关闭参数无效');
     try{await shutdownServices();}catch(error){throw Object.assign(new Error('引擎尚未确认退出，请查看关闭状态'),{code:error.code||'SHUTDOWN_FAILED',outcome:'unknown',status:500});}
     res.once('finish',()=>setTimeout(()=>{close().catch(reportShutdownFailure);},50));
     json(res,200,{engineStopped:true,shutdownAccepted:true});return;
    }
    json(res,404,{error:'未知 API'});
   }catch(e){json(res,e.status||400,{error:e.message,code:e.code,outcome:e.outcome||'notExecuted',notExecuted:!e.outcome||e.outcome==='notExecuted',serverInstance:operations.serverInstance});}return;
  }
  if(!['GET','HEAD'].includes(req.method)){json(res,405,{error:'不支持的操作'});return;}
  const filename=publicFiles[url.pathname];if(!filename){json(res,404,{error:'不存在'});return;}
   let asset;
   try { asset=await loadStaticAsset(filename); }
   catch {json(res,404,{error:'资源未找到'});return;}
   const {extension,html}=asset;
   let bytes=asset.raw;
   const compressible=extension!=='.webp'&&bytes.length>=1024;
   const compressed=compressible&&acceptsGzip(req.headers['accept-encoding']);
   if(compressible)res.setHeader('Vary','Accept-Encoding');
   if(html){
    bytes=Buffer.from(asset.htmlText.replace(/<head>/i,`<head><meta name="codex-light-style-nonce" content="${styleNonce}"><meta name="codex-light-trusted-link-hosts" content="${trustedExternalHosts}">`));
    if(compressed){bytes=await gzipStatic(bytes,{level:1});res.setHeader('Content-Encoding','gzip');}
   }else{
    const tag=compressed?asset.rawTag.slice(0,-1)+'-gzip"':asset.rawTag;
    res.setHeader('Cache-Control','private, no-cache');
    res.setHeader('ETag',tag);
    if(String(req.headers['if-none-match']??'').split(',').map(value=>value.trim().replace(/^W\//,'')).some(value=>value===tag||value==='*')){
     res.writeHead(304).end();return;
    }
    if(compressed){bytes=(await getStaticGzip(asset)).gz;res.setHeader('Content-Encoding','gzip');}
   }
   res.writeHead(200,{'Content-Type':types[extension],'Content-Length':bytes.length});
   res.end(req.method==='GET'?bytes:undefined);
 };
 const server=http.createServer((req,res)=>handle(req,res));
 let sshRelay=sshRelayService,tunnelQueue=Promise.resolve();
 const relay=()=>sshRelay??=new SshRelay({keyDir:path.join(remoteDirectory,'ssh'),keepConnected:true});
 function connectRelay(target){
  if(stopping)throw Object.assign(new Error('应用正在关闭。'),{status:409});
  return relay().prepare({...target,verifyRelayProof:(nonce,proof)=>tunnel.verifyRelayProof(nonce,proof)});
 }
 const relaySourceAvailable=createRelaySourceCheck();
 const relayStatus=()=>sshRelay?.status||{state:'off',message:''};
 const tunnelStatus=async()=>{
  const status={...tunnel.status(),sshRelay:relayStatus(),...await remoteIdentity(false)};
  try{return {...status,settings:await tunnelSettings.read()};}
  catch(error){return {...status,settingsError:error.message};}
 };
 function queueTunnel(operation){
  const result=tunnelQueue.then(()=>{
   if(stopping)throw Object.assign(new Error('应用正在关闭。'),{status:409});
   return operation();
  });
  tunnelQueue=result.catch(()=>{});
  return result;
 }
 const lanPersistence=desktop&&!demo&&process.platform==='win32'?{preferenceStore:new LanPreferenceStore({root:path.join(desktopState.root,'lan')}),networkIdentity:windowsNetworkIdentity,networkSnapshot:windowsNetworkSnapshot,trustedAdapters:windowsTrustedAdapters}:{};
 const lan=new LanAccess({...lanPersistence,...lanOptions,handler:handle,publicPaths:Object.keys(publicFiles)});
 const secureTunnelStore=tunnelPreferenceStore??(desktop&&!demo&&process.platform==='win32'?new LanPreferenceStore({root:remoteDirectory,tunnel:true}):null);
 const tunnel=new LanAccess({tunnel:true,handler:handle,publicPaths:Object.keys(publicFiles),preferenceStore:secureTunnelStore,
  beforeListenerClose:()=>sshRelay?.stop(),
  restoreTunnelRelay:async endpoint=>connectRelay({publicOrigin:endpoint.origin,port:endpoint.port,hostId:await hostId()})});
 function observeRemote(method,params,result){
  if(['remoteControl/status/read','remoteControl/enable','remoteControl/disable'].includes(method)){const env=result?.environmentId||null;if(env!==remoteEnvironment){remoteEnvironment=env;remoteClients.clear();clearPairing();}}
  if(method==='remoteControl/client/list'){if(!params.cursor)remoteClients.clear();for(const client of result?.data||[])if(typeof client.clientId==='string')remoteClients.add(client.clientId);}
  if(method==='remoteControl/client/revoke')remoteClients.delete(params.clientId);
  if(method==='remoteControl/pairing/start'){
   clearTimeout(pairingTimer);
   const expiry=result?.expiresAt;
   if(!Number.isSafeInteger(expiry)||!Number.isSafeInteger(expiry*1000)||expiry*1000<=Date.now()){clearPairing();if(result&&typeof result==='object'){delete result.pairingCode;delete result.manualPairingCode;result.expired=true;}return;}
   remotePairing=result;
   if(typeof result.environmentId==='string'&&result.environmentId!==remoteEnvironment){remoteEnvironment=result.environmentId;remoteClients.clear();}
   const expire=()=>{const remaining=expiry*1000-Date.now();if(remaining<=0)clearPairing();else{pairingTimer=setTimeout(expire,Math.min(remaining,2147483647));pairingTimer.unref();}};expire();
  }
  if(method==='remoteControl/pairing/status'&&result?.claimed)clearPairing();
 }
 function broadcast(message,{localOnly=false}={}){if(message.method==='bridge/threadSessions')message={...message,params:threadSnapshot()};localOnly=localOnly||localManagement(message.method)||isBrowserRequest(message);const exposed=message.id!==undefined&&typeof message.method==='string'?presentRequest(message):message;const event=`data: ${JSON.stringify(exposed)}\n\n`;for(const [res,access] of streams){if(res.destroyed){streams.delete(res);continue;}if(localOnly&&access!=='local')continue;if(res.writableLength>4*1024*1024){streams.delete(res);res.destroy();}else res.write(event);}}
 function resetThreadReads(){dshMain.pages.clear();threadReads.reset();resetCompanionTurnScan();mobileNotifications.reset();broadcast({method:'bridge/threadReads',params:threadReads.snapshot()});refreshCompanionTurns();}
 providerLogin.on('event',event=>broadcast(event,{localOnly:true}));
 accountLogin.on('event',event=>{if(['starting','loggingOut','completed','loggedOut','unknown','closed'].includes(event.params.state))clearStatisticsAccount();if(['completed','failed','canceled','loggedOut','unknown','closed'].includes(event.params.state)){for(const entry of operations.entries.values())if(entry.method==='account/start'&&entry.result){delete entry.result.authUrl;delete entry.result.verificationUrl;delete entry.result.userCode;entry.result.redacted=true;}}broadcast(event);if(event.params.state==='loggedOut'){resetSideAccount();resetThreadReads();}});
 terminal.on('event',broadcast);
 function clearDsh(){runSources.clear();desktopSleep?.clearChildren();dsh.clear().then(()=>{dshResetError=null;},error=>{dshResetError=error?.message||'子代理读取会话清理失败';});}
 if(windowsMcp?.active)releaseWindowsMcpOnCompletion(rpc,
  ()=>broadcast({method:'bridge/warning',params:{message:'未确认电脑控制已交还。如仍显示蓝色边框，请移动鼠标或按 Ctrl + Alt + Shift + Backspace 接管。'}}));
 rpc.on('event',observeEngine);
 function observeEngine(message){
  if(privateReviews.remember(message.params?.thread)||privateReviews.has(serverRequestThread(message))){
   if(message.id!==undefined && findServerRequest(rpc.requests,message.id))
    rpc.respond(message.id,null,{code:-32600,message:'Interactive actions are unavailable in private review threads.'});
   return;
  }
  if(isBrowserRequest(message)&&(!desktopBrowser||!desktop)){
   rpc.respond(message.id,{success:false,contentItems:[{type:'inputText',text:'网页预览仅在码舱桌面端可用。'}]});return;
  }
  const rootEvent=message.params?.engine==='dsh';
  if(message.method==='account/updated')sideAccountNeedsRead=true;
   if(profiles.authPath&&!rpc.activeProfile&&(message.method==='account/updated'||message.method==='account/login/completed'&&message.params?.success===true)){
    void profiles.list().catch(()=>broadcast({method:'bridge/warning',params:{message:'无法保存本机官方账号配置，请检查本地供应商存储。'}},{localOnly:true}));
   }
  if(message.method==='bridge/providerChanged'||(message.method==='account/login/completed'&&message.params?.success===true)||(message.method==='bridge/status'&&message.params?.connected===false))resetSideAccount();
  if(sideChats.observe(message)){sessions.observe(message);statistics.observe(message);return;}
  if(message.method==='bridge/providerChanged'){balanceRead=null;clearStatisticsAccount();resetThreadReads();quotaEstimateRead=null;}
  if(!rootEvent&&titleSummary.observe(message))return;
  if(message.method==='account/updated'||(message.method==='bridge/status'&&message.params?.connected===false))clearStatisticsAccount();
  const threadId=message.params?.threadId||message.params?.thread?.id;
  if(message.method==='account/rateLimits/updated')quotaEstimateRead=null;
  if(threadId&&message.method==='turn/completed'){
   const entry=timingCache.get(threadId);
   if(entry){entry.at=0;entry.timings=null;}
   contextReads.delete(threadId);
  }
  if(threadId&&dsh.isReaderThread(threadId))return;
  childUsage.observe(message);
  if(message.method==='account/rateLimits/updated')providerQuota.invalidate(rpc.activeProfile?.id??null);
  else if(['account/updated','bridge/providerChanged'].includes(message.method))providerQuota.invalidate();
  if(['account/updated','bridge/providerChanged'].includes(message.method)||(message.method==='bridge/status'&&message.params?.connected===false))dshConnection.invalidateCache?.();
  if(message.method==='account/login/completed'&&message.params?.success===true){resetThreadReads();pluginActions.clear();}
  threadReads.observe(message);
  mobileNotifications.observe(message);
   if(message.method==='bridge/status'){
    if(message.params?.connected===true){refreshCompanionTurns();defaultDsh?.start();}
    else resetCompanionTurnScan();
   }
   if(threadId&&message.method==='thread/status/changed'){
    if(message.params?.status?.type==='active')refreshCompanionTurns(threadId);
    else companionTurnScan?.announced.delete(threadId);
   }
   if(threadId&&['turn/completed','turn/interrupted','thread/closed'].includes(message.method))companionTurnScan?.announced.delete(threadId);
  const priorStatistics=statistics.revision;
  if(!rootEvent){statistics.observe(message);sessions.observe(message);}else if(['turn/started','turn/completed','thread/status/changed'].includes(message.method)){broadcast({method:'bridge/threadSessions'});desktopSleep?.update();}
  threadList.observe(message);
  // Only the first visible delta changes turn latency. Stream chunks after it
  // should not cause another statistics query on an open dashboard.
  if(message.method==='item/agentMessage/delta' && statistics.revision!==priorStatistics)
   broadcast({method:'bridge/statisticsUpdated',params:{}});
  if(message.method==='bridge/providerChanged'||message.method==='bridge/status'&&message.params?.connected===false)dshWakeup?.revokeApprovals();
  if(message.method==='bridge/status'&&message.params?.connected===true)void dshWakeup?.refreshAccount();
  if(message.method==='account/updated'||message.method==='account/login/completed'){void dshWakeup?.refreshAccount({changed:true});}
  if(['item/started','item/completed'].includes(message.method)){try{dshWakeup?.observe(threadId,message.params?.item,message.params?.turnId);}catch{dshWakeup?.close();dshWakeupError='Callback binding persistence failed; automatic wakeup disabled.';}}
  if(message.method==='account/updated'||(message.method==='bridge/status'&&message.params?.connected===false)){pluginActions.clear();configSettings.clear();clearDsh();}
  accountLogin.observe(message);
  if(message.method==='account/login/completed'){clearDsh();return;}
  terminal.observe(message);
  if(message.method==='bridge/status'&&message.params?.connected===false)terminal.disconnected();
  if(message.method==='thread/tokenUsage/updated'){
   const snapshot=contextSnapshot(message.params);
   if(snapshot)rememberContext(contextLive,snapshot.threadId,{...snapshot,source:'live'});
  }
  if(['thread/archived','thread/deleted'].includes(message.method)){
   contextFiles.delete(message.params?.threadId);contextLive.delete(message.params?.threadId);timingCache.delete(message.params?.threadId);
  }
  if(threadId&&['thread/deleted','thread/archived'].includes(message.method)&&dshWakeup)
   for(const b of dshWakeup.approvals.bindings.values())if(b.threadId===threadId)dshWakeup.approvals.revoke(b);
  if(message.method==='remoteControl/status/changed')observeRemote('remoteControl/status/read',{},message.params);
  if(['item/started','item/completed'].includes(message.method)){
   const item=message.params?.item;
   dsh.observe(threadId,item);artifacts.observe(threadId,item);
   if(!demo&&message.method==='item/completed')desktopSleep?.observeChild(threadId,item);
   if(item?.type==='agentMessage' && item.delivery==='async' && validTaskId(threadId) && validTaskId(item.id) && ignoredQuestions.has(threadId,item.id))
    broadcast({method:'bridge/questionIgnored',params:{threadId,itemId:item.id}});
  }
  broadcast(message);
 }
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
 origin=`http://127.0.0.1:${server.address().port}`;
 if(nodeUpdates&&!client){
  stopNodeUpdates=startUpdateChecks({check:()=>nodeUpdates.check(),onStatus:status=>broadcast({method:'bridge/nodeUpdate',params:status},{localOnly:true}),setTimer:(fn,ms)=>setTimeout(fn,ms).unref()});
 }
 if(desktop&&!demo&&!client){
  stopDshBridgeUpdates=startUpdateChecks({check:()=>dshBridge.check({automatic:true}),onStatus:status=>broadcast({method:'bridge/dshBridgeUpdate',params:status},{localOnly:true}),setTimer:(fn,ms)=>setTimeout(fn,ms).unref()});
 }
 if(desktop&&!demo&&appUpdates.status().supported){
  stopAutomaticUpdates=startUpdateChecks({
   check:()=>{updateReservation.assertOpen();return appUpdates.check({automatic:true});},
   onStatus:status=>broadcast({method:'bridge/appUpdate',params:{...status,demo}},{localOnly:true}),
   // Keep a successfully checked release within the downloader's one-hour validation window.
   interval:55*60*1000,setTimer:(callback,delay)=>setTimeout(callback,delay).unref(),
  });
 }
 dshWakeup?.start();
 void lan.restore().catch(()=>{});
 void tunnel.restore();
 if(reopen){try{reopener=await createReopener({url:`${origin}/#token=${token}`,serverInstance:operations.serverInstance});}catch{reopenError='安全重开通道不可用；关闭窗口后请恢复原窗口，不会通过不安全方式返回访问令牌';}}
 function reportShutdownFailure(error){shutdownError={code:error.code||'SHUTDOWN_FAILED',message:'本地服务关闭失败，不能确认所有资源已释放'};broadcast({method:'bridge/shutdown',params:{state:'failed',...shutdownError,engineStopped}});}
 function shutdownServices(options){
  if(serviceShutdown)return serviceShutdown;
  stopping=true;desktopSleep?.close();stopAutomaticUpdates?.();stopNodeUpdates?.();stopDshBridgeUpdates?.();runtimeAutomation?.close();dshWakeup?.close();configSettings.clear();gitActions.plans.clear();pluginActions.clear();
  for(const timer of loginTimers)clearTimeout(timer);loginTimers.clear();usageScan?.abort();clearPairing();
  const stopEngine=(async()=>{try{runSources.clear();await defaultDsh?.close();await dshMain.close();await Promise.all([sessions.close(),dsh.close(),titleSummary.close()]);}finally{await rpc.close(options);engineStopped=true;}})();
  const closeTunnel=async()=>{await tunnel.close();await tunnelQueue;await sshRelay?.close();};
  serviceShutdown=Promise.all([conversationMeter.clear(),lan.close(),closeTunnel(),terminal.close(),accountLogin.close(),providerLogin.close(),providerQuota.close(),Promise.resolve(runtime.close?.()),Promise.resolve(appUpdates.close?.()),stopEngine]).then(async()=>{
   await automaticStartup;await runtimeAutomation?.queue;await usageScanPromise?.catch(()=>{});
   await Promise.all([uploads.close(),fileUploads.close(),statistics.close(),pricing.close(),artifacts.close(),files.close()]);
   await desktopState?.queue;await Promise.all([projects.queue,dshProjects.queue]);
   if(temporaryState)await rm(temporaryState,{recursive:true,force:true});
   if(temporaryProjects)await rm(temporaryProjects,{recursive:true,force:true});
  }).catch(error=>{reportShutdownFailure(error);throw error;});
  return serviceShutdown;
 }
 function close(options){
  if(closing)return closing;
  const stopped=shutdownServices(options);
  for(const res of streams.keys())res.end();streams.clear();server.closeAllConnections();
  closing=Promise.all([stopped,new Promise(resolve=>server.close(resolve)),Promise.resolve(reopener?.close())]);return closing;
 }
 async function reloadComputerTools(){
  await started;
  if(!stopping&&rpc.connected)await rpc.call('config/mcpServer/reload',{});
 }
 const started=(async()=>{
  if(runtimeAutomation&&!wslActive){
   automaticStartup=runtimeAutomation.beforeEngineStart(runtime,runtimeSource);
   const executable=await automaticStartup;
   if(executable){command=executable;rpc.command=executable;runtime.currentPath=executable;}
   if(!stopping)runtimeAutomation.start(runtime,runtimeSource);
  }
  if(!stopping)return rpc.start();
  return null;
 })().catch(error=>{rpc.lastError=error.message;return null;});
 void started.then(()=>{if(!stopping&&rpc.connected)defaultDsh?.start();});
 void windowsMcp?.prepare(reloadComputerTools);
 return {runtimeDescriptor,server,lan,rpc,sessions,statistics,artifacts,operations,uploads,fileUploads,dsh,dshBridge,terminal,runtime,appUpdates,projectStore:projects,reopenEndpoint:reopener?.endpoint,origin,token,url:`${origin}/#token=${token}`,close,started};
}
if(process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 const args=process.argv.slice(2);const get=key=>args.includes(key)?args[args.indexOf(key)+1]:undefined;
 const app=await createServer({demo:args.includes('--demo'),reopen:true,cwd:get('--cwd')||'',command:get('--codex')||process.env.CODEX_LIGHT_CODEX||'codex'});
 if(process.send)process.send({url:app.url,serverInstance:app.operations.serverInstance,reopenEndpoint:app.reopenEndpoint});else console.log(`码舱 CodeCang 本地地址（仅自己使用）：\n${app.url}\n关闭此进程会停止 GUI 后端。`);
 for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>app.close().then(()=>process.exit()));
}
