# Ask Bar

`SUPER+R` command/request palette for searching running agents, routing free-text requests via TypeSafe, resuming past sessions, picking/creating project folders, and closing agents.

## Sub-features

- `ask-focus`: Opens on the active monitor (`SUPER+R` / `omarchy-shell reflex.rail ask`), takes keyboard focus, and returns focus on `Esc`.
- `ask-search`: Typing filters live agent rows (`s:<pane>`), past sessions (`r:<id>`), commands, and `@machine` prefixes.
- `ask-route`: Submitting a sentence routes to the best matching agent or folder via `/api/route`, or lets the user override with arrow keys / `ctrl+1..9`.
- `ask-close`: Pressing `ctrl+shift+backspace` twice arms and closes the selected owned agent pane.

## How to get to it (user POV)

- Press `SUPER+R` (bound in `~/.config/hypr/bindings.lua` by `linux/install.sh`) or click the Ask Reflex pill in the Omarchy bar.
- Type a project name, `@machine`, `/command`, or a natural-language task and press `Enter` (send) or `Ctrl+Enter` (send & open terminal).

## Driving it with omarchy-shell and ask.sh

Preconditions: `reflexd.service` running with indexed projects (`/api/folders` non-empty), `omarchy-shell` active, and `fake-agent.sh` available.

- **Run full Ask bar live suite**:
  ```sh
  ./linux/tests/e2e/ask.sh
  ```
- **Drive over IPC (avoids typing into user windows if focus moves)**:
  ```sh
  omarchy-shell reflex.rail ask
  omarchy-shell reflex.rail askType "<unique-folder-word>"
  omarchy-shell reflex.rail dump | jq '.ask'
  ```
- **Guarded actions**: Use `guard.sh` `g_ask_enter "s:$pane"` or `g_ask_key enter` / `g_ask_key ctrl+shift+backspace` only on owned panes; restore `~/.local/state/reflex/ask-draft.json` on exit.
- **Evidence**: Confirm `ask.sh` exits `0`, screenshots in `${E2E_OUT:-/tmp/reflex-e2e}` show the Ask bar, and `guard.sh` reports `0 refused`.

## Gotchas

- Never type real keyboard events when driving Ask bar tests; if focus shifts, typed keys hit user windows. Always use `omarchy-shell reflex.rail askType` and `askKey`.
- Folder lookup and TypeSafe routing steps require `reflexd` to finish project indexing; `ask.sh` waits up to 120s instead of passing with an empty index.
- In `ask` mode, `g_ask_key enter` refuses unless `.ask.userPicked` is true so TypeSafe cannot unexpectedly route to a foreign pane.
