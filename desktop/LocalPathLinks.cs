using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
namespace CodexLight.Desktop;
internal enum ExecutableChoice { Cancel, Run, Reveal }
internal static class LocalPathLinks {
 internal const string ClickScript = """
 (()=>{if(window!==window.top)return;window.codeCangDesktopImageActions=true;document.addEventListener('click',event=>{
   if(!event.isTrusted||event.button!==0)return;
   const link=event.target instanceof Element?event.target.closest('button.md-file-link[data-path]'):null;
   if(!link)return;const path=link.getAttribute('data-path');if(!path||path.length>4096)return;
   if(link.hasAttribute('data-preview-image')||link.hasAttribute('data-line'))return;
   const absolute=value=>typeof value==='string'&&value.length<=4096&&/^(?:[a-z]:[\\/]|\/|\\\\|file:)/i.test(value);
   if(!absolute(path)){
     // A projected child reply can precede the first read of its working directory.
     // The web preview resolves this trusted click against the bound thread.
     event.revealResolvedLocalPath=value=>{
       if(link.isConnected&&absolute(value))window.chrome.webview.postMessage({type:'revealLocalPath',path:value});
     };
     return;
   }
   event.preventDefault();event.stopImmediatePropagation();
   window.chrome.webview.postMessage({type:'revealLocalPath',path});
 },true);})();
 """;
 internal static string ReadMessage(string json){
  if(json.Length>8192)throw new InvalidDataException("Message too large.");using var doc=JsonDocument.Parse(json);var value=doc.RootElement;
  if(value.ValueKind!=JsonValueKind.Object||value.EnumerateObject().Count()!=2||!value.TryGetProperty("type",out var type)||type.GetString()!="revealLocalPath"||!value.TryGetProperty("path",out var path)||path.ValueKind!=JsonValueKind.String)throw new InvalidDataException("Invalid local path message.");
  return path.GetString()!;
 }
 internal static bool TrustedSource(string source,Uri? origin){return origin!=null&&Uri.TryCreate(source,UriKind.Absolute,out var url)&&url.Scheme=="http"&&url.Host=="127.0.0.1"&&url.Port==origin.Port&&origin.Scheme==url.Scheme&&origin.Host==url.Host&&url.UserInfo==""&&url.AbsolutePath=="/"&&url.Query=="";}
 internal static bool ValidWslDistribution(string? value)=>value!=null&&Regex.IsMatch(value,@"^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$")&&!value.EndsWith('.')&&!value.EndsWith(' ');
 internal static string Normalize(string input,string? wslDistribution=null){
  if(string.IsNullOrWhiteSpace(input)||input.Length>4096||input.Any(c=>char.IsControl(c)))throw new InvalidDataException("Invalid local path.");
  var path=input;
  if(Regex.IsMatch(path,@"^/[A-Za-z]:[\\/]"))path=path[1..];
  if(wslDistribution!=null){
   if(!ValidWslDistribution(wslDistribution))throw new InvalidDataException("Invalid WSL distribution.");
   if(path.StartsWith("/",StringComparison.Ordinal)&&!path.StartsWith("//",StringComparison.Ordinal))path=@"\\wsl.localhost\"+wslDistribution+path.Replace('/','\\');
   if(path.StartsWith(@"\\",StringComparison.Ordinal)){
    var match=Regex.Match(path,@"^\\\\(?i:wsl\.localhost|wsl\$)\\([^\\]+)(\\.*)?$");
    if(!match.Success||match.Groups[1].Value!=wslDistribution)throw new InvalidDataException("Only the selected WSL distribution is allowed.");
    var suffix=match.Groups[2].Value;
    foreach(var segment in suffix.Split('\\',StringSplitOptions.RemoveEmptyEntries))if(segment is "." or ".."||segment.EndsWith('.')||segment.EndsWith(' ')||segment.Any(c=>char.IsControl(c)||"\"<>|?*:/".Contains(c)))throw new InvalidDataException("Unsafe WSL path segment.");
    return @"\\wsl.localhost\"+wslDistribution+(suffix.Length==0?@"\":suffix);
   }
  }
  if(path.StartsWith("file:",StringComparison.OrdinalIgnoreCase)){
   if(!Uri.TryCreate(path,UriKind.Absolute,out var uri)||!uri.IsFile||uri.IsUnc||uri.Host!=""&&uri.Host!="localhost"||uri.UserInfo!=""||uri.Query!=""||uri.Fragment!="")throw new InvalidDataException("Only local file URI allowed.");
   path=uri.LocalPath;
  }
  if(!Regex.IsMatch(path,@"^[A-Za-z]:[\\/]")||path[2..].Contains(':')||path.Any(c=>char.IsControl(c)||"\"<>|?*".Contains(c)))throw new InvalidDataException("Only local drive paths allowed.");
  foreach(var segment in path[3..].Split(new[]{'\\','/'},StringSplitOptions.None)){
   if(segment is "." or ".."||segment.EndsWith('.')||segment.EndsWith(' ')||Regex.IsMatch(segment,@"^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)",RegexOptions.IgnoreCase))throw new InvalidDataException("Unsafe path segment.");
  }
  return Path.GetFullPath(path);
 }
 internal static bool ValidateExisting(string path,string? wslDistribution=null){
  path=Normalize(path,wslDistribution);for(string? part=path;part!=null;part=Path.GetDirectoryName(part))if((File.GetAttributes(part)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException("Linked paths are not supported.");
  if(!path.StartsWith(@"\\wsl.localhost\",StringComparison.Ordinal)){var drive=new DriveInfo(Path.GetPathRoot(path)!);if(drive.DriveType!=DriveType.Fixed&&drive.DriveType!=DriveType.Removable)throw new InvalidDataException("Network or unknown drive refused.");}
  if(Directory.Exists(path))return true;if(File.Exists(path))return false;throw new FileNotFoundException("Local path not found.");
 }
 internal static ProcessStartInfo Explorer(string path,bool directory){
  var start=new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows),"explorer.exe")){UseShellExecute=false};start.ArgumentList.Add(directory?path:"/select,"+path);return start;
 }
 internal static bool OpensDocument(string path)=>Path.GetExtension(path).ToLowerInvariant() is
  ".pdf" or ".epub" or ".doc" or ".docx" or ".xls" or ".xlsx" or ".ppt" or ".pptx" or ".odt" or ".ods" or ".odp" or
  ".zip" or ".7z" or ".rar" or ".tar" or ".gz" or ".bmp" or ".avif" or ".heic" or ".tif" or ".tiff" or
  ".txt" or ".md" or ".log" or ".csv" or ".rtf" or
  ".mp3" or ".m4a" or ".wav" or ".flac" or ".aac" or ".ogg" or
  ".mp4" or ".m4v" or ".mkv" or ".mov" or ".avi" or ".webm";
 internal static ProcessStartInfo OpenPlan(string path,bool directory)=>
  !directory&&OpensDocument(path)?new ProcessStartInfo(path){UseShellExecute=true,Verb="open"}:Explorer(path,directory);
 internal static bool IsHtml(string path)=>Path.GetExtension(path).ToLowerInvariant() is ".html" or ".htm";
 [DllImport("shlwapi.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
 static extern int AssocQueryStringW(uint flags,uint query,string association,string verb,StringBuilder output,ref uint length);
 internal static ProcessStartInfo BrowserPlan(string path){
  if(!IsHtml(path))throw new InvalidDataException("Expected an HTML document.");
  // Resolve the HTTPS handler: HTML files can have an editor as their file association.
  uint size=32768;var executable=new StringBuilder((int)size);
  var result=AssocQueryStringW(0x1000,2,"https","open",executable,ref size);
  if(result!=0||!Path.IsPathFullyQualified(executable.ToString())||!File.Exists(executable.ToString()))throw new InvalidDataException("找不到系统默认浏览器。");
  var start=new ProcessStartInfo(executable.ToString()){UseShellExecute=false};
  start.ArgumentList.Add(new Uri(path).AbsoluteUri);return start;
 }
 internal static bool IsLocalExecutable(string path)=>Regex.IsMatch(path,@"^[A-Za-z]:[\\/]")&&Path.GetExtension(path).Equals(".exe",StringComparison.OrdinalIgnoreCase);
 internal static ProcessStartInfo? ExecutablePlan(string path,ExecutableChoice choice){
  if(choice==ExecutableChoice.Cancel)return null;
  if(!IsLocalExecutable(path)||ValidateExisting(path))throw new InvalidDataException("Expected a local executable file.");
  // The Windows open verb keeps attachment checks and system prompts. No command interpreter or runas verb.
  return choice switch{
   ExecutableChoice.Run=>new ProcessStartInfo(path){UseShellExecute=true,Verb="open"},
   ExecutableChoice.Reveal=>Explorer(path,false),
   _=>throw new ArgumentOutOfRangeException(nameof(choice))
  };
 }
}
