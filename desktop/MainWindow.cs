using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
namespace CodexLight.Desktop;
internal sealed class MainWindow : CaptionWindow {
 WebView2 view=new(){Dock=DockStyle.Fill};
 BrowserPreview? browserPreview;
 Splitter? previewSplitter;
 System.Windows.Forms.Timer? previewAnimTimer;
 int preferredPreviewWidth,previewAnimFrom,previewAnimTo,previewAnimDurationMs;
 long previewAnimStartTick;
 bool previewAnimClosing;
 bool currentLightTheme;string currentVisualStyle="codex";
 void StopPreviewAnimation(){
  if(previewAnimTimer!=null){previewAnimTimer.Stop();previewAnimTimer.Dispose();previewAnimTimer=null;}
  previewAnimClosing=false;
 }
 void DisposePreview(){
  StopPreviewAnimation();
  if(previewSplitter!=null){Controls.Remove(previewSplitter);previewSplitter.Dispose();previewSplitter=null;}
  if(browserPreview!=null){Controls.Remove(browserPreview);browserPreview.Dispose();browserPreview=null;}
 }
 int TargetPreviewWidth(){
  int minW=LogicalToDeviceUnits(340);
  int maxW=Math.Max(minW,ClientSize.Width-LogicalToDeviceUnits(420));
  int desired=preferredPreviewWidth>0?preferredPreviewWidth:Math.Min(ClientSize.Width/2,LogicalToDeviceUnits(700));
  return Math.Clamp(desired,minW,maxW);
 }
 void AnimatePreview(int targetWidth,bool closingPreview){
  if(browserPreview==null||browserPreview.IsDisposed)return;
  StopPreviewAnimation();
  previewAnimClosing=closingPreview;
  if(!SystemInformation.UIEffectsEnabled){
   if(closingPreview){DisposePreview();return;}
   browserPreview.MinimumSize=new Size(LogicalToDeviceUnits(340),0);
   browserPreview.Width=targetWidth;
   if(previewSplitter!=null)previewSplitter.Visible=true;
   return;
  }
  previewAnimFrom=browserPreview.Width;
  previewAnimTo=targetWidth;
  previewAnimDurationMs=closingPreview?175:220;
  previewAnimStartTick=Stopwatch.GetTimestamp();
  browserPreview.MinimumSize=Size.Empty;
  if(previewSplitter!=null)previewSplitter.Visible=!closingPreview;
  previewAnimTimer=new System.Windows.Forms.Timer{Interval=14};
  previewAnimTimer.Tick+=(_,_)=>{
   if(IsDisposed||closing||browserPreview==null||browserPreview.IsDisposed){StopPreviewAnimation();return;}
   double elapsedMs=(Stopwatch.GetTimestamp()-previewAnimStartTick)*1000.0/Stopwatch.Frequency;
   double t=Math.Clamp(elapsedMs/previewAnimDurationMs,0.0,1.0);
   double eased=previewAnimClosing
    ?(t<0.5?4*t*t*t:1-Math.Pow(-2*t+2,3)/2)
    :(1-Math.Pow(1-t,3));
   int nextWidth=(int)Math.Round(previewAnimFrom+(previewAnimTo-previewAnimFrom)*eased);
   if(t>=1.0){
    bool wasClosing=previewAnimClosing;
    StopPreviewAnimation();
    if(wasClosing){DisposePreview();return;}
    browserPreview.Width=Math.Max(LogicalToDeviceUnits(340),previewAnimTo);
    browserPreview.MinimumSize=new Size(LogicalToDeviceUnits(340),0);
    return;
   }
   int clamped=Math.Max(previewAnimClosing?0:1,nextWidth);
   if(browserPreview.Width!=clamped)browserPreview.Width=clamped;
  };
  previewAnimTimer.Start();
 }
 void RequestClosePreview(){
  if(browserPreview==null||browserPreview.IsDisposed||previewAnimClosing)return;
  if(!closing&&!failed&&origin!=null&&view?.CoreWebView2!=null&&LocalPathLinks.TrustedSource(view.CoreWebView2.Source,origin))
   view.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new{type="previewClosed"}));
  if(browserPreview.Width>=LogicalToDeviceUnits(340))preferredPreviewWidth=browserPreview.Width;
  AnimatePreview(0,true);
 }
 void Preview(string json){
  if(origin==null||closing||failed)return;
  string? action=null;
  try{
   using var doc=JsonDocument.Parse(json);
   if(doc.RootElement.ValueKind==JsonValueKind.Object&&doc.RootElement.TryGetProperty("action",out var act)&&act.ValueKind==JsonValueKind.String)
    action=act.GetString();
  }catch(JsonException){return;}
  if(action=="close"){RequestClosePreview();return;}
  if(action=="toggle"&&browserPreview!=null&&!browserPreview.IsDisposed&&!previewAnimClosing){RequestClosePreview();return;}
  int targetWidth=TargetPreviewWidth();
  bool newlyCreated=false;
  if(browserPreview==null||browserPreview.IsDisposed){
   DisposePreview();
   newlyCreated=true;
   int initialWidth=SystemInformation.UIEffectsEnabled?1:targetWidth;
   browserPreview=new BrowserPreview(view.CoreWebView2.Environment,origin,message=>{
    if(!closing&&!failed&&LocalPathLinks.TrustedSource(view.CoreWebView2.Source,origin))
     view.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(message));
   },QueueExternal,RequestClosePreview,currentLightTheme,currentVisualStyle) {Dock=DockStyle.Right,Width=initialWidth,MinimumSize=SystemInformation.UIEffectsEnabled?Size.Empty:new Size(LogicalToDeviceUnits(340),0)};
   browserPreview.Disposed+=(_,_)=>{if(!IsDisposed&&previewSplitter!=null){Controls.Remove(previewSplitter);previewSplitter.Dispose();previewSplitter=null;}};
   previewSplitter=new Splitter{Dock=DockStyle.Right,Width=LogicalToDeviceUnits(3),MinExtra=LogicalToDeviceUnits(420),MinSize=LogicalToDeviceUnits(340),BackColor=currentLightTheme?Color.FromArgb(224,228,235):Color.FromArgb(46,49,56)};
   previewSplitter.SplitterMoved+=(_,_)=>{if(browserPreview!=null&&!browserPreview.IsDisposed&&!previewAnimClosing&&(previewAnimTimer==null||!previewAnimTimer.Enabled))preferredPreviewWidth=browserPreview.Width;};
   Controls.Add(previewSplitter);
   Controls.Add(browserPreview);
   browserPreview.SendToBack();
   view.BringToFront();
  }
  if(newlyCreated||previewAnimClosing){
   if(LocalPathLinks.TrustedSource(view.CoreWebView2.Source,origin))
    view.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new{type="previewOpened"}));
   AnimatePreview(targetWidth,false);
  }
  browserPreview.Receive(json);
 }
 readonly StartupView loading=new();
 readonly bool demo; readonly string profile=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CodexLight","WebView","Sessions",Guid.NewGuid().ToString("N"));
 readonly CancellationTokenSource hostMessages=new();
 readonly SemaphoreSlim hostWrites=new(1,1);
 readonly HashSet<Guid> pendingFileReferences=new();
 NotifyIcon? tray;Icon? trayIcon;
 const bool NativeStorageReady=true; // Pinned-handle native path independently reviewed; no pathname fallback.
 StorageNativeService? nativeStorage;
 Process? backend;ChildJob? job;Uri? origin;bool closing,allowClose,exitRequested,choosingClose,resourcesDisposed,failed,updateShutdownAttempted;
 readonly WindowSessionEnd sessionEnd=new();
 readonly SystemSleepRequest systemSleep=new();
 readonly TaskbarBadge taskbarBadge;
 readonly DesktopCompanion companion;
 readonly CloseBehaviorStore closeBehavior=CloseBehaviorStore.ForCurrentUser();
 readonly string closeBehaviorNonce=Guid.NewGuid().ToString("N");
 QuestionNotificationBridge? questionNotifications;
 Task? stopTask;
 string startupStage="检测运行环境";
 readonly WindowPlacementController placement;
 internal bool ReopenRequested {get;private set;}
 public MainWindow(bool demo){this.demo=demo;taskbarBadge=new(this);companion=new(this,OpenFromCompanion,RequestCompanionSize);Text="码舱 CodeCang";Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);Size=new Size(1257,945);MinimumSize=new Size(800,600);loading.ExitRequested+=()=>{exitRequested=true;Close();};Controls.Add(view);Controls.Add(loading);loading.BringToFront();placement=new WindowPlacementController(this,WindowPlacementStore.ForCurrentUser());Shown+=async(_,_)=>await StartAsync();FormClosing+=OnClosing;}
 protected override void OnLoad(EventArgs e){base.OnLoad(e);placement.Restore();try{ShowTray();}catch{DisposeTray();ShowTrayFailure();}}
 protected override void OnMove(EventArgs e){base.OnMove(e);placement?.Capture();}
 FormWindowState previousWindowState;bool restorePaintQueued;
 protected override void OnResize(EventArgs e){
  bool restored=previousWindowState==FormWindowState.Minimized&&WindowState!=FormWindowState.Minimized;
  base.OnResize(e);previousWindowState=WindowState;placement?.Capture();
  if(restored)QueueRestorePaint();
 }
 protected override void OnVisibleChanged(EventArgs e){base.OnVisibleChanged(e);if(Visible)QueueRestorePaint();}
 // A restored HWND can retain a stale compositor surface although its DOM is
 // alive. Request a fresh frame after Show/WM_SIZE has completed. Never reload,
 // recreate the WebView, or resend a task to recover a paint-only failure.
 void QueueRestorePaint(){
  if(restorePaintQueued||closing||failed||IsDisposed||!IsHandleCreated||view==null||view.IsDisposed||!view.Visible||view.CoreWebView2==null)return;
  restorePaintQueued=true;
  BeginInvoke((Action)(()=>{
   restorePaintQueued=false;
   if(closing||failed||IsDisposed||!Visible||WindowState==FormWindowState.Minimized||view.IsDisposed||!view.Visible)return;
   PerformLayout();view.Refresh();
   // INVALIDATE | ALLCHILDREN | UPDATENOW | FRAME. No background erasure.
   RedrawWindow(Handle,IntPtr.Zero,IntPtr.Zero,0x0581);
  }));
 }
 [DllImport("user32.dll")][return:MarshalAs(UnmanagedType.Bool)]static extern bool RedrawWindow(IntPtr hwnd,IntPtr rect,IntPtr region,uint flags);
 protected override void OnResizeEnd(EventArgs e){base.OnResizeEnd(e);placement.Capture();placement.Save();}
 void SetStartupStage(string stage,StartupPhase phase){startupStage=stage;loading.SetProgress(phase,stage);}
 async Task StartAsync(){
  try {
   if(CodexLight.Runtime.ProcessIntegrity.ReadLevel()<0x2000){
    ShowFailure("当前程序带有受限权限标记，无法写入应用数据。\n请解压正式发行包并使用 CodexLight-Setup.exe 安装。");return;
   }
   string root=Path.Combine(AppContext.BaseDirectory,"app"),script=Path.Combine(root,"src","desktop-backend.mjs");
   if(!File.Exists(script))throw new InvalidOperationException("缺少 app/src/desktop-backend.mjs，请使用完整发行目录。");
   var probe=await Task.Run(()=>(nodeRuntime:CodexLight.Runtime.NodeRuntimeDetection.FindCompatible(AppContext.BaseDirectory),updateTransport:VelopackApplyLauncher.Available?"velopack":"msi"));
   var nodeRuntime=probe.nodeRuntime;
   if(nodeRuntime==null)throw new FileNotFoundException("未发现 Node.js 20+，请运行安装器补齐运行环境。");
   if(closing)return;
   string node=nodeRuntime.Path;SetStartupStage("创建后台进程",StartupPhase.Backend);job=new ChildJob();
   var utf8=new UTF8Encoding(false);
   var start=new ProcessStartInfo(node){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardInputEncoding=utf8,StandardOutputEncoding=utf8,StandardErrorEncoding=utf8,WorkingDirectory=root};
   start.Environment["CODEX_LIGHT_ACTIVE_WEBVIEW_PROFILE"]=profile;
   start.ArgumentList.Add(script);if(demo)start.ArgumentList.Add("--demo");
   backend=new Process{StartInfo=start,EnableRaisingEvents=true};
   backend.Exited+=(sender,eventArgs)=>{try{int code=((Process)sender!).ExitCode;if(!closing&&!updateShutdownAttempted&&stopTask==null&&IsHandleCreated)BeginInvoke((Action)(()=>{if(stopTask==null){ShowFailure($"本地后台退出（{startupStage}，退出码 {code}）。请重新打开应用。");_ = StopBackendAsync();}}));}catch(InvalidOperationException){}};
   if(!backend.Start())throw new InvalidOperationException("无法启动 Node 后台。");
   SetStartupStage("绑定后台进程",StartupPhase.Backend);try{job.Assign(backend);}catch{backend.Kill(true);throw;}
   backend.ErrorDataReceived+=(_,_)=>{};backend.BeginErrorReadLine(); // never persist secrets/diagnostics
   SetStartupStage("后台握手",StartupPhase.Backend);nativeStorage=new StorageNativeService(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CodexLight"),profile,AcquireStorageMaintenance);await WriteHostAsync(JsonSerializer.Serialize(new{action="start",storageNative=NativeStorageReady,updateTransport=probe.updateTransport}));
   using var timeout=CancellationTokenSource.CreateLinkedTokenSource(hostMessages.Token);timeout.CancelAfter(TimeSpan.FromSeconds(30));
   var handshakeTask=ReadBoundedLineAsync(backend.StandardOutput,timeout.Token);
   SetStartupStage("初始化 WebView2",StartupPhase.Renderer);
   Controls.Remove(view);view.Dispose();
   var webViewTask=WebViewRuntime.StartAsync(this,profile,WebViewRuntime.Discover(AppContext.BaseDirectory),message=>{if(!closing&&!failed){loading.SetProgress(StartupPhase.Renderer,message);loading.BringToFront();}},hostMessages.Token);
   string line;WebViewSession session;
   try{
    await Task.WhenAll(handshakeTask,webViewTask);
    line=await handshakeTask;session=await webViewTask;
   }catch{
    if(webViewTask.IsCompletedSuccessfully){view=webViewTask.Result.View;if(failed&&!view.IsDisposed)view.Hide();}
    if(webViewTask.IsFaulted&&webViewTask.Exception?.InnerException is WebViewStartupException webErr)throw webErr;
    if(handshakeTask.IsFaulted){
     if(backend is {HasExited:true} dead&&!closing&&!updateShutdownAttempted){
      if(!failed)ShowFailure($"本地后台退出（{startupStage}，退出码 {dead.ExitCode}）。请重新打开应用。");
      await StopBackendAsync();return;
     }
     await handshakeTask;
    }
    throw;
   }
   view=session.View;var environment=session.Environment;
   _ = Task.Run(()=>WriteStartupReport(session.Attempts,true));
   if(closing||failed){if(!view.IsDisposed)view.Hide();return;}
   using var result=JsonDocument.Parse(line);string? url=result.RootElement.GetProperty("url").GetString();
   if(!Uri.TryCreate(url,UriKind.Absolute,out var uri)||uri.Scheme!="http"||uri.Host!="127.0.0.1"||uri.Port<=0||uri.AbsolutePath!="/"||uri.Query!=""||uri.UserInfo!=""||!Regex.IsMatch(uri.Fragment,"^#token=[a-f0-9]{64}$"))throw new InvalidOperationException("后台返回了无效本地地址。");
   if(result.RootElement.TryGetProperty("runtime",out var runtime)){
    if(runtime.ValueKind!=JsonValueKind.Object||!runtime.TryGetProperty("kind",out var runtimeKind)||runtimeKind.ValueKind!=JsonValueKind.String)throw new InvalidDataException("Invalid runtime identity.");
    if(runtimeKind.GetString()=="wsl"){
     if(!runtime.TryGetProperty("distribution",out var distro)||distro.ValueKind!=JsonValueKind.String||!LocalPathLinks.ValidWslDistribution(distro.GetString()))throw new InvalidDataException("Invalid WSL identity.");
     activeWslDistribution=distro.GetString();
    }else if(runtimeKind.GetString()!="native")throw new InvalidDataException("Unknown runtime identity.");
   }
   origin=new Uri(uri.GetLeftPart(UriPartial.Authority));
   var core=view.CoreWebView2;var settings=core.Settings;
   settings.AreDevToolsEnabled=false;settings.AreDefaultContextMenusEnabled=true;settings.AreBrowserAcceleratorKeysEnabled=false;
   var previewMenu=new ImagePreviewMenu(this,name=>ImagePreviewMenu.PickFile(this,name));
   core.ContextMenuRequested+=previewMenu.Filter;
   core.SaveAsUIShowing+=previewMenu.SaveAs;
   core.DownloadStarting+=(sender,e)=>{
    // Provider backups contain credentials. Always ask for a destination before saving.
    if(LocalPathLinks.TrustedSource(core.Source,origin)&&IsProviderBackup(e))
     ChooseProviderBackupPath(e);
    else previewMenu.Download(sender,e);
   };
   settings.IsWebMessageEnabled=true;settings.IsStatusBarEnabled=false;settings.IsPasswordAutosaveEnabled=false;settings.IsGeneralAutofillEnabled=false;
   questionNotifications=new QuestionNotificationBridge(this,core.PostWebMessageAsJson,RestoreFromTray);
   bool? zoomControlBeforePreview=null;
   void SetImagePreviewOpen(bool open,string? name=null){
    previewMenu.SetPreview(open?name??"图片":null);
    if(open&&zoomControlBeforePreview==null){zoomControlBeforePreview=settings.IsZoomControlEnabled;settings.IsZoomControlEnabled=false;}
    else if(!open&&zoomControlBeforePreview is bool previous){settings.IsZoomControlEnabled=previous;zoomControlBeforePreview=null;}
   }
   ulong documentId=0;
   core.WebMessageReceived+=(_,e)=>{
    if(LocalPathLinks.TrustedSource(e.Source,origin)&&LocalPathLinks.TrustedSource(core.Source,origin)){
     string json=e.WebMessageAsJson;
     string? commandType;
     try{
      using var payload=JsonDocument.Parse(json);
      if(payload.RootElement.ValueKind!=JsonValueKind.Object||!payload.RootElement.TryGetProperty("type",out var type)||type.ValueKind!=JsonValueKind.String)return;
      commandType=type.GetString();
      if(commandType=="imagePreviewVisibility"){
       if(payload.RootElement.TryGetProperty("open",out var open)&&open.ValueKind is JsonValueKind.True or JsonValueKind.False){
        string? name=payload.RootElement.TryGetProperty("name",out var imageName)&&imageName.ValueKind==JsonValueKind.String?imageName.GetString():null;
        SetImagePreviewOpen(open.GetBoolean(),name);
       }
       return;
      }
     }catch(JsonException){return;}
     if(commandType=="fileReference"){_ = RegisterFileReferenceAsync(e,json);return;}
     ulong senderDocument=documentId;
     // A close, file or image command can open a modal WinForms dialog. Return
     // to WebView2 before starting a nested Windows message loop.
     BeginInvoke((Action)(()=>{
      if(closing||IsDisposed||senderDocument!=documentId||!LocalPathLinks.TrustedSource(core.Source,origin))return;
      switch(commandType){
       case "browserPreview":Preview(json);break;
        case "windowCommand":HandleWindowCommand(json);break;
       case "desktopTaskbarBadge":taskbarBadge.HandleMessage(json,!failed);break;
       case "desktopCompanion":if(!failed)companion.Receive(json);break;
       case "companionSizePreview":if(!failed)companion.PreviewSize(json);break;
       case "companionResizeResult":companion.SizeResult(json);break;
       case "desktopQuestionNotification":questionNotifications.Handle(json);break;
       case "desktopCloseBehavior":HandleCloseBehavior(json);break;
       case "desktopStartupError":
        if(TryReadStartupError(json,out var startupError))ShowFailure("主界面加载失败。请复制以下错误详情后关闭并重新打开应用。\n"+startupError);
        break;
       case "previewImageAction":case "revealLocalPath":RevealLocalPath(json);break;
      }
     }));
    }
   };
   var initScripts=new List<Task>{
    core.AddScriptToExecuteOnDocumentCreatedAsync(LocalPathLinks.ClickScript),
    core.AddScriptToExecuteOnDocumentCreatedAsync("window.codeCangFileReferences=true;window.codeCangBrowser=true"),
    core.AddScriptToExecuteOnDocumentCreatedAsync(StartupGuardScript),
    core.AddScriptToExecuteOnDocumentCreatedAsync(CloseBehaviorBridge.Script(closeBehaviorNonce)),
    core.AddScriptToExecuteOnDocumentCreatedAsync(questionNotifications.Script),
   };
   core.PermissionRequested+=(_,e)=>{e.State=CoreWebView2PermissionState.Deny;e.Handled=true;};
   core.NewWindowRequested+=(_,e)=>{e.Handled=true;if(e.IsUserInitiated)QueueExternal(e.Uri);};
   core.NavigationStarting+=(_,e)=>{if(!IsOwn(e.Uri)){e.Cancel=true;if(e.IsUserInitiated && !e.IsRedirected)QueueExternal(e.Uri);}else{documentId++;DisposePreview();SetImagePreviewOpen(false);pendingFileReferences.Clear();questionNotifications?.ClearAll();companion.Dispose();}};
   core.FrameNavigationStarting+=(_,e)=>{e.Cancel=true;};
   core.LaunchingExternalUriScheme+=(_,e)=>{e.Cancel=true;};
   core.ServerCertificateErrorDetected+=(_,e)=>{e.Action=CoreWebView2ServerCertificateErrorAction.Cancel;};
   core.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
   core.WebResourceRequested+=(_,e)=>{if(!IsOwn(e.Request.Uri)&&!e.Request.Uri.StartsWith("blob:"+origin.GetLeftPart(UriPartial.Authority)+"/",StringComparison.Ordinal)&&!e.Request.Uri.StartsWith("data:image/",StringComparison.Ordinal))e.Response=environment.CreateWebResourceResponse(null,403,"Blocked","");};
   core.ProcessFailed+=(_,_)=>ShowFailure("桌面渲染进程异常。请关闭后重新打开；不会自动重发任务。");
   core.NavigationCompleted+=(_,e)=>{if(e.IsSuccess){if(!failed){if(HasIntegratedCaption)EnableWebCaption();loading.Hide();}}else ShowFailure($"页面加载失败（{e.WebErrorStatus}）。请关闭并重新打开应用。");};
   if(HasIntegratedCaption){
    // The WebView owns the integrated title bar once loaded; Windows retains the native frame during startup and failure.
    settings.IsNonClientRegionSupportEnabled=true;
    initScripts.Add(core.AddScriptToExecuteOnDocumentCreatedAsync("document.addEventListener('DOMContentLoaded',()=>{document.documentElement.classList.add('native-caption-integrated','native-web-caption');});"));
   }
   await Task.WhenAll(initScripts);
   SetStartupStage("载入界面",StartupPhase.Interface);core.Navigate(uri.AbsoluteUri);
   _ = ReadHostMessagesAsync(backend.StandardOutput);
  }catch(Exception error){
   if(error is WebViewStartupException web){WriteStartupReport(web.Attempts,false);if(!closing)ShowFailure("WebView2 无法启动。请查看启动诊断中的版本、错误码及应用数据目录权限。\n"+web.Details);}
   else if(!closing)ShowFailure($"启动失败（{startupStage}，{error.GetType().Name}，0x{error.HResult:X8}）。"+(startupStage=="检测运行环境"?"请运行安装器检查 Node.js 与应用文件。":"请检查本机运行环境。"));
   await StopBackendAsync();
  }
 }
 static void WriteStartupReport(IReadOnlyList<WebViewAttempt> attempts,bool ready){
  try{
   string directory=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CodexLight","logs");Directory.CreateDirectory(directory);
   // No local URL, token, request data or environment dump is written.
   File.WriteAllText(Path.Combine(directory,"webview-startup.json"),JsonSerializer.Serialize(new{time=DateTimeOffset.UtcNow,ready,attempts}));
  }catch(IOException){}catch(UnauthorizedAccessException){} // Optional diagnostics must not prevent startup.
 }
 // Acquired and disposed synchronously on the UI thread, matching Program's lifetime lease.
 static IDisposable AcquireStorageMaintenance(){
  var current=CodexLight.Shared.InstallMaintenance.Acquire(AppContext.BaseDirectory);
  try{var dir=new DirectoryInfo(AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar));
   var parent=dir.Name.Equals("current",StringComparison.OrdinalIgnoreCase)?CodexLight.Shared.InstallMaintenance.Acquire(dir.Parent!.FullName):null;
   return new StorageLeases(current,parent);
  }catch{current.Dispose();throw;}
 }
 sealed class StorageLeases(IDisposable current,IDisposable? parent):IDisposable{public void Dispose(){parent?.Dispose();current.Dispose();}}
 async Task ReadHostMessagesAsync(StreamReader reader){
  try{
   while(!closing){
    string line=await ReadBoundedLineAsync(reader,hostMessages.Token,262144);
    using var document=JsonDocument.Parse(line);var message=document.RootElement;
    if(message.ValueKind!=JsonValueKind.Object||!message.TryGetProperty("type",out var type)||type.ValueKind!=JsonValueKind.String)throw new InvalidDataException();
    if(type.GetString()=="systemSleep"){
     if(message.EnumerateObject().Count()!=2||!message.TryGetProperty("keepAwake",out var awake)||awake.ValueKind is not (JsonValueKind.True or JsonValueKind.False))throw new InvalidDataException();
     if(!closing&&!IsDisposed&&!systemSleep.Set(awake.GetBoolean()))
      tray?.ShowBalloonTip(5000,"码舱 CodeCang","Windows 未能更新自动休眠请求，请检查电脑的电源设置。",ToolTipIcon.Warning);
     continue;
    }
    if(type.GetString()=="storage"){
     if(message.EnumerateObject().Count()!=4||!message.TryGetProperty("requestId",out var storageRequest)||!Guid.TryParseExact(storageRequest.GetString(),"D",out var storageId)||!message.TryGetProperty("action",out var storageAction)||!message.TryGetProperty("input",out var storageInput))throw new InvalidDataException();
     object? result=null;string? error=null;
     try{if(InvokeRequired||closing||nativeStorage==null)throw new IOException("Native storage unavailable");result=nativeStorage.Execute(storageAction.GetString()??"",storageInput);}catch{error="Native cleanup refused: files changed, are busy, or are outside the approved scope.";}
     await WriteHostAsync(JsonSerializer.Serialize(new{action="storageResult",requestId=storageId.ToString("D"),result,error}));continue;
    }
    if(type.GetString()=="fileReferenceResult"){
     if(!message.TryGetProperty("requestId",out var request)||!Guid.TryParseExact(request.GetString(),"D",out var id))throw new InvalidDataException();
     if(pendingFileReferences.Remove(id)&&LocalPathLinks.TrustedSource(view.CoreWebView2.Source,origin))view.CoreWebView2.PostWebMessageAsJson(line);
     continue;
    }
    if(type.GetString()=="pickFolder"){
     if(message.EnumerateObject().Count()!=2||!message.TryGetProperty("requestId",out var request)||request.ValueKind!=JsonValueKind.String||!Guid.TryParseExact(request.GetString(),"D",out var id))throw new InvalidDataException();
     await PickFolderAsync(id.ToString("D"));continue;
    }
    if(type.GetString()=="launchInstaller"){
     if(message.EnumerateObject().Count()!=4||!message.TryGetProperty("requestId",out var request)||request.ValueKind!=JsonValueKind.String||!Guid.TryParseExact(request.GetString(),"D",out var id)
        ||!message.TryGetProperty("path",out var installer)||installer.ValueKind!=JsonValueKind.String||!message.TryGetProperty("sha256",out var digest)||digest.ValueKind!=JsonValueKind.String)throw new InvalidDataException();
     string installerPath=installer.GetString()!,sha256=digest.GetString()!;
     if(installerPath.Length==0||installerPath.Length>4096||installerPath.Contains('\0')||!Path.IsPathFullyQualified(installerPath)||sha256.Length!=64||sha256.Any(c=>!((c>='0'&&c<='9')||(c>='a'&&c<='f'))))throw new InvalidDataException();
     await LaunchInstallerAsync(id.ToString("D"),installerPath,sha256);continue;
    }
    int fields=message.EnumerateObject().Count();
    if(type.GetString()!="theme"||(fields!=2&&fields!=3)||!message.TryGetProperty("theme",out var theme)||theme.ValueKind!=JsonValueKind.String)throw new InvalidDataException();
    string style="codex";
    if(fields==3){if(!message.TryGetProperty("visualStyle",out var visual)||visual.ValueKind!=JsonValueKind.String)throw new InvalidDataException();style=visual.GetString()!;if(!IsCaptionStyle(style))throw new InvalidDataException();}
    string? value=theme.GetString();if(value!="light"&&value!="dark")throw new InvalidDataException();
    if(closing||IsDisposed)return;
    currentLightTheme=value=="light";currentVisualStyle=style;
    SetCaptionTheme(currentLightTheme,currentVisualStyle);loading.BackColor=BackColor;loading.ForeColor=ForeColor;
    browserPreview?.ApplyTheme(currentLightTheme,currentVisualStyle);
    if(previewSplitter!=null)previewSplitter.BackColor=currentLightTheme?Color.FromArgb(224,228,235):Color.FromArgb(46,49,56);
   }
  }catch(OperationCanceledException){}catch{
   if(!closing&&!IsDisposed&&!updateShutdownAttempted){ShowFailure("本地界面通信已中断。请关闭并重新打开应用；未自动重发任务。");await StopBackendAsync();}
  }finally{systemSleep.Set(false);}
 }
 bool HandleWindowCommand(string json){
  try{
   using var parsed=JsonDocument.Parse(json);var message=parsed.RootElement;
   if(message.ValueKind!=JsonValueKind.Object||!message.TryGetProperty("type",out var type)||type.ValueKind!=JsonValueKind.String||type.GetString()!="windowCommand")return false;
   if(message.EnumerateObject().Count()!=2||!message.TryGetProperty("command",out var command)||command.ValueKind!=JsonValueKind.String)return true;
   switch(command.GetString()){
    case "minimize":WindowState=FormWindowState.Minimized;break;
    case "maximize":WindowState=WindowState==FormWindowState.Maximized?FormWindowState.Normal:FormWindowState.Maximized;break;
    case "close":Close();break;
   }
   return true;
  }catch(JsonException){return false;}
 }
 const string StartupGuardScript="""
(()=>{
 if(window.__codeCangStartupGuard)return;
 window.__codeCangStartupGuard=true;
 window.__codeCangWindowCommandsBound=true;
 document.addEventListener('click',event=>{
  const button=event.target?.closest?.('[data-window-command]');
  if(!button)return;
  window.chrome?.webview?.postMessage({type:'windowCommand',command:button.dataset.windowCommand});
 });
 let reported=false;
 const report=detail=>{
  if(reported||window.__codeCangUiReady)return;
  reported=true;
  const text=String(detail||'未知前端启动错误').slice(0,3000);
  window.chrome?.webview?.postMessage({type:'desktopStartupError',message:text});
 };
 window.addEventListener('error',event=>{
  if(window.__codeCangUiReady)return;
  const target=event.target;
  if(target&&target!==window){
   if(target.tagName==='SCRIPT'||(target.tagName==='LINK'&&target.rel==='stylesheet')){
    report('界面资源加载失败：'+(target.src||target.href||target.tagName));
   }
   return;
  }
  const loc=event.filename?` (${event.filename}:${event.lineno||0}:${event.colno||0})`:'';
  const stack=event.error?.stack?'\n'+event.error.stack:'';
  report((event.message||'脚本执行异常')+loc+stack);
 },true);
 window.addEventListener('unhandledrejection',event=>{
  if(window.__codeCangUiReady)return;
  const reason=event.reason;
  report(reason instanceof Error?(reason.stack||reason.message):String(reason??'未处理的异步异常'));
 });
})();
""";
 static bool TryReadStartupError(string json,out string message){
  message="";
  try{
   using var parsed=JsonDocument.Parse(json);var root=parsed.RootElement;
   if(root.ValueKind!=JsonValueKind.Object||!root.TryGetProperty("message",out var value)||value.ValueKind!=JsonValueKind.String)return false;
   string text=(value.GetString()??"").Trim();
   if(text.Length==0)return false;
   message=text.Length>4000?text[..4000]:text;
   return true;
  }catch(JsonException){return false;}
 }
 protected override bool ProcessCmdKey(ref Message msg,Keys keyData){
  if(keyData==(Keys.Alt|Keys.E)&&!failed&&view!=null&&!view.IsDisposed&&view.Visible){view.Focus();return true;} // Editing uses the focused WebView's normal Ctrl shortcuts.
  return base.ProcessCmdKey(ref msg,keyData);
 }
 bool IsOwn(string value)=>Uri.TryCreate(value,UriKind.Absolute,out var uri)&&origin!=null&&uri.Scheme==origin.Scheme&&uri.Host==origin.Host&&uri.Port==origin.Port&&uri.UserInfo=="";
 bool IsProviderBackup(CoreWebView2DownloadStartingEventArgs e){
  if(origin==null||e.DownloadOperation.MimeType!="application/json")return false;
  string prefix="blob:"+origin.GetLeftPart(UriPartial.Authority)+"/",source=e.DownloadOperation.Uri;
  return source.StartsWith(prefix,StringComparison.Ordinal)&&Guid.TryParseExact(source[prefix.Length..],"D",out _)&&
   Regex.IsMatch(Path.GetFileName(e.ResultFilePath),@"^codecang-(?:providers|account)(?: \(\d+\))?\.json$",RegexOptions.CultureInvariant);
 }
 void ChooseProviderBackupPath(CoreWebView2DownloadStartingEventArgs e){
  var deferral=e.GetDeferral();
  e.Cancel=true;e.Handled=true;
  BeginInvoke((Action)(()=>{
   try{
    if(closing||!LocalPathLinks.TrustedSource(view.CoreWebView2.Source,origin))return;
    bool single=Path.GetFileName(e.ResultFilePath).StartsWith("codecang-account",StringComparison.Ordinal);
    using var picker=new SaveFileDialog{Title=single?"保存账号配置（含登录凭据）":"保存供应商备份（含账号凭据和 API 密钥）",FileName=single?"codecang-account.json":"codecang-providers.json",
     Filter="JSON 备份 (*.json)|*.json",DefaultExt="json",AddExtension=true,OverwritePrompt=true,RestoreDirectory=true};
    if(picker.ShowDialog(this)!=DialogResult.OK)return;
    if(!string.Equals(Path.GetExtension(picker.FileName),".json",StringComparison.OrdinalIgnoreCase)){
     MessageBox.Show(this,"请使用 .json 扩展名保存供应商备份。","未保存备份");return;
    }
    e.ResultFilePath=picker.FileName;e.Cancel=false;
   }finally{deferral.Complete();}
  }));
 }
 void QueueExternal(string value){
  if(closing||IsDisposed||!IsHandleCreated)return;
  BeginInvoke((Action)(()=>{if(!closing&&!IsDisposed)OpenExternal(value);}));
 }
 void OpenExternal(string value){
  var uri=ExternalLinks.BrowserTarget(value);
  if(uri==null)return;
  if(!ExternalLinks.OpensDirectly(uri)&&MessageBox.Show(this,"在系统浏览器打开以下完整外部链接？地址中的查询参数将发送给该站点。\n"+uri.AbsoluteUri,"打开外部链接",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes)return;
  try{Process.Start(new ProcessStartInfo(uri.AbsoluteUri){UseShellExecute=true});}catch{MessageBox.Show(this,"无法打开系统浏览器。","码舱 CodeCang");}
 }
 void HandleCloseBehavior(string json){
  if(closing)return;
  try{
   var request=CloseBehaviorBridge.Read(json,closeBehaviorNonce);
   bool saved=request.Operation!="set"||closeBehavior.Save(request.Behavior);
   var behavior=closeBehavior.Load();
   view.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new{type="desktopCloseBehaviorResult",id=request.Id,behavior=CloseBehaviorStore.Name(behavior),warning=closeBehavior.ReadFailed?"无法读取关闭偏好，暂时每次询问。":null,error=saved?null:"关闭偏好未保存，请重试。"}));
  }catch(Exception e) when(e is JsonException or InvalidDataException or InvalidOperationException or KeyNotFoundException){System.Diagnostics.Trace.WriteLine("Rejected invalid close behavior message.");}
 }
 void NotifyCloseBehaviorChanged(CloseBehavior behavior){try{if(view.CoreWebView2!=null)view.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new{type="desktopCloseBehaviorChanged",behavior=CloseBehaviorStore.Name(behavior)}));}catch(InvalidOperationException){System.Diagnostics.Trace.WriteLine("Close preference saved; renderer notification unavailable.");}}
 string? activeWslDistribution;
 bool revealingLocalPath;
 void RevealLocalPath(string json){
  if(closing||revealingLocalPath)return;revealingLocalPath=true;
  try{
   if(ImagePreviewActions.Handle(this,json,activeWslDistribution))return;
   var path=LocalPathLinks.Normalize(LocalPathLinks.ReadMessage(json),activeWslDistribution);var directory=LocalPathLinks.ValidateExisting(path,activeWslDistribution);
   if(!directory&&LocalPathLinks.IsHtml(path)){
    Process.Start(LocalPathLinks.BrowserPlan(path))?.Dispose();return;
   }
   if(!directory&&LocalPathLinks.IsLocalExecutable(path)){
    using var selectedFile=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);
    TaskDialogButton run=new("运行"),reveal=new("打开所在目录"),cancel=TaskDialogButton.Cancel;
    var page=new TaskDialogPage{Caption="本地程序 · 码舱 CodeCang",Heading="要运行这个程序吗？",Text=path,AllowCancel=true,Buttons={run,reveal,cancel},DefaultButton=cancel};
    var selection=TaskDialog.ShowDialog(this,page);
    var choice=selection==run?ExecutableChoice.Run:selection==reveal?ExecutableChoice.Reveal:ExecutableChoice.Cancel;
    var plan=LocalPathLinks.ExecutablePlan(path,choice);
    if(plan!=null)Process.Start(plan)?.Dispose();
    return;
   }
   var prompt=directory?"在资源管理器中打开此文件夹？":LocalPathLinks.OpensDocument(path)?"用系统默认应用打开此文件？":"在资源管理器中定位此文件？";
   if(MessageBox.Show(this,prompt+"\n"+path,"本地文件",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes)return;
   if(directory!=LocalPathLinks.ValidateExisting(path,activeWslDistribution))throw new InvalidDataException("File type changed.");
   try{Process.Start(LocalPathLinks.OpenPlan(path,directory))?.Dispose();}
   catch(System.ComponentModel.Win32Exception error) when(!directory&&LocalPathLinks.OpensDocument(path)&&error.NativeErrorCode is 31 or 1155){
    if(MessageBox.Show(this,"未找到关联的应用。要在资源管理器中定位此文件吗？\n"+path,"本地文件",MessageBoxButtons.YesNo,MessageBoxIcon.Question)==DialogResult.Yes&&!LocalPathLinks.ValidateExisting(path,activeWslDistribution))Process.Start(LocalPathLinks.Explorer(path,false))?.Dispose();
   }
  }catch(Exception error) when(error is IOException or InvalidDataException or UnauthorizedAccessException or ArgumentException or FormatException or JsonException or InvalidOperationException or ExternalException){MessageBox.Show(this,"无法打开此文件。请检查路径、文件格式和关联的应用。","码舱 CodeCang");}
  finally{revealingLocalPath=false;}
 }
 async Task RegisterFileReferenceAsync(CoreWebView2WebMessageReceivedEventArgs args,string json){
  using var parsed=JsonDocument.Parse(json);var message=parsed.RootElement;
  if(!message.TryGetProperty("requestId",out var request)||request.ValueKind!=JsonValueKind.String||!Guid.TryParseExact(request.GetString(),"D",out var id)||
     !message.TryGetProperty("mime",out var value)||value.ValueKind!=JsonValueKind.String||value.GetString() is not string mime||mime.Length>128||mime.Any(char.IsControl))return;
  if(pendingFileReferences.Count>=5||!pendingFileReferences.Add(id))return;
  try{
   // Only a browser-selected DOM File can grant this capability. Never take a path from JSON.
   var objects=args.AdditionalObjects;
   string? path=objects is {Count:1} && objects[0] is CoreWebView2File file ? file.Path : null;
   if(!string.IsNullOrEmpty(path)&&path.Length<=4096&&Path.IsPathFullyQualified(path)){
    await WriteHostAsync(JsonSerializer.Serialize(new{action="referenceFile",requestId=id,path,mime}));return;
   }
   pendingFileReferences.Remove(id);
   view.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new{type="fileReferenceResult",requestId=id,record=(object?)null}));
  }catch(Exception error) when(error is IOException or InvalidOperationException or ExternalException or NotImplementedException or OperationCanceledException){
   if(pendingFileReferences.Remove(id)&&!closing&&LocalPathLinks.TrustedSource(view.CoreWebView2.Source,origin))
    view.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new{type="fileReferenceResult",requestId=id,error="桌面文件引用登记失败。"}));
  }
 }
 async Task PickFolderAsync(string requestId){
  if(closing)return;
  RestoreFromTray();
  using var picker=new FolderBrowserDialog{Description="选择项目工作目录",UseDescriptionForTitle=true,ShowNewFolderButton=false};
  string? path=picker.ShowDialog(this)==DialogResult.OK?picker.SelectedPath:null;
  if(path!=null&&(path.Length==0||path.Length>4096||!Path.IsPathFullyQualified(path)||path.Contains('\0')))throw new InvalidDataException("Invalid folder selection");
  await WriteHostAsync(JsonSerializer.Serialize(new{action="folderPicked",requestId,path}));
 }
 async Task LaunchInstallerAsync(string requestId,string installerPath,string sha256){
  if(closing)return;
  string? error=null;
  bool velo=installerPath.EndsWith(".nupkg",StringComparison.OrdinalIgnoreCase);
  VelopackApplyLauncher.StagedApply? staged=null;
  Task<VelopackApplyLauncher.StagedApply> StagePackage()=>Task.Run(()=>VelopackApplyLauncher.StageAsync(installerPath,sha256));
  try{if(velo)staged=await StagePackage();else await Task.Run(()=>AppUpdateLauncher.Launch(installerPath,sha256));}
  catch(AppUpdateLaunchUnknownException){error="APP_UPDATE_LAUNCH_UNKNOWN";}
  catch{error="APP_UPDATE_NOT_EXECUTED";}
  // Success here means worker validated and acknowledged readiness, not that an update applied.
  try{
   await WriteHostAsync(JsonSerializer.Serialize(new{action="installerLaunched",requestId,error}));
   if(staged!=null){var apply=staged;BeginInvoke((Action)(async()=>await QuitForVerifiedUpdateAsync(apply,StagePackage)));}
  }catch{staged?.Dispose();throw;}
 }
 async Task QuitForVerifiedUpdateAsync(VelopackApplyLauncher.StagedApply? staged,Func<Task<VelopackApplyLauncher.StagedApply>> stagePackage){
  if(closing){staged?.Dispose();return;}
  closing=true;updateShutdownAttempted=true;
  placement.Capture();placement.Save();Hide();companion.Dispose();
  // Send EOF once. Choosing to wait keeps the same graceful shutdown in flight.
  Task shutdown=GracefulShutdownAsync(forUpdate:true);
  bool endRemaining=false,drained=false;
  while(true){
   string phase="准备更新程序";
   try{
    // Each retry revalidates the same cached bytes and obtains a new readiness
    // receipt. A user can leave the decision open longer than the worker lease.
    staged??=await stagePackage();
    if(!drained){
     phase="本地后台退出";
     if(job==null)throw new IOException("无法确认后台进程状态。");
     if(endRemaining){
      if(!job.IsEmpty)job.EndRemainingProcesses();
     }else{
      await shutdown.WaitAsync(TimeSpan.FromSeconds(30));
      if(backend?.ExitCode!=0)throw new IOException("后台未确认正常退出。");
     }
     phase="后台子进程退出";
     var drain=Stopwatch.StartNew();
     while(!job.IsEmpty&&drain.Elapsed<TimeSpan.FromSeconds(30))await Task.Delay(100);
     if(!job.IsEmpty)throw new TimeoutException();
     if(endRemaining){
      // The job is proven empty. Observe any pipe error caused by the requested exit.
      try{await shutdown.WaitAsync(TimeSpan.FromSeconds(5));}catch(IOException){}catch(InvalidOperationException){}
     }
     job.Dispose();job=null;backend?.Dispose();backend=null;drained=true;
    }
    phase="交接安装程序";
    staged.Commit();
    break;
   }catch(Exception error){
    bool shutdownBlocked=phase is "本地后台退出" or "后台子进程退出";
    string reason=error is TimeoutException?$"等待{phase}超时。":$"{phase}失败（{error.GetType().Name}，0x{error.HResult:X8}）。";
    if(shutdownBlocked&&backend is {HasExited:true} stopped&&stopped.ExitCode!=0)reason=$"本地后台退出时报告错误，退出码 {stopped.ExitCode}。";
    try{staged?.Cancel(reason);}
    catch(Exception e)when(e is IOException or UnauthorizedAccessException){reason+=" 更新程序未收到取消回执。";}
    staged?.Dispose();staged=null;
    bool remaining=shutdownBlocked&&job is {IsEmpty:false};
    var install=new TaskDialogButton(remaining?"结束剩余进程并安装":"继续安装");
    var wait=new TaskDialogButton("继续等待");
    var cancel=new TaskDialogButton("取消更新并重新打开码舱");
    var page=new TaskDialogPage{Caption="码舱 CodeCang",Heading="更新尚未安装",Icon=TaskDialogIcon.Warning,
     Text=reason+"\n\n"+(remaining?"继续等待会在后台退出后自动安装。结束进程或重启码舱会停止本次码舱的剩余工作。":"继续安装会重新校验已下载的更新包。")};
    page.Buttons.Add(install);if(remaining)page.Buttons.Add(wait);page.Buttons.Add(cancel);
    page.DefaultButton=remaining?wait:install;
    var choice=TaskDialog.ShowDialog(page);
    if(choice==cancel){ReopenRequested=true;closing=false;exitRequested=true;Close();return;}
    endRemaining=shutdownBlocked&&choice==install;
   }
  }
  staged.Dispose();allowClose=true;Close();
 }
 async Task WriteHostAsync(string message){
  await hostWrites.WaitAsync();
  try{if(backend==null||backend.HasExited)throw new IOException("Local backend unavailable");await backend.StandardInput.WriteLineAsync(message);await backend.StandardInput.FlushAsync();}
  finally{hostWrites.Release();}
 }
 public void RestoreFromTray(){
  if(closing||IsDisposed)return;
  Show();if(WindowState==FormWindowState.Minimized)WindowState=placement.WasMaximized?FormWindowState.Maximized:FormWindowState.Normal;
  Activate();
 }
 void OpenFromCompanion(string target,string? threadId){
  RestoreFromTray();
  if(target!="main"&&!failed&&LocalPathLinks.TrustedSource(view.CoreWebView2.Source,origin))
   view.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new{type="companionOpen",target,threadId}));
 }
 bool RequestCompanionSize(double size){
  if(closing||failed||!LocalPathLinks.TrustedSource(view.CoreWebView2.Source,origin))return false;
  view.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new{type="companionResize",size}));
  return true;
 }
 void ShowFailure(string message){
  if(closing||IsDisposed||failed)return;
  failed=true;
  DisableWebCaption();
  DisposePreview();
  taskbarBadge.Clear();companion.Disconnected();
  foreach(Control control in Controls)if(control is WebView2 webView&&!webView.IsDisposed)webView.Hide();
  if(view!=null&&!view.IsDisposed)view.Hide();
  loading.ShowFailure(message);loading.Show();loading.BringToFront();
  if(!Visible)RestoreFromTray();
 }
 void MoveToTray(){
  placement.Capture();placement.Save();
  if(failed){RestoreFromTray();return;}
  if(backend==null||backend.HasExited){ShowFailure("本地后台未运行。请关闭并重新打开应用；窗口将保持打开。");return;}
  try{
   ShowTray();
   Hide();
  }catch{DisposeTray();RestoreFromTray();ShowTrayFailure();}
 }
 void ShowTray(){
  if(tray==null){
   trayIcon=TrayAppearance.CreateIcon(Math.Max(16,SystemInformation.SmallIconSize.Width),TrayAppearance.IsLightTaskbar());
   tray=new NotifyIcon{Text="码舱 CodeCang",Icon=trayIcon};
   TrayInteraction.BindRestore(tray,RestoreFromTray);
   tray.MouseUp+=(_,e)=>{if(e.Button==MouseButtons.Right){
    try{NativeTrayMenu.Dispatch(NativeTrayMenu.Show(Handle,Cursor.Position),RestoreFromTray,()=>{exitRequested=true;Close();});}
    catch(System.ComponentModel.Win32Exception){RestoreFromTray();ShowTrayFailure();}
   }};
  }
  tray.Visible=true;
  if(!tray.Visible)throw new InvalidOperationException("Tray icon unavailable");
 }
 void RefreshTrayAppearance(){
  if(tray==null)return;
  bool light=TrayAppearance.IsLightTaskbar();
  var next=TrayAppearance.CreateIcon(Math.Max(16,SystemInformation.SmallIconSize.Width),light);
  var previous=trayIcon;tray.Icon=next;trayIcon=next;previous?.Dispose();
 }
 void ShowTrayFailure()=>MessageBox.Show(this,"无法显示系统托盘图标，窗口将保持打开。","码舱 CodeCang",MessageBoxButtons.OK,MessageBoxIcon.Error);
 void DisposeTray(){if(tray!=null){tray.Visible=false;tray.Dispose();tray=null;}trayIcon?.Dispose();trayIcon=null;}
 protected override void WndProc(ref Message message){
  sessionEnd.Observe(message.Msg,message.WParam);
  if(message.Msg==0x001A||message.Msg==0x031A||message.Msg==0x02E0)RefreshTrayAppearance();
  // Form raises FormClosing during QUERY, then disposes only on END(TRUE).
  // Leave disposal to that confirmed path, so END(FALSE) remains usable.
  base.WndProc(ref message);
  taskbarBadge?.ObserveWindowMessage(message);
 }
 async void OnClosing(object? sender,FormClosingEventArgs e){
  placement.Capture();placement.Save();
  if(allowClose)return;
  if(sessionEnd.DeferCleanup(e.CloseReason)||e.CloseReason==CloseReason.TaskManagerClosing)return;
  e.Cancel=true;if(closing||choosingClose)return;
  if(!failed&&!loading.Visible&&!exitRequested&&e.CloseReason==CloseReason.UserClosing){
   CloseChoice choice;var preference=closeBehavior.Load();
   if(preference==CloseBehavior.Ask){
    choosingClose=true;
    try{
     using var dialog=new CloseChoiceDialog(BackColor,ForeColor);dialog.ShowDialog(this);choice=dialog.Choice;
     if(dialog.RememberChoice){var selected=choice==CloseChoice.Tray?CloseBehavior.Tray:CloseBehavior.Exit;
      if(closeBehavior.Save(selected))NotifyCloseBehaviorChanged(selected);
      else MessageBox.Show(this,"这次仍按你的选择操作，但未能记住关闭偏好；下次会再次询问。","码舱 CodeCang",MessageBoxButtons.OK,MessageBoxIcon.Warning);
     }
    }finally{choosingClose=false;}
   }else choice=preference==CloseBehavior.Tray?CloseChoice.Tray:CloseChoice.Exit;
   if(closing||IsDisposed)return;
   if(choice==CloseChoice.Cancel)return;
   if(choice==CloseChoice.Tray){MoveToTray();return;}
  }
  closing=true;Enabled=false;companion.Dispose();await StopBackendAsync();DisposeTray();view.Dispose();
  await CleanupProfileAsync();
  allowClose=true;if(!IsDisposed)Close();
 }
 Task StopBackendAsync()=>stopTask??=StopBackendCoreAsync();
 async Task CleanupProfileAsync(){
  for(int i=0;i<5;i++){
   try{if(Directory.Exists(profile))Directory.Delete(profile,true);return;}
   catch(IOException){await Task.Delay(200);}catch(UnauthorizedAccessException){await Task.Delay(200);}
  }
 }
 async Task StopBackendCoreAsync(){
  hostMessages.Cancel();
  // Bound the entire graceful path, including a stalled stdin write.
  try{await GracefulShutdownAsync().WaitAsync(TimeSpan.FromSeconds(5));}catch{}
  ReleaseBackend();
 }
 async Task GracefulShutdownAsync(bool forUpdate=false){
  var process=backend;if(process==null||process.HasExited)return;
  await WriteHostAsync(forUpdate?"{\"action\":\"shutdownForUpdate\"}":"{\"action\":\"shutdown\"}");
  process.StandardInput.Close();await process.WaitForExitAsync();
 }
 void ReleaseBackend(){
  systemSleep.Set(false);
  job?.Dispose();job=null;
  if(backend!=null){try{if(!backend.HasExited)backend.Kill(true);}catch{}backend.Dispose();backend=null;}
 }
 protected override void Dispose(bool disposing){
  if(disposing){StopPreviewAnimation();companion?.Dispose();taskbarBadge?.Dispose();}
  if(disposing&&!resourcesDisposed){resourcesDisposed=true;placement?.Save();placement?.Dispose();closing=true;hostMessages.Cancel();ReleaseBackend();questionNotifications?.Dispose();questionNotifications=null;DisposeTray();hostMessages.Dispose();hostWrites.Dispose();}
  base.Dispose(disposing);
 }
 static async Task<string> ReadBoundedLineAsync(StreamReader reader,CancellationToken cancellation,int limit=8192){var line=new System.Text.StringBuilder();var buffer=new char[1];while(line.Length<limit){int count=await reader.ReadAsync(buffer.AsMemory(),cancellation);if(count==0)throw new EndOfStreamException();if(buffer[0]=='\n')return line.ToString();line.Append(buffer[0]);}throw new InvalidDataException("Backend handshake oversized");}
}
