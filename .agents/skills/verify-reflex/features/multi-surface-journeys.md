# Multi-Surface Journeys

Cross-surface flows spanning `hc` agent panes, `reflexd`, Omarchy Rail/Peek/Ask bar, and the Playwright Web UI.

## Sub-features

- `journey-question-sync`: An agent entering `blocked` (`OSC 7501`) appears simultaneously on the Omarchy Rail waiting bead, Peek card, Web `Agents` tab, and Web `For You` live card; answering from one surface clears the waiting state across all surfaces and unblocks the pane.
- `journey-settings-persistence`: Writing an allowlisted setting (`newKeyword`) in Web `Settings > Projects` (`POST /api/settings`) persists to `$REFLEX_DATA/settings.json` (`0600`) and survives a browser reload and `GET /api/settings` readback.
- `journey-daemon-recovery`: Stopping/restarting `reflexd` drops the Rail into offline state and recovers beads and WebSocket streams cleanly once `reflexd` returns.

## How to get to it (user POV)

- Start an agent (`hc` or Ask bar), let it prompt for input, answer it from either Peek or the Web UI, and observe the terminal advance and the waiting badge clear everywhere.
- Change a setting in the Web UI Settings pane, reload or inspect from another client, and see the persisted configuration.

## Driving it with web.sh, rail.sh, and ask.sh

Preconditions: Run `.agents/skills/verify-reflex/scripts/doctor.sh --json` first. Run disposable journeys in worktrees/CI; run live multi-surface journeys only when explicitly targeting the installed Omarchy desktop stack.

- **Disposable cross-layer journey (browser -> daemon -> settings.json -> reload)**:
  ```sh
  ./linux/tests/e2e/web.sh --disposable
  ```
  Confirms `daemon` -> `web` grant sign-in -> `POST /api/settings` -> `settings.json` persistence -> browser reload hydration -> `curl GET /api/settings` readback.
- **Live agent-to-UI journey**:
  1. `./linux/tests/e2e/web.sh --live` (spawns `fake-agent.sh` in `hc`, answers once from Web `Agents` click, once from `For You` key `2`, verifies agent stdout `answered 1` / `answered 2`).
  2. `./linux/tests/e2e/rail.sh` (verifies `hc` -> `reflexd` -> `omarchy-shell reflex.rail` beads, Peek answer, Stopped recovery, and daemon restart recovery).
  3. `./linux/tests/e2e/ask.sh` (verifies `Ask` bar search, `Enter` terminal launch, and `ctrl+shift+backspace` close).

## Gotchas

- Never run `rail.sh` and `ask.sh` concurrently; both drive `omarchy-shell reflex.rail` focus and Peek/Ask overlay state on the same desktop.
- In `--disposable` mode, `REFLEX_CORE_SOCKET` points to a nonexistent temp socket so the disposable daemon never reads or mutates the user's live `herdr-core` panes.
- Always run `web.sh --disposable` before `web.sh --live` when verifying changes on a feature branch so bugs are caught in isolation first.
