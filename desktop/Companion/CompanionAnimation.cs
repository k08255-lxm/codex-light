using System.Diagnostics;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using Image = System.Windows.Controls.Image;
using Panel = System.Windows.Controls.Panel;

namespace CodexLight.Desktop;

internal sealed class CompanionAnimation {
 sealed record Clip(string Sheet, int First, int[] Ms, int Stride=1, int Still=0) {
  readonly int total=Ms.Sum();
  internal double DurationSeconds=>total/1000d;

  internal (int Current,int Next,double Progress) Sample(double seconds,bool still) {
   if(still)return (First+Still*Stride,First+Still*Stride,0);
   double ms=(Math.Max(0,seconds)*1000)%total;
   int i=0;
   while(i<Ms.Length-1 && ms>=Ms[i])ms-=Ms[i++];
   int next=(i+1)%Ms.Length;
   return (First+i*Stride,First+next*Stride,ms/Ms[i]);
  }
 }
 sealed record Cel(BitmapSource Drawing,ImageBrush Color,ImageBrush Vectors);
 static readonly Dictionary<string,Dictionary<CompanionPose,Clip>> clips=ReadClips();
 const double TransitionSeconds=.16;
 readonly string character;
 readonly Action repaint;
 readonly TranslateTransform offset=new();
 readonly Dictionary<string,Cel[]> sheets=new();
 readonly HashSet<string> requested=[];
 readonly Dictionary<string,string> errors=new();
 Image current, outgoing;
 CompanionPose? playing;
 bool transitioning,retired,wasStill;
 double started;
 internal string? Error {get;private set;}

 internal CompanionAnimation(string character,FrameworkElement stage,Image front,Image back,Action repaint) {
  this.character=character;this.repaint=repaint;current=front;outgoing=back;
  foreach(var image in new[]{front,back}){
   image.Source=null;image.Effect=null;image.Opacity=0;
  }
  stage.RenderTransform=offset;
 }
 // A character change can retire this player while a decoder is still working.
 internal void Retire()=>retired=true;
 Clip ForPose(CompanionPose pose)=>clips[character][pose];
 internal double Duration(CompanionPose pose)=>ForPose(pose).DurationSeconds;
 internal void Replay(CompanionPose pose,double now){if(playing==pose && !transitioning)started=now;}
 static Stream Resource(string name)=>typeof(CompanionAnimation).Assembly.GetManifestResourceStream("CodeCang.Companion."+name)
  ??throw new InvalidDataException($"缺少桌面伙伴资源：{name}");
 static Dictionary<string,Dictionary<CompanionPose,Clip>> ReadClips(){
  using var stream=Resource("clips.json");
  return JsonSerializer.Deserialize<Dictionary<string,Dictionary<CompanionPose,Clip>>>(stream,new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
 }
 static BitmapSource Atlas(string name){
  using var stream=Resource(name);
  var bitmap=new PngBitmapDecoder(stream,BitmapCreateOptions.PreservePixelFormat,BitmapCacheOption.OnLoad).Frames[0];
  bitmap.Freeze();return bitmap;
 }
 static BitmapSource Crop(BitmapSource atlas,int index,int w,int h){
  var crop=new CroppedBitmap(atlas,new Int32Rect(index%4*w,index/4*h,w,h));
  crop.Freeze();return crop;
 }
 static ImageBrush Brush(BitmapSource bitmap){
  var brush=new ImageBrush(bitmap){Stretch=Stretch.Fill};
  brush.Freeze();return brush;
 }
 Cel[] ReadSheet(string sheet){
  string name=sheet=="reactions"?character:character+"-"+sheet;
  var art=Atlas(name+".png");
  var motion=Atlas("Motion."+name+".png");
  int side=art.PixelWidth/4, tile=motion.PixelWidth/8;
  if(side<1 || tile<1)throw new InvalidDataException("桌面伙伴图集为空");
  int rows=art.PixelHeight/side;
  if(art.PixelWidth!=4*side || art.PixelHeight!=rows*side ||
     motion.PixelWidth!=8*tile || motion.PixelHeight!=rows*tile)throw new InvalidDataException("桌面伙伴图集尺寸无效");
  var cells=new Cel[4*rows];
  for(int i=0;i<cells.Length;i++){
   var drawing=Crop(art,i,side,side);
   cells[i]=new(drawing,Brush(drawing),Brush(Crop(motion,i,2*tile,tile)));
  }
  return cells;
 }
 async Task LoadAsync(string sheet){
  try{
   var cells=await Task.Run(()=>ReadSheet(sheet));
   if(retired)return;
   sheets.Add(sheet,cells);
  }catch(Exception e) when(e is IOException or InvalidDataException or FormatException or NotSupportedException){
   if(retired)return;
   errors[sheet]="动作图集加载失败";Trace.WriteLine($"Companion {sheet}: {e.Message}");
  }
  repaint();
 }
 internal void Draw(CompanionPose pose,double now,bool still){
  still|=pose==CompanionPose.Offline;
  var clip=ForPose(pose);
  Error=errors.GetValueOrDefault(clip.Sheet);
  bool ready=sheets.ContainsKey(clip.Sheet);
  if(!ready){
   if(requested.Add(clip.Sheet))_=LoadAsync(clip.Sheet);
   // Keep the previous action moving until the new sheet is decoded.
   if(!still && playing is {} previous)DrawPlaying(previous,now,false);
   return;
  }
  if(transitioning && (still || now-started>=TransitionSeconds)){
   transitioning=false;outgoing.Opacity=0;outgoing.Source=null;outgoing.Effect=null;
  }
  // Finish an in-flight dissolve before taking the latest requested state. A
  // burst of task events cannot restart the blend every frame or stack ghosts.
  if(playing!=pose && !transitioning){
   transitioning=playing.HasValue && !still && current.Source!=null;
   (current,outgoing)=(outgoing,current);
   Panel.SetZIndex(current,1);Panel.SetZIndex(outgoing,0);
   if(!transitioning){outgoing.Opacity=0;outgoing.Source=null;outgoing.Effect=null;}
   playing=pose;started=now;
  }
  if(wasStill&&!still)started=now;
  wasStill=still;
  DrawPlaying(playing!.Value,now,still);
 }
 void DrawPlaying(CompanionPose pose,double now,bool still){
  var clip=ForPose(pose);
  var cells=sheets[clip.Sheet];
  double t=still?0:Math.Max(0,now-started);
  var (a,b,progress)=clip.Sample(t,still);
  if(still){
   current.Effect=null;current.Source=cells[a].Drawing;
  }else{
   var effect=current.Effect as CompanionMotionEffect ?? new CompanionMotionEffect();
   if(current.Source!=cells[a].Drawing || current.Effect==null){
    current.Source=cells[a].Drawing;effect.SetPair(cells[b].Color,cells[a].Vectors);current.Effect=effect;
   }
   effect.Progress=a==b?0:progress;
   if(pose==CompanionPose.Sleep && a==b)effect.SleepBreath=.006*(1-Math.Cos(t*Math.PI/2));
   else if(effect.SleepBreath!=0)effect.SleepBreath=0;
  }
  double mix=transitioning?Math.Clamp(t/TransitionSeconds,0,1):1;
  mix=mix*mix*(3-2*mix);
  current.Opacity=mix;
  if(transitioning)outgoing.Opacity=1-mix;
  double lift=character=="lulu" && pose==CompanionPose.Cheer && t<.48 ? -4*Math.Sin(t*Math.PI/.48) : 0;
  if(offset.Y!=lift)offset.Y=lift;
 }
}

// WPF can also run this small PS 2.0 shader in its software renderer.
internal sealed class CompanionMotionEffect : ShaderEffect {
 static readonly PixelShader shader=LoadShader();
 static readonly DependencyProperty input=RegisterPixelShaderSamplerProperty("Input",typeof(CompanionMotionEffect),0,SamplingMode.Bilinear);
 static readonly DependencyProperty next=RegisterPixelShaderSamplerProperty("Next",typeof(CompanionMotionEffect),1,SamplingMode.Bilinear);
 static readonly DependencyProperty vectors=RegisterPixelShaderSamplerProperty("Vectors",typeof(CompanionMotionEffect),2,SamplingMode.Bilinear);
 static readonly DependencyProperty progress=DependencyProperty.Register("Progress",typeof(double),typeof(CompanionMotionEffect),new UIPropertyMetadata(0d,PixelShaderConstantCallback(0)));
 static readonly DependencyProperty breath=DependencyProperty.Register("SleepBreath",typeof(double),typeof(CompanionMotionEffect),new UIPropertyMetadata(0d,PixelShaderConstantCallback(1)));
 static PixelShader LoadShader(){
  using var stream=typeof(CompanionMotionEffect).Assembly.GetManifestResourceStream("CodeCang.Companion.Motion.ps")
   ??throw new InvalidDataException("缺少桌面伙伴动画着色器");
  var result=new PixelShader();result.SetStreamSource(stream);result.Freeze();return result;
 }
 internal CompanionMotionEffect(){
  PixelShader=shader;
  UpdateShaderValue(input);UpdateShaderValue(next);UpdateShaderValue(vectors);UpdateShaderValue(progress);UpdateShaderValue(breath);
 }
 internal void SetPair(ImageBrush target,ImageBrush map){SetValue(next,target);SetValue(vectors,map);}
 internal double Progress {set=>SetValue(progress,value);}
 internal double SleepBreath {get=>(double)GetValue(breath);set=>SetValue(breath,value);}
}
