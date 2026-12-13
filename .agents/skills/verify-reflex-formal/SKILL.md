---
name: verify-reflex-formal
description: "Formally verify reflexd's ADR 0004 security boundaries (loopback guard, settings allowlist/preservation, action queue, data-file allowlist/traversal) and core pure state machines with gdp-wired. Use whenever changing daemon/src/settings-store.ts, daemon/src/action-queue.ts, daemon/src/data-files.ts, daemon/laws/*, or any reflexd policy module."
---

# Verify Reflex Formal Laws

This skill verifies the security and state-machine invariants of `reflexd` using `gdp-wired` (`daemon/laws/run.ts`). It covers both the ADR 0004 HTTP/filesystem boundaries (`daemon/laws/adr0004.ts`) and the existing core daemon laws (`undo.ts`, `inbox.ts`, `routing.ts`, `gate.ts`, `feed.ts`, `size.ts`, `voxl.ts`).

## Why `gdp-wired`

`reflexd` models its security boundaries and stateful policies as finite-branch decisions (`fun`) and bounded state machines (`rule`) in TypeScript with `gdp-wired`. The `gdp-wired` kernel checks inductive proofs and step laws automatically in seconds, refuses deliberately broken variants so vacuous proofs cannot pass, and runs `fun.compare` / `rule.compare` directly against the real functions in `daemon/src/`.

## Covered files and functions

Sync commit: `91c5a22c923f6feb9584e44ccaade6a25c0be69c` (plus the 4 `desktopOnly` action additions `routeKeyRemove`, `routeKeyOpen`, `pickFolder`, `hotkeyInstall` in `daemon/src/action-queue.ts` verified alongside `daemon/laws/adr0004.ts`).

Check `git diff --stat <sync-commit> -- daemon/src/ daemon/laws/` before trusting a green run; update the sync commit only after confirming the laws and `held` harnesses accurately describe the changed code.

Primary ADR 0004 targets (`daemon/laws/adr0004.ts`):
- [daemon/src/settings-store.ts](daemon/src/settings-store.ts): `isLocalRequest`, `readSettings`, `writeSettings`, `DESKTOP_ONLY_KEYS`, `DEFAULT_SETTINGS`, `RESTART_KEYS`
- [daemon/src/action-queue.ts](daemon/src/action-queue.ts): `ACTIONS` (all 37 allowlisted actions), `enqueueAction`, `readActionStatus`, `isValidActionId`, `MAX_ACTION_ARGS`, `MAX_RESULT_BYTES`
- [daemon/src/data-files.ts](daemon/src/data-files.ts): `DATA_FILES`, `MAX_DATA_BYTES`, `DATA_PREFIX`, `readDataFile`

Other law modules in `daemon/laws/run.ts`:
- `undo.ts` (`daemon/src/core.ts`), `inbox.ts` (`daemon/src/core.ts`), `routing.ts` (`daemon/src/route.ts`, `daemon/src/folders.ts`), `gate.ts` (`daemon/src/gate-policy.ts`), `feed.ts` (`daemon/src/feed-policy.ts`, `daemon/src/feed-decision.ts`), `size.ts` (`daemon/src/size-policy.ts`), `voxl.ts` (`daemon/src/voxl-policy.ts`).

## Invariants in plain prose

### Law 1 — `isLocalRequest` loopback guard & `desktopOnly` 403 refusal
- **Property:** A request is treated as `local = true` only when the peer IP is loopback (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`), `Host` is a loopback host, and none of `x-forwarded-for`, `forwarded`, `tailscale-user-login`, or `x-forwarded-host` are present; whenever `!local`, every `desktopOnly` setting write and every `desktopOnly` action enqueue is refused (`forbidden: true` -> HTTP `403`).
- **Harm prevented:** A paired phone or proxied Tailscale/LAN client spoofing or forwarding through loopback cannot rotate tokens, toggle Tailscale, approve remote moves/files/runs, remove/open route keys, or trigger desktop-only UI actions.

### Law 2 — `settings-store` allowlist & unknown-key preservation
- **Property:** `writeSettings` rejects any unknown key (such as tokens, secrets, credential commands, or prototype keys) and any invalid value without mutating `settings.json`, refuses `desktopOnly` keys when `!local`, and preserves all pre-existing unknown keys (such as Mac-owned `choices`) across every valid merge.
- **Harm prevented:** Remote or web settings writes cannot inject secrets/shell commands into `settings.json`, corrupt valid settings during failed writes, or clobber Mac-owned keys.

### Law 3 — `action-queue` & `data-files` allowlist, traversal, symlink, and size guards
- **Property:** `enqueueAction` rejects unknown action names, invalid/oversize arguments, and `!local` `desktopOnly` actions without writing queue files; `readActionStatus` rejects non-16-hex or traversal IDs with `400` and never exposes symlink/directory targets in `actions/done`; `readDataFile` serves only exact regular-file matches in `DATA_FILES` (`machines.json`, `setup.json`, `profile-usage.json`) up to `MAX_DATA_BYTES` (returning `404` for anything else/symlinks/missing and `413` over 1 MiB).
- **Harm prevented:** Attackers cannot enqueue arbitrary commands, bypass `desktopOnly` restrictions, read arbitrary files such as `settings.json` or `reflexd.env` via path traversal or symlinks, or exhaust daemon memory on oversized reads.

## Exact commands to run

From the repository root:

```sh
cd daemon && bun run laws
```

Expected passing tail output:

```text
262 rows in <N> ms
ALL LAWS PROVEN
```

To run the full daemon check suite (typecheck + unit tests + `tests/laws.test.ts` + Linux binary build):

```sh
cd daemon && bun run check && bun run laws && bun run build:linux
```

Note: if running inside an active Reflex-managed shell where `REFLEX_GATE_MODE=intent` is exported in the environment, unset `REFLEX_GATE_MODE` and `REFLEX_GATE_AWAY` before `bun run check` so `tests/gate-runtime.test.ts` observes the default `off` mode:

```sh
cd daemon && env -u REFLEX_GATE_MODE -u REFLEX_GATE_AWAY bun run check
```

For headless scalar model checks via the `gdp-wired` MCP/consultation tool (`gdp-wired/agent-consult`), use `prove` on scalar natural rules (see `daemon/node_modules/gdp-wired/docs/agent-consult.md`).

## Real bug vs model drift

When `cd daemon && bun run laws` fails, inspect the `FAIL` row in the output:

1. **A `held to ...` row fails with `DIFFERS:`** — Either the real code in `daemon/src/` broke the invariant, OR an intentional change in `daemon/src/` changed behavior that `daemon/laws/adr0004.ts` still models the old way:
   - Read the counterexample trace printed after `DIFFERS:` (e.g., `op=unknown local=false`, or `isLocalRequest(tailscale-user-login)`).
   - If the behavior in `daemon/src/` was NOT supposed to change (e.g., a proxy header stopped returning `local = false`, a `desktopOnly` action enqueued when `!local`, or an invalid setting mutated disk), **it is a real bug in `daemon/src/`**: fix `daemon/src/`, not the law.
   - If the product contract intentionally changed (for example, adding a new `desktopOnly` action to `ACTIONS` in `daemon/src/action-queue.ts`, or adding a key to `DATA_FILES` in `daemon/src/data-files.ts`), **it is model drift**: update `DESKTOP_ACTION_SAMPLES` / `DATA_FILES` expectations / models in `daemon/laws/adr0004.ts` and `linux/docs/adr/0004-allowlisted-daemon-endpoints.md`, then re-run `bun run laws`.
2. **A `proven, checked` row changes to `NOT PROVEN:`** — The law no longer holds on the rule/decision model in `daemon/laws/adr0004.ts`. Do not weaken the law to make it pass; check whether the model step missed a guard or whether an invariant needs an inductive premise.
3. **A `broken: ...` row fails with `PROVEN: the broken variant got through`** — A law or broken variant became vacuous (for instance, a fault flag had no effect on a reachable input). Fix the broken variant or strengthen the law so the intended bug is actively refuted.

## Updating verification after an intended change

1. Update the affected `daemon/src/*.ts`, `daemon/tests/*.test.ts`, and `linux/docs/adr/0004-allowlisted-daemon-endpoints.md`.
2. Update the corresponding model, broken variants, and `held` harness in `daemon/laws/adr0004.ts`.
3. Verify both pass (`ALL LAWS PROVEN`) and temporarily test a one-line break to confirm the `held` harness catches it before reverting the break.
4. Update the `Sync commit:` SHA in this skill to the commit where `bun run laws` and `bun run check` passed.

## Scope and limitations

- **What is verified:** Exhaustive finite combinations for `localGuard` (128 cases), `actionRead` (4 cases), and `dataFile` (8 cases); inductive proofs for `settingsStore` and `actionQueue` scalar/boolean models; and `held` comparisons executing the real `isLocalRequest`, `writeSettings`, `readSettings`, `enqueueAction`, `readActionStatus`, and `readDataFile` implementations against temporary directories on disk.
- **What is left out:** HTTP request parsing, bearer/cookie auth, and CSRF origin checks in `daemon/src/main.ts` (`handleBunFetch` / `dispatch` — covered by Bun HTTP tests in `daemon/tests/*.test.ts` rather than `gdp-wired` laws); kernel-level concurrent TOCTOU races between separate processes; and downstream command execution in `linux/bin/reflex-actions`.
