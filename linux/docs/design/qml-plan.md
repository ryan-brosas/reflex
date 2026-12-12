# QML plan: Rail + Peek on Omarchy (L-18)

Goal: a native Omarchy bar where your agents show as beads and a waiting one
can be answered with 1/2/3, without opening its terminal.

Scope: Rail and Peek, as signed off on Paper (D35, D36). Not here: Ask bar
(boards next, D40), Inbox (board after that, D38), Permission Guard (D8),
hermes answers (D6). Code is not written until this plan is approved.

## Seams (measured 2026-12-11)

- Plugin kit (`/usr/share/omarchy/shell/Ui`, never edited): `BarWidget`,
  `WidgetButton`, `KeyboardPanel` (takes keyboard focus:
  `WlrLayershell.keyboardFocus: open && !yielding`; `PopupCard` does not, so
  Peek is a KeyboardPanel), `ShellIpc` (clock: `target: "omarchy.clock"`),
  `Translations`, `bar.showTooltip(target, text)`.
- Commands: `bar.run(string)` runs `bash -lc <string>`; `Util.execArgv(argv)`
  runs an argv with no shell. Anything built from agent data goes through
  execArgv only.
- Notifications: `omarchy-notification-send ... --action <label> <program>
  [words...]`; the toast draws text as `PlainText`.
- IPC from outside: `omarchy-shell <target> <function> [args]`.
- Terminal: `xdg-terminal-exec --app-id=<id> hc attach <pane>`;
  `omarchy-launch-or-focus <pattern> -- <argv>` focuses a window whose class
  matches, else launches.
- reflexd (unchanged, D17): `/ws/state?t=<token>` pushes the whole state on
  change (`statePayload`, deduped); `POST /api/answer {item, key, pane}`,
  `POST /api/dismiss {item}` with `X-Reflex-Token`.
- Token and port: `~/.local/share/reflex/reflexd.env` (D23), read with
  Quickshell `FileView`.

## Data shapes (before code)

In, from `/ws/state` (live keys checked 2026-12-11):

```
State  { now, agents: Agent[], inbox: Item[], herdr, feed{rev,open,urgent}, ... }
Agent  { pane, name, kind, status, cwd, title, seq, session, parent }
         status live: idle | working | blocked | done   (type also has finished, unknown)
         pane: "t7" here, "vps/t7" on another machine
Item   { id, kind: ask|ready|reply|route|note, pane, agent, title, body,
         options: [{key, label, action}], at }
```

Derived in `Rail.js` (pure, no Qt):

```
Bead     { pane, machine: "" | "vps", kind, folder: basename(cwd),
           mark: working|waiting|done|idle|stopped, askId: number|null, since }
           blocked -> waiting; done|finished -> done; unknown -> stopped
RailView { beads: Bead[] (at most 12; past that a state row
           {state: true, mark, count}), more: number (always 0 now), down:
           boolean, inboxCount: number (kept for the Inbox entry, D38; hidden
           in v1) }
PeekView { pane, itemId, head: "pi · herdr", machine, age: "2m",
           question: string (first 6 lines), clipped: boolean,
           options: [{key, label}] (at most 9) }
```

Out: `POST /api/answer {item, key, pane}`, then Peek shows sent or failed.

Rules in code, not prose:
- Order: waiting, working, done, idle (the Mac's Rail.states); inside a state
  the panes switched to last first (Service's recents), then the place the
  pane first got (Rail.order). A state change moves a bead now.
- Fold (D30): over 12, done and idle beads become one row per state with its
  count; working and waiting always show.
- Pane ids pass `^[A-Za-z0-9._:-]+(/[A-Za-z0-9._:-]+)?$` or the bead does
  nothing.
- Every dynamic string is `Text.PlainText` and clipped to a length cap before
  it reaches a tooltip, a notification or the card.
- The WebSocket URL holds the token: never logged, never in an error string.

## Files

```
linux/plugin/reflex.rail/
  manifest.json     service + bar-widget, defaultSection right
  Service.qml       one per shell: FileView(env) -> WebSocket, the model, ShellIpc "reflex.rail"
                    (dump, reconnect); POST via XMLHttpRequest (slice 4)
  BarWidget.qml     one per monitor: beads, a row per folded state, Ask glyph;
                    reports beads drawn
  Bead.qml          the approved marks drawn with QtQuick.Shapes
  Peek.qml          KeyboardPanel anchored at the waiting bead
  Rail.js           .pragma library: the derivations above
  i18n/en.json
  tests/rail.test.mjs   bun test; loads Rail.js in a vm with the pragma stripped
                        (as carlotran4.herdr does)
linux/bin/reflex-attach   validate pane, then launch-or-focus hc attach
linux/tests/test-attach.sh
linux/bin/reflex-rail-sync   copy plugin, stamp hash, restart shell on change, wait for it live
linux/tests/e2e/rail.sh      live-stack e2e (D45), with fake-agent.sh
```

Dev loop (D41, D45): edit, `linux/bin/reflex-rail-sync`, use the bar, run
`linux/tests/e2e/rail.sh`. Each slice adds its steps to the e2e.

## Slices

Each ends with its proof; nothing moves on with a check NOT RUN unless
said so.

1. Tracer: manifest, Link, plain dots from live state, on the bar at the
   start of the right section (D28). Proof: `omarchy plugin validate`;
   `omarchy agent look plugin`; QtWebSockets loads inside omarchy-shell (the
   open risk from L-1); 9 dots match `/api/state`; no timer or process runs
   while connected; reconnect timer runs only while down.
2. Rail: Bead marks (board geometry, never clipped), order, fold, vps badge,
   tooltip, empty, reflexd down. Proof: `bun test` for Rail.js incl.
   markup-shaped names; `omarchy agent look plugin --set` per board-2 state,
   compared with Paper board 2 at 2x.
3. Click: a bead opens its terminal (`reflex-attach`, D18); a second click
   focuses it. Proof: test-attach.sh (fake hc and launcher, hostile pane ids);
   live click.
4. Peek: KeyboardPanel from the waiting bead; 1-9 answer, Enter opens the
   terminal, Esc closes; sent and failed states. Proof: Rail.js tests for
   PeekView; live run where a real pi agent blocks and is answered from Peek
   (the v1 proof in MAP).
5. Waiting signal: amber bead bumps once; one notification with an Answer
   action running `omarchy-shell reflex.rail peek <pane>` (D15). Proof: one
   notification per wait, none on reconnect; IPC opens the right Peek.

Then `install.sh` installs the plugin and puts it on the bar.

## Changed while building slice 2

- Bead size and gap are fixed 12 and 6 px, not Style.space(): this bar's font
  size makes Style.space(12) draw 10 (measured), and the boards were approved
  at 12 against this bar.
- Tooltip second line (the question) moves to slice 4: an ask item's body is
  the screen's last 24 lines (core.ts:277), so the question must be parsed
  out, as Peek needs anyway. (Corrected in slice 4: the JSON key is
  `options`; `opts` is only core.ts's own name.)
- vps badge never fades: reflexd's state says nothing about machine
  reachability. Needs a daemon field later (D17: no daemon edits now).
- D46 hold: from the first failure, 15 s; reconnecting gives reflexd a fresh
  15 s to list agents; any live agent replaces the held beads at once.

## Changed while building slice 3

- reflex-attach asks `hc get <pane>` first: a finished terminal makes
  `hc attach` exit 11 at once, which would flash a window. It notifies
  instead.
- Its own exact class match, not omarchy-launch-or-focus (regex on class
  and title).
- Every bead opens its terminal until slice 4 moves waiting beads to Peek.
- The e2e drives `omarchy-shell reflex.rail open <pane>`, the call a click
  makes; no virtual pointer is installed to click for real.

## Changed while building slice 4

- pi's choice lists put "→" before the selected line; reflexd reads ❯ > › ▶
  menus (core.ts isArrowMarker), not →, so a real pi question reaches the
  inbox with no options and /api/answer has nothing to press. Linux-side
  fallback, no daemon edit (D17): Rail.menuOf reads the → list from the
  item's body, and Peek answers it with `hc keys <pane> [up|down]... enter`
  (only those words). Upstream fix is one character in reflexd: Q49.
- Question: the line above the active choices (EdgeStrip.swift
  questionLine, plus →), wrapped to 6 lines on the card. "" when no prompt
  is on screen: the card says to answer in the terminal.
- reflexd answers count as sent once its receipt for the dispatch says ok
  (undo is 0 here), or after 5 s queued.
- Peek state lives in the one service (peekPane/peekScreen/peekPhase), the
  card in each monitor's bar copy; IPC `peek <pane> [screen]` and
  `peekKey <1-9|tab|enter|esc>` for slice 5's notification and the e2e.
- Peek takes the keyboard (KeyboardPanel), and a click on another monitor
  closes it (KeyboardPanel's own dismiss): by design, but a Peek opened by
  IPC while you type takes your next keys.
- Answered in the terminal, reflexd keeps the ask a few seconds
  (stabilizeBlockedAgent) before it goes; the card says "moved on" then.

## Changed while building slice 5

- A wait is a pane's span of status blocked (the amber span); a new ask id
  while still blocked is a new question, so a new wait. reflexd keeps ids
  through working blips. The first listing with agents after the link comes
  up is quiet: a restarted reflexd lists none for 3-8 s and renumbers items.
- Notification: `omarchy-notification-send --app-name Reflex -g \uf08e -u
  normal --transient <headline> <question> --action Answer omarchy-shell
  reflex.rail peekHere --with <pane>`; the card click runs Answer too. The
  pane goes after --with, where the script keeps untrusted words. Agent text
  starting with "-" gets U+2060 first, so it is never read as an option
  (--image=...).
- Transient (no history, not restored): an answered wait's toast would be
  stale. The shell keeps a visible toast after its sender closes it, so an
  answered wait's toast stays its 8 s (normal urgency); the bead is the
  lasting signal.
- IPC `peekHere <pane>`: Peek on the focused monitor; with no question left,
  the agent's terminal. Dump `peeked` counts Peeks by click, notice, ipc.
- Bump: scale 1 to 1.24 and back in 350 ms (Mac Motion.arrive, spring 0.35 s,
  bounce 0.35), about the centre; a bead rebuilt mid-bump carries on. None
  with reduced motion.
- e2e reads notifications off the session bus (dbus-monitor).

## Choices made here (say if wrong)

- A blocked agent with no ask item in the inbox is amber, but clicking it
  opens its terminal: there is nothing for Peek to answer.
- Bead geometry ships as approved on Paper (r 4.9 and 5.0 in 12 px), not
  the Mac's overflowing r 6.
- Text and colours: bead colours fixed (Tone, as on the boards, since this
  theme is all greys); everything else from the theme.

## Open (R10)

- Q39 plugin install: copy (like web and scripts, D24) or symlink (D5).
- Q40 Peek motion: KeyboardPanel's own (Omarchy shell motion, D10) or the
  Mac's 240/160 ms from the boards spec.
- Q41 Ask glyph before the Ask bar exists: opens the Reflex web app.
- Q42 approve the plan and start slice 1.
