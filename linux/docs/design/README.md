# Design notes: Reflex on Omarchy

These are the specs, plans and signed-off boards behind the Linux rail, Peek and Ask bar. The code lives in `linux/plugin/reflex.rail/`. The decisions that bind the code are in `linux/docs/adr/`.

- `MAP.md`: the project map. It holds the goal, every decision (D1, D2, and so on) and the log of each step.
- `boards-spec.md`: the spec for the rail and Peek boards.
- `ask-bar-spec.md`: the spec for the Ask bar boards.
- `boards-spec-2.md`: the spec for boards 7 to 14 (stopped agents, bead menu, image chips, notifications and count, inbox popup, profiles, Permission Guard, move).
- `qml-plan.md`: the build plan for the rail and Peek.
- `ask-plan.md`: the build plan for the Ask bar, step by step.
- `q76-pane-reads.md`: why TypeSafe's pick can take 15 s, with timings.
- `boards/`: the signed-off boards (`board-2.jpg`, `board-5.jpg`, `board-6.jpg`) and bar screenshots. `linux/tests/e2e/rail.sh` compares the live rail with `board-2.jpg`.
- `paper/`: every artboard in the Paper file "Reflex on Omarchy" (boards 1 to 14 and the Omarchy kit), as a PNG and as JSX you can reuse.
- `screenshots/slices/`: shots taken while building each Ask bar step, checked against the boards.
- `screenshots/e2e/`: shots from the live tests, including the board 2 side-by-side.

Run notes that are still in use live in `.scratch/linux-omarchy/`: `backup/` holds copies of this machine's `shell.json` from before the rail was installed, and `swarm/` holds the worker runs and their findings.
