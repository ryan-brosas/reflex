# Reflex Verification Feature Maps

Behavior-level verification maps for Reflex on Linux and Omarchy.

## Preconditions

- **Checkout & build**: Run `.agents/skills/verify-reflex/scripts/doctor.sh --json` first. Never drive an unowned instance from a worktree (`test -f .git`); use `--disposable` (`build/reflexd-linux-x64`, temp `REFLEX_DATA`, ephemeral `127.0.0.1` port).
- **Live Omarchy stack (desktop features)**: `reflexd.service` and `reflex-bus.service` active, `omarchy-shell` running `reflex.rail`, and `guard.sh` tracking every created `hc` pane (`own`, `g_end`).
- **Browser driver**: Playwright (`playwright-core` or `playwright`) + headless Chromium auto-discovered by `linux/tests/e2e/web.sh`.

## Driving Conventions

- Prefer ARIA roles, `[data-tab]`, `[data-set-pane]`, `[data-pane]`, `[data-key]`, and `omarchy-shell reflex.rail` IPC verbs over pixel coordinates or positional indexes.
- Replace fixed sleeps with condition waits (`waitForFunction`, `waitForSelector`, `waitForResponse`, `guard.sh` `settle`).
- Never pass `REFLEX_TOKEN` in URLs, CLI argv, or logs; mint single-use `/api/auth/grant` codes and send tokens to `curl` via stdin (`-H @-`).
- Restore or dispose of created records after writes without deleting proof files in `$E2E_OUT` (`/tmp/reflex-e2e`).

## Proof and Skips

- Save screenshots, `reflexd.log`, and command output in `${E2E_OUT:-/tmp/reflex-e2e}`.
- Never mark a skipped check as passed: `doctor.sh` reports `skip` explicitly (e.g., no Qt 6 `qmlformat` or no `omarchy-shell` in headless CI), and `guard.sh` reports `skip:` lines when foreign panes or focus-follows-pointer prevent safe execution.

## Regression Sweep Order (Top-to-Bottom)

1. [rail-and-peek.md](./rail-and-peek.md) — Bar beads, working/waiting/done/stopped states, Peek question/bus cards, and terminal attach.
2. [ask-bar.md](./ask-bar.md) — `SUPER+R` Ask bar search, routing, folder picker, resume, and agent close.
3. [web-inbox-and-settings.md](./web-inbox-and-settings.md) — Disposable/live Web UI auth grant, Agents/For You/Desktops/Settings panes, `/api/data/*`, and `/api/settings`.
4. [multi-surface-journeys.md](./multi-surface-journeys.md) — End-to-end flows spanning `hc` agent -> Rail/Peek -> Web UI -> daemon persistence.
