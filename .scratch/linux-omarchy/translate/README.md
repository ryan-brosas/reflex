# Translate wave (2026-12-11)

Goal (user): "can we figure out what else we can translate into omarchy-linux? utilizing our swarm and also herdr core call agy as well make sure to make this faster and more accurate"

Read-only investigation. 9 Fabric workers (one Mac cluster each) plus one agy reviewer through hc as an independent cross-check. Main checks every quote by script, then by hand for the top items.

## Shapes

- workers.json: [{id, title, mac: [paths], linux: [paths], question}]
- schema.json: {worker, items: [{feature, macRef, macEvidence, linuxStatus, linuxRef, linuxEvidence, target, omarchyHook, blocker, effort, value, why}], skipped: [{feature, reason}]}, at most 8 items.
- findings/<id>.json: {id, status, model, ms, result | error}
- findings/agy.md: agy's report (or its screen, findings/agy.screen.txt)
- verdicts.json: written by `bun verify.mjs`: [{id, i, feature, mac: ok|near:N|bad|nofile|none, linux: same}]
- run.json: [{id, status, ms, items}]

Faster than wave 1: tighter slices, a tool-call cap, a model that keeps the schema, one bounded wait. More accurate: quotes checked by script, a second model family (agy), Main reads the top items.
