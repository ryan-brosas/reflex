# Web Inbox and Settings

Browser interface served by `reflexd` (`web/`), covering single-use grant sign-in, Agents, For You feed, Desktops, Settings panes, `/api/data/*`, and `/api/settings`.

## Sub-features

- `web-auth`: Single-use `/api/auth/grant` exchange (`/?g=<grant>`) sets a session cookie and strips the grant from `location.search`.
- `web-agents-and-feed`: `Agents` (`[data-tab="agents"]`) lists live panes and answers questions via `button.opt[data-pane][data-key]`; `For You` (`[data-tab="feed"]`) renders live cards (`.reel[data-reel-id^="live_"]`) answerable via digit keys.
- `web-desktops`: `Desktops` (`[data-tab="desktops"]`) renders connected desktop and terminal views.
- `web-settings-and-data`: `Settings` (`[data-tab="settings"]`) renders all 10 panes (`[data-set-pane="..."]`), reads token-authenticated `/api/data/{machines,setup,profile-usage}.json`, and persists allowlisted keys via `POST /api/settings`.

## How to get to it (user POV)

- Run `reflex-web` (or open the "Reflex" desktop web app) to sign in via a single-use grant without placing `REFLEX_TOKEN` in URLs.
- Switch between `Agents`, `For You`, `Desktops`, and `Settings` in the top navigation bar; search or pick a Settings pane from the left sidebar.

## Driving it with Playwright (web.sh)

Preconditions: Built `build/reflexd-linux-x64` (`cd daemon && bun run build:linux`) and Playwright + Chromium available (auto-discovered by `web.sh`).

- **Disposable verification (safe in worktrees and CI)**:
  ```sh
  ./linux/tests/e2e/web.sh --disposable
  ```
  Verifies `/api/data/machines.json` returns `401` unauthenticated and `200` with token, disallowed `/api/data/settings.json` returns `404`, single-use grant sign-in, all 4 tabs, `Settings > Machines` showing seeded `demo-box`, `Settings > Projects` `#newKeyword` `POST /api/settings` write + reload readback + `GET /api/settings` verification, and `0` console/pageerrors.
- **Live verification (explicit `--live` flag)**:
  ```sh
  ./linux/tests/e2e/web.sh --live
  ```
  Starts `fake-agent.sh` via `guard.sh` (`own`), clicks option `1` on `Agents`, presses `2` on `For You` live card, inspects `Desktops` and `Settings > Machines`.
- **Evidence**: `web-agents.png`, `web-feed.png`, `web-desktops.png`, `web-settings.png`, `web-settings-machines.png` (or `web-agents-question.png`, `web-feed-live.png` in `--live`), and `reflexd.log` in `${E2E_OUT:-/tmp/reflex-e2e}`.

## Gotchas

- `web/index.html` includes a hidden mobile `[data-tab]` nav alongside the desktop top bar; Playwright clicks must target `[data-tab="..."]:visible`.
- Linux-only Settings sections (`Machines` rows, `Projects > New projects`) only render when `/linux-hub.json` is present (`linuxHubHere()`); `--disposable` seeds `linux-hub.json` in a temp `REFLEX_WEB` copy without modifying `web/`.
- Terminal size-ownership and resize rules in `web/term.js` + `daemon/src/size-policy.ts` are verified offline by `bun test linux/tests/term-resize.test.mjs`.
