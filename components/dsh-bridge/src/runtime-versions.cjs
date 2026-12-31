// Match the CLI engines of the supported releases. Desktop probes pass the
// actual Electron Node version, while WSL passes the selected Linux Node.
const v04 = ['0.4.0-alpha.1','0.4.0-alpha.2','0.4.0-alpha.3','0.4.0-rc.1','0.4.0-rc.2','0.4.1-alpha.1'];
const modern = ['0.2.3-alpha.2','0.2.3-alpha.3','0.2.3-alpha.4','0.3.0-alpha.1','0.3.0-rc.1','0.3.0-rc.2','0.3.0-rc.3','0.3.0-rc.4','0.3.0-rc.5',...v04];
const cordisInSdk = new Set(['0.2.3-alpha.3','0.2.3-alpha.4','0.3.0-alpha.1','0.3.0-rc.1','0.3.0-rc.2','0.3.0-rc.3','0.3.0-rc.4','0.3.0-rc.5',...v04]);
const progressUpdatesInSdk = new Set(v04);
const workflowRemovedInBase = new Set(v04);
const approvalNeedsSystemPrompt = new Set(['0.4.1-alpha.1']);
const supportedVersions = ['0.2.2','0.2.3-alpha.1',...modern];
const supported = `${supportedVersions[0]} – ${supportedVersions[supportedVersions.length - 1]}`;
function hasCordisInSdk(version) {
  return cordisInSdk.has(version);
}
function hasProgressUpdatesInSdk(version) {
  return progressUpdatesInSdk.has(version);
}
function hasWorkflowInBase(version) {
  return !workflowRemovedInBase.has(version);
}
function approvalRequiresSystemPromptInject(version) {
  return approvalNeedsSystemPrompt.has(version);
}
function nodeRequirement(version) {
  if (/^0\.2\.2(?:-[\w.-]+)?$/.test(version)) return '>=22.15.0';
  if (version === '0.2.3-alpha.1') return '>=24.9.0';
  if (modern.includes(version)) return '^24.22.3 || >=26.13.1';
  return null;
}
function supportsNode(version,node) {
  if (!/^\d+\.\d+\.\d+$/.test(node)) return false;
  const [major,minor,patch] = node.split('.').map(Number);
  const atLeast = (m,n,p) => major > m || (major === m && (minor > n || (minor === n && patch >= p)));
  switch (nodeRequirement(version)) {
    case '>=22.15.0': return atLeast(22,15,0);
    case '>=24.9.0': return atLeast(24,9,0);
    case '^24.22.3 || >=26.13.1': return (major === 24 && atLeast(24,22,3)) || atLeast(26,13,1);
    default: return false;
  }
}
module.exports = {supported,supportedVersions,nodeRequirement,supportsNode,hasCordisInSdk,hasProgressUpdatesInSdk,hasWorkflowInBase,approvalRequiresSystemPromptInject};
