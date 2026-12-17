# AGENTS.md

Guidance for coding agents working in this repository.

## Project Focus

This fork owns the **Linux / Omarchy integration** for Reflex (upstream macOS app + daemon at `monotykamary/reflex`).

Before changing architecture or terminology, read:
- `linux/docs/adr/0001-native-shell-plugin.md` — everyday Linux bar/Peek surfaces live in the native Omarchy QML plugin (`linux/plugin/reflex.rail`); inbox, feed, and settings use the existing `web/` UI via `reflex-web`; `reflexd` stays the single state owner.
- `linux/docs/adr/0002-settings-not-daemon-edits.md` — keep `daemon/` unchanged for Linux defaults. Pass Linux paths, sockets, credentials, and scan behavior through `linux/systemd/`, `linux/bin/`, and `linux/install.sh`.
- `linux/docs/adr/0004-allowlisted-daemon-endpoints.md` — amends 0002: `reflexd` may add narrow, OS-neutral, token-authenticated endpoints (`/api/settings`, `/api/action`, `/api/data/<name>`, `/api/session-reply`) with an explicit allowlist and tests. Linux paths, systemd and desktop commands still live in `linux/`.
- `linux/GLOSSARY.md` — canonical UI and doc terms (`Agent`, `hc`, `Machine`, `Hub`, `Rail`, `Bead`, `Waiting`, `Peek`, `Ask bar`).

## Repository Layout

- `linux/install.sh` — builds `reflexd` for Linux x64, installs binaries/scripts/web UI to `~/.local/share/reflex` and `~/.local/bin`, installs user systemd units, registers the Omarchy web app, syncs the rail plugin, and binds SUPER+R to the Ask bar once (a line in `~/.config/hypr/bindings.lua`).
- `linux/check.sh` — single verification entrypoint run locally and in CI.
- `linux/bin/` — Linux wrappers and helpers:
  - `reflex` — points shared `scripts/reflex.sh` at `~/.local/share/reflex` (including inside `~/.reflex/profiles/*` homes).
  - `reflex-scan` — wraps `scripts/reflex-scan.sh`; when `REFLEX_ROOTS` is unset or `auto`, dynamically discovers `$HOME` and mounted drives under `/mnt/*`, `/media/*`, `/media/$USER/*`, `/run/media/$USER/*` (default depth 5) and keeps existing local non-git folders from `usage.tsv` indexed.
  - `reflex-machines.sh` — scans connected remote `hc` machines hourly and asks `reflexd` to merge.
  - `reflex-machines-ui` — writes `$REFLEX_DATA/machines.json`, the rows the web Settings' Machines card reads through the token-authenticated `GET /api/data/machines.json`, never from `web/` (each machine's label, ssh target, session, link word and reason, hc's state/why/version), and does what a row's buttons stand for: `--retry NAME` (drop that tunnel, clear its failures, reopen it now, the Mac's `Machines.reconnect`) and `--remove NAME` (`herdr machine remove`, then only its tunnel, `Machines.remove`); run every 30 s by `reflex-machines-ui.timer`. It also posts one inbox note, '<name> stopped answering', after a machine it has seen connected goes unanswered for 10 minutes (`errorGrace`), and dismisses that note when the machine answers again (`$REFLEX_DATA/machines/.answering`).
  - `reflex-index` — reads your saved Claude, pi, pi-fabric and Codex session files (yours and each `reflex profile` home's) plus agy's, opencode's and amp's databases into `$REFLEX_DATA/sessions.tsv` in the shape `daemon/src/past.ts` reads, leaves out sessions live in herdr, marks `claude --bg` sessions running/background/elsewhere, and asks `reflexd` to reindex when the session folders change; run every half minute by `reflex-sessions.timer`.
  - `reflex-themes` — reads the Ghostty-format themes in `$REFLEX_DATA/themes` the way the Mac's `TermTheme.parse` does (a background line, `palette = N=#rrggbb`, hex colours only, otherwise the default) into `$REFLEX_WEB/themes.json`, which the web Settings' Terminal pane reads as `/themes.json` (names and colours only, so a phone reads it too); `--add NAME COLORS` writes one canonical theme file from the page's import form, and `--open` makes the folder and hands it to `xdg-open`.
  - `reflex-web` — opens/focuses the web UI using a single-use auth grant (no token in URLs or `.desktop` launchers).
  - `reflex-decision-key` — stores and tests the TypeSafe Jev key in the desktop keyring (`secret-tool`).
  - `reflex-attach` — opens/focuses one terminal per `hc` pane after validating the pane ID.
  - `reflex-profiles` — writes `$REFLEX_WEB/profiles.json`, the web Settings Profiles page: this desktop's profiles and default, the machines hc reaches, and which logins work. `reflex profiles usage` saves `reflex-keys usage --json` to `$REFLEX_DATA/profile-usage.json`, the Accounts cards' plan bars (named profiles only; web Settings reads it through the token-authenticated `GET /api/data/profile-usage.json`, never from `web/`), and writes nothing when reflex-keys is absent.
  - `reflex-bus` — answers other machines' bus requests (`reflex home ...`, `reflex on MACHINE ...`, `reflex move self --to M`): `reflex bus listen`/`claim`/`reply` for the verbs it can answer, and `pending`/`approve`/`decline` for the ones that are yours unless Settings allows them (`fileApproval`/`runApproval` in settings.json): Run / Show / Send / Move, or Not Now, in Peek. It keeps one `bus listen` per machine (this one and every machine reflexd lists as connected) and answers where the request was found. Run by `reflex-bus.service` and by the rail while the shell is up.
  - `reflex-daemon` — Reflex's own controls, run by the rail's ⋯ menu as an argv inside Omarchy shell so they work while reflexd is down: `restart` (`systemctl --user reset-failed reflexd.service`, then restart, then reopen an enabled `reflex-machines-tunnel.service`), `log` (Omarchy's terminal on `journalctl --user -u reflexd.service -n 200 -f`, focused on a second click), and `quit` (stop `reflexd.service` and `reflex-machines-tunnel.service`).
  - `reflex-cam` — bridges `reflexd`'s `/ws/cam?role=sink` relay (`47823`, Bearer header auth) into a `v4l2loopback` virtual camera via `ffmpeg`.
  - `reflex-rail-sync` — installs `linux/plugin/reflex.rail` into Omarchy shell and waits for the running build to match; a build that fails to load is replaced by the previous one, so the rail stays on the bar.
- `linux/systemd/` — `reflexd.service`, `reflex-machines.service`, `reflex-machines.timer`, `reflex-machines-tunnel.service`, `reflex-machines-ui.service`, `reflex-machines-ui.timer`, `reflex-profile-usage.service` (manual oneshot; `reflex-actions` `profilesRefresh` runs `reflex-profiles usage` directly), `reflex-sessions.service`, `reflex-sessions.timer`, `reflex-bus.service`, `reflex-mesh.service`, `reflex-mesh.timer` (`reflex mesh sync` every 60 s), `reflex-cam.service` (opt-in virtual camera).
- `linux/plugin/reflex.rail/` — Omarchy QML plugin (`Service.qml`, `BarWidget.qml`, `Bead.qml`, `Peek.qml`, `Rail.js`, `Tree.js`, `manifest.json`, `i18n/en.json`, `tests/rail.test.mjs`). `omarchy-shell ipc reflex.rail tree ask|peek|inbox|rail` prints the open surface's item tree as JSON (geometry, style, visible text) for the parity scorer. It is read-only and replaces the text of password, hidden and token-named fields with `[redacted]`.
- `linux/tests/` — hermetic shell tests (`test-*.sh`, including `test-bus.sh` for the responder and `test-actions.sh`, which runs `action-contract.sh`: the web UI's `/api/action` calls (read by `action-contract-web.mjs`, which parses `web/*.js` with the acorn bundled in Node, run as `node --expose-internals`), the allowlist and `reflex-actions` must agree; the rail posts no `/api/action` today, so any mention of it in the rail's code fails until the contract is extended), static QML lint (`qml-lint.sh`), disposable & live web E2E (`e2e/web.sh --disposable` / `--live`; `e2e/disposable.sh` is the one boot of a disposable reflexd on a free port with a temp data dir and HOME and without the live stack's `HC_*` and `REFLEX_*` variables, sourced by `web.sh` and by the parity driver), and live stack E2E (`e2e/rail.sh`, `e2e/ask.sh`). The rail and ask E2E act only on agents they started: `e2e/guard.sh` holds every call of `omarchy-shell`, `hc`, `curl`, `hyprctl`, `systemctl`, the pointer tools and `kill`, and `test-e2e-guard.sh` fails the scripts if they name those binaries or press a positional key.
- `linux/tests/parity/` — the parity scorer: `parity.mjs run|score|report|check|freeze` scores a saved capture against the frozen Paper nodes in `paper/` (H2: every field of every element, plus icon pixels), writes gaps with a class and a cause, and reports without ever failing a run on a lower score. `boards/<id>/` holds the board, its states and its ordered class rules, `fixtures/` the saved captures with the old scorer's tables, `adapters/dom.mjs` turns a DOM capture into the scorer's input, `drivers/web.mjs` drives each state of a board in Playwright on its own disposable reflexd (`parity.mjs run BOARD --web DIR --reflexd BIN --out DIR`, at the node size minus twice `board.json`'s `frame.border`). `boot.sh` boots that reflexd with every directory that holds `hc` dropped from `PATH`, so reflexd never starts the live hc. `ci.sh BASE_SHA` is the whole CI parity job, runnable locally. It captures every board on the base and on the head (`PARITY_JOBS` at a time, default 4; `PARITY_BOARDS` narrows the boards), scores both with the head's scorer, and writes `report.json` and `summary.md`. The boards are the web Settings panes 15a and 15c to 15k, and the For You feed and Agents tab 16.1 to 16.9, and two QML boards, the Ask bar's 18.7 (Try routing) and 18.1 (Profiles).

  A `kind: qml` board is driven by `drivers/qml.sh BOARD_DIR OUT [STATE...]`. It boots a private headless sway (pixman, 3840x2160 at scale 1.5) and the real Quickshell on the Omarchy shell pinned in CI (`OMARCHY_SHELL_DIR`), loads the unpatched `linux/plugin/reflex.rail/Service.qml`, and per state (a fresh Quickshell and data dir each) runs the state's IPC steps, then saves `grim` output, the plugin's own `tree ask` JSON and `env.json`. `drivers/qml.mjs` runs the states, and `drivers/fake-reflexd.mjs` stands in for reflexd on a free port (never 47823): it serves `boards/ID/worlds/STATE.json` (config, folders, sessions, candidates, pushed `/ws/state`, `answer`, `fail`, `files`; `$HOME` expands to the sandbox home) and re-reads that file on every request. `adapters/qml.mjs` turns the tree into scorer rows with `RULES` (icon types, box types, top-left icons, `dotBoxMax`), and finds the card as the first visible item as wide as the Paper node. `theme/` pins the colours the shell reads. A qml state names its world in `drive.world`, and `check` fails when `worlds/` has no such file. `PARITY_KIND=qml ci.sh BASE_SHA` runs the A/B for the qml boards (no reflexd, no Playwright; `PARITY_PLUGIN` points the driver at the base plugin) and the `qml` CI job does that after `qml-askbar.sh`. The new `classes.json` match keys are `exact`, `only`, `dx`, `dyAbsMin`, `paper` bounds and `cs` (case-sensitive text).

  A state in `states.json` may name a `world`. It may carry `framed: false` for a crop or a phone, which the border column does not move. It may carry `drive.origin`, the crop's live top-left, as `{at: SELECTOR, stageBottom: H}` or as `{text, paper}`, which anchors a live text on a Paper element. A state that cannot be seeded yet carries `notRun: {need, why}`. `fake-core/` stands in for hc. `core.mjs` answers reflexd's JSON-RPC on `REFLEX_CORE_SOCKET` inside the driver's process. `worlds.mjs` names the agents, posts, replies and media of each world. `world.mjs` starts the core and seeds the feed through reflexd's own HTTP API (`/api/feed/post`, `reply`, `resolve`, `dismiss`, `snooze`), and `assets.mjs` makes the pictures, notes and PDF. The 40 s clip is `assets/clip.webm`. `daemon/` is not touched.

  A board with a `frame` in `board.json` (the measured window border, proved by `frame-proof.json`) headlines the border score, which moves live coordinates by that border, and shows the unregistered score in a second row labelled `raw`; a board without a frame headlines the raw score. The driver gets 90 s per state (`PARITY_DRIVER_TIMEOUT_MS`; a local state takes 4 to 7 s, and CI starts Chromium cold), then its process group is killed. `stub/` holds the stand-in driver and reflexd that `test-parity.sh` uses. Run output goes to `$PARITY_OUT` (default `/tmp/reflex-parity`), never into git. `paper/` is written only by `parity.mjs freeze` (see `paper/README.md`).
- `.agents/skills/verify-reflex*` — project verification skill (`verify-reflex` + `scripts/doctor.sh` + feature maps) and ADR 0004 formal law guide (`verify-reflex-formal`).
- `daemon/` — upstream Bun/TypeScript `reflexd` daemon + `gdp-wired` laws (`bun run check`, `bun run build:linux`). Keep diffs here minimal: an upstream bug fix, or an allowlisted endpoint under ADR 0004.
- `web/` — shared browser UI served by `reflexd` (inbox, feed, settings, New Session folder picker).
- `scripts/` — shared POSIX scripts (`reflex-scan.sh`, `reflex.sh`, `reflex-feed.sh`, `reflex-gate.sh`).

## Local Setup & Runtime

- Install or update the live stack on this machine:
  ```sh
  ./linux/install.sh
  ```
- Private user config lives in `~/.local/share/reflex/reflexd.env` (mode `0600`). Restart after editing:
  ```sh
  systemctl --user restart reflexd
  ```
- Default `REFLEX_ROOTS=auto` scans `$HOME` and all readable mounts under `/mnt`, `/media`, and `/run/media/$USER`. Set `REFLEX_ROOTS=/dir1:/dir2` in `reflexd.env` to narrow it.

## Checks & Lints

Run the full check suite before committing or pushing:
```sh
./linux/check.sh
```

Fast Linux-only pass (shellcheck, headless `systemd-analyze --user verify` across all units, JSON/manifest validation, `omarchy-plugin-validate` when installed, rail QML parse + `qml-lint.sh` + `qml-types.sh` (Qt 6 `qmllint` with `qs` mapped to the Omarchy shell, fails on `[incompatible-type]`, an unresolved `[import]` or a qmllint failure, skips without Qt 6 or the shell), `qml-load.sh` (compiles every rail `.qml` with the real Quickshell on a private Xvfb, `qs` mapped to the Omarchy shell, fails on a compile-time component error (bad types, missing modules, unknown properties, literal fractional sizes; not runtime binding errors), skips without `quickshell` or `Xvfb`, never reaches a running shell), `qml-askbar.sh` (makes the Ask bar with the real Quickshell on a private headless sway, opens it with a token and a pasted image, and fails when the cluster before the text is hidden or 0 wide or a pill's hover x covers its text; skips without `quickshell` or `sway`), `node --check` on `web/*.js`, all `linux/tests/test-*.sh`, hermetic `scripts/test-*`, rail `bun test`, `web-*.test.mjs`, and `term-resize.test.mjs`):
```sh
./linux/check.sh --linux-only
```

`linux/tests/test-parity.sh` runs under `check.sh` like the other `test-*.sh`: the scorer must give the old scorer's verdict on every row of the saved 15a capture (no shift, the lane's shift, the frame shift), `parity.mjs check` validates the committed data, a worse capture must still report with exit 0, `report --base` pairs runs by state id, a `shift` or `frame` in a `board.json` fails unless its proof file is JSON that states the same value, and `ci.sh` exits nonzero only for a head state that cannot be captured or has no scores, a scorer crash, a schema or sum failure, or a missing tool under `REQUIRE_PARITY=1`. A state only the base cannot capture prints `delta n/a` and does not fail the job. It also runs `fake-core/core.mjs` and `world.mjs` against a stand-in HTTP server, scores a crop with an origin on a feed board, and checks that the boot drops `hc` from `PATH`; `parity.mjs check` fails a state that names a world `worlds.mjs` does not define.

Daemon-only checks & formal laws:
```sh
cd daemon && bun run check && bun run laws && bun run build:linux
```

Live Omarchy stack E2E (requires running `reflexd`, `hc`, and Omarchy shell):
```sh
./linux/tests/e2e/rail.sh
```

It runs on monitor 1 (Hyprland id 0; `E2E_MONITOR` picks another) and never moves your pointer, opens anything on another monitor (a step that finds the focus elsewhere is refused and fails the run), or itself puts focus on another agent's terminal (the plugin marks what a focused `reflex.<pane>` window holds as read). One exception: when the run closes its own window, Hyprland hands focus to the next window in that workspace's focus history (`input:focus_on_close=0`), which can be another agent's terminal; keep a window that is not one in front on monitor 1. Keys that act on a row go through the plugin's `peekKeyOn`, `stoppedKeyOn`, `inboxKeyOn`, `askKeyOn` and `askEnterOn`, which refuse in the same call when the row is not the pane or id named; the run names only panes it created.

CI runs `.github/workflows/ci.yml` on every PR and on pushes to `main`: `linux` (`check.sh --linux-only` with a pinned `omarchy-plugin-validate`), `qml` (rail QML parse and the `qml-types.sh`, `qml-load.sh` and `qml-askbar.sh` gates in an `archlinux` container, the Qt Omarchy runs, against the Omarchy shell pinned at `v4.6.1` (`9cf54d3`) with `REQUIRE_QML_TYPES=1`, `REQUIRE_QML_LOAD=1` and `REQUIRE_QML_ASKBAR=1` so a missing tool fails), `daemon`, and `parity` (`ubuntu-24.04`, a pinned `playwright-core`, `REQUIRE_PARITY=1`: `parity/ci.sh` scores every web board (15a, 15c-15k, 16.1-16.9; the `qml` job scores 18.7 and 18.1 the same way) on the PR base and on the head in one job and writes the A/B summary to the job summary. It reports and never fails on a lower score, and it is not a required check).

## Conventions & Guardrails

- **Shell scripts**: write POSIX `#!/bin/sh` where possible (Bash only when arrays/bashisms are required, e.g., `reflex-decision-key`). Every script in `linux/` must pass `shellcheck` with zero warnings and avoid `eval` on untrusted paths or pane IDs.
- **Secrets**: never put `REFLEX_TOKEN` in URLs, CLI argv, `.desktop` files, systemd unit files, or logs. Pass tokens to `curl` via stdin (`-H @-`) and store Jev keys in `secret-tool` only.
- **QML / Rail logic**: keep pure logic in `Rail.js` with unit coverage in `linux/plugin/reflex.rail/tests/rail.test.mjs`. Keep `Rail.js` starting with `.pragma library` (Qt QML requirement).
- **Daemon boundary**: honor ADR 0002 as amended by ADR 0004 — prefer `linux/` wrappers and unit config; add to `daemon/src/` only an OS-neutral, allowlisted, authenticated endpoint the Mac app could adopt, with tests.
- **Git hygiene**: work on feature branches off `main`; never commit `.pi/`, `build/`, `.env`, or `~/.local/share/reflex` runtime files. Include `Why:` and `Proof:` in commit messages.
