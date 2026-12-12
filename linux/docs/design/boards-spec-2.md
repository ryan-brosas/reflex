# Boards spec 2: boards 7 to 14 (waves A4, C1-C3, D1-D3, D7)

Drawn 2026-12-12 in the Paper file "Reflex on Omarchy", page "Boards 7-14",
one artboard per board, named `Board N: <title>`. Exported as
`paper/board-N.png` (1x) and `paper/board-N.jsx` (Paper JSX, no node ids).
Sources: each feature's brief in `.scratch/linux-omarchy/port/waves/brief-*.json`
and the Mac files it cites (read for states and words), boards 1-6 and the
Omarchy kit (colours, type, bar, beads, Peek, Ask bar), `web/styles.css` (dark)
for the two web Settings boards.

Shared rules (all boards):

- Real size. Rail boards are 1040 wide, two 460 columns; the Ask bar board is
  1488 (two 680 columns, as board 6); the web boards are 1320 (two 600 pages).
- Bar: the DP-3 capture's right section (194 px image) with the rail before it,
  26 tall, beads 12 px frames 6 px apart on the glyph line (y 10.5).
- Beads are the kit's marks. Remote badge: 5 px teal at the bead's shoulder,
  now kept inside the 12 px frame (right 0, top 0 of the 12 box), so no ring or
  badge is clipped. The folded stopped ring carries no badge (the list says vps).
- Popups (Peek, stopped list, inbox, notes) use the kit's popup card: black,
  2 px #7D7D7D, 14 px padding, 12 px between groups, centred on their bead or
  glyph, 6 px under the bar. Menus use Omarchy's menu surface: 2 px border,
  6 px inset, rows 28, selected row = text 8%, section headers 11/700 caps
  #7D7D7D.
- Notifications are drawn with the popup surface (380-460 wide) as a stand-in
  for Omarchy's mako, which the theme styles.
- Each board has a NOTES strip at the bottom with sizes, words and endpoints.
- Checked with Paper screenshots at 1x and 2x: no ring, badge, chip or text
  clipped; cards centred on their bead within 5 px.

## Board 7: Stopped agents on the rail and in Peek

Artboard `Board 7: Stopped agents on the rail and in Peek: resume or dismiss the
ones hc lost`. Files `paper/board-7.png`, `paper/board-7.jsx`.

Shows: agents hc lost stay on the rail as one empty ring, and a Stopped card
lists them with Resume and Dismiss.

States:

- On the rail: nothing lost (live beads only); one lost (an empty ring after
  the live beads); two lost (ring + count "2"); hover tooltip "2 stopped · lost
  when hc restarted" / "click to resume or dismiss"; only lost agents, nothing
  running (ring + count, MenuBar-1.4: never "No agents running"); nothing at
  all (Ask glyph only).
- Peek, the stopped list (click the ring): header ring + "Stopped" + "2 agents";
  rows: key, title, vps chip, Resume (and × on the selected row); subtitle
  "pi · reflex · lost in a restart · 2 h ago", "claude · api · crashed · 14 min
  ago"; footer "1 2 resume · del dismiss" / "esc close".
- Dismiss, armed: red "Dismiss" for 3 s; footer "del again to dismiss it · its
  conversation stays".
- Resuming: row spinner, subtitle "pi · reflex · resuming…", header "1 left · 1
  resuming"; the ring becomes a starting bead (grey arc).
- Couldn't resume (error): amber "pi · reflex · couldn't resume it" with a warning
  mark; footer "1 try again · del dismiss".
- A terminal ends while you work: notification "pi · reflex · its terminal is
  gone" / "lost in a restart · its conversation stays" with Resume and Dismiss;
  the bead becomes the ring.

Sizes: ring r 3.1, 1.2 px at 32%; count 11/700 secondary 3 px after the ring;
card 400 wide; rows two lines (title 13/700 secondary, subtitle 11/400).
Words (Mac Models.StoppedInfo.line, EdgeStrip.StoppedRow): Stopped, Resume,
Dismiss, lost in a restart / crashed / lost with herdr-core / lost at shutdown,
N min ago / N h ago / N d ago, couldn't resume it, resuming….
Actions: Resume = POST /api/resume {cwd, kind, profile, session, mode: session ?
resume : continue}, then /api/close on the lost pane; Dismiss = POST /api/close,
then GET /api/stopped (polled every 3 s while connected).

Keys: Client-2.0, EdgeStrip-4.0, EdgeStrip-2.3, EdgeStrip-1.0, MenuBar-1.4,
EdgeStrip-3.0, AgentPopout-1.5, Models-1.0, Client-1.1, Sessions-1.0,
Sessions-1.1.
Not shown: SessionArchive-1.3 (claude --bg background sessions as beads: needs
an indexer probe, not a stopped-agent state); the Mac's profile chip on a
stopped row (no profile example drawn; the row has room for it).

## Board 8: Bead right-click menu

Artboard `Board 8: Bead right-click menu: open folder in Files, editor, shell
(vps through hc), close agent`. Files `paper/board-8.png`, `paper/board-8.jsx`.

Shows: right-click on any bead opens a menu: the session, Ask this agent, its
folder in every installed place, Close agent. The last place picked becomes the
bead's plain click (not for a waiting bead, which opens Peek).

States:

- On a local agent: header bead + "pi · reflex" + "working"; "Open terminal"
  (check = current default), "Ask this agent…" (a), section "Open reflex in":
  Files, Editor · nvim, Zed, Shell; "Close agent" (twice).
- It remembers: check on Zed; tooltip "pi · reflex · working" / "click: open
  reflex in Zed · right-click: more".
- On another machine, plain ssh: section "Open jev-fabric on vps in": "Shell
  (through hc)", "VS Code · over ssh".
- On another machine, no plain ssh (busy): only the shell, spinning "Shell ·
  starting on vps…"; note "Editors open it over ssh only when hc reaches vps
  with plain ssh."
- Close, armed: red row "Click again" + red Close button; "It ends the agent.
  Armed for 3 s, then back to Close agent."
- No folder known (empty): only Open terminal, Ask this agent…, Close agent.
- Opening fails (error): notifications "Couldn't open a shell on vps" / "vps
  isn't connected (hc machine ls). Its terminal still opens from the bead." and
  "Couldn't open reflex in Zed" / "zed isn't installed any more; the bead's click
  is back to Open terminal."

Sizes: menu 280 wide (300 remote), centred on the bead; rows 28, 16 px glyph
slot (Nerd Font terminal, comment, folder, code, times), labels 12/400; the
right-clicked bead gets a text-12% plate.
Words (Mac OpenIn, CloseSessionButton): Open Terminal, Open <folder> in, Open
<folder> on <machine> in, Close, Click again to close it.
Linux places: Files = xdg-open; Editor = $VISUAL/$EDITOR in a terminal or
omarchy-launch-editor; GUI editors found with command -v (code, cursor, zed,
windsurf, subl); Shell = xdg-terminal-exec in the folder; remote shell = hc run
--bg --no-parent --rm --on M --cwd P --json then hc attach; ssh editors =
vscode-remote://ssh-remote+host/path. Choice kept in REFLEX_DATA/open-in.json.

Keys: EdgeStrip-4.3, ReflexApp-3.3, OpenIn-1.0, OpenIn-1.1, OpenIn-1.2,
OpenIn-1.3, OpenIn-1.4, OpenIn-1.5, OpenIn-1.6, OpenIn-1.7, EdgeStrip-3.6,
Settings-1.8, AgentPopout-3.0, AgentPopout-3.4, Client-1.7, Sessions-1.3.
Not shown: the Ask bar after "Ask this agent…" (board 6's bar with the agent
as a token; ReflexApp-3.3 has only its menu entry here); Client-1.7 is a note
(an already-gone agent just leaves the rail), not a drawn state; EdgeStrip-3.6's
reveal on the web agent row (rail-only here: the bead's menu opens the folder
in Files, web/ is shared with the Mac app and stays as it is).

## Board 9: Ask bar image chips

Artboard `Board 9: Ask bar image chips: paste or drop, remove, uploading to a
remote machine`. Files `paper/board-9.png`, `paper/board-9.jsx`.

Shows: images pasted or dropped on the Ask bar become chips that travel with the
request; to an agent on another machine they are copied there first.

States (numbered as on the board):

1. Pasted: one chip, placeholder "Say what to do with it…"; footer "ctrl+v image
   · backspace removes it · text pastes as text" / "Send to pi".
2. Dropped, then typed: two chips + "the ring clips at 125% scale, fix it";
   TypeSafe's pick; "TypeSafe 263 ms".
3. Remove one: hover shows a × plate inside the chip; tooltip
   "image-20261212T093114Z-77c0.png — goes to the agent with your request" /
   "(× or backspace removes it)".
4. To another machine, copying (busy): chips and words dimmed, spinner;
   "Copying 2 images to vps" · "hermes · jev-fabric".
5. vps isn't reachable (error): amber footer "vps isn't connected, so the image
   can't get there." / "Try again"; words and chips kept.
6. Reopened: words and chips come back; "your request is back · esc lets it go".
7. What the agent receives: words + "[image: /run/user/1000/reflex/image-…png]"
   per image here; "[image: /tmp/Reflex/image-1a2b3c4d.png]" on vps.
8. Sent: check, "Sent" · "hermes · jev-fabric".

Sizes: chip 34 × 24 (Mac lineHeight 28 + 6 by − 4), square, 1 px text-20%
border, 6 px apart; hover = 1 px text border + 12 px × plate inside the
top-right corner. Field, list and footer exactly as board 6.
Words (Mac CommandBar, Attachments): Say what to do with it… / …with them…,
Copying the image to vps / Copying N images to vps, vps isn't connected, so the
image can't get there., Couldn't copy the image to vps., Couldn't read <file>.
Files: PNG, longest side ≤ 2048 px, $XDG_RUNTIME_DIR/reflex (0700); remote
/tmp/Reflex. Clipboard via wl-paste (image/* → chip, text/plain → text).

Keys: ReflexApp-3.2, CommandBar-3.1, CommandBar-2.4, Panels-1.0,
Attachments-1.0, Attachments-1.1, Attachments-1.2, Attachments-1.3,
Attachments-1.4, Attachments-1.6, Attachments-1.7, CommandBar-1.4.
Not shown: AgentPopout-2.1 (pasting an image's path into an agent's terminal:
the terminal is Alacritty/Ghostty via reflex-attach, not a Reflex window).

## Board 10: Finished / posted notifications and the count on the Ask glyph

Artboard `Board 10: Finished / posted notifications and the unread count on the
Ask glyph`. Files `paper/board-10.png`, `paper/board-10.jsx`.

Shows: the Ask glyph carries the number of things waiting for you (live
questions + open For You posts); finishing, posting and reflex notes raise one
notification each, unless you are looking at that agent.

States:

- Count: none (no number); "3" (1 question + 2 posts); tooltip "Ask Reflex ·
  SUPER+R" / "3 for you: 1 question, 2 posts · click the 3 for the inbox"; "99"
  (cap); drops at once when answered or read elsewhere ("2"); reflexd down
  (glyph muted, no number).
- Notifications: "pi finished · reflex" + its last reply, action "Open
  terminal"; "hermes posted · For You" + post body, actions "Open", "Inbox";
  "reflex · could not route" + the note body.
- Quiet while you are looking (A2): pi finishes in the focused terminal: no
  notification, no number, reply read; the bead just turns green.
- Click the number: the Inbox popup opens (board 11); header "Inbox", amber chip
  "1 question", "2 for you".

Sizes: count amber 11/700, 3 px after the glyph on the bead line, min(n, 99), no
circle badge so nothing leaves the 26 px bar. Notifications 460 wide here.
Words: "<agent> finished · <folder>", "<agent> posted · For You", "reflex · <note
title>"; Mac chip "1 question" / "N questions".

Keys: Client-2.8, EdgeStrip-2.2, MenuBar-1.0, EdgeStrip-3.2, ReflexApp-1.0,
Models-1.2, Client-1.4.
Not shown: the Mac's urgent count inside the badge (Models-1.2 mentions it; one
number is drawn), and the Dock badge (no dock on Omarchy).

## Board 11: Inbox popup from the rail

Artboard `Board 11: Native Inbox popup from the rail (For You, replies, notes)`.
Files `paper/board-11.png`, `paper/board-11.jsx`.

Shows: a native popup under the Ask glyph's count (or on right-click of the
glyph): For You (question first, then posts), Replies, Notes, All agents; "web ↗"
opens the full feed in the web app (ADR 0001 stays; 0003 records the quick view).

States:

- For You: chip "2 questions", tabs "For You 4 · Replies 1 · Notes 2 · All
  agents"; question card "pi · herdr" "Question 1 of 2", "Allow edit to
  daemon/src/main.ts?", answers 1-3; posts "hermes posted · jev-plugin-restore"
  (vps) and "claude posted · api"; footer "1-3 answer · tab next question" /
  "esc close".
- Replies: "pi finished · reflex" + its last reply (selected), older ones read and
  faded; footer "enter open terminal · read ones fade".
- Notes: "reflex · failed: Start pi in api" / "hc: no machine named api-box (hc
  machine ls)"; "hermes · moved to vps"; footer "enter open · del clear".
- All agents: filter field "re" with "3 of 6"; rows "pi · herdr · needs you", "pi ·
  reflex · working", "pi · reflex · done, unread"; section STOPPED with the lost
  agent; footer "type to filter · enter open terminal".
- Empty: "Nothing waits for you" / "Replies and notes are a tab away. SUPER+R to
  ask."
- reflexd down: "Reflex is not running" / "Questions, replies and notes come back
  with it. In a terminal: systemctl --user start reflexd".

Sizes: popup 380 wide, up to 560 tall then scrolls; tabs 12 px, active bold with
a 2 px underline; For You count amber, others secondary; question card amber
35% hairline on 5% amber; items: bead, "agent · what · folder" 11, age, title
12/700, body 12/400 up to 2 lines.
Words (Mac MenuBar, QuestionCard, AgentRow): Question 1 of 2, needs you, done,
unread, Stopped, Waiting for your answer.

Keys: MenuBar-1.1, MenuBar-1.2 (and the "2 questions" chip of EdgeStrip-3.2).
Not shown: comments, media and resolved posts (they stay in the web feed).

## Board 12: Profiles in web Settings

Artboard `Board 12: Profiles page in web Settings: list, sign in, make default,
remove`. Files `paper/board-12.png`, `paper/board-12.jsx`.

Shows: a Profiles part of the web app's Settings tab (dark theme, words true on
Mac and Linux): New sessions start as, Accounts, Default on each machine, Add a
profile, Start new sessions on.

States:

- Normal: tiles pi · claude[work] · claude[tom] · agy[mono]; Accounts:
  claude[work] "default here" ("Signed in · a bare claude here starts as
  claude[work]"), claude[tom] (Make default, Remove), codex[team] amber "Not
  signed in: it is never offered to start a session" (Sign in, Remove),
  agy[mono]; machines: This desktop "Connected", vps "Connected · read over hc",
  t7 "Away: its defaults show once it's back"; Add a profile with
  `reflex profile login 'claude[work]'` + Copy.
- Make default, busy then refused (error): vps picker spinning, t7 "Reading…";
  alert "Couldn't change it" / "Couldn't set claude[tom] as vps's default. It is
  back to claude[work]." / OK.
- Remove armed: solid red Remove, "Click again to remove it: its login and
  sessions here are deleted."; Sign in busy: "Signing in…" with "Finish the
  sign-in in the terminal that opened: reflex profile login 'codex[team]'".
- Empty: tiles pi · pi-fabric · opencode; "No profile is kept here yet. Sign one
  in (below)."
- Where new sessions start: "Start new sessions on" This desktop · vps · t7
  (away).

Sizes: web/styles.css dark (page #0B0B0D, group #151518, radius 16, rows 12 × 14,
title 14.5/600, detail 12.5 at 64%, buttons 28 / radius 8, seg 34 → 32 here);
pickers 128 × 26 capsules tinted by harness.
Data: reflex profile ls|default|login|rm --yes (locally, and hc exec --on M for
other machines); settings.json in REFLEX_DATA for harness and default machine.

Keys: Profiles-1.7, ProfilesPane-2.2, ProfilesPane-2.4, ProfilesPane-2.5,
ProfilesPane-2.7, ProfilesPane-1.4, ProfilesPane-1.5, ProfilesPane-1.6,
ProfilesPane-1.7, ProfilesPane-1.8, Daemon-1.2, Settings-1.2, Settings-1.5;
partly ProfilesPane-2.0 and ProfilesPane-1.3 (login state yes, keeper and token
lifetime no).
Not shown: ProfilesPane-2.1 and ProfilesPane-1.2 (plan usage bars and "Week 31%
used"), the keeper ("Kept fresh by …"), token and sign-in-end times: they come
from reflex-keys, which does not run on Linux yet. A sandbox ("A new box") as a
start place is not offered (Mac-only).

## Board 13: Permission Guard

Artboard `Board 13: Permission Guard: mode picker and verdicts in Peek`. Files
`paper/board-13.png`, `paper/board-13.jsx`.

Shows: the guard's settings in the web Settings tab and its verdicts on the
agents they touched, in Peek.

States:

- Settings, active: Mode tiles Off · Harmless · Intent-aligned with "Approves safe
  progress & workflow actions; overrides cautious harness blocks.", pills Active
  and Present; When away "Auto (after 10m idle)"; TUI undo delay "2 s"; Shadow
  mode off; Harness hooks chips claude, pi (on), opencode (off), agy (not on
  PATH), codex TUI, Reinstall All / Remove All; the hard-block line; Recent
  decisions 128 with Approved / Deferred (opened: command, pane, cwd, session,
  reason) / Blocked / Escalated and "Deferred only".
- Off (default) and installing hooks (busy): "Every permission prompt asks you
  directly.", pill Off, chips spinning, "Working…".
- reflexd not answering (error) and Deferred only: "reflexd is not answering
  yet.", pill Offline, controls dimmed; three Deferred rows, "Deferred (3)".
- Peek, escalated: "Permission Guard escalated: it drops a database table." above
  "Allow this command?" / `psql -c "drop table runs"`.
- Peek, approving in 2 s: "Permission Guard approves in 2 s · harmless check",
  countdown line, answers dimmed, "u undo, I'll answer".
- Peek, deferred: "Deferred by Permission Guard: runs once the turn settles, then
  asks.", `gh pr merge 212 --squash`, "1 Let it run when the turn ends", "2 Veto:
  never run it".
- Blocked while away + shadow: tooltip "Blocked while you were away: rm -rf
  ~/.config · 9m"; Peek "Shadow · would approve: read-only command. Nothing was
  answered."

Sizes: web as board 12; badges 84 wide (128 with "Shadow · "), Approved green,
Deferred violet, Blocked amber, Escalated grey; Peek verdict line 2 px rule +
12 px shield, 11/400 on 8% of its colour.
Words (Mac RoutingPane, GateModeInfo): Off, Harmless, Intent-aligned, Every
permission prompt asks you directly., Approves clearly safe checks and read
commands., Auto (after 10m idle), Overnight (Away now), Always active, Instant
(0 s) … 5 s, Shadow mode, Harness hooks, Install All / Reinstall All / Remove
All, Hook / TUI, Recent decisions, Deferred only, the hard-block sentence.
Data: /api/gate/status, /api/gate/log, /api/gate/config (pushed every 15 s with
idleSec from hypridle), /api/gate/veto; reflex gate install|uninstall|status
--json.

Keys: Client-2.6, Onboarding-1.4, RoutingPane-2.3, Settings-1.4, Models-1.1,
RoutingPane-3.2, RoutingPane-3.3.
Not shown: nothing from the brief left out. (The Mac menu's "Overnight Mode"
quick toggle is not drawn; When away covers it.)

## Board 14: Move a live session

Artboard `Board 14: Move a live session to another machine or sandbox from the
rail`. Files `paper/board-14.png`, `paper/board-14.jsx`.

Shows: Move to in the bead menu, the queue for busy agents, progress, results,
the agent asking to move itself, moving a whole machine, and sandboxes only
where their CLI exists.

States:

- Move to, in the bead menu: section "Move to": vps (connected), t7 (away,
  faded); "It moves once this turn ends. pi copies what its work needs, then
  moves."
- Can't move: "Reflex resumes claude, pi, pi-fabric and codex, not hermes." (row
  faded); "Reflex doesn't know this session's id yet."; "No other machine: add
  one with hc machine add, or in Settings → Machines." (empty).
- Queued: Peek note "Moves to vps once this turn ends" with ×; footer "del cancel
  the move"; tooltip "moves to vps once this turn ends".
- Moving (busy): "Copying reflex to vps…", "Copying what it needs to vps (2
  items)…", "Copying this conversation to vps…", "Starting pi on vps…"; footer
  "× stop waiting (the move goes on)".
- Moved / not (error): notifications "pi moved to vps" / "From this desktop, with
  its project and this conversation." and "pi didn't move" / "Not moved (vps
  isn't connected): pi is back where it was."; the same line stays on its Peek
  until ×.
- The agent asks to move itself: "Move to vps with 2 more?" / "The agent asked to
  move this session to vps. It moves once its turn ends." / Not Now, Move.
- Settings → Machines: "Move every session" vps → This desktop, "Move 3"; "Move
  itself" "Ask every time".
- Sandboxes: "New instabox Box" faded with "instabox CLI": offered only when the
  instabox or boat CLI is on PATH.

Sizes: menu 300 wide (board 8's, box glyph U+F187, teal when reachable); Peek
note 2 px teal rule; progress lines 12/400, current one bold with a spinner.
Words (Mac MoveButton, HerdrMove): listed above; "Move to This Mac" becomes
"This desktop".
Steps (linux/bin/reflex-move): reflex sync, bring, creds (machines Reflex made),
session; POST /api/close here and /api/resume there; on a failed resume
/api/resume here again.

Keys: SettingsView-2.2, HerdrMove-1.0, HerdrMove-1.1, HerdrMove-1.2,
HerdrMove-1.3, HerdrMove-1.6, MoveButton-1.0, MoveButton-1.4, MoveButton-1.5,
MoveButton-1.6, Boat-1.1, AgentPopout-3.3.
Not shown: HerdrMove-1.4 (installing the reflex skill into each harness is an
install.sh step with no screen). instabox / boat moves (AgentPopout-3.3's
sandbox half, "New Boat Machine", "Rebuild Template, Then Move") are drawn only
as the faded, CLI-gated row: those CLIs are not on this desktop.
