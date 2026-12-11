# Design notes: Reflex on Omarchy

These are the specs, plans and signed-off boards behind the Linux rail, Peek and Ask bar. The code lives in `linux/plugin/reflex.rail/`. The decisions that bind the code are in `linux/docs/adr/`.

- `MAP.md`: the project map. It holds the goal, every decision (D1, D2, and so on) and the log of each step.
- `boards-spec.md`: the spec for the rail and Peek boards.
- `ask-bar-spec.md`: the spec for the Ask bar boards.
- `qml-plan.md`: the build plan for the rail and Peek.
- `ask-plan.md`: the build plan for the Ask bar, step by step.
- `q76-pane-reads.md`: why TypeSafe's pick can take 15 s, with timings.
- `boards/`: the signed-off boards (`board-2.jpg`, `board-5.jpg`, `board-6.jpg`) and bar screenshots. `linux/tests/e2e/rail.sh` compares the live rail with `board-2.jpg`.
