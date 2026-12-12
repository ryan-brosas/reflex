# Boards spec: Rail and Peek on Omarchy (L-5)

Approved 2026-12-11 (R6, D28-D32). Corrected against the Mac source before
any canvas write; see "Changed after source check".
Sources: docs/design.md (Rail, Beads, Peek, Motion), app/Sources/Reflex/
EdgeStrip.swift (bead marks), Design.swift (Tone, Type, KeyCap), D1, D2, D6,
D10, D14, D15, D18; Omarchy theme + Style.qml measured 2026-12-11.

## Brief

- Direction: Reflex's beads and peek, drawn as a native Omarchy bar widget and
  popup card. The bar stays quiet and monochrome; colour appears only when an
  agent's state changes, and amber (waiting) is the one loud moment.
- Ground and chrome (current theme): bar #000000, text #efefef, secondary
  text #b3b3b3 (dark_foreground), muted #686163, popup border #7d7d7d 2px,
  square corners (Hyprland rounding 0).
- State colours (Tone, Design.swift): working #5C8CFF, waiting #FFB021,
  done #40D187, idle = text at 28%, other machine #29B3C7.
- Type: JetBrainsMono Nerd Font (the bar's font), 400 and 700. Bar 12px.
  Peek: title 13/700, question 13/400 at 19px leading, meta 11/400,
  keycaps 11/700 (Mac Type.title/body/meta/count).
- Motion (annotated, not drawn; design.md): working arc turns; waiting bead
  bumps once on arrival (the only bounce); peek buds from its bead, enter
  240 ms ease-out-quint from scale 0.97 with 3-4 px blur, exit 160 ms;
  reduced motion keeps opacity only.

## Inventory

Rail (bar widget, start of the right section, D28):
- Bead: one per agent, the Mac marks (EdgeStrip.swift:146-160), 12px frame,
  6px gap:
  - working: blue track ring at 25% plus a 72% arc that turns (1.6px).
  - waiting: amber dot at 62% with a ring (design.md: "amber with a ring").
  - done: green dot at 62%.
  - idle: text colour at 28%, dot at 50%.
  - stopped (lost by hc): empty ring at 32%.
- Other machine: a 5px teal badge at the bead's shoulder (Mac), faded to 40%
  while that machine is unreachable. Tooltip names the machine.
- Overflow (D30): when there are more than 12 beads, working and waiting keep
  a bead each, and the idle and done ones fold into one row per state with its
  count (a glyph and a number); clicking any row opens the All agents list.
- Order: waiting first, then working, done, idle; inside a state the agent you
  switched to last comes first (the Mac's Rail.ordered). A state change moves
  a bead now.
- Ask glyph: Nerd Font U+F08E (arrow out of a box), the Mac's
  arrow.up.forward.app. Click or SUPER+R opens the Ask bar (boards later).
- Tooltip (Omarchy tooltip): "pi · herdr · waiting 2m" and the question's
  first line.
- Empty: Ask glyph only. reflexd down: Ask glyph muted, tooltip
  "Reflex is not running".

Peek (popup card budding from the waiting bead, D29):
- Header: bead, agent kind and folder ("pi · herdr"), machine when not here,
  waiting time.
- Question: the agent's prompt, up to 6 lines, then "..."; full text in the
  terminal.
- Answers: rows of KeyCap (18x18, tint 16% fill + 28% border; square here)
  + label, from the inbox item's options.
- Footer: "enter open terminal" and "esc close".
- States: ask, long question, sent (closes), failed ("pi moved on" or
  "couldn't send", with open terminal).

## Flows

1. Agent starts waiting -> bead turns amber and bumps once -> one Omarchy
   notification ("pi is waiting · herdr" + question). Nothing takes focus.
2. Click the amber bead or the notification -> Peek buds from that bead with
   keyboard focus.
3. Press 1/2/3 or click a row -> "Sent" -> Peek closes -> bead turns blue.
4. Enter in Peek -> the agent's terminal opens (hc attach, D18).
5. Click a bead that isn't waiting -> its terminal opens (D18).

## Boards

Paper file "Reflex on Omarchy" (D31). Real 1x size, inspected at 2x.

1. Rail / in context: the captured DP-3 bar (1920x26) with the rail at the
   start of the right section.
2. Rail / states: calm, one waiting (+ tooltip), many + vps, empty, down.
3. Rail / bead marks, two directions (design it twice):
   A "Mac beads": the marks above (recommended: same as the design).
   B "Bar glyphs": Nerd Font glyphs like the neighbouring bar modules
   (spinner, question, check, filled and hollow circle), each in its colour.
4. Peek / states: ask, long question, sent, failed, each under its bead.

## Changed after source check (before drawing)

- Spec said direction A was "colour only, as on the Mac". Wrong: the Mac
  already varies shape per state (EdgeStrip.swift:146-160). A is now the Mac
  marks; B is a genuinely different glyph direction.
- vps group divider replaced by the Mac's teal shoulder badge.
- Bead 8px/14px slot replaced by the Mac's 12px frame.
- Ring geometry (after user review, "circles cut off"): working track/arc r 4.9 and
  waiting ring r 5.0 in a 12-unit box, so strokes end at 5.7 of 6 and never
  touch the box edge (measured: 95/96 px filled before, 2-17 px margin after).
  The Mac strokes a radius-6 circle and lets it overflow its frame; QML Shape
  can do the same, Paper SVG clips.
- Peek motion uses the Mac tokens (240/160 ms), not Omarchy PopupCard 180 ms.

## Not on these boards

Ask bar (next round), notification styling (Omarchy's own), feed and inbox
(web UI, D1), Permission Guard (D8).
