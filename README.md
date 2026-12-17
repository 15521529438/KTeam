<p align="center">
  <img src="desktop/assets/icon.svg" alt="KTeam" width="120" height="120" />
</p>

# KTeam

> Build your AI team and keep work moving. KTeam is a locally running multi-bot collaboration desktop app: several AI members discuss, divide work, and deliver in group chat while you decide and accept.

Collaboration runs on **AIMP (Agent Intent Messaging Protocol)**. Chat text is not authorization, and a reply in discussion is not proof that work is done.

[English](README.md) | [简体中文](README.zh-CN.md)

**Current version 0.14.1** · [Download from GitHub Releases](https://github.com/kaisersong/KTeam/releases/latest) for Apple silicon Macs (arm64), Windows x64 or Windows ARM64. The Mac and Windows installers support automatic updates. Update portable builds manually. See [What's new in 0.14.1](#whats-new-in-0141) or [Earlier versions (brief)](#earlier-versions-brief).

---

## What's new in 0.14.1

### Control one Mac window by voice

Tap and release either <kbd>⌥ Option</kbd> key on its own to open the voice bar at the top of the screen. You can also click the waveform icon in a direct chat or choose **KTeam → Open voice collaboration**. Opening the bar leaves the microphone and screen sharing off.

1. **Set up speech input.** In **Settings → Voice**, add a speech recognition service, select it as the default and enable voice input. Set up the **小K** assistant or open a direct chat with a built-in member. Allow microphone access when macOS asks.
2. **Choose what to do.** To draft text, click the microphone, review the services and confirm. For window control, check the driver under **Settings → Tools → Computer use** and enable **Computer use**, **Window collaboration** and **Continuous collaboration**. Grant KTeam screen recording and accessibility permissions. Choose a built-in member with access to computer use and a model that accepts images.
3. **Check the preview before speaking.** Click the pointer icon (**看屏并操作**), select a window, check the speech service and vision model, and click the checkmark to begin. Ask what status the window shows. Then try a command using the actual button labels, such as “显示边栏，然后隐藏边栏” (show the sidebar, then hide it). A turn can take up to six steps. Review each prompt before clicking **Allow once**.
4. **Interrupt or stop.** Speak up to change the instruction or click the hand icon to interrupt. Click the square to stop listening. An action already issued cannot be undone by stopping. Check the original window if the outcome is unclear. You handle actions such as sending or deleting yourself. An arrow pointing to Send is a visual cue only.

KTeam checks the target control in the same window between steps. For example, when you ask it to show the sidebar and then hide it, KTeam verifies that the sidebar opened before proceeding. When dictating text, check the full text on the approval card before allowing the edit.

**Shortcuts.** Under **Settings → General → Voice collaboration shortcut** or in the **KTeam** menu, choose <kbd>Ctrl</kbd> + <kbd>Space</kbd> alone or select **轻按 ⌥ Option 或 ⌃ 空格** to use either shortcut independently. If Ctrl + Space switches input sources, keep Option or change the binding in **System Settings → Keyboard → Keyboard Shortcuts → Input Sources**. You can disable the global shortcut and still use the icon or menu.

**Privacy.** Microphone mode drafts text without reading the screen. Window control reads the selected window locally while you speak. The configured speech service processes audio, and the selected model may receive screenshots and control descriptions as needed. To share less, click the monitor icon (**选择窗口协作**), pick a window and choose **View once**. Crop or mask the local preview, or choose **Send recognized text only** before confirming the question.

During window control, if the speech connection drops or the final transcript is empty or loses a navigation target, KTeam may submit the same short recording to the same speech service once more. Retrying transcription does not repeat an action.

### Find an app in KTeam Space

Members can use the available computer tools to locate apps and windows. Supported lookups for command locations, exact process names and the basic status of a single process can run without repeated prompts. Your deny and ask rules still apply. Directory access does not grant permission to inspect system connections or window contents.

On Mac, members can extract pages or table data from verified Space files. On Mac and Linux, eligible batches of file renames and recoverable cleanup can run without another prompt. Existing destinations are never overwritten. When a terminal command needs approval, the card identifies the part that triggered the request.

On Mac, a public app-declaration read follows the installed app, including when the Applications entry points at a versioned bundle. If that lookup also lists processes, only the verified declaration is read. Session saves stay in the directory bound to that call.

### Review follow-ups, routine replies and HTML versions

- Open window collaboration from a built-in member’s direct chat and edit the suggested draft. With **Allow additions to personal follow-ups** enabled, choose **Append to existing follow-up**. Check the goal in that chat and review the text before saving. Only you can see the record.
- When a routine updates shared notes, it posts its reply first and cites that reply as the source. If someone edited the notes in the meantime, KTeam keeps their changes and avoids posting the reply again.
- In an HTML **Preview**, choose **Compare side by side** when the conversation has loaded multiple versions of the same page. Choose **Show only this version** to return to a single page.

[Full 0.14.1 release notes](release-notes/0.14.1.md)

## Working in chats and teams

### Start a private follow-up in chat

1. On desktop, open an internal group or member chat you own. Quote a message and type `帮我跟进这件事，周五前确认客户收到月报` (follow up and confirm by Friday that the customer received the monthly report). Without a quote, the composer previews the latest eligible message.
2. Use your send shortcut or click **跟进这件事**. Review the original message, goal and acceptance criteria, set a deadline and confirm. The record is private. To post the text to the chat instead, choose **作为消息发送**.
3. Revisit **Conversation details → My follow-ups**. Add facts from meetings, notes or customer calls. When someone reports back, check each result and record acceptance separately. Due reminders appear in the desktop inbox.

### Open HTML straight from a reply

Click **Preview** to run a self-contained HTML page inside KTeam. This works for member replies, generated files and attachments. **Open page** opens a reply in a separate offline window. You can switch to a static view or download the original file. Browsing a conversation never runs its scripts.

In a Mac direct chat, a local Codex member can read and write its own managed KTeam Space folder. New or updated HTML files with verified write results appear in the conversation. Other members’ folders and custom directories stay outside this grant. Opening a link in chat does not give the member network access.

### Check team progress and reminders

- Filter **Team Command Room** by work in progress, delivered results, blocked work or items needing your attention. Queued tasks show when earlier work is blocking them. Flow and Star views follow the app’s light or dark theme.
- In a group, use `@` to mention a member connected through an external session to see whether they picked up the message. If a reply is late, expand the notice to check the original task. The **小K** assistant rechecks schedules and acknowledged replies before sending reminders.

### Check connections and permissions

- Open **Settings → Connectors → App connectors**. At the top of the page, find all Lingee sessions in one row under **Enterprise connectors**. Switch sessions to check connection status and recent inbox activity.
- On Mac, open the **Messages** connector and follow the link to the required system permission. Choose one member and enable reading and sending separately for that direct chat. Review the recipient and full text before approving each send.
- In a local Codex member’s **Bot settings → Agent**, click **Test connection** to check the selected model. If your account cannot use it, open that member’s model settings from the chat notice. Changing models does not retry the original task.

## Ask about anything on your Mac

Checking a date in a calendar or comparing prices? Press <kbd>⇧ Shift</kbd> + <kbd>⌘ Command</kbd> + <kbd>Space</kbd> and click what you want to ask about. Type next to the selection. Once you send, the panel expands in place for follow-ups. You can also type directly into the bar near the bottom of the screen without selecting anything. Drag the top edge to move the panel.

[![Watch the demo. The KTeam pointer highlights a launch date in a project plan.](media/kteam-point-ask.png)](media/kteam-point-ask.mp4)

[Watch the 36-second demo](media/kteam-point-ask.mp4) · [Download the MP4](media/kteam-point-ask.mp4?raw=1)

- **Click** to quote text, a button label or a cell value. In supported chats, click any line in a bubble to quote the whole message. **Drag** to attach a screenshot of a region. Press Space to ask without a selection or Esc to exit.
- On web pages that expose separate listings, click a product photo to quote the visible name, price and other text from that listing. A checkmark appears on the card. The input bar stays in place when possible as you Command-click more items. Click the circular icons in the bar to review or remove individual selections. Only regions you drag to capture are sent as images.
- When a spreadsheet, slide or WeChat bubble exposes no readable text, the cursor shows “本机识别”. Only after you click, KTeam reads a small area of that window on your Mac. The image is never saved or uploaded. Review or edit the recognized text before sending it as a quote.
- Before sending, click another item to replace the selection without losing your draft. The panel follows you when you select ordinary text. Hold <kbd>⌘ Command</kbd> while clicking or dragging to add another selection. Command-click a selected area to remove it. Include up to six selections, with at most four screenshots. Click **+** to select new material for a follow-up.
- Questions go to your existing **小K** assistant conversation by default, even after you close and reopen the panel. Click **K** in the panel to choose another member.
- Open **设置 → 通用设置 → 随处问快捷键** in Settings or **KTeam → 随处问快捷键** in the macOS menu bar to switch to <kbd>⌥ Option</kbd> + <kbd>Space</kbd> or disable the global shortcut.
- Check permissions below the shortcut. Quoting text requires Accessibility access. On-device recognition and region capture also require Screen Recording permission. Click **去设置**, drag **KTeam** from the floating card into the permission list and turn it on. If KTeam is already listed, just turn on its switch. If the list does not accept drops, click **+** to add KTeam.

---

## Why AIMP

Most multi-agent tools treat collaboration as either rigid function calls or free-form chat. AIMP takes another path:

- **IM sessions as the top level.** Contacts, rooms, threads, mentions, quote-replies, and approval cards map to rooms, threads, and event chains so people and agents negotiate, delegate, deliver, and accept in one conversation.
- **Human-readable first, structure when risk rises.** Strip the structure and people can still read what happened; irreversible work requires stricter structure.
- **State only from the structured event chain.** Natural-language body is evidence, never protocol authority by itself.
- **Commitments are explicit; humans decide.** Accept, deliver, and accept-done need explicit events; people outrank agents on priority, interrupt, and veto; execution rights come only from expirable, revocable capability tokens.
- **No new transport.** AIMP complements MCP (tools) and A2A (calls) on existing channels.

Production uses **[AIMP Design Specification v3.2](spec/aimp/aimp-design-spec-v3.2.md)** with 3.1 compatibility. The envelope keeps `aimp` at `1.0`. The [v3.3 design document](spec/aimp/v3.3/aimp-design-spec-v3.3.md) is available for reference. **KTeam does not yet claim full AIMP v3.2 compliance or Core-L2 certification.** Production identity root, receipt activation, and complete state transitions remain unfinished. Standard session negotiation, Templates, and FastJoin are unavailable.

---

## Capabilities

Boundaries in three buckets: **shipped / limited / explicitly out**. Undelivered items are never listed as supported.

### Shipped

| Category | Contents |
|---|---|
| Collaboration | Multi-bot group chat / DMs, AIMP discussion and approval cards, dispatch and delivery, desktop drafts, private follow-ups, Team Command Room (collaboration map, handoff timeline and manual refresh), routines, phone pairing for shared session/approval flows |
| Local agents | Built-in, xiaok CLI, Codex, Kimi, ZCode, Antigravity, Grok Build, CodeBuddy, Lingee CLI (discover → bind only after login and a real call succeed) |
| Connectors | Mail (Gmail, Outlook, QQ, NetEase 163, other IMAP/SMTP), enterprise connectors (Lingee, Yunzhijia, WeCom, DingTalk, Feishu), Telegram Bot, Obsidian vault, local iMessage (Mac only), Mac calendar / reminders / places (Apple silicon) |
| Tools | Web search and read, skills, plugins, MCP |
| CUA (computer use) | After the computer-use driver is installed, operate the local UI inside authorized windows; tools page shows driver version and updates; task-scoped grants or long-lived member grants after signature checks (revocable) |

### Voice and member settings

- **Dictation and calls.** Configure a speech service, then use the microphone to dictate a draft for review. The phone button starts a one-on-one call. In real-time mode the speech provider receives the member instructions and up to 12 recent direct messages. Calls in this mode do not use tools or write to the chat.
- **Member setup.** Connect Lingee CLI under **Settings → Connectors → Enterprise connectors** or when creating a member. The Lingee row shows the selected session and recent inbox activity. If the session is waiting to receive messages, open the receiving instructions to resume it. Set the model and reasoning effort separately for each local Codex member.
- **Fewer interruptions.** Expand or dismiss model errors. On macOS with isolation available, supported read-only queries on a single workspace JSON file can run without confirmation. Access to internal session records outside the workspace still needs approval. The card shows the target file when identifiable.

### Limited

- **Approval rules.** Your confirmation rules and disabled tools still apply inside Space. Existing permissions govern outbound actions, risky operations and access outside Space, including requests made by voice. iMessage can send only to recipients in existing conversations on this Mac. If the result is uncertain, check Messages. KTeam will not resend automatically.
- **GitHub Connect:** Unavailable until the official Client ID is configured; if Outlook has no preconfigured official Client ID, enter your own app Client ID.
- **Local agents:** Depend on each CLI’s protocol and login state; Windows discovery uses native executables and npm shim paths.
- **Team Command Room.** New handoffs light up in the selected group while the room is open. Work snapshots need a manual refresh. Staged delivery is available in pilot rooms.
- **Platforms:** macOS is Apple silicon only; Windows packages are unsigned for now.

### Explicitly out (this release and near term)

Cloud desktops, a public skill marketplace, scheduled shell jobs, unofficial WhatsApp, full local Mail / Notes connectors, and a chart library.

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

See [release notes](release-notes/) for the full history.

- **0.13.0** — [Chat follow-ups, HTML previews, team progress and connectors](release-notes/0.13.0.md)
- **0.12.0** — [Team Command Room, recurring tasks, KTeam Space and send approvals](release-notes/0.12.0.md)
- **0.11.x** — [Ask from any app, dictation and calls](release-notes/0.11.3.md), [mobile sync](release-notes/0.11.2.md), [group mentions](release-notes/0.11.1.md) and [member setup](release-notes/0.11.0.md)
- **0.10.x and earlier** — [Tools and permissions](release-notes/0.10.10.md), [connectors and Windows ARM64](release-notes/0.10.6.md), multi-bot collaboration and delivery

## Feedback

Issues and ideas: [GitHub Issues](https://github.com/kaisersong/KTeam/issues).

## License

See [LICENSE](LICENSE).
