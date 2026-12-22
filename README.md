<p align="center">
  <img src="desktop/assets/icon.svg" alt="KTeam" width="120" height="120" />
</p>

# KTeam

> Build your AI team and keep work moving. KTeam is a locally running multi-bot collaboration desktop app: several AI members discuss, divide work, and deliver in group chat while you decide and accept.

Collaboration runs on **AIMP (Agent Intent Messaging Protocol)**. Chat text is not authorization, and a reply in discussion is not proof that work is done.

[English](README.md) | [简体中文](README.zh-CN.md)

**Current version 0.16.2** · [Download from GitHub Releases](https://github.com/kaisersong/KTeam/releases/latest) for Apple silicon Macs (arm64), Windows x64 or Windows ARM64. The Mac and Windows installers support automatic updates. Update portable builds manually. See [What's new in 0.16.2](#whats-new-in-0162) or [Earlier versions (brief)](#earlier-versions-brief).

---

## What's new in 0.16.2

### Voice control follows the front window

Opening voice control starts listening immediately. Each utterance follows the current front window, and the voice bar shows that window’s icon. You do not pick a window first. Switching to draft-only shows a pen icon; switching back continues with the front window and keeps the transcript already on the panel. Drafting stays off until you turn it on.

A short pause keeps each spoken segment. If a sentence is clearly unfinished, KTeam waits 2.2 seconds before cutting it. Asking to focus a text field focuses only the one field that can be checked. A short phrase you clearly spoke can be written into the only empty field the system has verified, then read back. Text already in the field stays. Sending and deleting stay manual.

Say “open” followed by an app name to launch it or switch to its window. If the name was misheard, you can correct the spelling in the next turn. In a chat app, ask to open a message from someone whose conversation is visible and uniquely identified. If two contacts have the same name, select the conversation first, then dictate a message for that conversation. Review the text and click Send yourself.

The system screen-sharing indicator is not treated as a window switch. The voice bar no longer closes just because a minute passed without speech, or because ten minutes elapsed. Revoking access, disconnecting or locking the screen still stops it.

### The default model, and a safer runtime

- **Settings → 模型设置** (Models) shows the current default model at the top: its provider, display name and model ID. If none is set, or the saved default is no longer in the list, the page says **未设置默认模型** (No default model).
- Voice drafting, screen reading, selection and rollback that you start yourself are counted separately. They do not use the team’s daily limit or a task’s call limit.
- The desktop app runs on Electron 45.8.2, including the fix for a V8 `JSON.parse` memory-corruption issue (CVE-2026-143945). The bundled Node runtime is 24.24.0. Running from source requires Node 22.24.0 or newer.

[Full 0.16.2 release notes](release-notes/0.16.2.md)

## Voice control on Mac

### Choose a local model

1. Open **Settings → 模型设置** (Models). Add a model with the **本地模型** (local model) preset. Enter the local service URL, choose or enter a model ID, save and test the connection.
2. In **Settings → 语音 → 语音协作** (Voice control), select that model and enable **优先使用本地模型** (Prefer a local model). It can help choose controls and answer simple read-only questions. Members keep their existing model assignments.
3. If your model accepts images, you can also enable **本地看屏摘要** (Local screen summaries). On the voice bar, open **语音选项** (Voice options), check **说话时就把窗口画面发给模型** (Send window images while speaking) and choose **应用并继续聆听** (Apply and keep listening). KTeam sends a thumbnail of the current window to the local model first.

Both local options are off by default. For complex questions, changed screen regions or local service failures, the member’s original model may still receive text or images and incur charges. The configured speech service continues to handle transcription.

### Check each step before continuing

Try “Open the sidebar, then close it.” KTeam checks the control state and nearby changes in the original window. If a page is still loading or several controls could match, KTeam waits for evidence or stops. You can interrupt the sequence. KTeam never automatically repeats a click whose outcome is unclear.

## Voice control performance and open-source benchmarks

### Pre-release results for 0.16.0

We enabled live screen sharing on a Mac and supplied fixed transcripts to control real windows. Each run included the original 27 turns and 10 new ones. In cloud-only mode, build [`c8e38385`](https://github.com/kaisersong/KTeam/commit/c8e38385c06c79311f149f9a5839e6850feb4235) passed **37/37** in each of two consecutive runs. Together they used 23,967 tokens. P95 was 2,552 ms from transcript submission to reply and 697 ms from dispatch to verified effect across 74 steps. Fifteen steps exceeded 300 ms.

**Local-first mode completed only the first 15 turns.** Turn 16 stopped before transcript submission because the first screen frame never arrived. The table compares only the same 15 turns, averaging the two cloud-only runs. Timings exclude wake-up, recording, transcription and page setup.

| Mode | Mean time to reply | Cloud tokens | Local tokens | Total tokens |
| --- | ---: | ---: | ---: | ---: |
| Cloud only | 854 ms | 4,923 | 0 | 4,923 |
| Local first | 911 ms | 759 | 2,144 | 2,903 |

The local model summarized the screen on all 15 turns and helped select a control on one. Total tokens fell 41.0% and mean time to reply increased 6.7%. Models count and price tokens differently. These observations cannot predict latency or cost for two complete runs.

### Historical results for 0.15.0 · Loaded pages, 27 turns per run

**KTeam passed two consecutive 27-turn runs on the first attempt. It verified all 58 actions within 400 ms of dispatch.** For “hide the sidebar, then show it,” the timer starts when each action goes out. KTeam checks that the sidebar actually changed in the original window before continuing.

On December 19, 2026, we tested a pre-release build of 0.15.0 ([voice changes in #414](https://github.com/kaisersong/KTeam/pull/414)) on an M5 Pro Mac. We used loaded Chrome, Safari and desktop chat windows, live screen sharing and `deepseek-v4-flash-vision-exp`. The harness supplied fixed Chinese transcripts and scripted approvals and refusals. Each turn allowed 2.25 s for screen observation before transcript submission. Timings from submission exclude wake-up, recording, speech recognition and human deliberation.

| Same pages, two consecutive runs per build | Before | After |
| --- | ---: | ---: |
| First-attempt passes | 54/54 | 54/54 |
| First action verification P95, turns 1–19 (A / B, ms) | 370.4 / 370.7 | 314.0 / 276.7 |
| Verification P95 across all 29 actions (A / B, ms) | 370.4 / 364.1 | 305.2 / 326.8 |
| Turn 19, second action (A / B, ms) | 411.9 / 364.1 | 273.7 / 368.0 |
| Pooled verification P50 / P95, 58 actions (ms) | 156.5 / 370.4 | 165.8 / 314.0 |
| Model calls / total input and output tokens | 87 / 28,149 | 87 / 28,275 |

After a window switch, a stale focus hint no longer rules out a native control check. The slowest sidebar step across the two runs fell from 411.9 to 368.0 ms. Pooled P95 fell **15.2%**, while the median rose 9.3 ms. Safari P95 across 16 actions rose from 285.4 to 326.8 ms. Token use rose 0.45%. Two earlier runs used 33,951 tokens on different page content. A separate first expansion in a new tab took 616.5 ms on an earlier build. We did not repeat that cold test on the final build.

<details>
<summary>Open-source comparisons · What starts and stops each timer?</summary>

All times are in milliseconds. Only KTeam ran on this Mac. Other rows use published measurements. The elreco and BOT-HARI-01 repositories are separate projects with similar names. The workloads, models, clocks and acceptance criteria differ, so these results cannot establish a cross-product speedup.

| Project and setup | Timing boundary and task | Result | P50 / P95 |
| --- | --- | ---: | ---: |
| KTeam · macOS, live screen | Transcript submission → first dispatch, including scripted approvals | 48 action turns | 302.6 / 622.6 |
| KTeam · same runs | Transcript submission → first verified effect | Same 48 turns | 490.8 / 859.1 |
| KTeam · same runs | Transcript submission → end of reply, including read-only turns, interruptions and refusals | 54/54 | 631.9 / 2,092.9 |
| [OpenDive · elreco 1.3.0](https://github.com/elreco/opendive/blob/f2fa6fec568f5e8ff7b3aefbe6675c783d4c64b9/docs/latency.md#opendive-130-measurements) | Windows, connected Gemini Live, text → first proposed action. Two static images simulated navigation. No clicks | 10 trials | 719 / 892 |
| [OpenDive · elreco 1.6.0](https://github.com/elreco/opendive/blob/f2fa6fec568f5e8ff7b3aefbe6675c783d4c64b9/docs/benchmarks/desktop-1.6.0-win-x64.json) · [method](https://github.com/elreco/opendive/blob/f2fa6fec568f5e8ff7b3aefbe6675c783d4c64b9/docs/latency.md#isolated-tasks) | Windows, Gemini 4 Live, two choices and a code in a synthetic window. Includes model startup, excludes native input | 48/50 | First click 1,664.5 / 3,023<br>Total 5,625.5 / 7,814 |
| [Opendive · BOT-HARI-01](https://github.com/BOT-HARI-01/opendive/blob/83a6d0b8f60ea847ab7febfd25c73bd1b34aee1d/docs/BENCHMARKS.md#local-model-evaluation-qwen3-vl-4b-instruct-2026-12-19) | RTX 3050 laptop, local Qwen3-VL-4B, synthetic pointing and planning, including screenshot prefill and generation, excluding execution | 54/57 | 1,908 / 2,689 |
| [Opensky](https://github.com/saadkamal/opensky/blob/4c1b65e199a25457c8016cfb10d27100ceb5aba6/docs/fast-voice.md) · [samples](https://github.com/saadkamal/opensky/blob/4c1b65e199a25457c8016cfb10d27100ceb5aba6/docs/benchmarks/scroll-local.jsonl) | M3 Max Mac, local Whisper, last voiced block of synthetic audio → matching offscreen scroll paint, warm runs | 10/10 | 267.15 / 270.9 |
| [Freefall](https://github.com/walidboulanouar/freefall/blob/67d375713405aab12cea4bc5eadab121d822af71/BENCHMARKS.md) · [samples](https://github.com/walidboulanouar/freefall/blob/67d375713405aab12cea4bc5eadab121d822af71/benchmarks/models/partial.json) | GPT-6 Luna, 10 synthetic tasks repeated three times, full task duration | 26/30 | 3,840.5 / 9,898 |
| [DeskDive](https://github.com/lymvista/DeskDive/blob/0c58d3993193a3b31cdcbb5d3b8a0e425cb9b5a1/docs/benchmarks.md) | Linux X11, one 1080p screen capture only | 20 samples | 5.74 / 8.71 |

**What changed when control data was available?** In [OpenDive 1.8.0’s six recovery tasks](https://github.com/elreco/opendive/blob/f2fa6fec568f5e8ff7b3aefbe6675c783d4c64b9/docs/benchmarks/recovery-1.8.0-win-x64.json), GPT-6.2 Sol passed 2/6 with screenshots and 6/6 with screenshots plus controls. Median task time rose from 14.39 to 15.67 s. [Each configuration ran once](https://github.com/elreco/opendive/blob/f2fa6fec568f5e8ff7b3aefbe6675c783d4c64b9/docs/latency.md#recovery-tests), so the difference cannot isolate the cost of reading controls. KTeam first checks controls in the original window. If that evidence is inconclusive, it reads the window again. Turn 7 needed that fallback in both runs and dispatched exactly one click each time.

Each run had 24 action turns, including five two-step turns, plus two read-only turns and one refusal. P50 is the median. For KTeam and sources with individual timings, we recomputed P95 as the value at rank `ceil(0.95 × n)` in ascending order, retaining failed samples. Other rows use published summaries. For ten samples P95 is the maximum. None of these sources provides comparable token counts for the same 27 turns.

</details>

## Working in chats and teams

### Review the same work with several members

In **项目协作与验收** (Project review), the group owner sets the goal and acceptance criteria, then chooses a lead and separate reviewers. Split the checks, ask for independent assessments, have reviewers challenge one another or compare written proposals. Once you freeze the material, reviewers submit their first answers without seeing anyone else's.

For a monthly client report, link the group's existing acceptance records and check the original goal and designated reviewer for each item. Confirm receipt with the client directly. In the assistant's **协作进展** view, see which replies are outstanding, check when KTeam will look again and return to the original work.

### Check a text file on another computer

Pair the computers in **Settings → 跨机器共享群** and register the other computer for checks. In a delivered text file, open **产物审阅 → 跨设备检查** and send a copy to the selected computer to check for conflict markers, placeholders and formatting issues. For a standalone check, you can also request a copy with trailing whitespace removed. Review it and choose **接收为新产物** to save it separately. The original stays intact.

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

### Reply to the address the sender asked for

A reply draft now prefers the original message’s **Reply-To** address. IMAP, Gmail and Outlook reads include that header. Ticket, support and on-behalf-of mail often puts the real reply address in **Reply-To** and leaves `noreply@` in **From**. Using **Reply-To** reduces the chance of sending the reply to that address.

- When **Reply-To** lists several addresses, the draft keeps the first valid mailbox.
- A missing or invalid **Reply-To** falls back to **From**. If that address is also unusable, the draft is not saved.
- The draft still has one recipient. Saving it does not send the message or mark the original as read. Each send still needs its own approval.

Open **Settings → Connectors → App connectors → 邮箱连接器**, preview recent mail and open a message. Write the **回复草稿** and click **保存回复草稿**.

### See Reply-To on the send approval

When the chosen recipient is not the original **From** mailbox, the desktop and mobile send-approval cards show **收件人来源** as **Reply-To** and list **原发件人 From** beside it. The saved-draft note uses the same comparison: `收件人来自 Reply-To，原发件人 From：…`. If **Reply-To** and **From** are the same mailbox, that label stays off. The label does not add a recipient or approve the send.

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
| Collaboration | Multi-bot group chat / DMs, AIMP discussion and approval cards, dispatch and delivery, desktop drafts, private follow-ups, project reviews, cross-device text checks, Team Command Room (collaboration map, handoff timeline and manual refresh), routines, phone pairing for shared session/approval flows |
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

Requires Node >= 22.24.0. Place `kswarm` and `intent-broker` as siblings of the KTeam checkout.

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

- **0.16.1** — [Saved chats on a cold start, manual Continue and the first live-screen frame](release-notes/0.16.1.md)
- **0.16.0** — [Local models for Mac voice control and step-by-step checks](release-notes/0.16.0.md)
- **0.15.0** — [Project review, cross-device text checks and voice control on Mac](release-notes/0.15.0.md)
- **0.14.2** — [Reply-To for drafts and recipient details on send approvals](release-notes/0.14.2.md)
- **0.14.1** — [Voice window control, KTeam Space lookups and HTML previews](release-notes/0.14.1.md)
- **0.13.0** — [Chat follow-ups, HTML previews, team progress and connectors](release-notes/0.13.0.md)
- **0.12.0** — [Team Command Room, recurring tasks, KTeam Space and send approvals](release-notes/0.12.0.md)
- **0.11.x** — [Ask from any app, dictation and calls](release-notes/0.11.3.md), [mobile sync](release-notes/0.11.2.md), [group mentions](release-notes/0.11.1.md) and [member setup](release-notes/0.11.0.md)
- **0.10.x and earlier** — [Tools and permissions](release-notes/0.10.10.md), [connectors and Windows ARM64](release-notes/0.10.6.md), multi-bot collaboration and delivery

## Feedback

Issues and ideas: [GitHub Issues](https://github.com/kaisersong/KTeam/issues).

## License

See [LICENSE](LICENSE).
