using System.Diagnostics;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
namespace CodexLight.Desktop;
internal enum StartupPhase { Environment, Backend, Renderer, Interface }
// This is stage feedback, never elapsed-time or percentage-based progress.
internal sealed class StartupView : Control {
 readonly System.Windows.Forms.Timer animation=new(){Interval=33};
 readonly System.Windows.Forms.Timer copyFeedbackTimer=new(){Interval=2000};
 readonly Stopwatch clock=new();readonly Font brandFont=new("Segoe UI",14,FontStyle.Bold,GraphicsUnit.Pixel),titleFont=new("Microsoft YaHei UI",26,FontStyle.Bold,GraphicsUnit.Pixel),bodyFont=new("Microsoft YaHei UI",13,FontStyle.Regular,GraphicsUnit.Pixel),smallFont=new("Microsoft YaHei UI",11,FontStyle.Regular,GraphicsUnit.Pixel);
 readonly TextBox failureDetails=new(){ReadOnly=true,Multiline=true,WordWrap=true,ScrollBars=ScrollBars.Vertical,BorderStyle=BorderStyle.None,Visible=false,AccessibleName="启动错误详情，可选择并复制",TabStop=true,ShortcutsEnabled=true};
 readonly Button copyButton=new(){Text="复制错误信息",AccessibleName="复制错误信息",Visible=false,TabStop=true,UseCompatibleTextRendering=false,UseVisualStyleBackColor=false,FlatStyle=FlatStyle.Flat,Cursor=Cursors.Hand};
 readonly Button exitButton=new(){Text="退出应用",AccessibleName="退出应用",Visible=false,TabStop=true,UseCompatibleTextRendering=false,UseVisualStyleBackColor=false,FlatStyle=FlatStyle.Flat,Cursor=Cursors.Hand};
 Font? controlFont;float controlFontDpi;
 readonly Func<bool> animationPreference;
 static readonly string[] Steps={"运行环境","本地后台","渲染引擎","工作台界面"};
 Form? owner;
 StartupPhase phase;string detail="检测本机运行环境";bool failure,animationsAllowed,disposed;
 internal event Action? ExitRequested;
 internal StartupPhase Phase=>phase;internal bool HasFailed=>failure;internal bool AnimationRunning=>animation.Enabled;
 internal StartupView(Func<bool>? animationPreference=null){
  this.animationPreference=animationPreference??SystemAnimationAllowed;
  SetStyle(ControlStyles.UserPaint|ControlStyles.AllPaintingInWmPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);
  Dock=DockStyle.Fill;BackColor=Color.FromArgb(24,25,26);ForeColor=Color.FromArgb(207,208,209);AccessibleRole=AccessibleRole.Pane;TabStop=false;
  failureDetails.KeyDown+=(_,e)=>{if(e.Control&&e.KeyCode==Keys.A){failureDetails.SelectAll();e.SuppressKeyPress=true;}};
  copyButton.Click+=(_,_)=>CopyFailureDetails();
  exitButton.Click+=(_,_)=>ExitRequested?.Invoke();
  copyFeedbackTimer.Tick+=(_,_)=>{copyFeedbackTimer.Stop();if(!disposed&&!copyButton.IsDisposed)copyButton.Text="复制错误信息";};
  Controls.Add(failureDetails);Controls.Add(copyButton);Controls.Add(exitButton);
  UpdateAccessibility();animation.Tick+=(_,_)=>Invalidate(ContentBounds());
 }
 internal void SetProgress(StartupPhase next,string message){if(failure)return;phase=next;detail=message;UpdateAccessibility();Invalidate(ContentBounds());}
 internal string FailureReportText=>$"停在「{Steps[(int)phase]}」{Environment.NewLine}{NormalizeLineEndings(detail)}";
 internal void ShowFailure(string message){
  failure=true;detail=message;animation.Stop();
  failureDetails.Text=NormalizeLineEndings(message);
  failureDetails.Visible=true;copyButton.Visible=true;exitButton.Visible=true;
  copyButton.Text="复制错误信息";copyFeedbackTimer.Stop();
  UpdateAccessibility();LayoutDetails();
  failureDetails.BringToFront();copyButton.BringToFront();exitButton.BringToFront();
  Invalidate();
 }
 static string NormalizeLineEndings(string value)=>value.Replace("\r\n","\n").Replace("\r","\n").Replace("\n",Environment.NewLine);
 void CopyFailureDetails(){
  string text=FailureReportText;
  for(int i=0;i<3;i++){
   try{
    Clipboard.SetText(text,TextDataFormat.UnicodeText);
    copyButton.Text="已复制";
    copyFeedbackTimer.Stop();copyFeedbackTimer.Start();
    return;
   }catch(ExternalException){if(i<2)Thread.Sleep(25);}
  }
  copyButton.Text="请手动选中复制";
  failureDetails.Focus();failureDetails.SelectAll();
  copyFeedbackTimer.Stop();copyFeedbackTimer.Start();
 }
 void UpdateAccessibility(){AccessibleName=failure?"码舱 CodeCang 启动未完成":"码舱 CodeCang 正在启动";AccessibleDescription=Steps[(int)phase]+"。"+detail;if(IsHandleCreated)AccessibilityNotifyClients(AccessibleEvents.DescriptionChange,-1);}
 static bool SystemAnimationAllowed()=>SystemParametersInfo(0x1042,0,out bool enabled,0)&&enabled;
 internal static bool ShouldAnimate(bool handle,bool visible,bool failure,bool allowed)=>handle&&visible&&!failure&&allowed;
 void RefreshAnimation(){if(disposed)return;animationsAllowed=animationPreference();bool run=ShouldAnimate(IsHandleCreated,Visible&&owner?.WindowState!=FormWindowState.Minimized,failure,animationsAllowed);if(run&&!animation.Enabled){clock.Restart();animation.Start();}else if(!run){animation.Stop();}Invalidate();}
 void OwnerResized(object? sender,EventArgs e)=>RefreshAnimation();
 protected override void OnParentChanged(EventArgs e){if(owner!=null)owner.Resize-=OwnerResized;base.OnParentChanged(e);owner=FindForm();if(owner!=null)owner.Resize+=OwnerResized;RefreshAnimation();}
 protected override void OnHandleCreated(EventArgs e){base.OnHandleCreated(e);LayoutDetails();RefreshAnimation();}
 protected override void OnVisibleChanged(EventArgs e){base.OnVisibleChanged(e);LayoutDetails();RefreshAnimation();}
 protected override void OnResize(EventArgs e){base.OnResize(e);LayoutDetails();}
 protected override void OnDpiChangedAfterParent(EventArgs e){base.OnDpiChangedAfterParent(e);LayoutDetails();Invalidate();}
 protected override void OnBackColorChanged(EventArgs e){base.OnBackColorChanged(e);LayoutDetails();Invalidate();}
 protected override void OnForeColorChanged(EventArgs e){base.OnForeColorChanged(e);LayoutDetails();Invalidate();}
 protected override void WndProc(ref Message m){base.WndProc(ref m);if(m.Msg is 0x001A or 0x031A){LayoutDetails();RefreshAnimation();}}
 float DpiScale=>DeviceDpi/96f;
 RectangleF ContentLayout(Size size,float scale){float w=size.Width/scale,h=size.Height/scale,width=Math.Min(520,Math.Max(280,w-48));return new RectangleF((w-width)/2,Math.Max(24,(h-432)/2-12),width,432);}
 Rectangle ContentBounds(){var r=ContentLayout(ClientSize,DpiScale);return Rectangle.Ceiling(new RectangleF(r.X*DpiScale,(r.Y-12)*DpiScale,r.Width*DpiScale,(r.Height+24)*DpiScale));}
 void EnsureControlFont(){
  float dpi=DeviceDpi>0?DeviceDpi:96f;
  if(controlFont!=null&&Math.Abs(controlFontDpi-dpi)<0.5f)return;
  var previous=controlFont;
  controlFont=new Font("Microsoft YaHei UI",13f*(dpi/96f),FontStyle.Regular,GraphicsUnit.Pixel);
  controlFontDpi=dpi;
  failureDetails.Font=controlFont;copyButton.Font=controlFont;exitButton.Font=controlFont;
  previous?.Dispose();
 }
 void StyleActionButton(Button button,bool hc,Color bg,Color ink,Color accent,bool primary){
  button.FlatStyle=hc?FlatStyle.Standard:FlatStyle.Flat;
  button.BackColor=hc?SystemColors.Control:primary?Blend(bg,ink,0.10f):Blend(bg,ink,0.05f);
  button.ForeColor=hc?SystemColors.ControlText:ink;
  if(!hc){
   button.FlatAppearance.BorderSize=1;
   button.FlatAppearance.BorderColor=primary?Blend(bg,accent,0.55f):Blend(bg,ink,0.22f);
   button.FlatAppearance.MouseOverBackColor=Blend(bg,ink,0.14f);
   button.FlatAppearance.MouseDownBackColor=Blend(bg,ink,0.20f);
  }
 }
 void LayoutDetails(){
  if(failureDetails==null||copyButton==null||exitButton==null)return;
  EnsureControlFont();
  float scale=DpiScale;
  var r=ContentLayout(ClientSize,scale);
  bool hc=SystemInformation.HighContrast;
  Color bg=hc?SystemColors.Window:BackColor,ink=hc?SystemColors.WindowText:ForeColor,accent=hc?ink:Color.FromArgb(242,178,92);
  Color boxBg=hc?SystemColors.Window:Blend(bg,ink,0.05f);
  const float pad=10f;
  failureDetails.Bounds=Rectangle.Round(new RectangleF((r.X+pad)*scale,(r.Y+198+pad)*scale,Math.Max(120,(r.Width-pad*2)*scale),Math.Max(80,(164-pad*2)*scale)));
  failureDetails.BackColor=boxBg;failureDetails.ForeColor=ink;
  int buttonY=(int)Math.Round((r.Y+378)*scale);
  int buttonH=(int)Math.Round(34*scale);
  int gap=(int)Math.Round(10*scale);
  int copyW=(int)Math.Round(152*scale);
  int exitW=(int)Math.Round(108*scale);
  copyButton.Bounds=new Rectangle((int)Math.Round(r.X*scale),buttonY,copyW,buttonH);
  exitButton.Bounds=new Rectangle(copyButton.Right+gap,buttonY,exitW,buttonH);
  StyleActionButton(copyButton,hc,bg,ink,accent,primary:true);
  StyleActionButton(exitButton,hc,bg,ink,accent,primary:false);
 }
 protected override void OnPaint(PaintEventArgs e){base.OnPaint(e);double age=clock.Elapsed.TotalMilliseconds;Render(e.Graphics,ClientSize,DpiScale,animationsAllowed&&!failure?Math.Clamp(age/240,0,1):1,(float)(age*.12%360));}
 internal void Render(Graphics graphics,Size size,float scale,double entrance,float angle){
  var state=graphics.Save();graphics.SmoothingMode=SmoothingMode.AntiAlias;graphics.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;graphics.ScaleTransform(scale,scale);
  bool hc=SystemInformation.HighContrast;Color bg=hc?SystemColors.Window:BackColor,ink=hc?SystemColors.WindowText:ForeColor;
  graphics.Clear(bg);var r=ContentLayout(size,scale);float ease=(float)(1-Math.Pow(1-entrance,3));graphics.TranslateTransform(0,8*(1-ease));
  Color Fade(Color value)=>Blend(bg,value,ease);Color muted=Fade(Blend(bg,ink,.65f)),dim=Fade(Blend(bg,ink,.38f)),main=Fade(ink),line=Fade(Blend(bg,ink,.12f)),accent=Fade(hc?ink:Color.FromArgb(242,178,92));
  using(var pen=new Pen(main,2.1f){StartCap=LineCap.Round,EndCap=LineCap.Round})graphics.DrawArc(pen,r.X,r.Y+3,20,20,42,276);
  using(var dot=new SolidBrush(accent))graphics.FillEllipse(dot,r.X+18,r.Y+11,4,4);
  Draw(graphics,"码舱 CodeCang",brandFont,main,new RectangleF(r.X+34,r.Y,r.Width-34,30));
  Draw(graphics,failure?"暂时无法打开工作台":"正在打开你的工作台",titleFont,main,new RectangleF(r.X,r.Y+52,r.Width,44));
  Draw(graphics,failure?"启动已停止。可复制下面的错误详情后关闭应用。":"准备本地环境，然后载入界面。",bodyFont,muted,new RectangleF(r.X,r.Y+102,r.Width,44));
  if(failure){
   Draw(graphics,"停在「"+Steps[(int)phase]+"」",bodyFont,accent,new RectangleF(r.X,r.Y+160,r.Width,28));
   var box=new RectangleF(r.X,r.Y+198,r.Width,164);
   using(var fill=new SolidBrush(hc?SystemColors.Window:Blend(bg,ink,0.05f)))graphics.FillRectangle(fill,box);
   using(var border=new Pen(hc?SystemColors.WindowFrame:Blend(bg,ink,0.18f),1f))graphics.DrawRectangle(border,box.X,box.Y,box.Width,box.Height);
   // The live view overlays a selectable, scrollable native textbox here; offscreen renders draw the text directly.
   if(!failureDetails.Visible||!IsHandleCreated)Draw(graphics,detail,bodyFont,main,new RectangleF(box.X+10,box.Y+10,box.Width-20,box.Height-20));
  }else{
   for(int i=0;i<Steps.Length;i++){
    float y=r.Y+164+i*46;bool done=i<(int)phase,current=i==(int)phase;Color color=current?main:done?muted:dim;
    if(current){using var track=new Pen(line,2);graphics.DrawEllipse(track,r.X+2,y+4,14,14);using var arc=new Pen(accent,2){StartCap=LineCap.Round,EndCap=LineCap.Round};graphics.DrawArc(arc,r.X+2,y+4,14,14,angle,95);}
    else if(done){using var check=new Pen(muted,1.6f){StartCap=LineCap.Round,EndCap=LineCap.Round};graphics.DrawLines(check,new[]{new PointF(r.X+3,y+11),new PointF(r.X+7,y+15),new PointF(r.X+15,y+6)});}
    else{using var dot=new SolidBrush(dim);graphics.FillEllipse(dot,r.X+7,y+9,4,4);}
    Draw(graphics,Steps[i],bodyFont,color,new RectangleF(r.X+32,y,r.Width-100,28));
    Draw(graphics,done?"就绪":current?"进行中":"",smallFont,current?accent:muted,new RectangleF(r.Right-58,y+2,58,26));
    if(i<Steps.Length-1){using var rule=new Pen(line);graphics.DrawLine(rule,r.X+32,y+36,r.Right,y+36);}
   }
   Draw(graphics,detail,smallFont,muted,new RectangleF(r.X+32,r.Y+358,r.Width-32,50));
  }
  graphics.Restore(state);
 }
 static void Draw(Graphics graphics,string text,Font font,Color color,RectangleF rect){using var brush=new SolidBrush(color);using var format=new StringFormat{Trimming=StringTrimming.EllipsisWord};graphics.DrawString(text,font,brush,rect,format);}
 static Color Blend(Color a,Color b,float ratio)=>Color.FromArgb((int)(a.R+(b.R-a.R)*ratio),(int)(a.G+(b.G-a.G)*ratio),(int)(a.B+(b.B-a.B)*ratio));
 protected override void Dispose(bool disposing){if(disposing){disposed=true;if(owner!=null)owner.Resize-=OwnerResized;animation.Dispose();copyFeedbackTimer.Dispose();controlFont?.Dispose();brandFont.Dispose();titleFont.Dispose();bodyFont.Dispose();smallFont.Dispose();}base.Dispose(disposing);}
 [DllImport("user32.dll",SetLastError=true)][return:MarshalAs(UnmanagedType.Bool)]static extern bool SystemParametersInfo(uint action,uint parameter,[MarshalAs(UnmanagedType.Bool)]out bool value,uint flags);
}
