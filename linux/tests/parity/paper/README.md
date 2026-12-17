# Frozen Paper data

`paper/` holds the Paper file "Reflex on Omarchy" in the form the scorer reads. It covers only the nodes a board scores (a state with a `notRun` has no node), taken from the sealed spec `2026-12-13` (contentHash `09bbad3b`).

Each node has two files.

- `<artboard>/<node>.json` has one row per element: box, colours, type, radius, border and the parent chain.
- `<artboard>/<node>.icons.png` is one sprite of the icon pixels cut from the frozen render.

`MANIFEST.json` records the spec contentHash, the sha256 of `lib/freeze.mjs` and `lib/png.mjs`, the sha256 of the spec files each node came from (`jsx.txt`, `tree.json`, `render@1.5.png`), and the sha256 of every file here. `parity.mjs check` fails when any of them is off, when a file is not listed, or when `paper/` passes 2 MB packed or 5 MB on disk.

## Change it

Nothing edits these files by hand. Add the board to `boards/`, then run the one freeze command.

```sh
PARITY_SPEC=/path/to/spec/2026-12-13 node linux/tests/parity/parity.mjs freeze
```

It needs the sealed spec, `playwright-core` and Chromium. Without them it prints `SKIP` and exits 0. It lays the JSX out again in Chromium at 1.5x, matches that against the frozen render to place the node crop, and rewrites `paper/` and `MANIFEST.json`. Text widths depend on the machine's fonts, so run it where the spec was frozen and expect the same bytes there.

A PR that touches `paper/` must say it ran this command. The reviewer runs it again and compares the sums.
