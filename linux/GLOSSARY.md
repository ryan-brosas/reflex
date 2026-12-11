# Reflex on Omarchy | Words for Reflex's Linux front end. You own this file: agents propose changes, you approve them.

## Language

**Agent**: A coding program (pi, hermes, claude and others) running in an **hc** terminal that reports whether it is working or **waiting**. | _Avoid_: session, pane, bot
**hc**: herdr-core, which runs the terminals **agents** live in and keeps them alive, on this **machine** and others. | _Avoid_: herdr, herdr-app
**Machine**: A computer **hc** can run **agents** on: this desktop or the vps. | _Avoid_: host, box, Mac
**Hub**: The **machine** whose reflexd sees every **agent**. On Omarchy, this desktop. | _Avoid_: server
**Rail**: The strip in the Omarchy bar with one **bead** per **agent** and the way into the **Ask bar**. | _Avoid_: edge rail, tube, widget
**Bead**: One **agent**'s dot on the **rail**, colored by what it is doing: blue working, amber **waiting**, green done, grey idle. | _Avoid_: pill, icon
**Waiting**: An **agent** stopped on a question only you can answer. | _Avoid_: blocked, stuck
**Peek**: A card beside a **waiting** agent's **bead** showing its question and numbered answers, so you can answer without opening its terminal. | _Avoid_: popup, toast
**Ask bar**: Where you type a new task. Reflex sends it to a fitting **agent**, or starts one in a fitting folder on a **machine**. | _Avoid_: Ask panel, command bar, launcher
