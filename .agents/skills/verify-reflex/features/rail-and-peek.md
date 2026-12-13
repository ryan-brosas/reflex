# Rail and Peek

Omarchy top-bar beads for local and remote agents, Peek question and bus approval cards, Stopped agent recovery, and terminal attachment.

## Sub-features

- `rail-beads`: Live beads in the bar reflect `working`, `waiting`, `done`, `idle`, and `stopped` states pushed over `/ws/state`.
- `peek-question`: Waiting agent cards display numbered choices in Peek; pressing `1`-`9` or clicking an option delivers the answer to the agent pane.
- `peek-bus`: Remote `reflex home` / `reflex on` / `reflex move self` requests show `Run` / `Show` / `Send` / `Move` or `Not Now` in Peek.
- `stopped-card`: Lost `hc` agents appear on the Stopped card for `Enter` resume or `del`/`x` twice to dismiss.
- `rail-terminal`: `Enter` on Peek or clicking an agent opens/focuses its `reflex.<pane>` terminal window via `reflex-attach`.

## How to get to it (user POV)

- Look at the Reflex beads in the Omarchy top bar; click a waiting bead or press the Peek trigger to open the card.
- Right-click a bead for the agent menu (`Open terminal`, `Ask this agent…`, `Open <folder> in`, `Move this agent`, `Close agent`).
- Click the stopped badge or press the stopped card shortcut when an agent loses its terminal.

## Driving it with omarchy-shell and rail.sh

Preconditions: `reflexd.service` running, `omarchy-shell` active with `reflex.rail` loaded, `doctor.sh --json` clean on `omarchy-agent-look` and `qml-lint`.

- **Run full live suite**:
  ```sh
  ./linux/tests/e2e/rail.sh
  ```
- **Inspect plugin state (read-only)**:
  ```sh
  omarchy-shell reflex.rail dump | jq '{connected, down, beads: [.beads[] | .pane + ":" + .mark], peek, stopped}'
  ```
- **Drive Peek safely with `guard.sh`**: Always register created panes with `own "$pane"`, use `g_rail peek "$pane"`, `g_peek_key 1`, `g_peek_key enter`, `g_stopped_select "$pane"`, and clean up with `g_end "$pane"`.
- **Evidence**: Confirm `rail.sh` exits `0` with zero `refused` lines and saves bar/Peek screenshots to `${E2E_OUT:-/tmp/reflex-e2e}`.

## Gotchas

- Focus follows pointer on Hyprland: moving the mouse onto another monitor turns focus/placement checks into `skip:` lines (`NOT VERIFIED`) instead of false passes.
- Never act on a pane not created by the test run; `guard.sh` re-reads `.peek.pane` and `.stopped[stoppedSel]` immediately before sending a key because `reflexd` pushes can reorder rows.
- `qml-lint.sh` enforces `textFormat: Text.PlainText`, `Style.duration`/`Style.reduceMotion` on animations, `i18n/en.json` key presence, and `.pragma library` on `*.js`.
