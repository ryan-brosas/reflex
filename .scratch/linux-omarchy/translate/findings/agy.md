# Mac App Features Missing or Weaker on Omarchy Linux

Ranked by value to an Omarchy Linux user, skipping everything already done, in-flight, deferred, or out-of-scope in `.scratch/linux-omarchy/translate/known.md`, and keeping `daemon/` untouched per ADR 0001 and ADR 0002.

## 1. Resumable past-session index and `/resume` (with fork)
1. **Feature:** Index past local and remote Claude, pi, and Codex conversations into `sessions.tsv` so `reflexd` can route follow-ups to earlier sessions and the Ask bar (plus web UI) can search, `/resume`, or fork them.
2. **Mac:** `app/Sources/Reflex/SessionArchive.swift:61`
   `final class SessionArchive: ObservableObject {`
3. **Linux:** `linux/plugin/reflex.rail/Ask.js:213` (and `linux/bin/reflex-machines.sh:1`, `linux/plugin/reflex.rail/Service.qml:175`)
4. **Omarchy approach:** Add a `linux/bin/reflex-sessions` scanner (local session files + `scripts/reflex-remote.sh` via `hc exec`) driven by a systemd user timer writing `~/.local/share/reflex/sessions.tsv` (which `reflexd` already reads), and wire `/resume` and `Ctrl+Enter` fork into `Ask.js`/`AskBar.qml`/`Service.qml` via `/api/sessions` and `/api/resume`.
5. **Effort / Value:** Effort M, Value high.

## 2. Routing memory (recent sends and user override corrections)
1. **Feature:** Remember where the last 6 hours of Ask bar prompts were sent (so follow-ups like "also add tests there" land in the right agent) and whenever the user overrides TypeSafe's pick, passing matching memory lines to `/api/candidates`.
2. **Mac:** `app/Sources/Reflex/Memory.swift:15`
   `final class Memory: ObservableObject {`
3. **Linux:** `linux/plugin/reflex.rail/Service.qml:182` (and `linux/plugin/reflex.rail/AskBar.qml:470`)
4. **Omarchy approach:** Persist `sends` and `corrections` in `~/.local/share/reflex/memory.json` via `FileView` in `Service.qml`, format relevant lines in `Ask.js`, and include `"memory"` in `Service.qml`'s `POST /api/candidates` request body (already supported by `reflexd`).
5. **Effort / Value:** Effort S, Value high.

## 3. Keep-awake while agents are working (with grace period and battery floor)
1. **Feature:** Prevent the machine from sleeping while any agent is `working` (plus a 60-second grace period after the last finishes), automatically releasing the lock on battery at or below a configured charge floor.
2. **Mac:** `app/Sources/Reflex/KeepAwake.swift:20`
   `final class KeepAwake: ObservableObject {`
3. **Linux:** `none` (hooks naturally into `linux/plugin/reflex.rail/Service.qml:426`)
4. **Omarchy approach:** Manage a `systemd-inhibit --what=idle:sleep --why="Reflex: agents working" sleep infinity` child `Process` from `Service.qml` (or a small `linux/bin/` helper) driven by `agentState` and a 60s timer, reading `REFLEX_AWAKE_MODE`/`REFLEX_AWAKE_BATTERY` from `reflexd.env` and checking `/sys/class/power_supply/*`.
5. **Effort / Value:** Effort S, Value high.

## 4. Suppress wait notifications and auto-clear inbox items for the focused terminal
1. **Feature:** Skip firing a wait notification when the waiting agent's terminal window is already focused, and automatically dismiss that pane's read inbox items when you open or focus its terminal.
2. **Mac:** `app/Sources/Reflex/Client.swift:939`
   `    func seen(_ pane: String) {`
3. **Linux:** `linux/plugin/reflex.rail/Service.qml:83` (and `linux/plugin/reflex.rail/Service.qml:527`)
4. **Omarchy approach:** In `Service.qml`, skip `omarchy-notification-send` in `arrive(s)` when the pane equals `frontPane` (already tracked from `ToplevelManager.activeToplevel.appId`), and `POST /api/dismiss` for that pane's non-route inbox items in `onFrontPaneChanged` and `open(pane)`.
5. **Effort / Value:** Effort S, Value high.

## 5. Paste or drop image attachments in the Ask bar (local and remote machines)
1. **Feature:** Paste screenshots or drop image files into the Ask bar as removable chips, automatically upload them to remote `hc` machines when targeting another machine, and pass `[image: <path>]` along with the prompt.
2. **Mac:** `app/Sources/Reflex/Attachments.swift:17`
   `enum Attachments {`
3. **Linux:** `linux/plugin/reflex.rail/AskBar.qml:1037` (and `linux/plugin/reflex.rail/Service.qml:194`)
4. **Omarchy approach:** Handle `Ctrl+V` (via `wl-paste --list-types` / `wl-paste --type image/png` into `$XDG_RUNTIME_DIR/reflex-images/`) and a QML `DropArea` in `AskBar.qml`, upload to remote machines via `hc exec --on <m>` in a `linux/bin/` helper, and append `[image: <path>]` before `/api/send` or `/api/spawn`.
5. **Effort / Value:** Effort M, Value high.

## 6. Bead right-click menu ("Open in" editor/files/shell and close agent)
1. **Feature:** Right-click any agent bead to open its project folder in the file manager, an editor (VS Code/Cursor/Zed, including SSH remote URIs for remote machines), a login shell on its machine (`hc run --bg --rm --on`), or close the agent.
2. **Mac:** `app/Sources/Reflex/OpenIn.swift:19`
   `enum OpenIn {`
3. **Linux:** `linux/plugin/reflex.rail/BarWidget.qml:154`
4. **Omarchy approach:** Accept `Qt.RightButton` on `Bead` in `BarWidget.qml` to open a QML popup menu backed by a `linux/bin/reflex-open-in` helper (`xdg-open`, installed editors, `hc run --rm --on` in `xdg-terminal-exec`) and `Service.closeAgent(pane)`.
5. **Effort / Value:** Effort M, Value high.

## 7. Claude session-file enrichment for Peek cards
1. **Feature:** Read Claude's `.jsonl` session transcript (and recent `subagents/*.jsonl`) for unanswered `AskUserQuestion` and tool-use calls so Peek cards display untruncated questions, full choice descriptions, and command summaries instead of only scraping 30 terminal lines.
2. **Mac:** `app/Sources/Reflex/Asks.swift:88`
   `    nonisolated static func read(_ item: ItemInfo, screen: String, transcript: URL?) -> AskDetail? {`
3. **Linux:** `linux/plugin/reflex.rail/Service.qml:311` (and `linux/plugin/reflex.rail/Question.js:8`)
4. **Omarchy approach:** Add a `linux/bin/reflex-ask-detail` script invoked by `Service.qml` when Peek opens on a Claude pane to read the tail of the local or remote (`hc exec`) `.jsonl` transcript and feed structured question/choice metadata into `Question.js`, falling back to `/api/pane` screen parsing.
5. **Effort / Value:** Effort M, Value high.

## 8. Agent mesh bus (`reflex bus listen`) for `reflex home` and `reflex move self`
1. **Feature:** Keep a `reflex bus listen` listener running locally and on every connected `hc` machine so agents on remote machines or sandboxes can run `reflex home fetch`/`ls`/`run`, `reflex post`/`feed`, `reflex gate log`, and `reflex move self` back to this Omarchy desktop.
2. **Mac:** `app/Sources/Reflex/Mesh.swift:13`
   `final class Bus {`
3. **Linux:** `none` (the shared `scripts/reflex.sh` CLI is already installed by `linux/install.sh:51`)
4. **Omarchy approach:** Run a `linux/bin/reflex-bus` daemon under a systemd user unit (`linux/systemd/reflex-bus.service`) that keeps `reflex bus listen` per connected `hc` machine, answers `machines`/`feed`/`gate_log` directly, and surfaces `home`/`move` approval prompts via Omarchy notifications or Peek.
5. **Effort / Value:** Effort L, Value high.

## 9. Move live sessions between machines and cloud sandboxes (`@instabox` / `@boat`)
1. **Feature:** Move a running agent conversation between turns to another `hc` machine or a new Instabox/Boat cloud sandbox (syncing project/files, closing here, resuming there), start directly on `@instabox`/`@boat` from the Ask bar, and auto-pause/auto-wake idle sandboxes.
2. **Mac:** `app/Sources/Reflex/HerdrMove.swift:14`
   `final class HerdrMove: ObservableObject {`
3. **Linux:** `none` (Ask bar `@` targets only connected `hc` machines in `linux/plugin/reflex.rail/Ask.js:163`)
4. **Omarchy approach:** Wrap `scripts/reflex.sh` (`machine new`, `sync`, `bring`, `machine pause/resume`) in `linux/bin/reflex-move`, expose "Move to…" in the bead menu and `@instabox`/`@boat` in `Ask.js`/`AskBar.qml`, and run a systemd timer to pause idle sandboxes.
5. **Effort / Value:** Effort L, Value high.

## 10. Recover stopped/lost agents after an `hc` restart (`/api/stopped`)
1. **Feature:** List agents lost to an `hc` restart or crash and let the user resume them in one click (or dismiss them) right from the rail.
2. **Mac:** `app/Sources/Reflex/EdgeStrip.swift:1606`
   `private struct StoppedRow: View {`
3. **Linux:** `linux/plugin/reflex.rail/Service.qml:61` (and `linux/plugin/reflex.rail/BarWidget.qml:131`)
4. **Omarchy approach:** Fetch `GET /api/stopped` in `Service.qml` on connect and when agent counts drop, and show stopped entries in the rail's overflow/agents popup with click-to-resume (`POST /api/resume`) and dismiss (`POST /api/close`).
5. **Effort / Value:** Effort S, Value medium.

## 11. Unread Inbox / For You badge count on the rail button
1. **Feature:** Display an unread count badge on the rail's Reflex button for open For You feed items and live asks so you know when items await in `reflex-web` without opening it. (Native Inbox popup remains deferred per D38; this is only the bar indicator.)
2. **Mac:** `app/Sources/Reflex/EdgeStrip.swift:695`
   `                if store.inboxBadgeCount > 0 {`
3. **Linux:** `linux/plugin/reflex.rail/BarWidget.qml:185` (and `linux/plugin/reflex.rail/Rail.js:130`)
4. **Omarchy approach:** Add `state.feed.open` to `inboxCount` in `Rail.js` (already computed and exposed on `Service.qml:669` but undrawn) and render a small count badge/dot on `WidgetButton` in `BarWidget.qml` with the count in its tooltip.
5. **Effort / Value:** Effort S, Value medium.

## 12. Harness integration installer, `pi-shells` extension, and health doctor
1. **Feature:** Detect installed coding agents (`claude`, `pi`, `codex`, `opencode`, `grok`) missing their `hc` state-reporting hooks, install `integrations/pi/reflex-shells.ts` (so background shells count as work) and `integrations/skills/reflex/SKILL.md`, and check CLI tool versions/updates (`hc`, `jev-fabric`, `instabox`, `boat`).
2. **Mac:** `app/Sources/Reflex/Onboarding.swift:101`
   `    static let integrationFiles = [`
3. **Linux:** `linux/install.sh:51`
4. **Omarchy approach:** Add `linux/bin/reflex-doctor` (called at the end of `linux/install.sh`) to verify/install `hc` agent integrations, install `integrations/pi/reflex-shells.ts` and `integrations/skills/reflex/SKILL.md`, ping `/api/decision/ping`, and report outdated external CLIs.
5. **Effort / Value:** Effort S, Value medium.

## 13. Multi-provider decision model selector and dry-run routing tester
1. **Feature:** Support choosing any of the 6 decision providers (`typesafe`, `gemini`, `openai`, `subq`, `openrouter`, `vercel`) with per-provider keyring entries or custom `JEV_CREDENTIAL_COMMAND`, plus a dry-run routing tester that shows scores without sending.
2. **Mac:** `app/Sources/Reflex/RoutingPane.swift:17`
   `    static let all: [JevProviderInfo] = [`
3. **Linux:** `linux/bin/reflex-decision-key:18` (and `linux/systemd/reflexd.service:29`)
4. **Omarchy approach:** Extend `linux/bin/reflex-decision-key` with `--provider <id>` (storing keys under `service dev.reflex.jev.<provider>` and updating `DECISION_PROVIDER` + `JEV_CREDENTIAL_COMMAND` in `reflexd.env`) and `--try "<prompt>"` calling `POST /api/candidates`.
5. **Effort / Value:** Effort S, Value medium.

## 14. `/folder` interactive folder picker and persistent extra folders (`folders.txt`)
1. **Feature:** Type `/folder` in the Ask bar to open a directory chooser for any folder outside `REFLEX_ROOTS`, start the session there, save it to `folders.txt`, and trigger `/api/reindex` so future searches find it.
2. **Mac:** `app/Sources/Reflex/CommandBar.swift:1194`
   `    func chooseFolder() {`
3. **Linux:** `linux/plugin/reflex.rail/Ask.js:215` (note `linux/systemd/reflexd.service:15` already passes `REFLEX_FOLDERS_FILE=%h/.local/share/reflex/folders.txt`)
4. **Omarchy approach:** Add `/folder` to `Ask.js`/`AskBar.qml` calling a `linux/bin/reflex-pick-folder` helper (`zenity --file-selection --directory` / `kdialog` fallback), appending the selected directory to `~/.local/share/reflex/folders.txt`, calling `POST /api/reindex`, and spawning the session there.
5. **Effort / Value:** Effort S, Value medium.

## 15. Remote `hc` machine setup & SSH diagnostic helper
1. **Feature:** Test an SSH host before adding it (`ssh -v -o BatchMode=yes`), report actionable causes (missing key → `ssh-copy-id`, unknown host key → `ssh`, SSH refused/off, unreachable/tailnet, missing `hc`), add it via `hc machine add`, and immediately index its folders.
2. **Mac:** `app/Sources/Reflex/MachineSetup.swift:38`
   `    func test() {`
3. **Linux:** `linux/bin/reflex-machines.sh:18`
4. **Omarchy approach:** Add a `linux/bin/reflex-machine-add <host>` helper that runs the `ssh -v` probe and prints exact remediation commands, runs `hc machine add <host>` once ready, and triggers `systemctl --user start reflex-machines.service` immediately instead of waiting for the hourly timer.
5. **Effort / Value:** Effort S, Value medium.
