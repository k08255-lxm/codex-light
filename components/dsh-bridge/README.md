# CodeCang DSH MCP Bridge (`codecang-dsh-bridge`)

Standalone DeepSeek Harness (DSH) MCP bridge usable **both independently** (with Codex CLI, Claude Code, Cursor, or any standard MCP stdio client) **and** as CodeCang's hot-updatable DSH bridge component. DSH itself is optional and is **not** bundled.

## Standalone usage (without CodeCang)

Requires Node.js matching your installed DSH release (e.g. `^24.22.3 || >=26.13.1` for DSH `0.2.3-alpha.2+`, `0.3.0-rc.*`, `0.4.0-*`, and `0.4.1-alpha.1`, or `>=22.15.0` for `0.2.2`):

```sh
# Install dependencies (from source checkout)
npm ci --ignore-scripts --omit=dev

# Interactive setup (registers MCP bridge + background service for Codex CLI / generic MCP)
node src/cli.mjs setup

# Or run the MCP stdio server directly from any MCP client (Claude Code, Cursor, Codex CLI, etc.)
node src/cli.mjs mcp
# Desktop Electron-in-Node mode (using installed DeepSeek Harness desktop app):
node src/cli.mjs mcp --desktop

# Diagnostics & agent inspection
node src/cli.mjs doctor
node src/cli.mjs status
node src/cli.mjs agents --help
```

## Supported DSH versions

The validator accepts `0.2.2`, `0.2.3-alpha.1` through `0.2.3-alpha.4`, `0.3.0-alpha.1`, `0.3.0-rc.1` through `0.3.0-rc.5`, `0.4.0-alpha.1` through `0.4.0-rc.2`, and `0.4.1-alpha.1` (including checking each runtime's Node.js + `node:sqlite` floor).

## CodeCang integration & independent updates

When used with CodeCang, this repository publishes compact verified releases (`codex-light-dsh-bridge-<version>.tar.gz`, `SHA256SUMS.txt`, and `dsh-bridge-release.json`) with `bridgeContractVersion: 1`. CodeCang keeps a bundled offline baseline and can independently update or roll back this bridge without reinstalling the desktop app.

Derived from `dsh-subagent-mcp` 0.8.0 under MIT (see LICENSE). The small desktop preset compatibility overlay derives from DeepSeek's MIT-licensed DSH; its notice is in `assets/DeepSeek-MIT-LICENSE`. No user configuration, sessions, credentials, private providers, or DSH binaries are included.

Native CLI discovery accepts both dependency layouts: the older
`@deepseek-ai/dsh-agent-presets` module, or the newer pair
`@deepseek-ai/dsh-agent-preset` and `@deepseek-ai/dsh-agent-preset-registry`.
The bridge resolves these from the selected DSH CLI installation without
changing it. For 0.2.2 the bridge supplies its compatibility overlay. For
0.2.3 it loads the selected installation's standard/minimal patch files
through DSH's repeatable `--patch` option, preserving plugin resolution from
the package that owns each declaration.

Isolated Linux validation with the published DSH CLI 0.2.2-rc.4 and rc.5
covered discovery, SDK initialization, read-only session preparation with both
presets, and shutdown. This did not test model execution, existing-session
recovery, Windows desktop runtime, or WSL interop on those Linux runs.

The [alpha.1 release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.1) moved Cordis root access to `Context.root`, added the standard preset's `cordisInspect` dependency, and made active session directories independently mutable. The bridge checks the effective session directory on prepare/resume and disposes its externally owned children before the SDK drains local roots. SDK prompts inherit the runtime time zone by default. The npm alpha.1 package tested with Node 24.13.0 and 24.22.3 resolved a loader missing `EntryValidationError`. The WSL probe reports that import failure before registration.

The [alpha.2 release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.2) requires Node `^24.22.3 || >=26.13.1`. Isolated Windows checks covered its official desktop distribution and npm CLI, plus the earlier rc.3 desktop and rc.5 CLI. The checks created a parent and read-only child sessions with both presets, reopened them from disk, checkpointed, and shut the SDK down. They sent zero model requests. Reproduce using the chosen runtime's Node with `test/dsh-installed-runtime.mjs <absolute-cli-entry>` or its Electron executable in Node mode with `--expose-internals test/dsh-installed-runtime.mjs --desktop`.

The [alpha.3 release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.3) supplies Cordis inspection in the SDK host. The bridge uses that runner and lets each preset own its inspection tool. Provider source imports also accept independent `@deepseek-ai/dsh-llm-pi-ai/provider` declarations in composition order. The official npm CLI and the tagged Desktop host built with the alpha.3 SDK were exercised on Windows with Node 24.22.3. Both presets passed isolated create, checkpoint, resume, directory check and shutdown. The packaged alpha.2 desktop passed the same suite. The Windows public installer feed pointed to rc.5 at verification time.

## Versioning

Starting from `1.0.0`, this standalone bridge uses standard SemVer (`MAJOR.MINOR.PATCH`):
- `PATCH` (`1.0.1`, `1.0.2`, ...): new DSH runtime compatibility and bug fixes
- `MINOR` (`1.1.0`, ...): new MCP tools or backwards-compatible bridge features
- `MAJOR` (`2.0.0`, ...): breaking host/bridge contract changes (`bridgeContractVersion`)

`codexLightUpstreamVersion` records the original `dsh-subagent-mcp` `0.8.0` provenance. The daemon captures the bridge version at startup for every MCP handshake and status response. The desktop app, DSH runtime and callback protocol keep their own versions.

Reproducible build:

```sh
npm ci --prefix components/dsh-bridge --ignore-scripts --omit=dev
node components/dsh-bridge/build.mjs
```

The exact public-registry dependency lock, source, MIT notices, and a generated dependency-license inventory are included. Desktop packaging builds/verifies this payload and copies the component and its dependency licenses by default. Dependencies are never downloaded at application startup or connection time.

Configuration sources are one-way imports of provider declarations. Existing live tasks keep their loaded revision; new runtimes follow valid selected files. Inline secrets and full plugin trees are not copied. Runtime permissions retain the upstream bridge's explicit per-task sandbox choices and owner checks.

DSH's normal built-in DeepSeek provider remains usable with no third-party provider declaration. A valid empty profile imports nothing; explicit zero selected sources means built-in only. An explicitly selected malformed, missing or conflicting source is rejected rather than silently ignored.

## Compact desktop distribution

Desktop packaging runs `node build.mjs --bundle` after restoring the component
lock and the separate `tools/package-lock.json` with `npm ci --ignore-scripts`.
The build tool is pinned to esbuild 0.25.12. It is never installed or executed
when the application starts, and is not distributed in the application.

`dist/` is the complete redistributable bridge. All local source-module paths
remain intact (including service-runner, the desktop probe and DSH plugin).
Third-party JavaScript is bundled into shared ESM chunks without minification.
YAML remains a real package because provider discovery uses `createRequire`.
Optional ws native accelerators are not shipped; the tested JavaScript fallback
is used. No DSH runtime or model is included or launched by the build.

The distribution manifest records every output SHA-256 (except its own file),
the complete input-source map, component lock, bundler lock/version and all
96 dependency license entries. The adapter hashes are regenerated *after*
bundling. Consumers must validate the exact file set, not merely look for
package.json files. These checks detect stale/corrupt artifacts; they do not
replace release signatures or establish provenance against a malicious author.

Build and synthetic verification from the repository root:

```powershell
npm ci --prefix components/dsh-bridge --ignore-scripts --omit=dev
npm ci --prefix components/dsh-bridge/tools --ignore-scripts
node components/dsh-bridge/build.mjs --bundle
node --test test/dsh-bundle-integrity.test.mjs
node test/dsh-bundle-runtime.mjs
node test/dsh-bundle-stdio.mjs
node test/dsh-bundle-providers.mjs
```

Runtime fixtures use only temporary configuration and loopback mock servers.
They cover tool discovery/dispatch/schema failures, HTTP security, stdio proxy
metadata and framing, ws multiplexing and YAML loading. They do not validate
real provider inference, daemon autostart or real-user DSH task lifecycles.
The integrity test creates a temporary directory junction/symlink; restricted
sandboxes must run that test in an environment that permits creating links.
