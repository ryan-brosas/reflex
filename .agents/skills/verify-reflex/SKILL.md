---
name: verify-reflex
description: "Verify Reflex on Linux and Omarchy across the QML rail/Peek/Ask bar, daemon/systemd units, and Playwright web UI with worktree isolation and proof artifacts."
---

# Verify Reflex (Linux / Omarchy)

End-to-end verification skill for Reflex on Linux and Omarchy (`reflexd`, `systemd` user units, `linux/plugin/reflex.rail`, and `web/`).

## Worktree Isolation

Check `test -f .git` (isolated worktree) vs `test -d .git` (main checkout) before touching any live user state (`~/.local/share/reflex`, `~/.config/systemd/user`, or live `hc` panes):
- From a worktree (`test -f .git`), **always** default to `--disposable` (`./linux/tests/e2e/web.sh --disposable`), which allocates an ephemeral `127.0.0.1` port, temp `REFLEX_DATA`, and isolated `REFLEX_WEB`.
- Running `./linux/tests/e2e/web.sh` without `--disposable` or `--live` from a worktree is refused cleanly (exit `2`).
- Never run `--live`, `rail.sh`, or `ask.sh` against the user's running stack from a worktree unless explicitly instructed to verify live desktop surfaces.

## Launch

1. Build the Linux daemon binary once:
   ```sh
   (cd daemon && bun run build:linux)
   ```
2. Run the disposable Playwright web verification (auto-discovers Playwright/Chromium, seeds isolated `REFLEX_DATA`, starts `build/reflexd-linux-x64` with `REFLEX_EXIT_WITH_PARENT=1` on a free `127.0.0.1` port, waits for `/api/state` readiness):
   ```sh
   ./linux/tests/e2e/web.sh --disposable
   ```
3. Run the fast Linux static & unit suite:
   ```sh
   ./linux/check.sh --linux-only
   ```
   Or the full suite including daemon typecheck, tests, formal laws, and build:
   ```sh
   ./linux/check.sh
   ```

## Doctor

Run the read-only readiness check before driving features:
```sh
.agents/skills/verify-reflex/scripts/doctor.sh
.agents/skills/verify-reflex/scripts/doctor.sh --json
```
Checks: `checkout` (worktree vs main), `reflexd-build` (binary exists and newer than `daemon/src/**`), `systemd-units` (dynamic `systemd-analyze --user verify`), `auth-token` (`reflexd.env` mode `0600`), `omarchy-plugin` (`omarchy-plugin-validate`), `qml-parse` (`qmlformat`), `qml-lint` (`linux/tests/qml-lint.sh`), and `omarchy-agent-look` (`omarchy-shell reflex.rail dump`).

## Drive

- **Web UI (disposable or live)**: `linux/tests/e2e/web.sh` + `web.mjs` drives real DOM/ARIA selectors:
  - Sign-in via single-use `/api/auth/grant` (`/?g=...`, verifies grant stripped from URL)
  - Tabs: `[data-tab="agents"]`, `[data-tab="feed"]`, `[data-tab="desktops"]`, `[data-tab="settings"]`
  - Settings panes: `[data-set-pane="machines"]`, `[data-set-pane="projects"]`, `#newKeyword` (`POST /api/settings` write + reload readback)
  - Live question answering: `button.opt[data-pane][data-key="1"]` (Agents), `.reel[data-reel-id^="live_"][data-pane]` + key `2` (For You)
- **Omarchy Rail & Peek (live desktop)**: `./linux/tests/e2e/rail.sh` drives `omarchy-shell reflex.rail dump|peek|peekKey|stoppedKey` with `guard.sh` pane ownership and `fake-agent.sh`.
- **Ask bar (live desktop)**: `./linux/tests/e2e/ask.sh` drives `omarchy-shell reflex.rail ask|askType|askKey|askEnterOn` with `guard.sh`.
- **Static QML & terminal behavior**:
  - `./linux/tests/qml-lint.sh` and `./linux/tests/test-qml-lint.sh`
  - `bun test linux/tests/term-resize.test.mjs`

## Evidence

Proof artifacts stay in `${E2E_OUT:-/tmp/reflex-e2e}` after cleanup:
- Disposable Web E2E: `web-agents.png`, `web-feed.png`, `web-desktops.png`, `web-settings.png`, `web-settings-machines.png`, `reflexd.log`, plus HTTP/JSON assertions on `/api/data/*` (401 unauthenticated, 200 allowlisted, 404 disallowed) and `/api/settings` write + readback, with 0 console/pageerrors.
- Live Web/Rail/Ask E2E: `web-agents-question.png`, `web-feed-live.png`, rail/ask screenshots, `guard.sh` zero refusals, and exit `0`.

## Cleanup

- `web.sh --disposable` kills **only** its own spawned `daemon_pid` (`REFLEX_EXIT_WITH_PARENT=1` also guards against parent loss) and removes its temp `$work` dir while leaving `$E2E_OUT` proof artifacts intact.
- `web.sh --live`, `rail.sh`, and `ask.sh` use `guard.sh` (`own`, `g_hc`, `g_end`) so only panes created during the run are touched or removed; user panes and live config remain untouched.

## Helpers

- `.agents/skills/verify-reflex/scripts/doctor.sh --help` / `--json`: read-only readiness probe.
- `linux/tests/qml-lint.sh [PLUGIN_DIR]`: static QML/JS/i18n linter (`Text.PlainText`, animation durations, i18n keys, `.pragma library`).
- `linux/tests/qml-parse.sh`: Qt 6 `qmlformat` syntax check.
- `linux/tests/e2e/web.sh --disposable | --live`: generalized Playwright E2E runner.
- `linux/tests/e2e/rail.sh` / `ask.sh`: live Omarchy shell E2E runners.

For feature map upkeep after UI or workflow changes, run `/maintain-verification-skill`.
