# Boards spec: Ask bar on Omarchy (L-5, boards 5-6)

Draft for review, 2026-12-11 (R17). Nothing drawn yet: spec before canvas.
Sources: app/Sources/Reflex/CommandBar.swift (the Mac Ask bar, ⌥⌥),
ReflexApp.swift:1068 + Panels.fit (top centre, 680 wide), docs/design.md
(Surfaces, Motion), Design.swift (Tone, Type), Client.swift (/api/candidates,
/api/send, /api/spawn, /api/resume); a live /api/candidates answer here
(TypeSafe, 263 ms decision); Omarchy qs.Ui (OverlayWindow, KeyboardPanel,
FilterInput, TextField) and Color.menu; boards 1-4 and the Kit page.

## What it is (the Mac's, kept)

One field, two modes told apart as you type:
- search: a few words ("reflex") find a session; Enter opens its terminal.
  No decision-model call, so it is instant.
- ask: prose ("fix the flaky e2e test in the rail") is a request. The list is
  where it could go: live sessions, folders to start one in, earlier
  sessions to resume, a new folder. A local match fills it at once;
  TypeSafe's ranking replaces it a moment after you pause, its pick on top.
  Enter sends to the selected row.
Nothing moves the selection but you and the decision model; hovering never
does. Opens instantly (used all day); leaves in 160 ms.

## Brief

- Direction: the Mac's Ask bar in Omarchy dress. Quiet greys like the rail;
  one accent, violet, for the decision model's pick (Tone.route #9E7AFF).
- Chrome: Omarchy's menu surface (Color.menu: theme background, text, 2px
  border, selected row = text at 8%, selected text = accent), so a theme
  that styles Omarchy's menu styles the Ask bar. Square corners.
- Type: JetBrainsMono Nerd Font. Field 16/400 (Mac 19 in SF; this font runs
  wider), row title 13/700, detail 11.5/400, section header 11/700, footer
  12/400, keycaps 11/700. Same tones as boards 1-4: working #5C8CFF,
  waiting #FFB021, done #40D187, other machine #29B3C7, route #9E7AFF.
- Width 680 (the Mac's). List up to 340 tall, then it scrolls.

## Inventory

Field:
- Mode glyph: magnifier (search) or sparkle (ask); pulses while TypeSafe reads.
- Tokens before the text: @vps (teal), /pi /claude /codex (violet), /new
  (green), /resume (blue). Backspace on an empty field removes the last one.
- Text, 1-6 lines (Shift+Enter for a new line).
- Placeholder by state: "Search sessions, or ask your agents…", "Search or
  ask on vps…", "Ask a new claude session, or your agents…", "What's the
  new project for?", "Find an earlier session…".
- Trailing: spinner while sending, green check when sent.
- Thinking line: a 2px line along the field's bottom edge while TypeSafe reads.

List:
- Section headers: "TypeSafe's pick" (or "best guess"), "Sessions" ("Open a
  session" in search), "Start in a folder", "Resume", "Other", "Commands".
- Row: icon, title, harness, machine chip when not here, detail (middle-cut
  path), pick pill ("TypeSafe" violet, or "best guess" amber), weight (97%),
  ctrl+1..9 slot shown on the selected row. Icons: a session uses its rail
  bead (same marks as board 3), folder, new folder, resume, command glyphs.
- Selected row: menu selected background; hover only faint.
- Scrolled past the pick: a "↑ TypeSafe's pick · <title>" pill at the top.
- New folder: Enter on its row turns it into an inline name field.

Footer:
- Left, status: hints ("↑↓ choose", "ctrl+enter send & open", "/ commands"),
  or "TypeSafe is reading…", "TypeSafe · 263 ms", "TypeSafe isn't sure —
  ↑↓ to choose", "No session matches “x” — write it as a sentence to send
  it", "Indexing your projects…", "reflexd offline", "ctrl+backspace again to
  close t7 — it ends the agent".
- Right: what Enter does + keycap: "Send to pi", "Start pi in reflex", "Open
  terminal", "Resume", "Name the new folder".
- Failed: the reason in plain words; no key yet -> "Run reflex-decision-key
  in a terminal" (the Mac's "Set up Routing" button).

Phases: typing, sending ("Sending · pi in reflex"), sent (check, then
closes), failed.

## Linux changes (proposed)

- Opens on SUPER+R (free here; SUPER+CTRL+R and friends are taken) and from
  the rail's Ask glyph, which stops opening the web app (D43 ends).
- Keys: the Mac's ⌘ becomes ctrl. ctrl+enter send and open; ctrl+1..9 that
  row; ctrl+backspace twice closes a session; ctrl+z brings back the last
  unsent request; ctrl+shift+enter a dry run (where Enter would send the
  words, TypeSafe's ms, nothing sent — the Mac's Try routing, here in the bar);
  tab / shift+tab, ctrl+n / ctrl+p and ↑↓ choose; esc clears, then closes.
- Opening puts back what the bar was left holding: a request stays until you
  send it or esc lets it go (ctrl+z still restores drafts after that, or after
  a shell restart). Alt+enter adds a line; ↑↓ remember the caret.
- Cut from v1 (later): "Choose…" any folder (needs the desktop's folder
  picker), pasted images, Mac-only machines (Boat sandboxes), Profiles
  accounts (D49). Kept: sessions, folders, new folder, resume, commands, @vps.

## Flows

1. SUPER+R -> the bar is there at once with the keyboard; the list shows
   live sessions.
2. Type "reflex" -> sessions matching it -> Enter opens that terminal.
3. Type a request -> local folders and sessions at once -> pause -> the
   thinking line runs -> TypeSafe's pick lands on top -> Enter -> "Sending ·
   pi in reflex" -> check -> the bar closes -> the bead bumps (rail).
4. "/" -> commands; "@" -> machines; picking one becomes a token.
5. No key or reflexd down -> the footer says so; search still works.

## Boards (Paper file "Reflex on Omarchy", new page "Ask bar")

5. Ask bar / where it opens, two directions (design it twice), each on a
   captured DP-3 screen at 1x:
   A "Mac bar": centred, its top 22% down the screen (corrected while
     drawing: ReflexApp.barTop puts it at 78% of the visible frame from the
     bottom, Spotlight-like, not hanging from the bar), field and list as two
     stacked surfaces as on the Mac. Recommended: it is where your eyes go
     for a keyboard-first bar, and it is the Mac's placement.
   B "From the glyph": grows out of the rail's Ask glyph at the top right as
     an Omarchy KeyboardPanel, one card, the same family as Peek.
6. Ask bar / states, in the chosen direction: just opened, search, ask while
   TypeSafe reads, TypeSafe's pick, commands (/), on vps (@vps), naming a new
   folder, sending, sent, failed (no key), reflexd offline. Real content from
   this machine (pi in reflex, vps folders).

## Not on these boards

Inbox (after these, D38), motion beyond annotations, the folder picker,
images, Settings.
