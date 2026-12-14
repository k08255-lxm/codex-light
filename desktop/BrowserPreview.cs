using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace CodexLight.Desktop;

internal sealed class BrowserPreview : UserControl {
 readonly WebView2 page=new(){Dock=DockStyle.Fill};
 readonly TextBox address=new(){Dock=DockStyle.Fill,PlaceholderText="输入开发网址，如 localhost:5173"};
 readonly Label status=new(){Dock=DockStyle.Bottom,Height=26,TextAlign=ContentAlignment.MiddleLeft,AutoEllipsis=true};
 readonly Button select=new(){Text="选元素",AutoSize=true,Enabled=false};
 readonly Uri app;
 readonly Action<object> send;
 readonly Task ready;
 bool picking,capturing;
 int navigation;
 string? sharedOrigin;

 public BrowserPreview(CoreWebView2Environment environment,Uri app,Action<object> send){
  this.app=app;this.send=send;
  Padding=new Padding(5,4,5,2);BackColor=SystemColors.Control;
  var tools=new TableLayoutPanel{Dock=DockStyle.Top,AutoSize=true,ColumnCount=6,RowCount=1};
  for(int i=0;i<6;i++)tools.ColumnStyles.Add(i==2?new ColumnStyle(SizeType.Percent,100):new ColumnStyle(SizeType.AutoSize));
  Button Tool(string caption,string label,Action click){
   var button=new Button{AutoSize=true,AutoSizeMode=AutoSizeMode.GrowAndShrink,Text=caption,AccessibleName=label,FlatStyle=FlatStyle.Flat};
   button.FlatAppearance.BorderSize=0;
   button.Click+=(_,_)=>click();return button;
  }
  tools.Controls.Add(Tool("←","后退",()=>{if(page.CanGoBack)page.GoBack();}));
  tools.Controls.Add(Tool("↻","刷新",()=>page.CoreWebView2?.Reload()));
  tools.Controls.Add(address);tools.Controls.Add(select);
  tools.Controls.Add(Tool("调试","打开开发者工具",()=>page.CoreWebView2?.OpenDevToolsWindow()));
  tools.Controls.Add(Tool("×","关闭网页预览",()=>{send(new{type="previewClosed"});Dispose();}));
  address.KeyDown+=(_,e)=>{
   if(e.KeyCode!=Keys.Enter)return;
   e.SuppressKeyPress=true;
   var url=address.Text.Trim();
   if(!url.Contains("://"))url="http://"+url;
   if(Allowed(url))page.CoreWebView2?.Navigate(url);
   else status.Text="请输入有效的 HTTP 或 HTTPS 网页地址。";
  };
  select.Click+=async(_,_)=>{
   if(page.CoreWebView2==null)return;
   try{
    picking=!picking;
    var result=await page.CoreWebView2.ExecuteScriptAsync(picking?Picker:"window.__ccStopPick?.()");
    if(IsDisposed)return;
    if(picking&&result!="true")picking=false;
    select.Text=picking?"取消选择":"选元素";
    status.Text=picking?"点击要修改的元素，按 Esc 取消。":"已退出元素选择";
   }catch(Exception ex) when(ex is InvalidOperationException or System.Runtime.InteropServices.COMException){
    ResetPicker();status.Text="网页已变化，请重新选择。";
   }
  };
  Controls.Add(page);Controls.Add(tools);Controls.Add(status);
  address.Enabled=false;status.Text="正在准备网页预览…";
  ready=Start(environment);
 }
 bool Allowed(string url)=>Uri.TryCreate(url,UriKind.Absolute,out var uri)&&uri.Scheme is "http" or "https"
   &&uri.UserInfo==""&&uri.Port!=app.Port;
 void ResetPicker(){picking=false;select.Text="选元素";}
 async Task Start(CoreWebView2Environment environment){
  var options=environment.CreateCoreWebView2ControllerOptions();
  options.IsInPrivateModeEnabled=true;
  options.ProfileName="CodeCangPreview";
  _=page.Handle;
  await page.EnsureCoreWebView2Async(environment,options);
  if(IsDisposed)return;
  var core=page.CoreWebView2;
  core.Settings.AreHostObjectsAllowed=false;
  core.Settings.IsPasswordAutosaveEnabled=false;
  core.Settings.IsGeneralAutofillEnabled=false;
  core.Settings.IsWebMessageEnabled=true;
  core.PermissionRequested+=(_,e)=>{e.State=CoreWebView2PermissionState.Deny;e.Handled=true;};
  core.DownloadStarting+=(_,e)=>{e.Cancel=true;e.Handled=true;};
  core.LaunchingExternalUriScheme+=(_,e)=>e.Cancel=true;
  core.NewWindowRequested+=(_,e)=>{e.Handled=true;if(e.IsUserInitiated&&Allowed(e.Uri))core.Navigate(e.Uri);};
  core.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
  core.WebResourceRequested+=(_,e)=>{
   if(Uri.TryCreate(e.Request.Uri,UriKind.Absolute,out var target)&&target.Port==app.Port)
    e.Response=environment.CreateWebResourceResponse(null,403,"Forbidden","");
  };
  core.NavigationStarting+=(_,e)=>{
   navigation++;ResetPicker();select.Enabled=false;
   if(!Allowed(e.Uri)||capturing&&!new Uri(e.Uri).IsLoopback){e.Cancel=true;status.Text="无法预览该地址。";return;}
   status.Text="正在载入…";
  };
  core.SourceChanged+=(_,_)=>address.Text=core.Source;
  core.NavigationCompleted+=(_,e)=>{
   select.Enabled=e.IsSuccess;
   status.Text=e.IsSuccess?"选取网页元素后，可在对话中说明修改要求。":"载入失败 · "+e.WebErrorStatus;
  };
  core.WebMessageReceived+=(_,e)=>{
   if(!picking||!Allowed(e.Source)||e.Source!=core.Source||e.WebMessageAsJson.Length>12000)return;
   using var payload=JsonDocument.Parse(e.WebMessageAsJson);
   var data=payload.RootElement;
   if(data.ValueKind!=JsonValueKind.Object||!data.TryGetProperty("pick",out var info))return;
   ResetPicker();
   if(info.ValueKind!=JsonValueKind.Object){status.Text="已取消选择";return;}
   send(new{type="previewSelection",info=info.GetRawText()});status.Text="元素已添加到对话草稿";
  };
  address.Enabled=true;status.Text="输入网址后按 Enter 打开";
 }
 public async void Receive(string json){
  string? id=null;
  try{
   using var message=JsonDocument.Parse(json);
   var data=message.RootElement;
   var action=data.GetProperty("action").GetString();
   if(action=="inspect")id=data.GetProperty("id").GetString();
   await ready.WaitAsync(TimeSpan.FromSeconds(15));
   if(IsDisposed)return;
   send(new{type="previewOpened"});
   if(action=="open"){address.Focus();address.SelectAll();return;}
   if(id==null)return;
   if(capturing)throw new InvalidOperationException("已有截图请求");
   capturing=true;
   try{await Inspect(data,id);}
   finally{capturing=false;}
  }catch(Exception ex) when(ex is not OutOfMemoryException){
   if(IsDisposed)return;
   status.Text="预览失败 · "+ex.GetType().Name;
   if(id!=null)send(new{type="previewResult",id,error="无法读取网页，请打开目标页面并检查载入状态。"});
  }
 }
 async Task Inspect(JsonElement data,string id){
  var url=data.GetProperty("url").GetString()??"";
  var selector=data.GetProperty("selector").GetString()??"";
  var expected=data.GetProperty("origin").GetString();
  var delay=data.GetProperty("delayMs").GetInt32();
  if(selector.Length>512||delay<0||delay>3000)throw new InvalidDataException();
  var core=page.CoreWebView2;
  if(url!=""){
   if(!Allowed(url)||!new Uri(url).IsLoopback)throw new InvalidDataException();
   var loaded=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
   void Done(object? sender,CoreWebView2NavigationCompletedEventArgs e)=>loaded.TrySetResult(e.IsSuccess);
   core.NavigationCompleted+=Done;
   try{
    core.Navigate(url);
    if(!await loaded.Task.WaitAsync(TimeSpan.FromSeconds(18)))throw new InvalidDataException();
   }finally{core.NavigationCompleted-=Done;}
  }
  if(!Allowed(core.Source)||!new Uri(core.Source).IsLoopback||!select.Enabled)throw new InvalidDataException();
  var origin=new Uri(core.Source).GetLeftPart(UriPartial.Authority);
  if(!string.IsNullOrEmpty(expected)&&origin!=expected)throw new InvalidDataException();
  int version=navigation;
  status.Text="当前对话正在查看网页";
  await Task.Delay(delay);
  if(IsDisposed||version!=navigation)throw new InvalidOperationException();
  var info=await core.ExecuteScriptAsync("("+Describe+")(document.querySelector("+JsonSerializer.Serialize(selector==""?"body":selector)+"))");
  if(info=="null"||info.Length>12000)throw new InvalidDataException();
  using var bytes=new MemoryStream();
  await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Jpeg,bytes);
  if(IsDisposed||version!=navigation||bytes.Length>2200000)throw new InvalidDataException();
  sharedOrigin=origin;
  send(new{type="previewResult",id,origin=sharedOrigin,info,image="data:image/jpeg;base64,"+Convert.ToBase64String(bytes.ToArray())});
  status.Text="截图已返回当前对话 · 关闭预览可停止共享";
 }

 const string Describe="""
 element=>{
  const viewport={width:innerWidth,height:innerHeight,dpr:devicePixelRatio};
  if(!element)return {viewport,found:false};
  const chain=[];
  for(let el=element;el&&chain.length<7;el=el.parentElement){
   if(el.id){chain.unshift('#'+CSS.escape(el.id));break;}
   const index=el.parentElement?Array.prototype.indexOf.call(el.parentElement.children,el)+1:1;
   chain.unshift(el.localName+':nth-child('+index+')');
  }
  const style=getComputedStyle(element),rect=element.getBoundingClientRect();
  const fields=['display','position','padding','margin','gap','color','backgroundColor','font','borderRadius','transform','transition','animation'];
  const animations=document.getAnimations().slice(0,12).map(a=>({name:String(a.animationName||a.transitionProperty||'').slice(0,80),state:a.playState,time:a.currentTime,duration:a.effect?.getTiming().duration}));
  return {page:(location.origin+location.pathname).slice(0,512),viewport,selector:chain.join(' > ').slice(0,512),
   tag:element.localName,classes:String(element.className).slice(0,180),rect:rect.toJSON(),
   style:Object.fromEntries(fields.map(key=>[key,style[key].slice(0,160)])),animations};
 }
 """;
 const string Picker="""
 (()=>{
  window.__ccStopPick?.();
  const describe=
 """+Describe+"""
 ;
  const box=document.createElement('div');
  box.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #487bf5;background:#487bf51a;box-sizing:border-box';
  document.documentElement.append(box);
  function hover(e){
   const {x,y,width,height}=e.target.getBoundingClientRect();
   Object.assign(box.style,{top:y+'px',left:x+'px',width:width+'px',height:height+'px'});
  }
  function stop(){
   box.remove();window.removeEventListener('pointermove',hover,true);window.removeEventListener('click',choose,true);
   window.removeEventListener('keydown',key,true);delete window.__ccStopPick;
  }
  function choose(e){
   if(!e.isTrusted)return;
   e.preventDefault();e.stopImmediatePropagation();stop();window.chrome.webview.postMessage({pick:describe(e.target)});
  }
  function key(e){if(e.key==='Escape'){stop();window.chrome.webview.postMessage({pick:null});}}
  window.__ccStopPick=stop;
  window.addEventListener('pointermove',hover,true);window.addEventListener('click',choose,true);window.addEventListener('keydown',key,true);
  return true;
 })()
 """;
}
