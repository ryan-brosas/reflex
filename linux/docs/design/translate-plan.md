# Translating the Mac app to Omarchy

Goal (user, 2026-12-11): "develop or translate most of the mac stuff into
linux/omarchy first, then we can bring [e2e] up". Live e2e is paused until
then; unit tests and `./linux/check.sh --linux-only` still run on every change.

Source: the translate wave in `.scratch/linux-omarchy/translate/` (9 workers,
one per Mac cluster, plus agy as a second opinion). Spot-checked in code:
reflexd takes routing memory in `/api/candidates` (Linux sends none);
reflexd reads `sessions.tsv` but only the Mac app writes it; `/api/stopped`
exists and Linux never calls it; `scripts/reflex-feed.sh` defaults to
`~/Library/Application Support/Reflex`.

Rules: ADR 0001 (bar, Peek, Ask bar in the QML plugin; inbox, feed, settings
in the web UI), ADR 0002 (no daemon edits; Linux behaviour from linux/).

## Wave A: small, high value, no new decisions

| # | Feature | Mac | Linux home | Effort |
|---|---|---|---|---|
| A1 | Routing memory: the last 6 h of sends and your overrides go to TypeSafe, so "also add tests there" lands right | Memory.swift | Service.qml, Ask.js | S |
| A2 | Quiet when you're looking: no wait notification when its terminal is focused; opening a terminal clears its inbox items | Client.swift seen() | Service.qml | S |
| A3 | Keep awake while agents work (60 s grace, battery floor) | KeepAwake.swift | systemd-inhibit from the plugin or a linux/bin helper | S-M |
| A4 | Stopped agents: resume or dismiss the ones hc lost | Sessions.swift, /api/stopped | Rail, Peek | S |
| A5 | Feed and gate scripts find reflexd on Linux | reflex-feed.sh, reflex-gate.sh | linux/bin wrapper or env | S |

## Wave B: past sessions

| B1 | Session index: Claude, pi, Codex session files into sessions.tsv, on a timer | SessionArchive.swift | linux/bin + systemd timer | M |
| B2 | Ask bar /resume and fork over past sessions | Sessions.swift, CommandBar | AskBar.qml, Ask.js | M |

## Wave C: rail and Ask bar extras

| C1 | Bead right-click: open in files, editor, shell (vps through hc), close | OpenIn.swift | BarWidget.qml + linux/bin/reflex-open-in | M |
| C2 | Paste or drop images into the Ask bar | Attachments.swift | AskBar.qml | M |
| C3 | Notify when an agent finishes or posts to the feed; unread count on the Ask glyph | InboxView.swift | Service.qml, BarWidget.qml | S-M |
| C4 | Claude's session file for Peek (whole AskUserQuestion text, choice descriptions) | Asks.swift read/pending | Question.js + a reader | M |
| C5 | Terminal title shows the agent, not the pane id | ReflexApp.swift | reflex-attach | S |

## Wave D: deferred by earlier decisions (need a yes)

- D38 native Inbox popup from the rail; D49 Profiles page in web Settings;
  D8 Permission Guard (gate hooks, mode picker, verdicts in Peek); D9 phone
  pairing over Tailscale; machine setup helper (ssh checks, hc machine add);
  mesh bus (`reflex home`, `reflex move self`); moving sessions and
  instabox/boat sandboxes (Effort L, Mac-centred today).

## Wave E: system

- Update notices (hc, herdr, jev; never omarchy-update); first-run readiness
  check in install.sh; herdr-core supervision with backoff; Routing settings
  (provider picker, test) in web Settings.

## Not translated

Sparkle, notarizing, DMG, camera extension, voxl streaming, double-tap Alt,
edits under /usr/share/omarchy (out of scope v1).
