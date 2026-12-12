# QML plan: Ask bar on Omarchy (L-28)

Goal: a native Omarchy bar where your agents show as beads and a waiting one
can be answered with 1/2/3; this part: SUPER+R, type a task, it lands in the
right agent (local or vps).

Scope: the Ask bar as signed off on Paper (boards 5-6; D55-D60): direction A,
the 11 states of board 6. Not here: Inbox (D38), choose-any-folder, pasted
images, sandbox machines, Profiles (D57). Code is not written until this plan
is approved.

## Seams (measured 2026-12-11)

- Window: `qs.Ui` `OverlayWindow` (layer Overlay, keyboard Exclusive, its own
  fade), the pattern of Omarchy's Emojis and menu: scrim, a card centred by
  anchors, a key catcher, `Commons.Color.menu.*` and
  `Border.surfaceSpec("menu", ...)`. Never edited.
- Opening from a key: Omarchy's `o.bind` takes `{ panel = "<id>" }`
  (`omarchy-shell shell toggle <id>`) or `{ ipc = "<target>.<method>" }`
  (`omarchy-shell <target> <method>`), helpers.lua:115-124.
- A plugin whose kinds list both `bar-widget` and `overlay` is taken over by
  the shell's panel loader (shell.qml `isBarWidgetPanelPlugin`, "e.g.
  omarchy.menu"). Adding an overlay kind to reflex.rail would change how the
  rail itself is owned, so it doesn't.
- reflexd (unchanged, D17), `X-Reflex-Token` header:
  - `POST /api/candidates {text, harness, machine, profile}` -> `{ok, ms,
    threshold, harness, decision{decision: go|choose|error, label, why,
    action}, ranked[{bp, label, action}]}`; failure `{ok:false, error, ms}`.
    Each call is one paid TypeSafe call (263 ms here).
  - `GET /api/folders?q=&machine=` -> `{ok, folders[{path, short, name, desc,
    branch, ageHours}]}`; `machine=vps` gives `vps:` paths.
  - `POST /api/send {pane, text, label}`, `/api/spawn {cwd, kind, profile,
    text}`, `/api/resume {cwd, kind, profile, session, mode, text, label}` ->
    a pending `{id, label, action, due, left, item}`; its receipt arrives in
    `/ws/state` `receipts[{id, ok, detail}]`, as Peek already uses.
  - `POST /api/close {pane}` -> `{ok, error}`.
  - `GET /api/sessions` -> 0 sessions here: `sessions.tsv` is written by the
    Mac app (SessionArchive.swift, 565 lines) and nothing writes it on Linux.
    This box has 2088 pi and 129 claude session files, no codex.
  - `/api/decision/ping` tells "no key" from "no answer".
- Mode rule: `CommandModel.looksLikeProse` (CommandBar.swift:341), ported
  as-is; the Mac has no tests for it, so the table is written here.
- Timing (Mac): local folders at once; TypeSafe after a 500 ms pause; one
  call in flight; answers remembered by words, harness and machine; sent
  closes the bar after 0.7 s.
- Machines for "@": the Mac lists herdr-core's machines. Here: the names of
  `<data>/machines/*.folders` (written hourly from `hc machine ls` by
  reflex-machines) and the machine part of live panes. No process.
- New folder: the Mac spawns into `<parent>/<name>` and creates nothing
  itself; whether hc creates a missing cwd is measured in slice 4.
- Outside change (not this session): reflexd now runs with
  `REFLEX_ROOTS=auto` and a new `reflex-scan` wrapper, so the folder index
  covers home and mounts. The plan reads whatever the index holds.

## Two shapes (design it twice)

A. In the rail's service (recommended). `AskBar.qml` is one `OverlayWindow`
   made by `Service.qml`, shown on the focused monitor. IPC `omarchy-shell
   reflex.rail ask`; SUPER+R is `o.bind("SUPER + R", "Reflex Ask", { ipc =
   "reflex.rail.ask" })`.
   + one plugin, one sync (D41), one install line; the link, state, receipts
     and bead bump are already in the service; the rail stays a plain bar
     widget.
   - Service.qml grows (484 lines now); a hidden window lives in the shell
     from start (unmapped, no timers).
B. Its own plugin `reflex.ask` (kind overlay, the Emojis pattern), loaded on
   demand by `{ panel = "reflex.ask" }`, reading state through
   `shell.serviceFor("reflex.rail")`.
   + Omarchy's standard overlay shape (open/close/toggle, shell.hide).
   - two plugins to sync, enable and install; a cross-plugin API between
     them; loaded on demand, so the first SUPER+R is slower unless
     keepLoaded.

## Data shapes (before code)

In: `/ws/state` (agents, receipts, as the rail), `/api/folders`,
`/api/candidates`.

Derived in `Ask.js` (pure, no Qt):

```
Input    { text, tokens: [{kind: machine|harness|new, value}] }
Mode     search | ask | commands ("/x", no space) | machines ("@x", no space)
Row      { id: "s:<pane>" | "f:<path>" | "new" | "c:<token>",
           kind: session|folder|newFolder|command,
           title, detail, chip: "" | "vps", bp: number|null,
           pick: "" | "pick" | "guess", mark (session: its bead mark) }
AskView  { mode, placeholder, sections: [{title, rows: Row[]}],
           selected: row id, footer: {tone: plain|amber, status, hints[]},
           enter: "Send to pi" | "Open terminal" | "Create folder and start" | ...,
           phase: typing|sending|sent|failed, phaseLabel, thinking: bool }
```

Out: `POST /api/send | /api/spawn | /api/close`, then sending -> sent (its
receipt ok) or failed (the receipt's detail, in plain words).

Rules in code, not prose:
- Selection is a row id. A new list keeps it; only you and TypeSafe's pick
  move it, and the pick only until you have moved it. Hover never does.
- TypeSafe calls cost money: none for search, commands, machines or under 3
  characters; one in flight; a remembered answer is reused.
- Request text goes in POST bodies only. The one argv built from your typing
  is a new folder's name: `[A-Za-z0-9._-]`, not starting with `-` or `.`.
- Panes pass `Rail.validPane`; a folder row's path came from `/api/folders`.
- Every dynamic string is PlainText and clipped; the token is never logged.
- ctrl+backspace closes a session only on a second press within 3 s.

## Files (shape A)

```
linux/plugin/reflex.rail/
  AskBar.qml       OverlayWindow: field, tokens, list, footer, phases
  AskRow.qml       one row (icon, title, chip, pick pill, weight, ctrl slot)
  Ask.js           .pragma library: the derivations above
  Service.qml      ask state, folders/candidates/send/spawn/close, IPC ask,
                   askType <text>, askKey <key> (for the e2e)
  BarWidget.qml    the Ask glyph opens the Ask bar (D43 ends)
  i18n/en.json
  tests/ask.test.mjs
linux/tests/e2e/ask.sh   live stack, like rail.sh
linux/install.sh         SUPER+R line in ~/.config/hypr/bindings.lua, once
```

Dev loop as the rail's (D41, D45): edit, `reflex-rail-sync`, use it,
`linux/tests/e2e/ask.sh`.

## Slices

1. Tracer: `omarchy-shell reflex.rail ask` opens an empty bar on the
   focused monitor, 680 wide, top 22% down; it has the keyboard; Esc or a
   click outside closes it and focus goes back. Proof: validate; look; IPC
   open and close on DP-1 (1.5x) and DP-3; no timer or process while
   closed.
2. Search: live sessions, word filter, Enter opens the terminal
   (reflex-attach), ctrl+backspace twice closes one, ctrl+1..9. Proof: bun
   tests (looksLikeProse table, filter, selection); e2e types "captain" by
   IPC and its rows agree with /api/state; Enter opens one window.
3. Ask: folders at once, the thinking line, TypeSafe's pick on top, Enter
   sends to a session or starts pi in a folder; sending, sent (closes after
   0.7 s, the bead bumps), failed. Proof: e2e sends to a fake agent and its
   screen shows the text; one TypeSafe call per pause and none while
   searching (counted in reflexd's log); at most 5 paid calls per run.
4. Tokens: "/" commands (/pi /claude /codex /new), "@" machines (@vps),
   backspace drops a token; vps scope; new folder named in place, then
   created and started. Proof: tests; e2e @vps rows equal
   /api/folders?machine=vps; a new folder under the parent, cleaned up.
5. States: no decision key (amber footer; you choose and it still sends),
   reflexd offline (search still opens terminals), "↑ pick" pill, ctrl+z
   brings back the last unsent request. Proof: e2e with reflexd stopped;
   each board-6 state through `look --set`, side by side with Paper at 1x.
6. Only if Q64 says so: a Linux session indexer (pi and claude files to
   sessions.tsv, on the reflex-machines timer) and the /resume rows.

Then install.sh adds the SUPER+R bind.

## Changed while building slice 1

- QML refuses `escape` and `type` as method names ("Illegal method name":
  the whole service failed to load, so the rail vanished from the bar for
  about a minute until it was renamed): `clearOrClose`, `typeIn`.
- Hyprland's `reserved` reaches QML as a QVariantList, not a JS Array:
  `Array.isArray` is false, so it is read by length. The e2e catches the
  old read (y 258 instead of 275 and 354).
- The bar's place uses the live reserved strip (22 px on both monitors),
  not the 26 px bar capture the board was drawn on: y 275 on DP-3 (board
  278), 354 on DP-1.
- The rail's Ask glyph still opens the web app (D43) until slice 3, when the
  bar can send.
- The e2e waits 0.3 s after "revealed" before a screenshot: the first DP-1
  shot was blank.

## Changed while building slice 2

- Closing a session is ctrl+shift+backspace twice, not ctrl+backspace: on
  Linux ctrl+backspace deletes a word, and two quick ones while editing a
  lookup would end an agent. A held key's repeats never count as the second
  press. (Q69)
- Search matches the place with your home as ~, as the Mac does, so
  "utopia" (in /home/utopia) is not a match for every session.
- Recents (the Mac's): <data>/ask-recents.json, touched when Reflex opens a
  terminal and when a reflex.<pane> window takes focus
  (ToplevelManager.activeToplevel.appId). Gone panes stay until pushed out
  of the 60, as on the Mac; they are never listed.
- Folder rows in search, "type a request to send it" and "/ commands" come
  with the slices that make them work (3 and 4).
- A warning (close armed, close failed) takes the whole footer, and its
  icon is amber: this theme's urgent is grey.
- QML takes whole pixels in font.pixelSize: 11.5 failed to load the service
  and the rail left the bar for about a minute again. 11.5 and 10.5 px are
  pointSize x 0.75. qmllint does not catch this or the method names.

## Changed while building slice 3

- TypeSafe's calls are counted by the bar (dump .ask.asked): reflexd logs
  none, so "counted in reflexd's log" was not possible.
- reflexd takes about 15 s to answer /api/candidates when its pane reads
  are cold (3 s warm); TypeSafe itself takes about 0.3 s. Measured with
  /api/explain (same context, no model call): 15.5 s cold, 3.0 s warm. It is
  reflexd reading 12 panes from herdr-core one after another, not the bar.
  The bar is usable meanwhile: you can choose and send before it answers.
- No TypeSafe call once a request is sending: the 500 ms pause still ran
  after a quick ctrl+enter and paid for a ranking nobody saw (the e2e's
  call count caught it).
- No memory context is sent with /api/candidates (the Mac sends its
  Memory); Linux has none yet.
- The "new folder" pick has no row until slice 4: until then a pick of
  "new" puts nothing on top and you choose.
- Weights under 1% are left blank, as on the board (the Mac shows 0%).
- The rail's Ask glyph opens the Ask bar (D43 ends); a right click opens
  the web app.
- Enter before TypeSafe answered (wait, then send if sure) is unit-tested
  only: live, it could send the e2e's words to one of your agents.

## Changed while building slice 4

- The `parent` property name is Item's own and FINAL: the service failed
  to load ("Type AskBar unavailable"); reflex-rail-sync put the last build
  back at once, and now prints the QML error behind it, not only that line.
  Renamed `newParent`.
- Where new folders go is REFLEX_NEW_ROOT in reflexd.env, set here to
  /mnt/hdd2/projects (D61); install.sh writes it commented out.
- Commands list every config harness on PATH (7 here: pi first, then
  claude codex agy pi-fabric opencode grok), not the board's 3.
- The suggested name keeps the Mac's three words: "a status page for the
  vps" is status-page-vps (the board drew status-page).
- e2e section 7 makes a real folder and starts real pi in it: one call of
  pi's own model per run, then the agent is closed and the folder removed.
- A name that is already a folder is not caught: reflexd's mkdir -p keeps
  it and pi starts in it (the Mac does the same).

## Changed while building slice 5

- A property named \`lost\` (the draft) hid Service's own \`lost(reason)\`:
  the link never noticed reflexd stop, so the bar stayed "connected" and
  asked a dead reflexd. The e2e caught it ("the rail did not see reflexd
  go"). Renamed \`unsent\`.
- The pick button's Row had \`id: pickRow\`, which hid the function
  pickRow: ctrl+1..9 threw. The e2e's section 5 caught it. Renamed
  pickLine. A scan of ids against function and property names found no
  other clash inside one component. QML lint catches neither.
- While checking that by hand, ctrl+9 on the lookup "pi" landed on a
  folder row and started a real pi in pi-fabric-captain (t2h0); closed at
  once, turn 0, nothing sent. ctrl+N in tests only on rows the test made.
- A draft needs words: a token alone is not kept (the Mac keeps it).
- The draft file is watched; the e2e keeps yours and puts it back.
- The offline icon is nf-fa-plug; the board drew a circle.
- Binding-loop warnings (AskBar rows, OverlayWindow scaleReady) predate
  slice 5: 8 and 32 in the three days before. Not fixed here.

## Slice 4 shapes (before code, D65)

Seams measured 2026-12-11:
- `/api/config` gives `choices` (claude codex agy pi pi-fabric opencode amp
  grok), `machines` (vps) and `machineStates` (vps connected): the
  commands and the "@" list come from it, not from files. On PATH here:
  all but amp.
- reflexd's spawn runs `mkdir -p` on a new local folder itself
  (main.ts perform 'spawn'): the bar never runs a command built from your
  typing; it only sends the path.
- A machine's pane is "vps/t3"; its folders "vps:/path"; no vps agent is
  live now, and the vps index has one folder (jev-fabric).

```
Tokens   { machine: "" | name, harness: "" | kind, newFolder: bool }
Mode     search | ask | commands ("/x", no space) | machines ("@x", no space)
Row      + kind command { token: "/pi" | "/new" | "@vps", apply: Tokens part }
         + kind newFolder { id "new", path: <parent>/<name>, name }
Enter    + { act: apply, apply } | { act: name, name } | { act: badName }
         start gets isNew
Service  harnesses: config choices kept as specs; a profile rides on its
         harness being on PATH (one `sh -c 'command -v'` with the kind as
         argv, when choices change);
         machines: [{name, state}]; newParent from reflexd.env
         REFLEX_NEW_ROOT, else the first explicit REFLEX_ROOTS entry, else
         $HOME.
```

Rules:
- Commands: your default harness first, the rest in config order, then
  /new (left out under a machine token: a new folder is this machine's).
  /resume stays hidden (D61).
- "/word " (the whole field) and a leading "@word " become tokens;
  backspace on an empty field drops the last (/new, then /harness, then
  @machine). Picking a token asks for the list again at once.
- A harness token: ask mode, only that harness's sessions, new sessions
  start with it, TypeSafe gets it. A machine token: only that machine's
  sessions and folders (its folders even with nothing typed, as board 6),
  TypeSafe gets it, no new folder.
- /new: ask mode, the list is only the new folder (board 7), on top and
  selected, under "Other" with no TypeSafe pill, and no TypeSafe call:
  its pick is already yours.
- New folder: Enter names it in place (the request's words, as the Mac's
  suggestedName), Enter again starts it. A name keeps [A-Za-z0-9._-],
  spaces and / become -, it can't start with . or -; a bad one shakes and
  says why. The rows hold still while you name (a state update would
  otherwise rebuild the row under your caret).
- No TypeSafe call for commands, machines or /new.

## Slice 5 shapes (before code, D66)

Seams measured 2026-12-11:
- The Mac: Draft {text, images, harness, machine}, saved when the bar is
  let go unsent (Esc, or left too long), cmd+Z on an empty field brings it
  back, footer "cmd+Z bring back “…”" (36 characters); the pick pill
  when scrolled down and the pick is above the rows on screen; a pick that
  lands while scrolled down moves the selection, not the list (quietPick);
  footer "reflexd offline" before TypeSafe's states.
- Service.lost() sets agentState to null, so the bar offline lists nothing
  today. Opening a terminal is reflex-attach on hc: no reflexd.
- No free way to make reflexd say TypeSafe failed: each call that reaches
  it reads the sessions and asks TypeSafe.

```
Draft      { text, harness: "" | kind, machine: "" | name, newFolder }
           a request (ask mode, typing or failed, words typed); kept in
           ~/.local/state/reflex/ask-draft.json (0700 folder: yours;
           survives a logout and a reboot, as the Mac's Draft file does);
           memory only without it
PickAbove  null | { id, title, guess }   scrolled > 8 px, the answer is
           for these words, the pick is listed above the first row shown
Footer     + offline: amber, "reflexd offline", hint
             "systemctl --user start reflexd"; Enter only opens a session
           + lost (field and tokens empty): "ctrl+z bring back “…”"
Enter      + { act: "offline" } for a send, start or new folder while
             reflexd is down: a shake; the words stay
Service    knownState: the last state reflexd sent, kept while it is down
```

Rules:
- Offline the bar lists the sessions it last knew; Enter on one opens its
  terminal; nothing is sent, started or asked; tokens still work. Back
  up, the list and TypeSafe follow at once.
- Esc clearing a request, and the bar closing with one unsent, keep it
  as the draft; ctrl+z on an empty field brings it back with its tokens;
  anywhere else ctrl+z is the field's own undo.
- Opening the bar puts back what it was left holding: a request waits until
  you send it or Esc lets it go (ctrl+z then brings it back, as after a shell
  restart). Alt+Enter adds a line; ↑↓ remember the caret, so a ↓ ↓ ↑ comes back
  one row while the caret has not moved.
- The "↑ TypeSafe's pick" button selects the pick and scrolls to it.
- askNoAnswer (IPC, for the e2e): lands "TypeSafe could not answer" for
  the words typed, as reflexd says it; it can't send anywhere.

## Choices made here (say if wrong)

- Closing uses OverlayWindow's own fade (Omarchy motion, as D42), not the
  Mac's 160 ms.
- The list stops at 340 px and scrolls (spec).
- /claude and /codex show because both are on PATH here; a harness not on
  PATH is left out of the list.
- The e2e drives keys over IPC, not wtype: the bar takes the keyboard and
  typed keys would land in your windows if focus moved (as Peek).

## Open (R20)

- Q63 shape A or B.
- Q64 /resume: build the Linux session indexer (slice 6), or leave /resume
  out of v1 (hidden while there are no sessions).
- Q65 new folder parent: /mnt/hdd2/projects (D20).
- Q66 approve the plan and start slice 1.
