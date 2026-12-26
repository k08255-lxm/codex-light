# 码舱 CodeCang

码舱（原 Codex Light）提供 Windows 桌面客户端和 Android 远程客户端。新对话可以选择 Codex 或 DeepSeek Harness（DSH）作为主引擎。

仓库地址、安装包文件名、Windows 更新身份、Android 包名及已有数据目录保持兼容，不需要因名称变化重新登录或迁移个人配置。详见 [品牌与兼容标识](docs/BRANDING.md)。

Windows 客户端采用 WinForms + WebView2。使用 Codex 时，通过官方 CLI 的 app-server 协议复用已有登录和配置。码舱是独立的第三方客户端。

## WSL 运行环境

首次引导和打开「连接与运行」时会自动检测正在运行的 WSL 发行版，不会主动唤醒已停止的发行版，也不会切换已选引擎。发行版未运行，或 Codex 依赖登录脚本才能找到时，可点「检测 WSL」。选好 Linux Codex 后保存并重启，账户和数据按运行环境隔离。

Linux Codex 与 DSH 的安装条件、操作步骤和限制见 [WSL 说明](docs/WSL.md)。

## 界面预览

以下界面使用演示对话和用量数据。手机截图采用 Android 竖屏模拟，实际尺寸为 1220 × 2656 像素。

**在首页选择主引擎。** 侧栏分别显示 Codex 和 DSH 的项目与对话。点另一种引擎的项目页签可回到上次打开的对话，标题旁会标明主引擎。两种引擎可以互相委派子代理。

![首页主引擎选择，Codex 和 DSH 两个选项分别说明可委派的子代理](docs/assets/main-engine.png)

**在电脑和手机上继续同一段对话。** 对话中可以查看答复、折叠的操作记录和本轮文件变更。

![电脑端：顶部导航、项目侧栏、对话与文件变更](docs/assets/conversation-demo.png)

<img src="docs/assets/narrow-layout-demo.png" alt="Android 上运行中的对话，附件、模型选择、排队、停止与发送位于同一行" width="407">

<details>
<summary>查看子代理任务、用量统计和设置界面</summary>

**按轮查看子代理任务。** 同一个子代理后续收到的任务有各自的状态记录，可以从主对话打开详情。

![主对话列出路线助手的两轮任务，右侧按轮展示主代理交代的任务和回复](docs/assets/subagent-runs.png)

**按引擎查看用量。** 「用量与性能」可以筛选全部、Codex 或 DSH 请求；单轮答复也可以单独查看 Token 用量和参考费用。

![用量与性能总览，包含 Codex 和 DSH 请求、供应商、缓存命中率和首字耗时](docs/assets/engine-statistics.png)

![单轮回答的 Token 用量、缓存命中和参考费用](docs/assets/turn-usage.png)

**在电脑上配置 DSH，在手机上检查连接。** 桌面设置提供默认模型、子代理权限和审批方式；已配对的手机可查看电脑报告的 MCP 状态。

![桌面 DSH 设置中的连接状态、默认模型和子代理权限](docs/assets/dsh-settings.png)

<img src="docs/assets/dsh-settings-mobile.png" alt="Android 远程端检查 DSH 与 MCP 连接" width="407">

**设置外观、远程访问和运行引擎。** Windows 桌面端可以选择伙伴、管理局域网与公网访问，以及检查引擎更新。

![Windows 外观设置中的奶龙和水豚噜噜选择卡](docs/assets/desktop-companion-settings.png)

![远程控制设置中同时开启的局域网和公网访问](docs/assets/remote-access.png)

![首次进入工作区时选择明暗模式和界面风格](docs/assets/first-theme.png)

![引擎管理页显示已安装版本、当前使用的引擎和下次启动的来源](docs/assets/engine-updates.png)

</details>

## 已实现的主要功能

- 会话：创建时选择 Codex 或 DSH 主引擎。支持历史浏览、流式回复、停止、重命名、归档与分支；运行中可补充或排队。
- 项目与窗口：可拖动侧栏、项目菜单、系统文件夹选择、原生标题栏与托盘；过程操作可折叠。
- 模型：新对话记住选择的模型和思考强度，Fast 开启时在模型名旁显示闪电。支持运行中更改的引擎可将新设置用于本轮后续步骤，旧引擎从下一轮生效。
- 审批：命令、文件、基本表单及权限由用户确认；根据原生请求支持一次、对话或指定规则授权。
- 子代理：在主对话查看 Codex 与 DSH 子代理的活动，按轮区分同一子代理的多次任务。打开详情可查看任务说明、公开回复与工具操作，文件修改汇入对应回合。同轮有四个及以上子代理时，正文用一行显示人数和状态。
- 插件：优先显示已安装插件，也可浏览目录。支持确认后安装、卸载，以及在当前引擎允许时启用或停用。停用不会卸载插件，也不会撤销已有授权。
- Windows 原生版默认启用电脑控制。首次启动时，码舱在后台安装 Windows-MCP 和专用 Python 环境，安装完成后自动连接。整个过程无需打开 ChatGPT 或 Codex 官方桌面应用。「设置 → 引擎管理 → 电脑控制」可安装、重试或关闭此功能。
- Windows-MCP 开始操作时直接显示蓝色屏幕边光、顶部横幅和光标旁的 AI 标记。大幅移动物理鼠标或按 **Ctrl + Alt + Shift + Backspace** 可拿回控制权。提示层可能不会出现在截图或录屏中。
- 技能：在设置 → Codex → 技能中管理启用状态；本机桌面连接原生 Codex 时，可选择包含顶层 `SKILL.md` 的技能文件夹，确认后复制到个人技能目录。导入保留原文件，不覆盖现有技能，不执行包内内容；暂不支持 WSL、远程端或压缩包。
- 在本机的「设置 → 供应商」可切换 ChatGPT 账号或兼容 Responses API 的服务，也可恢复 Codex 本机设置。官方账号显示套餐、剩余额度、重置时间和重置卡数量。账号登录记录提供订阅有效期时，展开日期可查看本期起止和记录更新时间。添加账号支持网页登录、设备码、单个或多个认证文件，以及粘贴认证 JSON。可复制登录链接，或使用已保存官方账号旁的下载按钮单独导出该账号的认证 JSON。导出文件包含明文登录凭据，请私下保管。退出官方客户端可能使服务端会话失效，必要时需重新登录。
- 自定义API 有密钥时可在供应商列表查询余额。当前 API 的余额会显示在侧栏和用量页，支持 DeepSeek、Moonshot、SiliconFlow、OpenRouter 和部分兼容 Sub2API、New API 或 credit_grants 的服务。不同站点的计价比例可能不同，New API 使用每美元 500000 单位的常见换算。
- 自定义API 在列表、添加或编辑时均可测试连接。可仅读取模型列表，或指定模型发送一条简短的 Responses 请求，按供应商规则计费。在官方账号卡片点击「刷新额度」，可查看该账号各额度窗口的剩余比例和重置时间。
- 官方账号使用 Codex 原生模型目录。自定义API 可自动读取接口的模型列表，按模型 ID 匹配能力，也可手动添加。编辑模型时可以调整显示名称、思考档位和默认强度、识图能力及上下文窗口。菜单首项是默认模型，手工修正的字段会在后续刷新时保留。
- 在「设置 → 供应商」的「添加账号」中可以导入 Codex 或 CLIProxyAPI 认证 JSON。「码舱供应商备份」可导出和恢复全部已保存的供应商。Windows 本机供应商凭据库使用当前用户的 DPAPI 加密，导出的 JSON 包含明文登录凭据和 API 密钥，请妥善保存。
- 自定义 API 的「连接 → 自动审批模型」默认沿用 Codex 的选择。启用「帮我批准」时，可以使用该供应商模型菜单中的一个模型进行审批。
- 支持持续思考的模型在强度滑块末尾显示 ∞。点击或向右拉过最高档并按住一秒进入持续模式，再点一次可返回之前的强度。支持音频输入的 Codex 模型可通过文件按钮直接接收 WAV、MP3、M4A、OGG 和音频 WebM。当前引擎只接收视频文件的路径。
- 对话右上角的「侧边聊天」可独立提问。已有 Codex 对话会带入上下文，草稿和 DSH 页面打开独立的临时 Codex 对话。侧聊内容不会写回主对话。
- Windows 桌面端可在右上角打开「浏览器」，输入网址后点「选元素」将页面元素信息加入草稿。使用 Codex 0.177 及以上版本新建的桌面对话可请求查看网页截图和布局。确认后，模型可打开本机开发地址或查看当前预览。关闭预览或切换对话可停止共享。
- 账户与用量支持重置额度卡，以及按模型或供应商筛选。用量页先显示已保存的观测数据，再从本地日志补全。日志索引可跨重启复用，只重读新增或发生变化的文件。OpenAI Fast 和 Ultrafast 请求按已记录的速度档和公开 API 单价估算，缺少档位的历史记录使用基础参考价。「本次对话用量」汇总主对话与可归属的子代理，明细列出计量覆盖情况。上下文窗口只计算当前线程，回合平均输出 tok/s 包含思考、工具与等待。
- 一条消息最多附 5 个图片或文件。Windows 桌面端选择或拖入本机普通文件时直接引用原路径，可添加大于 20 MiB 的文件。浏览器和 Android 端将普通文件传到电脑暂存，暂存区共享 200 MiB。已发送和历史消息中的文件卡片会显示原名和大小。图片可放大预览，每张上限 6 MiB，每条合计 20 MiB。附件不会自动执行或解包，可执行程序与脚本不接受。
- 在图片预览中按住 Ctrl 滚动滚轮，可以围绕指针缩放图片。Ctrl＋0 恢复图片原尺寸。Windows 预览顶部提供「在资源管理器中显示」和「用默认应用打开」。右击图片可以复制或另存原图。
- 设置：五项受支持配置的确认更新、版本冲突检查及本机偏好保存。
- 远程访问：管理官方远控和设备配对，也可通过可信局域网、自备的 frp、Cloudflare 命名隧道或自己的 Linux 服务器连接电脑。
- 外观与提醒：深色/浅色/系统外观、文字大小、减少动画、应用内提醒与快捷键清单。
- Windows 桌面伙伴可在「设置 → 外观」选择奶龙或水豚噜噜。拖动大小滑块，每格 1%，可在 50% 到 200% 之间实时预览，也可以切换「桌面伙伴始终置顶」。拖动角色可换位置，重启会恢复位置、大小和置顶偏好。收进托盘后也能看到思考、执行命令、子代理协作、待答提问和额度状态。连续待机一分钟后，奶龙会坐着歪头睡觉，噜噜会趴在沙发上休息。单击奶龙会随机托腮卖萌或挥爪招手，双击可打开码舱。右击可查看运行中的对话、子代理数量或调整大小。
- 伙伴概览中的每个对话名称都可以点击。从托盘或最小化状态点开某一条，会恢复主窗口并打开那条对话。

## 安装与依赖

### Android 客户端

Android 客户端通过 WebView 使用电脑上的 Codex CLI。需要 Android 7.0（API 24）及以上、可用的系统 WebView，以及正在运行码舱的电脑。同一可信局域网可直接使用桌面端的「局域网访问」。外网连接需要在电脑端开启「公网访问」并配置固定 HTTPS 域名。仅支持私网 HTTP 的旧版 Android 客户端可继续使用局域网，外网配对可改用手机浏览器。

APK 获取、安装与升级、配对和 Windows 源码构建步骤见 [Android 客户端说明](android/README.md)。预构建 APK 随本仓库的 [Releases](https://github.com/k08255-lxm/codex-light/releases) 提供；请核对版本、来源及同一发布的 `SHA256SUMS.txt`。当前没有 GitHub Actions APK 自动构建工作流。

### 从外网连接电脑

1. 在电脑端打开**设置 → 远程控制 → 配置公网访问**。选择连接方式并填写 HTTPS 地址。自建服务器点击**连接服务器**，Cloudflare 或 frp 点击**开启公网入口**。本机端口默认为 `49321`，可在「端口与访问管理」调整。
2. 按下方任选一种方式，将该域名转发到同一台电脑的 **`http://127.0.0.1:49321`**。此地址是专供手机使用的回源端口。桌面窗口使用的管理端口应留在本机。码舱使用请求的 `Host` 校验域名，有非默认公网端口时也要保留端口。HTTPS 由公网入口提供。
3. 在电脑端点击**二维码配对**，用支持 HTTPS 配对的 Android 客户端扫码，或用手机浏览器打开配对链接。链接两分钟有效，只能兑换一次。可切到手机移动网络打开一个已有对话，确认能持续收到电脑端的更新。

Windows 桌面端会记住公网地址、本机端口和连接方式。退出时连接会断开，下次启动或升级后会自动恢复上次开启的入口，已配对的手机可以继续连接。使用自建服务器时，码舱也会重新连接上次启用的 SSH 中继。手动关闭公网入口会取消自动恢复并撤销公网配对；只断开中继会保留配对。

公网设备可操作当前工作区，包括文件、终端和任务批准。请只向可信设备发放配对链接，并选择你信任的 HTTPS 终结服务，它可以读取转发的通信。点击**轮换公网令牌**可撤销此电脑的全部公网配对和现有连接。局域网有独立的令牌。

每台电脑首次使用时生成独立的远控 ID，保存在当前用户的码舱数据目录。常规应用更新、重启和切换 Codex 引擎均沿用该 ID。清除用户数据会生成新 ID，克隆整个数据目录到另一台电脑会复制身份。分别配对同一台电脑的局域网和公网地址后，Android 在建立连接时优先尝试内网，内网不可达时才尝试已配对的公网入口。

#### 使用自己的 Linux 公网服务器

1. 在运行 systemd 的 Debian 或 Ubuntu 服务器上，为这台电脑准备一个域名，设置指向 VPS 的 A 或 AAAA 记录。只有 AAAA 记录时，手机和电脑都需能访问该 IPv6 地址。
2. 在「设置 → 远程控制 → 配置公网访问」选择「自己的 Linux 服务器」并填写域名。首次配置展开「首次使用？配置 Linux 服务器」，点击「获取安装命令」，在服务器上以 root 身份执行。命令会校验当前版本脚本的 SHA-256。也可下载此电脑专用的脚本，上传到服务器后运行 `bash ./codecang-relay-setup.sh`。已注册的服务器可直接进行连接。
3. 只填域名时，脚本优先使用 443。已有网站占用 443 时，脚本会另选空闲端口；已验证的旧入口和已分配的端口会继续使用。也可明确填写其他端口，或勾选「首次安装时始终选择空闲公网端口」。请在云安全组和 VPS 防火墙放行脚本输出的 HTTPS 和 SSH 两个 TCP 端口。
4. 把脚本输出的完整「桌面公网地址」填入「公网地址」，保留域名后的端口号，然后点击「连接服务器」。已开启的入口可直接更换地址，更换后需要重新配对公网设备。看到「公网已连接 · 已验证到这台电脑」后即可扫码。第二台电脑使用另一个子域名和它自己的安装命令。

已有网站时，安装器会识别宿主机上监听的 Nginx 或 Caddy，单独为码舱接入新端口。Nginx 使用覆盖该域名的有效证书，在已加载的 `conf.d` 或 `sites-enabled` 创建独立站点；Caddy 使用与运行配置一致的 Caddyfile 导入码舱站点。安装器会通过 HTTPS 核对证书和本机注册，再显示连接提示。云安全组是否放行，以桌面实际连接结果为准。

已运行旧版脚本的用户可以重新执行新版桌面生成的命令。也可在 VPS 下载对应版本的通用 `src/relay-setup.sh` 后，以 root 运行 `bash relay-setup.sh --repair`；有多台注册电脑时在后面加电脑 ID。修复会读取原注册信息和分配的端口。无法自动识别的容器或面板代理会显示原因和 `/etc/codecang-relay/frontends/` 下对应的接入文件。没有现有网站时，码舱可直接提供 HTTPS，独立端口模式使用 TCP 80 验证和续签证书。

生成的回源地址位于 VPS 的 `127.0.0.1`。前置代理采用容器部署时，示例适用于使用宿主机网络的代理。

在桌面点击「断开中继」可断开这条线路，服务器保留注册。下次点击「连接服务器」即可重新连接。如需永久撤销一台电脑，在服务器运行 `sudo /etc/codecang-relay/revoke <电脑ID>`。撤销后该注册的 ID、域名和公钥将保留为已撤销，其他电脑可继续使用。

#### 使用 Cloudflare 命名隧道

在 Cloudflare 控制台的 **Networking → Tunnels** 创建命名隧道，按页面提供的命令在运行码舱的电脑上安装并运行 `cloudflared`。在 **Routes → Add route → Published application** 添加公网主机名 `remote.example.com`，服务地址填 `http://127.0.0.1:49321`，路径留空。如已配置 **HTTP Host Header**，该值须与公网 Host 一致。使用已托管在 Cloudflare 的域名，以便它为此入口提供 DNS 和 HTTPS。临时 `trycloudflare.com` Quick Tunnel 不支持实时对话依赖的 SSE。[命名隧道配置](https://developers.cloudflare.com/tunnel/get-started/) · [Host 设置](https://developers.cloudflare.com/tunnel/reference/origin-parameters/) · [Quick Tunnel 限制](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/#limitations)

#### 使用自建 frp

已有公网服务器和 `frps` 时，可复用现有服务。在运行码舱的电脑上，将以下片段追加到已配置服务器地址和认证信息的 `frpc.toml`，替换公网域名与码舱端口。用 `frpc -c frpc.toml` 启动客户端，已作为服务运行的可用原方式重载配置。保留原始 Host，省略 `hostHeaderRewrite`。[frp HTTP 虚拟主机示例](https://gofrp.org/en/docs/examples/vhost-http/)

```toml
[[proxies]]
name = "codecang"
type = "http"
localIP = "127.0.0.1"
localPort = 49321
customDomains = ["remote.example.com"]
```

公网服务器的 `frps.toml` 需要启用 `vhostHTTPPort`（例如 `8080`），并允许同机 HTTPS 反向代理访问该端口。通过防火墙限制此 HTTP 端口仅供回源。将公网域名解析到这台服务器，配置有效证书，保留 `Host` 并实时转发 `text/event-stream`。使用 Caddy 自动管理证书时，向已有 Caddyfile 添加以下站点并重载，确保域名的 80、443 端口可达。[frps 配置](https://gofrp.org/en/docs/reference/server-configures/) · [Caddy 反向代理及流式响应](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

```caddyfile
remote.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

已有 frp 或 Cloudflare 命名隧道时，连接器和密钥由现有部署管理，码舱负责回源入口、配对和开关。使用码舱生成脚本的自建方案时，桌面端还负责 SSH 连接。

### Windows 桌面客户端

从本仓库 Release 下载 **`CodexLight-Setup-<version>-x64.exe`**（如 `CodexLight-Setup-1.0.4-x64.exe`）即可在 Windows 安装。首次安装所需文件已随安装器一并提供。`full.nupkg` 和 `releases.win.json` 供应用自动更新使用。

0.4.4 起使用 Velopack。已有 Velopack 安装优先使用应用内更新；旧 MSI 安装先经固定的 0.4.4 迁移桥，再按提示更新到新版。首次安装复用兼容运行环境，缺失依赖须确认后才安装；完整应用的安装检查要求 Windows Node.js 22.15+（仅核心后端支持 Node.js 20+），WSL 内的 Node 不替代它。未检测到 Windows Codex CLI 时可选择稍后在应用中配置 WSL 或其他已有引擎。

安装与更新不代表每种电脑环境都已实机验收。共享运行时、项目和用户配置不应当作应用缓存清理；迁移恢复资料须保留。详见 [安装与升级](desktop/INSTALLATION.md)。

### DSH 集成（可选）

安装包默认携带 `components/dsh-bridge` MCP 桥。DSH 本体由用户自行安装，普通 Codex 聊天可以独立使用。已核验 Windows 桌面版 DSH 0.2.2-rc.3、0.2.3-alpha.2 和独立 CLI 0.2.2-rc.5、0.2.3-alpha.2、0.2.3-alpha.3、0.2.3-alpha.4、0.3.0-alpha.1、0.3.0-rc.2。0.2.3-alpha.3 的 Windows Desktop 宿主也已使用官方标签源码和同版 SDK 验证。桌面桥复用 DSH 自带的 Node.js 与 SQLite。WSL 使用 0.2.3-alpha.2 至 alpha.4、0.3.0-alpha.1 或 0.3.0-rc.2 CLI 时，需要 Node 24.x 的 24.22.3 及以上版本，或 Node 26.13.1 及以上版本。0.2.3-alpha.1 npm 包的 Cordis 依赖可能阻止启动，遇到此问题请升级至 alpha.2。码舱主应用仍支持 Node.js 20+。

启动码舱桌面端后，程序会自动检测 DSH 并注册内置桥。在**设置 → DSH 与 MCP**可以查看实际连接状态。DSH 安装在其他位置时，可填写 `DeepSeek Harness.exe` 的绝对路径并点击**连接 DSH**。检测和注册均不发送模型请求。

从可识别的旧 Windows 桌面桥升级时，码舱会等现有任务结束，再迁移任务历史和设置。若两套历史已有独立改动，会保留旧注册及两个数据库。主动停用的桥、自定义 MCP 服务和受其他配置层管理的注册会保留。

只使用 DSH 内置 DeepSeek 时，无需添加第三方 provider。需要额外供应商时，在「设置 → 供应商管理 → DSH」选择配置来源，再编辑供应商。展开每个模型的「模型能力」可配置输入类型、思考档位、上下文和最大输出，在 DSH 默认模型处可以选择默认强度。选中桌面共享配置时，修改也会在 DSH 桌面端生效。

## 使用边界

- 需要完整官方交互的复杂插件审批，请在官方客户端处理。
- 用量覆盖取决于服务返回内容与历史格式，无法确认的数据保持未知。
- 启动后及运行期间自动检查 GitHub 稳定版，发现更新只提示；也可在设置 → 关于手动检查。已有 Velopack 安装核对更新包后，经用户确认并等待任务安全空闲才应用更新；不在启动时静默安装。目前没有代码签名。

## 开发与检查

桌面伴侣的固定模型、参考图和离线制作流程见 [桌面伴侣模型与动作制作](scripts/companion-models/README.md)。

Windows 构建完成后，`npm start` 启动原生窗口，`npm run browser` 才进入浏览器开发模式。`npm test` 运行无模型的 Node 测试。`npm run demo` 是明确标识的本地演示，不调用 Codex 或 DeepSeek。真实使用要求已安装官方 Codex CLI；Windows 从已安装的 npm 与桌面运行引擎中选择可用的新版本，也可显式配置 `CODEX_LIGHT_CODEX` 绝对路径。

应用本体依赖 .NET 10；对外安装入口及首次安装依赖引导目标为 Windows 自带的 .NET Framework 4.8。源码采用 MIT 许可证，第三方组件许可见 [THIRD-PARTY-NOTICES](docs/THIRD-PARTY-NOTICES.md)，技术结构见 [ARCHITECTURE](docs/ARCHITECTURE.md)。

### 从源码运行

需要 Node.js 20+。运行本地浏览器演示无需模型登录：

```powershell
npm run demo -- --browser
```

连接真实 Codex 时，先安装并登录官方 Codex CLI，再执行 `npm run browser`。桌面构建需要 .NET 10 SDK；先执行 `desktop/build.ps1` 生成完整应用 payload，再按 [Velopack 构建说明](desktop/velopack/BUILD.md) 生成当前宿主、更新 worker 和经校验的包，并按 [兼容安装入口说明](desktop/velopack/compat-router/README.md) 生成对外单文件 EXE。`desktop/msi` 与 `desktop/setup` 是历史 MSI 工具链，不是当前版本的常规发布路线。

普通 Codex 聊天与浏览器演示不需要安装 npm 依赖。源码模式需要使用 DSH 桥，或完整检查 DSH 的 YAML 解析能力时，先准备桥的锁定依赖与许可清单；这一步使用 Node.js 22.15+，以满足桥自身的版本要求：

```powershell
npm ci --prefix components/dsh-bridge --ignore-scripts --omit=dev
node components/dsh-bridge/build.mjs
```

`desktop/build.ps1` 会自动完成这两步并将桥及依赖许可打入默认 payload；安装包用户无需执行 npm。

随后运行无模型的 Node 测试：

```powershell
npm test
```

根 `package.json` 没有 npm 依赖，只在项目根目录执行安装不会准备桥的依赖。未准备桥依赖、且本机也没有可用 DSH YAML 解析器时，`npm test` 会跳过真实 YAML 解析器用例；DSH 缺失不会阻止服务启动或普通 Codex 聊天。上面的安装与 `build.mjs` 步骤用于获得完整检查覆盖，并校验桥依赖版本、生成许可清单与哈希元数据。

### 隐私与发布

服务默认只监听本机。Windows 桌面端优先选中已核验的单个专用或域网络地址，确认“开启并记住”即可保存配对，凭据由当前用户的 DPAPI 加密。也可以选择“全部可用局域网地址（仅本次运行）”，在各个私网 IPv4 地址分别生成配对码。启动时或网络暂时中断后，码舱会在后台重试，等原可信网络、地址和端口可用时自动恢复，手机可沿用原配对。手动关闭局域网访问会取消恢复并撤销配对。局域网 HTTP 不加密，仅用于可信网络。桌面管理接口仅在本机开放。

真实模型请求由所选 Codex 引擎及用户配置的提供商处理。不要提交 `.env`、登录信息、会话日志、个人配置、测试截图或本地产物。此项目与 OpenAI 没有隶属关系。
