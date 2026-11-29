using System.Text.Json;

namespace CodexLight.Desktop;

internal sealed class DesktopCompanion(Form main,Action<string,string?> open,Func<double,bool> requestSize,WindowPlacementStore? placementStore=null) : IDisposable {
 readonly WindowPlacementStore store=placementStore??new(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CodexLight","state","companion-window.json"));
 CompanionWindow? window;
 WindowPlacement? placement,lastSaved;

 internal void Receive(string json) {
  if (!CompanionState.TryRead(json,out var next)) return;
  if (next==null) {Dispose();return;}
  if (window!=null) {window.Update(next);return;}
  // An owned window would disappear when the main window minimizes or moves to the tray.
  placement??=lastSaved=store.Load();
  window=new CompanionWindow(next,open,requestSize,SavePlacement);
  window.Closed+=(_,_)=>window=null;
  window.ShowNear(Screen.FromHandle(main.Handle),placement);
 }
 void SavePlacement(WindowPlacement next){
  placement=next;
  if(next!=lastSaved && store.Save(next))lastSaved=next;
 }
 internal void Disconnected() => window?.Disconnected();
 internal void PreviewSize(string json){
  if(window==null)return;
  using var doc=JsonDocument.Parse(json);
  if(!doc.RootElement.TryGetProperty("size",out var field))return;
  if(field.ValueKind==JsonValueKind.Null)window.PreviewSize(null);
  else if(CompanionState.TrySize(field,out var size))window.PreviewSize(size);
 }
 internal void SizeResult(string json) {
  if(window==null)return;
  using var doc=JsonDocument.Parse(json);
  var root=doc.RootElement;
  if(root.TryGetProperty("size",out var size) && CompanionState.TrySize(size,out var percent) &&
     root.TryGetProperty("saved",out var saved) && saved.ValueKind is JsonValueKind.True or JsonValueKind.False)
   window.SizeResult(percent,saved.GetBoolean());
 }
 public void Dispose() {
  if (window==null) return;
  window.Close();
 }
}
