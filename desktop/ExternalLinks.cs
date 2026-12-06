namespace CodexLight.Desktop;

internal static class ExternalLinks {
 internal static Uri? BrowserTarget(string value) =>
  Uri.TryCreate(value,UriKind.Absolute,out var uri) && uri.UserInfo.Length==0 &&
  (uri.Scheme=="https" || uri.Scheme=="http"&&IsLocalWeb(uri)) ? uri : null;

 internal static bool OpensDirectly(Uri uri) =>
  uri.UserInfo.Length==0 && (IsLocalWeb(uri)||uri.Scheme=="https"&&uri.IsDefaultPort&&trustedHosts.Contains(uri.Host));

 static bool IsLocalWeb(Uri uri)=>uri.Scheme is "http" or "https" &&
  (uri.IdnHost.Equals("localhost",StringComparison.OrdinalIgnoreCase)||
   System.Net.IPAddress.TryParse(uri.IdnHost,out var address)&&System.Net.IPAddress.IsLoopback(address));

 static readonly HashSet<string> trustedHosts=ReadTrustedHosts();

 static HashSet<string> ReadTrustedHosts(){
  using var stream=typeof(ExternalLinks).Assembly.GetManifestResourceStream("CodeCang.TrustedExternalHosts")
   ?? throw new InvalidDataException("Missing trusted external link hosts.");
  using var reader=new StreamReader(stream);
  return reader.ReadToEnd().Split((char[]?)null,StringSplitOptions.RemoveEmptyEntries).ToHashSet(StringComparer.OrdinalIgnoreCase);
 }
}
