#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
p=linux/tests/parity

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export PARITY_OUT="$d/out"

echo "-- equivalence with the old tables, icon pixels, class counts"
node "$p/equivalence.mjs" "$d/eq" "$d/equivalence.json" > "$d/eq.log" || { cat "$d/eq.log"; exit 1; }

echo "-- committed data: schema, MANIFEST sums, size budget"
node "$p/parity.mjs" check

echo "-- a frozen Paper file that no longer matches MANIFEST fails"
cp -R "$p" "$d/tamper"
sed 's/"fontSize":13/"fontSize":14/' "$d/tamper/paper/a4IH/a4JE.json" > "$d/tamper/edited.json"
cmp -s "$d/tamper/edited.json" "$d/tamper/paper/a4IH/a4JE.json" && { echo "FAIL: the tamper step changed nothing"; exit 1; }
mv "$d/tamper/edited.json" "$d/tamper/paper/a4IH/a4JE.json"
if node "$d/tamper/parity.mjs" check > "$d/tamper.log" 2>&1; then
  echo "FAIL: an edited Paper file passed check"; exit 1
fi
grep -q 'does not match its sum' "$d/tamper.log" || { echo "FAIL: check did not name the sum"; cat "$d/tamper.log"; exit 1; }

echo "-- a worse capture still reports with exit 0 and the summary shows the drop"
mkdir "$d/worse"
cp "$p/fixtures/15a/capture-full.png" "$p/fixtures/15a/env.json" "$d/worse/"
node -e '
const fs = require("fs")
const rows = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
const t = rows.find((o) => o.text === "On battery, let it sleep")
t.x += 60
t.tight[0] += 60
fs.writeFileSync(process.argv[2], JSON.stringify(rows))
' "$p/fixtures/15a/dom.json" "$d/worse/dom.json"
node "$p/parity.mjs" score 15a "$p/fixtures/15a" --shift 0,-2 --out "$d/base"
node "$p/parity.mjs" score 15a "$d/worse" --shift 0,-2 --out "$d/head"
node "$p/parity.mjs" report "$d/head" --base "$d/base" --out "$d/rep" > "$d/report.log"
grep -q -- '-0\.' "$d/rep/summary.md" || { echo "FAIL: summary shows no drop"; cat "$d/rep/summary.md"; exit 1; }
node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
if (!(r.boards[0].delta.kindMean < 0)) { console.error("FAIL: report.json delta is not negative"); process.exit(1) }
' "$d/rep/report.json"

echo "-- a shift or frame in board.json with no proof file fails"
cp -R "$p" "$d/copy"
node -e '
const fs = require("fs")
const f = process.argv[1] + "/boards/15a/board.json"
const b = JSON.parse(fs.readFileSync(f, "utf8"))
b.shift = {dx: 0, dy: -2, why: "window border", proof: "proof.md"}
fs.writeFileSync(f, JSON.stringify(b))
' "$d/copy"
if node "$d/copy/parity.mjs" check > "$d/shift.log" 2>&1; then
  echo "FAIL: a shift with no proof file passed check"; exit 1
fi
grep -q 'proof' "$d/shift.log" || { echo "FAIL: check did not name the missing proof"; cat "$d/shift.log"; exit 1; }
echo "measured on the real Omarchy window" > "$d/copy/boards/15a/proof.md"
node "$d/copy/parity.mjs" check > /dev/null

echo "-- speed: parity score on the saved capture"
t0=$(date +%s%3N)
node "$p/parity.mjs" score 15a "$p/fixtures/15a" --out "$d/speed" > /dev/null
t1=$(date +%s%3N)
ms=$((t1 - t0))
echo "parity score: $ms ms"
[ "$ms" -lt 2000 ] || { echo "FAIL: parity score took $ms ms, limit 2000"; exit 1; }

echo "test-parity.sh: ok"
