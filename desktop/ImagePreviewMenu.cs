using Microsoft.Web.WebView2.Core;

namespace CodexLight.Desktop;

internal sealed class ImagePreviewMenu(Control owner, Func<string,string?> choosePath) {
 string? name,menuSource;
 (string Source,string Path)? approved;

 internal void SetPreview(string? imageName) {
  name=imageName;
  menuSource=null;
  approved=null;
 }

 internal void Filter(object? sender,CoreWebView2ContextMenuRequestedEventArgs e) {
  var target=e.ContextMenuTarget;
  // WebView2 can return a blob SourceUri while reporting HasSourceUri=false.
  bool image=name!=null&&target.Kind==CoreWebView2ContextMenuTargetKind.Image;
  menuSource=image?target.SourceUri:null;
  if(!image&&!target.HasSelection&&!target.IsEditable){e.Handled=true;return;}
  for(int i=e.MenuItems.Count-1;i>=0;i--){
   string command=e.MenuItems[i].Name;
   bool keep=image ? command is "copyImage" or "saveImageAs" :
    (command is "copy" or "selectAll")||(target.IsEditable&&(command is "cut" or "paste" or "undo" or "redo" or "delete"));
   if(!keep)e.MenuItems.RemoveAt(i);
  }
  if(e.MenuItems.Count==0)e.Handled=true;
 }

 internal void SaveAs(object? sender,CoreWebView2SaveAsUIShowingEventArgs e) {
  string? source=menuSource;
  if(string.IsNullOrEmpty(source)||name==null){e.Cancel=true;return;}
  // The runtime reports image saves as page MIME type here. Use its suggested
  // image extension and keep the preview's display name for the Windows picker.
  string extension=Path.GetExtension(e.SaveAsFilePath).ToLowerInvariant();
  if(extension is not (".png" or ".jpg" or ".jpeg" or ".jfif" or ".gif" or ".webp" or ".svg" or ".ico")){
   e.Cancel=true;return;
  }
  string stem=Path.GetFileNameWithoutExtension(name);
  if(string.IsNullOrWhiteSpace(stem)||stem.Length>180||stem.IndexOfAny(Path.GetInvalidFileNameChars())>=0)stem="图片";
  var deferral=e.GetDeferral();
  owner.BeginInvoke((Action)(()=>{
   try{
    e.Cancel=true;
    if(menuSource!=source)return;
    string? path=choosePath(stem+extension);
    if(path==null||menuSource!=source)return;
    approved=(source,path);
    e.SaveAsFilePath=path;e.SuppressDefaultDialog=true;e.AllowReplace=File.Exists(path);e.Cancel=false;
   }finally{deferral.Complete();}
  }));
 }

 internal void Download(object? sender,CoreWebView2DownloadStartingEventArgs e) {
  // A normal web download may suggest this same image. Only the exact native
  // Save As operation with its user-chosen destination may write the file.
  bool allow=approved is { } save&&save.Source==e.DownloadOperation.Uri&&
   string.Equals(save.Path,e.ResultFilePath,StringComparison.OrdinalIgnoreCase);
  if(allow)approved=null;
  e.Cancel=!allow;e.Handled=!allow;
 }

 internal static string? PickFile(IWin32Window owner,string fileName){
  string extension=Path.GetExtension(fileName);
  using var picker=new SaveFileDialog{Title="图片另存为",FileName=fileName,Filter=$"图片 (*{extension})|*{extension}",
   DefaultExt=extension.TrimStart('.'),AddExtension=true,OverwritePrompt=true,RestoreDirectory=true};
  return picker.ShowDialog(owner)==DialogResult.OK?picker.FileName:null;
 }
}
