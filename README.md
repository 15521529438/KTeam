<p align="center">
  <img src="desktop/assets/icon.svg" alt="KTeam" width="120" height="120" />
</p>

# KTeam

> Build your AI team and keep work moving. KTeam is a locally running multi-bot collaboration desktop app: several AI members discuss, divide work, and deliver in group chat while you decide and accept.

Collaboration runs on **AIMP (Agent Intent Messaging Protocol)**. Chat text is not authorization, and a reply in discussion is not proof that work is done.

[English](README.md) | [简体中文](README.zh-CN.md)

**Current version: 0.11.3.** Installers: [GitHub Releases](https://github.com/kaisersong/KTeam/releases/latest). Supports macOS Apple silicon (arm64), Windows x64, and Windows ARM64. Mac and Windows installers support auto-update; portable builds update manually. See [What's new in 0.11.3](#whats-new-in-0113) below. Earlier releases are summarized under [Earlier versions (brief)](#earlier-versions-brief).

---

## What's new in 0.11.3

### Ask about anything on your Mac

Checking a date in a calendar or comparing prices? Press <kbd>⇧ Shift</kbd> + <kbd>⌘ Command</kbd> + <kbd>Space</kbd> and click what you want to ask about. You can also type a question directly into the bar near the bottom of the screen. Drag the top edge to move the panel.

[![Watch the demo. The KTeam pointer highlights a launch date in a project plan.](media/kteam-point-ask.png)](media/kteam-point-ask.mp4)

[Watch the 36-second demo](media/kteam-point-ask.mp4) · [Download the MP4](media/kteam-point-ask.mp4?raw=1)

- **Click** to quote text, a button label or a cell value. In supported chats, click any line in a bubble to quote the whole message. **Drag** to attach a screenshot of a region. Press Space to ask without a selection or Esc to exit.
- On web pages that expose separate listings, click a product photo to quote the visible name, price and other text from that listing. A checkmark appears on the card. The input bar stays in place when possible as you Command-click more items. Click the circular icons in the bar to review or remove individual selections. Only regions you drag to capture are sent as images.
- When a spreadsheet, slide or WeChat bubble exposes no readable text, the cursor shows “本机识别”. Only after you click, KTeam reads a small area of that window on your Mac. The image is never saved or uploaded. Review or edit the recognized text before sending it as a quote.
- Before sending, click another item to replace the selection without losing your draft. The panel follows you when you select ordinary text. Hold <kbd>⌘ Command</kbd> while clicking or dragging to add another selection. Command-click a selected area to remove it. Include up to six selections, with at most four screenshots. Click **+** to select new material for a follow-up.
- Questions go to your existing **小K** assistant conversation by default, even after you close and reopen the panel. Click **K** in the panel to choose another member.
- Open **设置 → 通用设置 → 随处问快捷键** in Settings or **KTeam → 随处问快捷键** in the macOS menu bar to switch to <kbd>⌥ Option</kbd> + <kbd>Space</kbd> or disable the global shortcut.
- Check permissions below the shortcut. Quoting text requires Accessibility access. On-device recognition and region capture also require Screen Recording permission. Click **去设置**, drag **KTeam** from the floating card into the permission list and turn it on. If KTeam is already listed, just turn on its switch. If the list does not accept drops, click **+** to add KTeam.

### Voice and member settings

- **Dictation and calls.** Configure a speech service, then use the microphone to dictate a draft for review. The phone button starts a one-on-one call. In real-time mode the speech provider receives the member instructions and up to 12 recent direct messages. Calls in this mode do not use tools or write to the chat.
- **Member setup.** Connect Lingee CLI from Connectors or when creating a member. Set the model and reasoning effort separately for each local Codex member.
- **Fewer interruptions.** Expand or dismiss model errors. On macOS with isolation available, supported read-only queries on a single workspace JSON file can run without confirmation. Access to internal session records outside the workspace still needs approval. The card shows the target file when identifiable.

[Full 0.11.3 release notes](release-notes/0.11.3.md)

---

## Why AIMP

Most multi-agent tools treat collaboration as either rigid function calls or free-form chat. AIMP takes another path:

- **IM sessions as the top level.** Contacts, rooms, threads, mentions, quote-replies, and approval cards map to rooms, threads, and event chains so people and agents negotiate, delegate, deliver, and accept in one conversation.
- **Human-readable first, structure when risk rises.** Strip the structure and people can still read what happened; irreversible work requires stricter structure.
- **State only from the structured event chain.** Natural-language body is evidence, never protocol authority by itself.
- **Commitments are explicit; humans decide.** Accept, deliver, and accept-done need explicit events; people outrank agents on priority, interrupt, and veto; execution rights come only from expirable, revocable capability tokens.
- **No new transport.** AIMP complements MCP (tools) and A2A (calls) on existing channels.

Reference: **[AIMP Design Specification v3.2](spec/aimp/aimp-design-spec-v3.2.md)** (Chinese original). **KTeam does not yet claim full AIMP v3.2 compliance or Core-L2 certification.** Production identity root, receipt activation, and complete state transitions remain unfinished. Standard session negotiation, Templates, and FastJoin are unavailable.

---

## Capabilities

Boundaries in three buckets: **shipped / limited / explicitly out**. Undelivered items are never listed as supported.

### Shipped

| Category | Contents |
|---|---|
| Collaboration | Multi-bot group chat / DMs, AIMP discussion and approval cards, dispatch and delivery, desktop drafts, Team Command Room (collaboration map and manual refresh), phone pairing for shared session/approval flows |
| Local agents | Built-in, xiaok CLI, Codex, Kimi, ZCode, Antigravity, Grok Build, CodeBuddy, Lingee CLI (discover → bind only after login and a real call succeed) |
| Connectors | Mail: Gmail, Outlook, QQ, NetEase 163, other IMAP/SMTP; enterprise IM: Yunzhijia, WeCom, DingTalk, Feishu; Telegram Bot; Obsidian vault; Mac calendar / reminders / places (Apple silicon) |
| Tools | Web search and read, skills, plugins, MCP |
| CUA (computer use) | After the computer-use driver is installed, operate the local UI inside authorized windows; tools page shows driver version and updates; task-scoped grants or long-lived member grants after signature checks (revocable) |

### Limited

- **Approval boundary:** Outbound, dangerous writes, and out-of-scope paths still need approval and cannot be bypassed by voice or any other channel; ordinary files inside the default KTeamSpace can skip repeat confirms.
- **GitHub Connect:** Unavailable until the official Client ID is configured; if Outlook has no preconfigured official Client ID, enter your own app Client ID.
- **Local agents:** Depend on each CLI’s protocol and login state; Windows discovery uses native executables and npm shim paths.
- **Team Command Room** maps team activity. On desktop, new handoffs light up in the selected group while the room is open. Switch between the flow and star views or scrub the timeline to replay assignments and returns. Refresh the work snapshot manually and handle approvals in the inbox. Staged delivery is available in pilot rooms.
- **Platforms:** macOS is Apple silicon only; Windows packages are unsigned for now.

### Explicitly out (this release and near term)

Cloud desktops, a public skill marketplace, scheduled shell jobs, unofficial WhatsApp / iMessage, full local Mail / Notes connectors, and a chart library.

---

## Install

### Download

Open [KTeam Releases](https://github.com/kaisersong/KTeam/releases/latest) and download the installer for your OS from Assets.

**macOS (Apple silicon)**

1. Download the macOS arm64 `.dmg`.
2. Open the dmg and drag `KTeam.app` into Applications.
3. On first launch, macOS may warn that the app was downloaded from the internet—choose Open.

Intel Macs are not supported. Existing Mac installers can upgrade through KTeam’s update channel.

**Windows (x64 and ARM64)**

- **Installer (recommended):** x64 `KTeam-setup-<version>.exe`, Windows on Arm `KTeam-setup-<version>-arm64.exe`. Auto-update uses the matching architecture package.
- **Portable:** x64 `KTeam-portable-<version>.exe`, Windows on Arm `KTeam-portable-<version>-arm64.exe`. Download newer builds from Releases.

Windows packages are unsigned for now. On first run, choose More info → Run anyway.

Optional check: place `SHA256SUMS` next to the package and run `shasum -a 256 -c SHA256SUMS`. On Windows PowerShell: `Get-FileHash <file> -Algorithm SHA256` and compare with `SHA256SUMS`.

### Upgrading from 0.2

0.2 has no auto-update. **Manually install 0.3 once**, then later versions can auto-update.

Service data shared with XiaoK in 0.2 does not migrate; reconfigure services in Settings. To reuse models configured in XiaoK, use “Import from XiaoK.”

---

## Architecture

| Piece | Role |
|---|---|
| KTeam desktop app | UI, settings, work queue, budget, execution binding; data under `~/.kteam/` |
| `runtime-core/` | KTeam-owned agent runtime, one-time copy from [xiaok-cli](https://github.com/kaisersong/xiaok-cli) `f8728a34`, then independent; see [NOTICE](NOTICE) |
| [KSwarm](https://github.com/kaisersong/kswarm) | Sole owner of agents and projects |
| [intent-broker](https://github.com/kaisersong/intent-broker) | Sole owner of rooms, members, and group messages; hosts the AIMP discussion lifecycle |

KSwarm and intent-broker are vendored at versions locked in [sources.lock.json](sources.lock.json). The UI process only uses allowlisted semantic IPC—no credential access and no arbitrary file, shell, or network calls.

## Build and Check

Requires Node >= 22.22.0. Place `kswarm` and `intent-broker` as siblings of the KTeam checkout.

```sh
npm ci --ignore-scripts
npm run check
npm run pack:desktop
```

On macOS, `pack:desktop` uses a Developer ID Application certificate from the same team as the installed KTeam and checks the signatures of the app, the point helper and the Mac connector. Packaging stops if that team’s certificate is missing or ambiguous. For a first build it uses the sole available Developer ID Application certificate, or an ad-hoc signature if none is available. For temporary testing, run `npm run pack:desktop -- --adhoc`. Installing an ad-hoc build can reset macOS permissions. GitHub Actions handles notarization and publication of official builds.

When switching from a local ad-hoc Mac build to an official build, download the official DMG and overwrite once. Squirrel cannot auto-update across that signing change; keep official signing afterward for auto-update.

## CLI

```sh
node dist/src/cli.js --help
node dist/src/cli.js doctor
node dist/src/cli.js bots
node dist/src/cli.js teams
```

Never put credentials in CLI args or commit them to Git.

---

Official releases publish automatically after GitHub Actions passes Mac/Windows builds, cross-platform checks, and installer verification; failures stay as drafts.

## Earlier versions (brief)

Details live under [release-notes](release-notes/). One-line summaries only:

- **0.11.2** — [Desktop handoff receipts, mobile sync and mail drafts](release-notes/0.11.2.md)
- **0.11.1** — [Continuous inbox delivery, group mentions and collaboration reviews](release-notes/0.11.1.md)
- **0.11.0** — [Member setup and default workspace permissions](release-notes/0.11.0.md)
- **0.10.10** — Group dispatch/verification progress, staged-delivery pilot, tools/auth consolidation, approval modes, local agents & desktop drafts, CUA driver version. [Notes](release-notes/0.10.10.md)
- **0.10.9** — Fewer confirms for public queries and read-only diagnostics; approval context in notifications. [Notes](release-notes/0.10.9.md)
- **0.10.8** — Team status board (manual refresh), preview sidebar, first-run discovery. [Notes](release-notes/0.10.8.md)
- **0.10.7** — Default workspace file confirms, in-group owners, session auth and status bar. [Notes](release-notes/0.10.7.md)
- **0.10.6** — Gmail/Outlook/GitHub/Telegram/Obsidian, Mac calendar/reminders/places, Win ARM64 packages. [Notes](release-notes/0.10.6.md)
- **0.10.5** — First phase of same-LAN cross-machine shared rooms (no public relay).
- **0.10.4–0.10.0** — XiaoK brief/calendar cards, follow-ups, artifact preview and approval UX.
- **0.9.x** — Pause/resume, Codex write grants, reminder delivery, delivery continuation.
- **0.8.x–0.3** — Early multi-bot collaboration and desktop basics; see [release-notes](release-notes/) and historical Releases.

## Feedback

Issues and ideas: [GitHub Issues](https://github.com/kaisersong/KTeam/issues).

## License

See [LICENSE](LICENSE).
