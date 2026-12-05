namespace CodexLight.Desktop;

internal static class ExternalLinks {
 internal static Uri? BrowserTarget(string value) =>
  Uri.TryCreate(value,UriKind.Absolute,out var uri) && uri.Scheme=="https" &&
  uri.UserInfo.Length==0 && !uri.IsLoopback ? uri : null;

 internal static bool OpensDirectly(Uri uri) =>
  uri.Scheme=="https" && uri.UserInfo.Length==0 && uri.IsDefaultPort && trustedHosts.Contains(uri.Host);

 static readonly HashSet<string> trustedHosts=ReadTrustedHosts();

 static HashSet<string> ReadTrustedHosts(){
  using var stream=typeof(ExternalLinks).Assembly.GetManifestResourceStream("CodeCang.TrustedExternalHosts")
   ?? throw new InvalidDataException("Missing trusted external link hosts.");
  using var reader=new StreamReader(stream);
  return reader.ReadToEnd().Split((char[]?)null,StringSplitOptions.RemoveEmptyEntries).ToHashSet(StringComparer.OrdinalIgnoreCase);
 }
}
