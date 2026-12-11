# Swarm wave 1 (Q80, 2026-12-11)

Goal: a native Omarchy bar where your agents show as beads and you can
answer a waiting one with 1/2/3. The user asked to use many oc deepseek
workers "to make this work faster while making our stuff better".

Wave 1: 10 read-only workers. Model cliproxyapi/oc/deepseek-v4.1-flash
(exact), Fabric agents.spawn with transport herdr-core (each is a bead),
readOnly (write, edit and shell refused in code), extensions off,
no skills.

## Shapes

- workers.json: [{id, kind: parity|bug, scope: [paths], mac: [paths],
  task}] -- what each worker reads.
- schema.json: the output every worker returns: {worker, items: [{kind,
  file, line, claim, evidence, macRef, repro, severity}]}, at most 8.
- findings/<id>.json: {id, status, model, ms, result | error}.
- run.json: [{id, agent, status, ms, items}] and the load samples.
- verdicts.json: [{id, i, verdict: confirmed|rejected|duplicate|wontfix,
  proof}] -- Main checks every item against the code before any becomes
  work. A worker's word is never enough.
- load.tsv: time, beads on the rail, free memory MB, live hc terminals.
