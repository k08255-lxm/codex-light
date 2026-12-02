using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Win32;
using Border = System.Windows.Controls.Border;
using Brush = System.Windows.Media.Brush;
using KeyEventArgs = System.Windows.Input.KeyEventArgs;
using MouseEventArgs = System.Windows.Input.MouseEventArgs;
using Point = System.Windows.Point;

namespace CodexLight.Desktop;

internal partial class CompanionWindow : Window {
 readonly Action<string,string?> open;
 readonly Func<double,bool> requestSize;
 readonly Action<WindowPlacement> savePlacement;
 readonly Stopwatch clock = Stopwatch.StartNew();
 readonly DispatcherTimer wake = new(DispatcherPriority.Normal);
 CompanionState state;
 CompanionAnimation animation;
 Point? pressedAt;
 const double IdleBeforeSleep=60;
 double anchorUntil,greetUntil,cheerUntil,displayedSize,sleepAt;
 double? localSize,webSize,pendingSize;
 WindowPlacement? resizeOrigin;
 bool dragged,openOnRelease,alternateGreeting,settingSlider,draggingSlider,rendering,closed,sleeping;
 long lastSample=-1;
 CompanionPose basePose,greetingPose=CompanionPose.Greet;
 string summary="",sleepSummary="";
 internal CompanionWindow(CompanionState initial,Action<string,string?> open,Func<double,bool> requestSize,Action<WindowPlacement> savePlacement) {
  this.open=open;this.requestSize=requestSize;this.savePlacement=savePlacement;state=initial;
  InitializeComponent();
  animation=new(initial.Character,Art,Figure,PreviousFigure,Render);
  SourceInitialized+=(_,_)=>HwndSource.FromHwnd(new WindowInteropHelper(this).Handle).AddHook(WindowMessage);
  IsVisibleChanged+=(_,_)=>{if(IsVisible)Render();Schedule();};
  wake.Tick+=(_,_)=>{wake.Stop();Render();Schedule();};
  Closing+=(_,_)=>{if(IsVisible)savePlacement(CapturePlacement());};
  Closed+=(_,_)=>{closed=true;animation.Retire();Schedule();Overview.IsOpen=false;SystemEvents.DisplaySettingsChanged-=DisplayChanged;};
  SystemEvents.DisplaySettingsChanged+=DisplayChanged;
  SizeSlider.Minimum=CompanionState.MinSize;SizeSlider.Maximum=CompanionState.MaxSize;
  SizeSlider.AddHandler(Thumb.DragStartedEvent,new DragStartedEventHandler((_,_)=>draggingSlider=true),true);
  SizeSlider.AddHandler(Thumb.DragCompletedEvent,new DragCompletedEventHandler((_,_)=>EndSizeDrag()),true);
  SizeSlider.ValueChanged+=SizeChangedByUser;
  RefreshColors();Update(initial);
 }
 static nint WindowMessage(nint hwnd,int message,nint wParam,nint lParam,ref bool handled) {
  // Petting the character should leave the insertion point in the app the user was typing in.
  if (message==0x0021 && ((lParam.ToInt64()>>16)&0xffff)==0x0201) {handled=true;return 3;}
  return 0;
 }
 internal void ShowNear(Screen fallback,WindowPlacement? saved) {
  var monitor=saved==null?new WindowMonitor(fallback.DeviceName,fallback.WorkingArea):SelectMonitor(saved);
  new WindowInteropHelper(this).EnsureHandle();
  RestorePosition(monitor,saved);
  System.Windows.Forms.Integration.ElementHost.EnableModelessKeyboardInterop(this);
  Show();
  // After crossing monitors the HWND has its destination DPI.
  RestorePosition(monitor,saved);
 }
 static WindowMonitor SelectMonitor(WindowPlacement saved)=>WindowPlacement.SelectMonitor(saved,
  Screen.AllScreens.Select(s=>new WindowMonitor(s.DeviceName,s.WorkingArea)).ToArray());
 [DllImport("user32.dll",SetLastError=true)]
 static extern bool SetWindowPos(nint hwnd,nint insertAfter,int x,int y,int width,int height,uint flags);
 System.Drawing.Size PixelSize(){
  var dpi=VisualTreeHelper.GetDpi(this);
  return new((int)Math.Round(Width*dpi.DpiScaleX),(int)Math.Round(Height*dpi.DpiScaleY));
 }
 void RestorePosition(WindowMonitor monitor,WindowPlacement? saved){
  System.Drawing.Point? point=null;
  if(saved!=null){
   var previous=WindowPlacement.Restore(saved,monitor,(int)Math.Round(VisualTreeHelper.GetDpi(this).PixelsPerInchX),System.Drawing.Size.Empty);
   var size=PixelSize();
   point=new(previous.Left+previous.Width/2-size.Width/2,previous.Bottom-size.Height);
  }
  MoveInto(monitor.WorkArea,point);
 }
 void MoveInto(Rectangle area,System.Drawing.Point? point) {
  var dpi=VisualTreeHelper.GetDpi(this);
  var pixels=PixelSize();int w=pixels.Width,h=pixels.Height;
  int x=Math.Clamp(point?.X??area.Right-w-(int)(24*dpi.DpiScaleX),area.Left,Math.Max(area.Left,area.Right-w));
  int y=Math.Clamp(point?.Y??area.Bottom-h-(int)(16*dpi.DpiScaleY),area.Top,Math.Max(area.Top,area.Bottom-h));
  SetWindowPos(new WindowInteropHelper(this).Handle,0,x,y,0,0,0x15);
 }
 internal System.Drawing.Point Position {
  get {var p=PointToScreen(new Point(0,0));return new((int)Math.Round(p.X),(int)Math.Round(p.Y));}
 }
 WindowPlacement CapturePlacement(){
  var bounds=new Rectangle(Position,PixelSize());
  var screen=Screen.FromRectangle(bounds);
  return new(1,bounds,screen.WorkingArea,screen.DeviceName,(int)Math.Round(VisualTreeHelper.GetDpi(this).PixelsPerInchX),false);
 }
 void DisplayChanged(object? sender,EventArgs e) => Dispatcher.BeginInvoke(()=>{
  if(!IsVisible)return;
  var saved=resizeOrigin??CapturePlacement();
  RestorePosition(SelectMonitor(saved),saved);resizeOrigin=CapturePlacement();
 });
 internal void Disconnected() {
  if(pendingSize!=null)SizeError.Visibility=Visibility.Visible;
  pendingSize=localSize=webSize=null;draggingSlider=false;
  Update(state.Offline());
 }
 internal void Update(CompanionState next) {
  bool changed=state.Character!=next.Character, theme=state.Dark!=next.Dark;
  if (changed || state.Activity!=next.Activity) greetUntil=0;
  if (changed || next.Pose!=CompanionPose.Idle || next.Stale || next.ReducedMotion || next.Limiting?.Remaining is not >30) cheerUntil=0;
  else if(next.RecoveredFrom(state)) cheerUntil=clock.Elapsed.TotalSeconds+1.1;
  state=next;
  if(Topmost!=next.AlwaysOnTop)Topmost=next.AlwaysOnTop;
  if (changed){animation.Retire();animation=new(next.Character,Art,Figure,PreviousFigure,Render);}
  if (theme) RefreshColors();
  Heading.Text=state.Name;
  RefreshSize();
  Activity.Text=state.Status;
  string tone=state.Activity switch {
   CompanionPose.Offline => "Muted",CompanionPose.Question or CompanionPose.Approval => "Notice",
   _ when !state.Stale && state.Limiting?.Remaining<=10 => "Notice", _ => "Accent"
  };
  StatusDot.Fill=Activity.Foreground=Ink(tone);
  Running.Text=TaskCount(state.Running);Questions.Text=Count(state.Questions);Approvals.Text=Count(state.Approvals);
  Agents.Text=TaskCount(state.Agents);
  TaskList.Visibility=state.Tasks.Length>0?Visibility.Visible:Visibility.Collapsed;
  if(TaskRows.ItemsSource is not CompanionTask[] prior||!prior.SequenceEqual(state.Tasks))TaskRows.ItemsSource=state.Tasks;
  int extraTasks=state.Running-state.Tasks.Length;
  MoreTasks.Visibility=extraTasks>0?Visibility.Visible:Visibility.Collapsed;
  MoreTasks.Text=extraTasks>0?$"另有 {extraTasks} 个任务":"";
  OpenApp.Content=state.Questions>0?"查看提问":state.Approvals>0?"查看审批":"打开码舱";
  QuotaRows.Children.Clear();
  QuotaNote.Text=state.Stale?"上次读取":state.Limiting?.Remaining<=10?"额度见底":state.Limiting?.Remaining>30?"额度充足":"";
  if (state.Quota.Length==0) QuotaRows.Children.Add(new TextBlock { Text=state.Connected?"暂无额度数据":"等待重新连接",Foreground=Ink("Muted"),Margin=new Thickness(0,4,0,0) });
  foreach (var window in state.Quota) AddQuota(window);
  var nextPose=state.Pose;
  if(nextPose!=CompanionPose.Idle || state.ActivityUnconfirmed){sleeping=false;sleepAt=0;}
  else if(changed || nextPose!=basePose || (!sleeping && sleepAt==0))ResetSleep(nextPose);
  summary=state.Summary;sleepSummary=state.Describe(true);basePose=nextPose;
  AutomationProperties.SetName(CharacterButton,$"{state.Name}，{summary}。双击打开码舱，右击查看概览");
  Render();Schedule();
  string Count(int value)=>state.Connected?value.ToString():"—";
  string TaskCount(int value)=>value==0 && state.ActivityStatus!="ready" ? "—" : Count(value);
 }
 void ApplySize(double percent) {
  if(IsVisible)resizeOrigin??=CapturePlacement();
  double factor=percent/100d;
  Width=Math.Max(156,172*factor);
  Height=158*factor+28;
  Art.Width=166*factor;
  FootShadow.Width=97*factor;FootShadow.Height=13*factor;
  // Always use the original foot position. Rounding each pointer delta
  // independently makes the window walk sideways during a long slider drag.
  if(IsVisible && resizeOrigin is {} origin)RestorePosition(new(origin.Monitor,origin.WorkArea),origin);
  displayedSize=percent;
 }
 void RefreshSize(){
  double size=localSize??webSize??state.SizePercent;
  if(displayedSize!=size)ApplySize(size);
  settingSlider=true;SizeSlider.Value=size;settingSlider=false;
  SizeLabel.Text=$"{size:0}%";
 }
 internal void PreviewSize(double? size){webSize=size;RefreshSize();}
 void SizeChangedByUser(object sender,RoutedPropertyChangedEventArgs<double> e){
  if(settingSlider)return;
  localSize=CompanionState.RoundSize(e.NewValue);SizeError.Visibility=Visibility.Collapsed;RefreshSize();
  if(!draggingSlider)CommitSize();
 }
 void EndSizeDrag(){draggingSlider=false;CommitSize();}
 void CommitSize(){
  if(closed || pendingSize!=null || localSize is not {} size)return;
  if(size==state.SizePercent){localSize=null;RefreshSize();return;}
  pendingSize=size;
  if(!requestSize(size))SizeResult(size,false);
 }
 internal void SizeResult(double size,bool saved) {
  if(pendingSize!=size)return;
  pendingSize=null;
  if(saved)state=state with{SizePercent=size};
  if(localSize==size)localSize=null;
  SizeError.Visibility=saved?Visibility.Collapsed:Visibility.Visible;RefreshSize();
  if(!draggingSlider)CommitSize();
 }
 Brush Ink(string key)=>(Brush)FindResource(key);
 void RefreshColors() {
  foreach (var (key,light,dark) in new[]{
   ("Surface","#FCFBF8","#282C2B"),("Text","#252824","#F2F2E9"),("Muted","#62675F","#B4BDB7"),
   ("Line","#DFE2D9","#464C49"),("Soft","#EFF1EA","#373D39"),("Accent","#38785C","#9DCEAC"),("Notice","#995E18","#F1BD72") })
   Resources[key]=(Brush)new BrushConverter().ConvertFromString(state.Dark?dark:light)!;
 }
 void AddQuota(QuotaWindow window) {
  var row=new DockPanel { Margin=new Thickness(0,5,0,0) };
  var percentage=new TextBlock { Text=window.Percent,FontWeight=FontWeights.SemiBold };
  DockPanel.SetDock(percentage,Dock.Right);row.Children.Add(percentage);
  row.Children.Add(new TextBlock { Text=window.Label,Foreground=Ink("Muted") });
  var meter=new Grid { Height=4,Margin=new Thickness(0,3,0,2) };
  meter.Children.Add(new Border { CornerRadius=new CornerRadius(2),Background=Ink("Soft") });
  var fill=new Border { CornerRadius=new CornerRadius(2),Background=Ink(state.Stale?"Muted":window.Remaining<=10?"Notice":"Accent") };
  fill.RenderTransform=new ScaleTransform(window.Remaining/100,1);
  meter.Children.Add(fill);
  QuotaRows.Children.Add(row);QuotaRows.Children.Add(meter);
 }
 void Schedule() {
  wake.Stop();
  bool animate=!closed && IsVisible && !state.ReducedMotion && (state.Connected || greetUntil!=0);
  if(rendering!=animate){
   if(animate)CompositionTarget.Rendering+=OnFrame;else CompositionTarget.Rendering-=OnFrame;
   rendering=animate;lastSample=-1;
  }
  if(closed || !IsVisible || animate)return;
  // Static poses need only the expiry of a click target or greeting.
  double deadline=anchorUntil>0 && !openOnRelease ? anchorUntil : greetUntil;
  if(sleepAt>0 && (deadline==0 || sleepAt<deadline))deadline=sleepAt;
  if(deadline>0){wake.Interval=TimeSpan.FromSeconds(Math.Max(.001,deadline-clock.Elapsed.TotalSeconds));wake.Start();}
 }
 void OnFrame(object? sender,EventArgs args){
  // Sample once per display frame, up to 60/s even on high-refresh monitors.
  long sample=(long)Math.Round(((RenderingEventArgs)args).RenderingTime.TotalSeconds*(sleeping?24:60));
  if(sample==lastSample)return;
  lastSample=sample;Render();
 }
 void Render() {
  if(closed)return;
  double now=clock.Elapsed.TotalSeconds;
  bool greeting=greetUntil>now;
  if (!greeting && greetUntil!=0) {greetUntil=0;Schedule();}
  if(anchorUntil!=0 && now>=anchorUntil && !openOnRelease)ClearClickAnchor();
  if(sleepAt>0 && now>=sleepAt){sleepAt=0;sleeping=true;}
  var pose=greeting ? greetingPose : now<cheerUntil ? CompanionPose.Cheer : sleeping?CompanionPose.Sleep:basePose;
  animation.Draw(pose,now,state.ReducedMotion);
  string text=animation.Error??(greeting ? state.Character=="lulu" ? alternateGreeting?"嗯，在呢。":"给你留了一颗。" : greetingPose==CompanionPose.Wave?"嗨！":"我在！" : sleeping?sleepSummary:summary);
  if (Summary.Text!=text) Summary.Text=text;
 }
 void ClearClickAnchor(){anchorUntil=0;ClickAnchor.Visibility=Visibility.Collapsed;}
 void ResetSleep(CompanionPose pose){sleeping=false;sleepAt=pose==CompanionPose.Idle&&!state.ActivityUnconfirmed?clock.Elapsed.TotalSeconds+IdleBeforeSleep:0;}
 void Greet(object sender,RoutedEventArgs e) {
  if (dragged) { dragged=false;return; }
  var pointer=pressedAt;pressedAt=null;
  ResetSleep(basePose);
  if(openOnRelease){
   openOnRelease=false;ClearClickAnchor();greetUntil=0;cheerUntil=0;Overview.IsOpen=false;Render();Schedule();open("main",null);return;
  }
  double now=clock.Elapsed.TotalSeconds;
  greetingPose=state.Character=="nailong" && Random.Shared.Next(2)==1 ? CompanionPose.Wave : CompanionPose.Greet;
  if(state.Character=="lulu")alternateGreeting=!alternateGreeting;
  greetUntil=now+(state.Character=="nailong"?animation.Duration(greetingPose):1.15);
  animation.Replay(greetingPose,now);
  if(pointer is {} point){
   // Windows hit-tests a layered window's painted pixels. Keep just the
   // double-click rectangle hittable while the character waves immediately.
   var dpi=VisualTreeHelper.GetDpi(this);
   ClickAnchor.Width=SystemInformation.DoubleClickSize.Width/dpi.DpiScaleX+2;
   ClickAnchor.Height=SystemInformation.DoubleClickSize.Height/dpi.DpiScaleY+2;
   Canvas.SetLeft(ClickAnchor,point.X-ClickAnchor.Width/2);Canvas.SetTop(ClickAnchor,point.Y-ClickAnchor.Height/2);
   ClickAnchor.Visibility=Visibility.Visible;anchorUntil=now+SystemInformation.DoubleClickTime/1000d;
  }
  Render();Schedule();
 }
 void Press(object sender,MouseButtonEventArgs e) {
  pressedAt=e.GetPosition(this);dragged=false;
  openOnRelease=e.ClickCount==2;
 }
 void MoveCharacter(object sender,MouseEventArgs e) {
  if (e.LeftButton!=MouseButtonState.Pressed) {pressedAt=null;return;}
  if (pressedAt is not {} start) return;
  var current=e.GetPosition(this);
  if (Math.Abs(current.X-start.X)<SystemParameters.MinimumHorizontalDragDistance && Math.Abs(current.Y-start.Y)<SystemParameters.MinimumVerticalDragDistance) return;
  pressedAt=null;dragged=true;openOnRelease=false;CharacterButton.ReleaseMouseCapture();
  if (Mouse.LeftButton==MouseButtonState.Pressed) DragMove();
  ResetSleep(basePose);Render();Schedule();
  MoveInto(Screen.FromHandle(new WindowInteropHelper(this).Handle).WorkingArea,Position);
  resizeOrigin=CapturePlacement();savePlacement(resizeOrigin);
 }
 void RightClick(object sender,MouseButtonEventArgs e) {e.Handled=true;Overview.IsOpen=true;}
 void ShowContext(object sender,ContextMenuEventArgs e) {e.Handled=true;Overview.IsOpen=true;}
 void CharacterKey(object sender,KeyEventArgs e) {
  if(e.Key is Key.Space or Key.Enter){openOnRelease=false;dragged=false;pressedAt=null;}
  if (e.Key==Key.Apps || e.Key==Key.F10 && Keyboard.Modifiers==ModifierKeys.Shift) {e.Handled=true;Overview.IsOpen=true;}
 }
 void PanelKey(object sender,KeyEventArgs e) {if(e.Key==Key.Escape){e.Handled=true;Overview.IsOpen=false;CharacterButton.Focus();}}
 void OverviewOpened(object sender,EventArgs e){ResetSleep(basePose);Render();Schedule();OpenApp.Focus();}
 void OverviewClosed(object sender,EventArgs e) {pressedAt=null;EndSizeDrag();}
 void OpenTask(object sender,RoutedEventArgs e) {
  if(sender is not System.Windows.Controls.Button {DataContext:CompanionTask {ThreadId:{} id}})return;
  Overview.IsOpen=false;open("thread",id);
 }
 void OpenMain(object sender,RoutedEventArgs e) {Overview.IsOpen=false;open(state.Questions>0?"question":state.Approvals>0?"approval":"main",null);}
 void OpenSettings(object sender,RoutedEventArgs e) {Overview.IsOpen=false;open("appearance",null);}
}
