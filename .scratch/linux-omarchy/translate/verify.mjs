// bun verify.mjs: checks every worker quote against the cited file and line.
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = "/mnt/hdd2/projects/reflex";
const DIR = new URL(".", import.meta.url).pathname;
const norm = (s) => s.replace(/\s+/g, " ").trim();
const cache = new Map();
const lines = (p) => {
  if (!cache.has(p)) cache.set(p, existsSync(p) ? readFileSync(p, "utf8").split("\n") : null);
  return cache.get(p);
};

function check(ref, evidence) {
  if (!ref || !ref.trim() || /^none$/i.test(ref.trim())) return "none";
  const m = ref.trim().match(/^(.+?):(\d+)(?:[-,]\d+)?$/);
  if (!m) return "badref";
  const file = lines(join(ROOT, m[1]));
  if (!file) return "nofile";
  const at = Number(m[2]) - 1;
  const probe = (evidence || "").split("\n").map(norm).find((l) => l.length >= 6);
  if (!probe) return "noquote";
  for (let i = Math.max(0, at - 6); i <= Math.min(file.length - 1, at + 6); i++) {
    if (norm(file[i]).includes(probe) || (probe.length > 20 && probe.includes(norm(file[i])) && norm(file[i]).length > 12)) return "ok";
  }
  const hit = file.findIndex((l) => norm(l).includes(probe));
  return hit >= 0 ? `near:${hit + 1}` : "bad";
}

const out = [];
for (const f of readdirSync(join(DIR, "findings")).filter((f) => f.endsWith(".json"))) {
  const rec = JSON.parse(readFileSync(join(DIR, "findings", f), "utf8"));
  const items = rec.result?.items ?? [];
  items.forEach((it, i) => {
    out.push({
      id: rec.id, i, feature: it.feature, value: it.value, effort: it.effort, target: it.target,
      linuxStatus: it.linuxStatus, mac: check(it.macRef, it.macEvidence), linux: check(it.linuxRef, it.linuxEvidence),
    });
  });
}
writeFileSync(join(DIR, "verdicts.json"), JSON.stringify(out, null, 2));
const tally = {};
for (const v of out) for (const k of ["mac", "linux"]) { const t = v[k].split(":")[0]; tally[`${k}.${t}`] = (tally[`${k}.${t}`] || 0) + 1; }
console.log(JSON.stringify({ items: out.length, tally }));
