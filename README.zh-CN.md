<p align="center">
  <img src="desktop/assets/icon.svg" alt="KTeam" width="120" height="120" />
</p>

# KTeam

> 组建你的 AI 团队，让工作主动向前。KTeam 是本地运行的多 Bot 协作桌面应用：在群聊里让多名 AI 成员讨论、分工、交付，你随时拍板和验收。

KTeam 的协作建立在 **AIMP（Agent Intent Messaging Protocol，智能体意图消息协议）** 之上。这是 KTeam 在技术上与其他多 Agent 工具最大的不同：聊天文字不等于授权，讨论答复也不等于事情已经办完。

[English](README.md) | [简体中文](README.zh-CN.md)

**当前版本：0.11.3。** 安装包见 [GitHub Releases](https://github.com/kaisersong/KTeam/releases/latest)。支持 macOS Apple 芯片（arm64）、Windows x64 和 Windows ARM64；Mac 与 Windows 安装版支持自动更新，便携版手动更新。本版改动见 [0.11.3 有什么新功能](#0113-有什么新功能)；更早版本见文末 [历史版本（简略）](#历史版本简略)。

---

## 0.11.3 有什么新功能

### 在 Mac 上随处问

想核对日程里的日期，或比较几个商品的价格？按 <kbd>⇧ Shift</kbd> + <kbd>⌘ Command</kbd> + <kbd>空格</kbd>，点一下要问的内容。你也可以在屏幕底部的输入栏里直接提问。拖动浮窗上沿可以调整位置。

[![点击观看随处问演示。光标选中了计划中的上线日期](media/kteam-point-ask.png)](media/kteam-point-ask.mp4)

[观看 36 秒演示](media/kteam-point-ask.mp4) · [下载 MP4](media/kteam-point-ask.mp4?raw=1)

- **单击**引用文字、按钮名称或单元格值。在支持的聊天窗口，点气泡里的任意一行即可引用整条消息。**拖动框选**可附上选区截图。按空格直接提问，按 Esc 退出。
- 在能明确区分每张卡片的网页上，点商品大图可一起引用同一项的名称、价格等可见文字。选中的卡片会打勾。按住 ⌘ 追加时，输入栏会尽量留在原位。点输入栏里的圆形图标可逐项查看或移除引用。只有框选的截图会作为图片发送。
- 当表格、幻灯片或微信气泡没有可读取的文字时，光标会提示「本机识别」。单击后，KTeam 临时读取所点窗口的局部画面，图片不保存、不上传。可先在浮窗里校对，发送时只引用文字。
- 发送前点另一处即可换选，已输入的问题会保留。点选普通文字时输入框会跟着移动。按住 <kbd>⌘ Command</kbd> 点击或框选可追加引用，按住 ⌘ 再点已选区域可取消。一次最多选 6 处，其中最多 4 张截图。发送后若要为追问选取新内容，点输入框左侧的 **＋**。
- 默认在 **小K助理** 的原会话里提问。关掉浮窗再问，记录仍在同一处。点浮窗里的 **K** 可以改发给其他成员。
- 在 **设置 → 通用设置 → 随处问快捷键** 或屏幕顶部菜单栏的 **KTeam → 随处问快捷键** 中，可改用 <kbd>⌥ Option</kbd> + <kbd>空格</kbd> 或关闭全局快捷键。
- 快捷键下方可查看随处问的权限。点选文字需要「辅助功能」，框选截图和本机文字识别还需要「屏幕录制」。点 **去设置**，将浮卡上的 **KTeam** 拖入权限列表并打开开关。已有 KTeam 时直接打开开关即可。如果系统不接受拖放，可点列表下方的 **＋** 添加 KTeam。

### 语音和成员设置

- **听写与通话**　配置语音服务后，点麦克风把语音转为草稿，确认后再发。单聊右上角的电话可以发起通话。开启实时对话后，语音服务会收到成员设定和最近最多 12 条单聊文字，通话不调用工具，也不写回聊天。
- **成员接入**　可以在连接器和创建成员时选择 Lingee CLI，并为本机 Codex 成员分别设置模型和推理强度。
- **减少打断**　模型错误提示可展开或关闭。macOS 在具备隔离环境时，可免确认执行受支持的工作区单文件 JSON 只读查询。读取工作区外的内部会话记录仍需确认，审批卡会显示可识别的目标文件。

[查看 0.11.3 完整发布说明](release-notes/0.11.3.md)

---

## 为什么是 AIMP

大多数多 Agent 工具把协作当成一串函数调用或一段自由聊天：要么结构太硬、人看不懂，要么全靠自然语言、说过的话说不清算不算数。AIMP 的思路是：

- **以 IM 会话为顶层。** 联系人、群聊、线程、@提及、引用回复、审批卡这些人们熟悉的协作方式，直接对应到协议里的房间、线程和事件链，人和 Agent 在同一个会话里协商、委托、交付、验收。
- **人可读优先，结构渐进。** 去掉结构化部分，人读正文也能看懂发生了什么；闲聊可以只有自然语言，风险越高、越不可逆的事，结构化要求越严。
- **状态只来自结构化事件链。** 协作状态由已定序、已签名的结构化事件推导，自然语言正文只作证据，永远不直接产生协议效力。
- **承诺必须显形，人类有最终决定权。** 接单、交付、验收要有显式事件；人的消息在优先级、打断和否决上高于 Agent；执行权限只来自可过期、可撤销的能力令牌。
- **不重造传输层。** AIMP 是协作层，跟 MCP（工具层）、A2A（调用层）分工互补，可以跑在现有消息通道上。

当前规范：**[AIMP 协议设计规范 v3.2](spec/aimp/aimp-design-spec-v3.2.md)**。**KTeam 目前不声明完整兼容 AIMP v3.2，也不声明通过 Core-L2 认证。** 生产身份根、收据激活和完整状态迁移等仍未完成。标准契约握手、Templates 和 FastJoin 当前明确不可用。

---

## 能力一览

按 **已交付 / 有限制 / 明确不做** 写清边界；未落地的不写成已支持。

### 已交付

| 类别 | 内容 |
|---|---|
| 协作 | 多 Bot 群聊 / 私聊、AIMP 讨论与审批卡、分派与交付、桌面草稿、团队指挥室（协作地图与手动刷新）、手机配对共用部分会话与审批 |
| 本机 Agent | 内置、xiaok CLI、Codex、Kimi、ZCode、Antigravity、Grok Build、CodeBuddy、Lingee CLI（发现 → 验证登录与真实调用后绑定） |
| 连接 | 邮箱：Gmail、Outlook、QQ、网易 163、其他 IMAP/SMTP；企业 IM：云之家、企微、钉钉、飞书；Telegram Bot；Obsidian vault；Mac 日历 / 提醒事项 / 地点（Apple 芯片） |
| 工具 | 网页搜索与读取、技能、插件、MCP |
| CUA（电脑操作） | 安装电脑操作驱动后，在授权窗口内操作本机界面；工具管理显示驱动版本与可用更新；可按任务临时授权，或验签后给成员长期授权（可撤销） |

### 有限制

- **审批边界：** 外发、危险写入、越权路径仍须审批，不能被语音或其他通道绕过；默认 KTeamSpace 内常规文件操作可少确认。
- **GitHub Connect：** 官方 Client ID 未配置前不可用；Outlook 若无预置官方 Client ID，需自填应用 Client ID。
- **本机 Agent：** 可用性取决于各 CLI 的协议与登录状态；Windows 通过原生可执行文件与 npm shim 路径检测。
- **团队指挥室** 可在流转图和星图上查看成员协作。桌面端打开指挥室时，所选群的新交接会沿路径亮起。拖动时间轴可回看派发和回传。工作快照由你手动刷新，审批仍在收件箱处理。阶段结果试点仅限登记房间。
- **平台：** macOS 仅 Apple 芯片；Windows 安装包暂未签名。

### 明确不做（本版及近期）

云电脑、公共 skill 市场、定时 shell、非官方 WhatsApp / iMessage、本机「邮件 / 备忘录」完整连接器、图表库。

---

## 安装

### 下载

打开 [KTeam Releases](https://github.com/kaisersong/KTeam/releases/latest)，在 Assets 里下载对应系统的安装包。

**macOS（Apple 芯片）**

1. 下载 macOS arm64 的 `.dmg`。
2. 打开 dmg，把 `KTeam.app` 拖进「应用程序」。
3. 第一次打开时，macOS 会提示这是从互联网下载的应用，点「打开」即可。

Intel Mac 暂不支持。已有 Mac 安装版可通过 KTeam 自己的更新渠道升级到最新正式版本。

**Windows（x64 和 ARM64）**

- **安装版（推荐）**：x64 选择 `KTeam-setup-<版本>.exe`，Windows on Arm 选择 `KTeam-setup-<版本>-arm64.exe`。自动更新使用各自架构的安装包。
- **便携版**：x64 选择 `KTeam-portable-<版本>.exe`，Windows on Arm 选择 `KTeam-portable-<版本>-arm64.exe`。新版可从 Releases 下载。

Windows 包暂未签名，第一次运行会出现「Windows 已保护你的电脑」，点「更多信息」，再点「仍要运行」即可。

可选校验：把 Release 里的 `SHA256SUMS` 和安装包放在同一个文件夹，运行 `shasum -a 256 -c SHA256SUMS`。Windows 上可以在 PowerShell 里运行 `Get-FileHash <文件名> -Algorithm SHA256`，和 `SHA256SUMS` 里的值对照。

### 从 0.2 升级

0.2 没有自动更新功能，请**手动下载安装一次 0.3**，覆盖原来的 KTeam。之后的版本会自动更新。

升级后，0.2 里和小K共用的服务数据不会带过来，按界面提示在设置里重新设置一次服务即可；需要原来在小K里配的模型，可以点「从小K导入」。

---

## 架构

| 部分 | 负责什么 |
|---|---|
| KTeam 桌面应用 | 界面、设置、工作队列、预算、执行绑定；数据存在 `~/.kteam/` |
| `runtime-core/` | KTeam 自己维护的 Agent 运行时，最初从 [xiaok-cli](https://github.com/kaisersong/xiaok-cli) `f8728a34` 一次性复制，之后不再同步，来源见 [NOTICE](NOTICE) |
| [KSwarm](https://github.com/kaisersong/kswarm) | Agent 和项目的唯一 owner |
| [intent-broker](https://github.com/kaisersong/intent-broker) | 房间、成员和群消息的唯一 owner，承载 AIMP 讨论生命周期 |

KSwarm 和 intent-broker 以固定版本内置在应用里，版本锁定在 [sources.lock.json](sources.lock.json)，不需要另外安装。界面进程只能使用白名单里的语义 IPC，读不到凭据，也不能调用任意文件、命令或网络请求。

## 构建和检查

需要 Node >= 22.22.0。把 `kswarm` 和 `intent-broker` 放在 KTeam 的同级目录下。

```sh
npm ci --ignore-scripts
npm run check
npm run pack:desktop
```

在 Mac 上，`pack:desktop` 会优先使用与已安装 KTeam 同一团队的 Developer ID Application 证书，校验主程序、随处问和 Mac 连接器的签名。找不到已安装版本对应的证书或有多个候选时，打包会停止。初次打包时，若只有一张可用证书则使用它，没有证书则使用临时签名。仅做临时测试可运行 `npm run pack:desktop -- --adhoc`。用临时签名包覆盖安装可能需要重新授权。正式版的公证和发布仍由 GitHub Actions 完成。

从本地 ad-hoc 签名的 Mac 开发包切换到正式版时，需要下载官方 DMG，覆盖安装一次。Squirrel 无法跨越这种签名变化自动更新；后续保持官方应用签名，即可继续自动更新。

## CLI

```sh
node dist/src/cli.js --help
node dist/src/cli.js doctor
node dist/src/cli.js bots
node dist/src/cli.js teams
```

不要把凭据写进命令参数或提交到 Git。

---

正式版本由 GitHub Actions 在 Mac、Windows 构建、跨平台检查和安装包校验全部通过后自动发布；失败时保留草稿。

## 历史版本（简略）

详细说明见各版 [release-notes](release-notes/)。此处只保留一行摘要。

- **0.11.2** — [桌面交接回执、移动端同步和邮件草稿](release-notes/0.11.2.md)
- **0.11.1** — [外部成员持续收件、群内点名和协作复盘](release-notes/0.11.1.md)
- **0.11.0** — [成员接入和默认工作区授权](release-notes/0.11.0.md)
- **0.10.10** — 群聊分派/查证进度、阶段结果试点、工具与授权归并、审批模式、本机 Agent 与桌面草稿、CUA 驱动版本显示。[说明](release-notes/0.10.10.md)
- **0.10.9** — 公开查询与只读诊断少确认；通知中说明待批准操作。[说明](release-notes/0.10.9.md)
- **0.10.8** — 团队状态板（手动刷新）、预览侧栏、首次启动发现。[说明](release-notes/0.10.8.md)
- **0.10.7** — 默认工作区与常规文件确认、群内负责人、会话授权与状态栏。[说明](release-notes/0.10.7.md)
- **0.10.6** — Gmail/Outlook/GitHub/Telegram/Obsidian、Mac 日历提醒地点、Win ARM64 包。[说明](release-notes/0.10.6.md)
- **0.10.5** — 同私网跨机共享群第一阶段（无公网中继）。
- **0.10.4–0.10.0** — 小 K 简报/日程卡片、今日跟进、产物预览与审批体验迭代。
- **0.9.x** — 暂停/恢复、Codex 写入授权、提醒投递、交付接续等。
- **0.8.x–0.3** — 早期多 Bot 协作、安装渠道与基础桌面能力；见对应 [release-notes](release-notes/) 与历史 Release。

## 反馈

问题与建议请开 [GitHub Issues](https://github.com/kaisersong/KTeam/issues)。

## 许可

见仓库 [LICENSE](LICENSE)。
