# Q76: why the Ask bar waits 15 s for TypeSafe (2026-12-11)

Measured on this machine, nothing changed. herdr-core `hc 0.1.23`, socket
`$XDG_RUNTIME_DIR/herdr-core/default.sock`, 11 live sessions.

## What takes the time

`/api/candidates` (and `/api/explain`, which makes no model call) spend
almost all their time in reflexd's `readSeen` (daemon/src/main.ts:1081):

```ts
for (const a of xs) out.push({agent: a, recent: textOr(await Term.readPane(at(this.cfg, a.pane), Term.bare(a.pane), 'recent_unwrapped', 40), '')})
```

One `terminal.read {terminal, lines: 40}` per session, one after another,
each with a 3000 ms timeout (daemon/src/hc.ts:336). TypeSafe itself took
270-388 ms.

The same call, timed per session over the same socket (/tmp/q76-read.ts):

| session | status | lines 40, cold |
|---|---|---|
| t2 | pi idle | 2415 ms |
| t244 | pi done | 2412 ms |
| t297 | pi idle | 2412 ms |
| t29b | pi done | 3000 ms (timed out, nothing read) |
| t29t | pi idle | 2385 ms |
| t2f7 | pi done | 2394 ms |
| t247, t24b (hermes), t298, t29z (working), t2f3 (agy) | | 0-1 ms |

One after another: 15.0 s. The same 11 reads in parallel: 3.0 s (the
slowest, at its timeout). A pass 20 s later: 3.0 s serial (warm); an
earlier pass the same minute: 11.6 s.

What decides it:
- `lines: 0` (the screen only) is 0-3 ms for every session, every time.
- History (`lines` > 0) on an idle or finished session is slow the first
  time, almost exactly 2.4 s, and fast for a while after. `hc read
  --lines 40 t29b` took 10.3 s; `hc read t29b` 2 ms.
- A working session is fast at any size (t29z: 0 ms for 200 lines).
- Not disk: none of the slow ones has a `screens/<t>.snap`.

## Suggestions upstream (filed 2026-12-11: monotykamary/reflex#10, herdrdev/herdr-core#604)

1. reflexd (monotykamary/reflex, daemon/src/main.ts `readSeen`): read the
   sessions at the same time. Order is kept, the change is one line, and
   the wait drops from about 15 s to about 3 s cold:

   ```ts
   async readSeen(xs: Agent[]): Promise<R.Seen[]> {
     return Promise.all(xs.map(async (a) => ({agent: a, recent: textOr(await Term.readPane(at(this.cfg, a.pane), Term.bare(a.pane), 'recent_unwrapped', 40), '')})))
   }
   ```

   Further, optional: a shorter timeout here (a session that can't be read
   in time is left out as today), or `lines: 0` when the screen is already
   taller than 40 lines (these terminals are 120 rows).

2. herdr-core (`terminal.read` with `lines` > 0): the first history read
   of an idle terminal takes a near-constant 2.4 s, sometimes far more
   (10 s), while the screen alone is instant. It looks like a wait on a
   timer rather than work. Worth an issue with the table above.
