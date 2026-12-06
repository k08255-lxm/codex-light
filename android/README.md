# 码舱 CodeCang Android 客户端

Android 原生外壳通过 WebView 连接桌面码舱。可以在可信局域网使用私有 IPv4，也可以通过已配置的 frp 或 Cloudflare Tunnel 固定 HTTPS 域名远程使用电脑上的官方 Codex CLI。

## 已实现的功能

- **移动端专属工作台布局**：连接后将原生连接栏融入网页顶栏，利用顶栏显示连接状态与实际可用额度；项目选择行同时容纳审批方式和上下文信息。窄屏使用底部五栏导航（对话、用量、终端、账户、设置），软键盘弹起时自动收起底栏；加载失败和连接管理仍保留原生入口。
- **连接与配对**：支持扫码、粘贴或手动输入。配置固定 HTTPS 域名后，使用电脑生成的 `https://<域名>[:端口]/#pair=<票据>` 或 `/#token=<令牌>` 链接。手机会展示完整目标地址供核对，保留最近八条连接记录。两台电脑使用同一内网地址时，可按历史列表中的电脑 ID 区分；各自的令牌和离线快照独立保存。
- **令牌刷新保持**：桌面端局域网模式默认在提取 `#token` 后清除地址栏片段且不写入 Web Storage；Android 外壳仅对当前已校验的同源目标通过受控桥接回传当前会话令牌，页面刷新后无需重新粘贴链接。
- **非安全上下文与剪贴板兼容**：局域网 HTTP 下浏览器默认隐藏 `[SecureContext]` API（如 `crypto.randomUUID` 与 `navigator.clipboard`）；前端入口模块内置符合 CSP（`script-src 'self'`）的 UUIDv4 生成与原生剪贴板同步校验兜底——当系统或浏览器拒绝剪贴板写入时如实拒绝 Promise，绝不误报“复制成功”。
- **附件与交互适配**：对接 Android 系统文件/图片选择器（`WebChromeClient.onShowFileChooser`，单次结算回调避免启动异常重复取消），支持向当前回合上传最多 5 个图片或路径引用文件；提供连接诊断卡片重试、网页回退与双击返回退出保护。
- **离线界面预览**：未连接电脑时可进入同风格的内置离线预览工作台，不发起网络或模型请求。

## 安全与使用边界

- 局域网 HTTP 通信不加密，仅适用于受信任的家庭或个人局域网。请勿在公共 Wi-Fi 下开启或暴露端口。
- 外壳禁用应用备份（`android:allowBackup="false"`），`MainActivity` 不向外部应用导出（`android:exported="false"`）。
- WebView 导航严格锁定在当前配置的同源（协议、主机和有效端口均一致）（或演示模式下的 `file:///android_asset/`）；对话内容中的外部网页链接统一交由系统浏览器打开，不会在持有原生桥接的 WebView 内加载第三方站点。
- 遵循服务端局域网权限边界：手机端无法调用主程序关闭、运行引擎升级、DSH 连接注册、应用更新及打开本机资源管理器等仅限本机窗口的接口。
- 连接使用 Android 默认网络路由，不因 VPN 已开启就拒绝连接，也不把进程或 socket 强绑到物理 Wi-Fi；局域网绕行由系统与 VPN 配置控制。旧网络指纹不再阻止连接，HTTP 限私有 IPv4，HTTPS 限固定 DNS 域名，使用系统证书和主机名校验。配对、状态探测、后台通知和原生文件下载均拒绝重定向。

## 连接步骤

### 安装与升级

- 最低系统版本为 Android 7.0（API 24），Manifest 的 target SDK 为 34。需要可用的 Android System WebView；不要把 target SDK 当作最低 Android 版本。
- 本版的手机界面改进随电脑端更新生效，已安装的手机无需重新安装 APK。首次安装可从 [Releases](https://github.com/k08255-lxm/codex-light/releases) 下载 `codex-light-android-0.4.35.apk`，versionCode 为 435。
- 将 APK 传到手机，用系统安装器打开；如系统提示，仅为当前使用的文件管理器或浏览器允许安装该来源的应用。安装后即可关闭这项许可。
- 若要核对下载文件，在 Windows 执行 `Get-FileHash .\codex-light-android-0.4.35.apk -Algorithm SHA256`，与同一发布的 `SHA256SUMS.txt` 中对应文件名的条目对比。哈希只校验文件一致性，不能代替对发布者和签名的信任。
- v0.4.22 起的官方 APK 使用新签名。已配对的旧版 App 可继续连接新版电脑。主动从 v0.4.21 或更早的官方 App 迁移到新签名时，需要卸载旧 App、安装新 APK 并重新配对，手机本地保存的连接和设置会被清除。

### 连接电脑

1. 在电脑的远程控制设置中启用局域网访问，或配置指向码舱隧道入口的固定 HTTPS 域名。
2. 局域网模式下，确保手机和电脑在同一可信网络，并允许访问对应端口。隧道模式下，确认手机可访问该固定域名并信任其 TLS 证书。
3. 打开手机连接页，扫描电脑二维码或粘贴连接链接，核对协议、主机和端口后连接。手动输入域名时带上 `https://`，默认端口为 443。

## 从源码构建

构建脚本直接使用 Android SDK Build-Tools 与 JDK 原生工具链（`aapt2`、`javac`、`d8`、`zipalign`、`apksigner`），不依赖 Gradle Wrapper 下载外部构件。

### 环境要求

- Windows PowerShell 5.1+ 或 PowerShell 7+
- JDK 17+（设置 `JAVA_HOME` 或加入 `PATH`）
- Android SDK Platform 36 或更高版本与 Build-Tools 34.0.0+（设置 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT`）

### 执行构建

```powershell
pwsh -File android/build.ps1
```

以上命令使用 PowerShell 7；仅安装 Windows PowerShell 5.1 时，在仓库根目录执行 `powershell -File android/build.ps1`。脚本调用 Windows 的 `.exe`、`.bat` 和 `cmd.exe`，不是 Linux/macOS 构建脚本。SDK/JDK 检测失败时可用 `-SdkDir`、`-JdkHome` 显式传入安装目录。

默认产物输出至 `android/dist/codex-light.apk` 及对应的 `codex-light.apk.sha256`。未通过 `-KeystorePath` 或环境变量 `CODEX_LIGHT_ANDROID_KEYSTORE` 指定签名库时，开发构建使用本地的 `local-debug.keystore`。产物和签名库均由 Git 忽略。

正式构建使用项目内的签名库和别名 `codecang-release`。v0.4.22 发布证书的 SHA-256 指纹为 `f9c11ce4603aa13b502c35261c5c19804f0f89eec3afa7f7b1c303ab17dd4e34`。在创建签名的 Windows 账户下，从仓库根目录执行：

```powershell
$secret = Get-Content -Raw -Encoding utf8 android/signing/release.password.dpapi | ConvertTo-SecureString
$credential = [PSCredential]::new('codecang-release', $secret)
try {
    $password = $credential.GetNetworkCredential().Password
    ./android/build.ps1 -KeystorePath (Resolve-Path android/signing/release.keystore) -KeyAlias codecang-release -KeystorePass $password -KeyPass $password
} finally {
    Remove-Variable password,credential,secret -ErrorAction SilentlyContinue
}
```

口令文件由 Windows DPAPI 保护，依赖创建它的账户和系统。若要迁移到另一台电脑，需同时保管签名库和可在新机器上使用的恢复口令。

## 验证范围与限制

- 当前仓库没有 GitHub Actions APK 构建工作流；上面的脚本是本地构建入口，不代表每次提交都已自动构建或真机验收。
- 贡献者在 PR 中报告了 Android 16 / Redmi K60 的安装、配对、刷新和对话收发验证；这不覆盖所有系统 WebView、输入法、文件选择器或屏幕尺寸。
- 前端回归测试可执行 `node --test test/access.test.mjs`，覆盖令牌引导与剪贴板失败路径；该测试不会安装 APK，也不能替代真机附件选择和键盘遮挡测试。
- Android 专属底部导航仅在原生桥标识存在且网页宽度不超过 760 CSS px 时启用；普通手机浏览器仍使用共享网页响应式布局。DSH、插件的独立侧栏入口在该移动布局中隐藏，不代表电脑上的能力被卸载。
- 键盘避让使用 Android `adjustResize` 和网页 `visualViewport`。网页检测到键盘状态或可用高度不超过 520 CSS px 时会隐藏移动底栏；不同输入法行为仍需真机确认，不能保证所有设备都不遮挡。
- 电脑和 码舱 CodeCang 服务必须保持运行并可达；手机离线预览不连接模型，也不是真实任务执行。局域网 HTTP 流量不加密，请仅在可信网络使用。外网使用固定 HTTPS 域名。

## 源码目录

```text
android/
├── app/src/main/
│   ├── AndroidManifest.xml             # 权限、网络安全配置与 Activity 导出边界
│   ├── assets/web/index.html           # 离线演示模式静态页
│   ├── java/com/codexlight/android/
│   │   ├── ServerConnectActivity.java  # 启动入口：链接粘贴解析与连接历史管理
│   │   ├── MainActivity.java           # WebView 容器、同源校验与错误重试弹层
│   │   ├── AppWebViewClient.java       # 同源导航守卫与外部链接系统浏览器分流
│   │   ├── AppWebChromeClient.java     # 加载进度条与系统文件选择器桥接
│   │   ├── CodexLightBridge.java       # 受同源约束的 JavascriptInterface 桥接
│   │   ├── ServerConfig.java           # 局域网 URL / 令牌解析模型
│   │   └── ServerConfigManager.java    # 本机私有 SharedPreferences 存储
│   └── res/                            # 布局、深色主题、图标与明文局域网配置
└── build.ps1                           # 无 Gradle 原生打包与签名校验脚本
```

## 二维码配对与自动更新

配对后打开「设置 → 关于」即可查看 Android 客户端、配对电脑的版本和更新日志。两端版本不同时，可在「手机端」和「电脑端」之间切换日志。点击「检查更新」可检查 Android 安装包。

在电脑的远程控制设置中选择已启用的访问方式，生成配对二维码。手机连接页选择“扫描电脑二维码”，仅此时申请相机权限；拒绝后仍可粘贴手动链接。二维码由电脑本地生成，手机 ZXing 本地识别，不上传相机画面，不依赖 Google Play 服务。也可用系统相机打开二维码进入纯网页客户端。

二维码含两分钟单次票据，不含长期访问令牌。重新生成、取消、关闭局域网或轮换令牌会撤销票据。手机确认后兑换并连接；HTTP 传输仍未加密，必须在可信网络使用，二维码截图也应视为临时访问凭据。桌面原复制链接流程继续保留。

桌面启动后及每六小时自动检查稳定 Release，发现新版仅提示；设置 → 关于仍可手动检查、下载与确认安装。Android 进入前台自动检查稳定 Release，成功检查间隔六小时。连接页、连接失败或离线页、手机设置均可点击「检查更新」立即检查，无需连接电脑。发现新版时可查看下载进度，待 APK 的 SHA256、包名、版本和签名全部通过核验后，点击「打开系统安装器」并在 Android 中确认安装。首次使用时 Android 可能要求允许码舱安装未知应用。手动检查失败会提示原因，自动检查遇到网络错误会稍后重试。

APK 覆盖升级须保留相同的 applicationId 与签名证书，并增加 versionCode。v0.4.6 已随 Release 提供 APK，versionCode 为 406。v0.4.22 是新签名的首版，迁移方式见「安装与升级」。发布时用 `SHA256SUMS.txt` 核对各项下载资产。

依赖：ZXing core 3.5.3（Apache-2.0）位于 android/libs，构建时离线编译到 DEX；相机仅扫描页使用，离开页面释放。不自动接受系统相机权限。


### 系统返回

Android 普通返回按钮/边缘返回手势先交给桌面服务提供的网页界面：关闭最上层对话框（遵守取消保护）、菜单/模型选择、移动侧栏、活动面板，再返回前一个页面；根页面才使用 WebView 历史和原有两次返回退出提示。API 33+ 使用 `OnBackInvokedCallback` 的完成回调，旧版本走 `onBackPressed`；不实现预测性返回动画。键盘和原生文件选择器仍由系统先处理。

这需要新版 APK 和包含 `CodexLightNavigation` 的新版桌面网页一起使用。旧服务或离线预览没有该入口时保留原来的 WebView/退出回退。纯浏览器访问不改写浏览器的 Back 历史；网页内侧栏按钮仍可关闭抽屉。

验证脚本：`node --test test/back-navigation.test.mjs` 与 `node test/mobile-back-browser.mjs`（需要本地 Playwright / `CHROMIUM_PATH`，只使用 DemoClient）。浏览器测试可验证页面状态，但不能代替 Android 真机的系统返回、键盘和文件选择器验收。


## 保存配对与自动重连

- 打开 App 会尝试一次连接上次成功认证的电脑，可在连接页关闭“打开 App 时连接上次配对的电脑”。打开连接管理页不会立即跳回自动连接。
- 连接过程可用顶部设置/电脑按钮返回连接页取消，旧异步结果不会重新打开会话。临时离线显示重试；返回前台时允许一次重试，401/403 或非法配置停止自动重试并提示重新配对。
- 想在家优先内网、离家使用公网，请用手机分别配对同一台电脑的私有 IPv4 和固定 HTTPS 域名。手机按电脑 ID 各保留最后成功连接的一条内网和一条公网线路，重新配对后会更新对应地址。启动、刷新与重连会优先探测局域网，未能到达或验证该电脑时再使用已配对的 HTTPS 地址和它自己的令牌。手动首次配对始终核对所选地址。没有电脑 ID 的旧连接仍按单条线路处理。
- 手机使用系统默认网络，固定 HTTPS 域名可由系统通过 IPv4 或 IPv6 访问。局域网 HTTP 地址仍限私有 IPv4。
- 已识别的局域网电脑会先收到不带令牌的随机挑战，手机校验证明后才发送该线路的授权。若状态检查返回 401/403 或电脑标识变化，手机会提示重新配对。系统网络切换后会复核当前线路，仍可用的公网页继续运行，下次刷新或重连再选择内网。选路只请求连接状态，消息、审批及附件均由用户操作。
- 地址和端口保持为用户配对时的目标，不扫描局域网、不跟随重定向。地址改变后请重新扫码；局域网模式可开启持久访问以保持端口和令牌。
- 当前令牌及连接历史使用 Android Keystore AES-GCM 加密；旧明文凭据仅在加密成功并保存后移除。密钥不可用时不回退为明文，不发送不可解密凭据，提示重新配对。应用备份继续禁用。
- HTTP 仅支持私有 IPv4，HTTPS 支持固定 DNS 域名与自定义端口；均需有效的 64 位小写十六进制令牌。旧版局域网历史及快照保留，HTTPS 历史、通知和快照按来源隔离。
- 开发检查：`powershell -File test/android-reconnect/run.ps1` 运行宿主 JVM 策略与 HTTP 传输假连接测试。Android APK 编译不能替代真机的 Keystore、生命周期、触摸/返回和断网恢复验收。

## 未连接时查看上次页面

连接中或连接失败时，如该电脑已有保存记录，手机会显示可滚动的只读文字快照和保存时间，保留“重新连接”“更换电脑”入口；真实连接就绪后切回实时页面。快照保存当前已加载的对话、用量或账户内容，不包含图片、未加载历史、输入草稿、设置凭据或终端；离线页面不能发送消息、批准操作或打开网页链接。

连接正常时约每 30 秒及离开页面前尝试更新，空白、未就绪或断线状态不会覆盖上次可用快照。内容最多 10 万字符，按电脑地址与端口隔离，在 Android 应用私有 `noBackup` 目录原子保存，最多保留 8 台电脑；当前访问令牌在写入前脱敏。展示使用独立的无 JavaScript、无原生 bridge、禁止网络和导航的 WebView。原生网页归档不承诺剔除认证元数据，因此这里保存的是受控文字，而非可重新执行的整页资源。

## 任务通知与 Android 实时通知

在手机「设置 → 通知」开启「接收实时任务通知」，Android 13 及以上会申请系统通知权限。授权后会同时开启后台同步。每个主对话使用一张任务卡，最多同时显示三张。卡片显示当前操作，例如「修改文件」或「回复中」。有计划时显示已完成的步骤数、总步数及当前步骤，其余任务按实际完成的工具操作计数。

等待回答或审批时，任务卡会就地更新。开启「提问与审批提醒」后，点卡片可打开对应请求，普通提问可以预览问题文字。尚未由任务卡承接的请求仍可通过独立提醒打开。打开对话里的提问卡，点「忽略」即可跳过这张卡，继续接收其他提问和任务进度。

Android 16 及以上可在「实时通知设置」查看系统授权。任务运行时，设置页会显示系统是否已将该条任务通知提升为实时通知。若「任务状态」通知类别的重要性为最低，可点「系统通知设置」进入该类别调整。实时通知在通知栏、锁屏或状态栏的展示由系统决定。[Android 实时通知](https://developer.android.com/develop/ui/views/notifications/live-update)


如果只想在应用打开时接收任务进度，可单独关闭「后台同步通知」。开启后，应用内的新状态直接更新通知，离开应用后会定期检查已配对电脑。通知栏有停止入口，每次后台会话最长六小时。下次打开同一台已配对电脑会沿用后台开关。离开可访问电脑的网络或进入深度休眠时，同步可能暂停。电脑端需要支持后台通知接口，配对授权仍须有效。

维护入口为 `TaskNotificationController`、`QuestionNotificationController` 和 `MobileNotificationService`。`GET /api/mobile/notification-state` 限有效的手机配对授权，返回任务状态、请求类别及对话路由标识，排除命令、消息、问题正文。后台和网页使用同一通知标识，恢复时既有通知静默同步。可运行 `node --test test/android-task-notifications.test.mjs test/mobile-notification-feed.test.mjs` 验证状态和配对链路。

## APK 发布命名

每个 Release 都附带 APK。Android 有实质代码或资源变化时使用旧客户端兼容的 `codex-light-VERSION.apk`，发布前核查已发布更新器的实际匹配规则。仅确认 Android 除版本外没有实质变化时才使用 `--android-unchanged`，输出 `codex-light-android-VERSION.apk` 且不上传标准名别名。v0.4.7 的配对修复属于实质更新，不能使用静默命名；过去某版仅同步版本的例外不适用于后续功能更新。两种命名都必须保持包 ID、签名兼容和递增 versionCode，并校验内部版本与哈希。

v0.4.9 使用标准 APK 名称，不能沿用 v0.4.8 的 `--android-unchanged` 例外。
