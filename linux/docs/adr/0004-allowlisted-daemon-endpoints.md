# 0004 Allowlisted daemon endpoints for settings, action queue, and session replies

`reflexd` exposes three narrow, OS-neutral, token-authenticated endpoints for the web Settings and Agents views: `GET/POST /api/settings`, `POST/GET /api/action`, and `GET /api/session-reply`. This amends [0002-settings-not-daemon-edits.md](0002-settings-not-daemon-edits.md), which kept `daemon/` untouched when Linux defaults could live in unit config and wrappers.

- Status: accepted (2026-12-12) — amends 0002

## Context

Under 0002, web Settings could only copy shell lines for the user to paste, action results placed under `web/` would be served without authentication (static files under `web/` bypass the token check), and live agent cards on Board 16 could only scrape terminal screens instead of reading an agent's actual Claude or `pi` session file. None of those gaps could be solved cleanly from shell wrappers alone without putting unauthenticated state in `web/` or losing interactive controls in the browser UI.

## Decision

1. **Allowlisted settings write (`GET/POST /api/settings`, `daemon/src/settings-store.ts`)**: `reflexd` reads and merges an explicit 19-key allowlist (`startCore`, `awakeMode`, `awakeBattery`, `awakeDisplay`, `notifyWaiting`, `notifyDone`, `notifyPosts`, `openIn`, `jevProvider`, `jevLongContext`, `harness`, `defaultMachine`, `roots`, `newRoot`, `remote`, `remoteLAN`, `moveApproval`, `fileApproval`, `runApproval`) into `$REFLEX_DATA/settings.json`. Every key has a strict type/format validator. Unknown keys already in `settings.json` (such as `choices`) are preserved, writes go through a mode `0600` temp file and atomic rename, and `POST` reports `restart: true` when a change requires restarting `reflexd`. Secrets, tokens, credential commands, and arbitrary shell lines are never accepted.
2. **Loopback-only guard (`isLocalRequest`)**: `handleBunFetch` marks a request `local: true` only when `server.requestIP(req)` is a loopback address (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`), `Host` is a loopback name, and no proxy headers (`X-Forwarded-For`, `Forwarded`, `X-Forwarded-Host`, `Tailscale-User-Login`) are present. `dispatch()` keeps `local = false`. Requests with `local = false` (such as a paired phone over Tailscale Serve or LAN) are refused with `403` (`"Change this on the desktop itself."`) when changing `remote`, `remoteLAN`, `moveApproval`, `fileApproval`, or `runApproval`, or when invoking desktop-only actions (`rotateToken`, `tailscaleOn`, `tailscaleOff`).
3. **Action-request queue (`POST/GET /api/action`, `daemon/src/action-queue.ts`)**: `reflexd` validates each action name against a fixed 29-action allowlist (`restart`, `log`, `railStatus`, `railEnable`, `doctor`, `updatesCheck`, `update`, `machineRetry`, `machineRemove`, `machineTest`, `machineAdd`, `move`, `hooksStatus`, `hooksInstall`, `hooksRemove`, `pair`, `rotateToken`, `tailscaleOn`, `tailscaleOff`, `profileDefault`, `profileRemove`, `profileLogin`, `profilesRefresh`, `memoryList`, `memoryRemove`, `memoryForget`, `folderRemove`, `openInList`, `fontsList`) and validates `args` (`string[]` of at most 3 regex-checked items, with `rotateToken`, `tailscaleOn`, and `tailscaleOff` marked `desktopOnly` and refused with `403` when `!local`). `POST /api/action` atomically writes `{id, action, args, at, local}` via a mode `0600` temp-file rename to `$REFLEX_DATA/actions/queue/<16-hex id>.json` and returns `{ok, id}`; `reflexd` never spawns commands for an action. `GET /api/action?id=<16-hex>` rejects invalid or traversal IDs with `400`, checks `actions/done/<id>.json`, then `actions/running/`, then `actions/queue/`, and returns `{ok, state: queued|running|done, result}` capped at 256 KB (truncating oversize results cleanly). Because static files under `web/` bypass the token check (`daemon/src/main.ts`), sensitive outputs such as daemon logs (`log`) and routing memory (`memoryList`) are **never** linked or written into `web/` and are exposed solely through the token-authenticated `GET /api/action` endpoint. A separate platform service runs queued actions outside `reflexd`.
4. **Reply reader (`GET /api/session-reply`, Board 16)**: `reflexd` reads an agent's last reply from its Claude, `pi`, or `pi-fabric` session file (locally or over `hc` on another machine), looking up the agent's kind, session, folder, profile, and machine strictly from `reflexd` state and ignoring any client-supplied path, session, or folder.

## Why the Mac app could adopt it

All three endpoints are pure HTTP + filesystem + `hc` logic with no Linux-specific paths, systemd calls, or shell assumptions, and existing Mac behavior is untouched. `$REFLEX_DATA/settings.json` is the exact same file `app/Sources/Reflex/Settings.swift` (`writeDaemonSettings`) already writes, and merging preserves any Mac-owned keys alongside the shared keys.

## Consequences

- `daemon/` gains small, testable modules (`settings-store.ts`, `action-queue.ts`, `replies.ts`) while keeping Linux paths, systemd units, `secret-tool`, and desktop commands in `linux/`.
- Every new endpoint shares the existing bearer/cookie/same-origin authentication on `/api/*`.

## Revisit if

- Upstream rejects these endpoints or asks for a different wire schema, or if the Mac app adopts `POST /api/settings` and `GET /api/session-reply` directly and deprecates `writeDaemonSettings` / `Replies.swift`.
