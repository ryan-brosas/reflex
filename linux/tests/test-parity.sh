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

echo "-- a spec sum in MANIFEST that no longer matches its node fails"
cp -R "$p" "$d/spec"
sed 's/"jsx": "[0-9a-f]*"/"jsx": "0000"/' "$d/spec/paper/MANIFEST.json" > "$d/spec/edited.json"
cmp -s "$d/spec/edited.json" "$d/spec/paper/MANIFEST.json" && { echo "FAIL: the spec tamper step changed nothing"; exit 1; }
mv "$d/spec/edited.json" "$d/spec/paper/MANIFEST.json"
if node "$d/spec/parity.mjs" check > "$d/spec.log" 2>&1; then
  echo "FAIL: a changed spec sum passed check"; exit 1
fi
grep -q 'spec sha256' "$d/spec.log" || { echo "FAIL: check did not name the spec sum"; cat "$d/spec.log"; exit 1; }
cp -R "$p" "$d/hash"
sed 's/"contentHash":"09bbad3b"/"contentHash":"deadbeef"/' "$d/hash/paper/a4IH/a4JE.json" > "$d/hash/edited.json"
cmp -s "$d/hash/edited.json" "$d/hash/paper/a4IH/a4JE.json" && { echo "FAIL: the contentHash tamper step changed nothing"; exit 1; }
mv "$d/hash/edited.json" "$d/hash/paper/a4IH/a4JE.json"
node "$d/hash/parity.mjs" check > "$d/hash.log" 2>&1 && { echo "FAIL: a node with another contentHash passed check"; exit 1; }
grep -q 'contentHash' "$d/hash.log" || { echo "FAIL: check did not name the contentHash"; cat "$d/hash.log"; exit 1; }

echo "-- a text color the capture cannot give fails the row"
mkdir "$d/nocolor"
cp "$p/fixtures/15a/capture-full.png" "$p/fixtures/15a/env.json" "$d/nocolor/"
node -e '
const fs = require("fs")
const rows = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
rows.find((o) => o.text === "On battery, let it sleep").color = "garbage"
fs.writeFileSync(process.argv[2], JSON.stringify(rows))
' "$p/fixtures/15a/dom.json" "$d/nocolor/dom.json"
node "$p/parity.mjs" score 15a "$d/nocolor" --shift 0,-2 --out "$d/nocolor-out" > /dev/null
node -e '
const t = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
const r = Object.values(t).find((o) => o.text === "On battery, let it sleep")
if (r.S.pass || !r.S.fails.includes("color")) { console.error("FAIL: a missing text color passed: " + JSON.stringify(r.S)); process.exit(1) }
' "$d/nocolor-out/table.json"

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

echo "-- a shift or frame needs a JSON proof file that states the same value"
mutate() {
  cp -R "$p" "$d/$1"
  node -e '
const fs = require("fs")
const f = process.argv[1] + "/boards/15a/board.json"
const b = JSON.parse(fs.readFileSync(f, "utf8"))
'"$2"'
fs.writeFileSync(f, JSON.stringify(b))
' "$d/$1"
}
refuse() {
  if node "$d/$1/parity.mjs" check > "$d/$1.log" 2>&1; then echo "FAIL: $2 passed check"; exit 1; fi
  grep -q "$3" "$d/$1.log" || { echo "FAIL: check did not say '$3' for $2"; cat "$d/$1.log"; exit 1; }
}
mutate shift-none 'b.shift = {dx: 0, dy: -2, why: "window border", proof: "proof.json"}'
refuse shift-none "a shift with no proof file" "no proof file"
echo "measured on the real Omarchy window" > "$d/shift-none/boards/15a/proof.json"
refuse shift-none "a proof that is not JSON" "is not JSON"
echo '{"dx": 0, "dy": -3}' > "$d/shift-none/boards/15a/proof.json"
refuse shift-none "a proof that states another shift" "states"
echo '{"dx": 0, "dy": -2}' > "$d/shift-none/boards/15a/proof.json"
node "$d/shift-none/parity.mjs" check > /dev/null
mutate frame-other 'b.frame.border = 3'
refuse frame-other "a frame border the proof does not state" "states"
mutate frame-none 'b.frame.proof = "gone.json"'
refuse frame-none "a frame with no proof file" "no proof file"
mutate frame-zero 'b.frame = {border: 0, why: "none", proof: "gone.json"}'
node "$d/frame-zero/parity.mjs" check > /dev/null

echo "-- the border column: a capture one border in from the node scores like the node-size capture"
mkdir "$d/inset"
node --input-type=module -e '
import fs from "node:fs"
import {pathToFileURL} from "node:url"
const [root, from, to] = process.argv.slice(1)
const {decodePng, encodePng, crop} = await import(pathToFileURL(root + "/lib/png.mjs").href)
const rows = JSON.parse(fs.readFileSync(from + "/dom.json", "utf8"))
for (const o of rows) { o.x -= 2; o.y -= 2; if (o.tight) { o.tight[0] -= 2; o.tight[1] -= 2 } }
fs.writeFileSync(to + "/dom.json", JSON.stringify(rows))
const img = decodePng(fs.readFileSync(from + "/capture-full.png"))
fs.writeFileSync(to + "/capture-full.png", encodePng(crop(img, 3, 3, img.w - 3, img.h - 3)))
fs.copyFileSync(from + "/env.json", to + "/env.json")
' "$PWD/$p" "$p/fixtures/15a" "$d/inset"
node "$p/parity.mjs" score 15a "$p/fixtures/15a" --out "$d/node-none" > /dev/null
node "$p/parity.mjs" score 15a "$d/inset" --out "$d/inset-none" > /dev/null
node "$p/parity.mjs" score 15a "$d/inset" --shift border --out "$d/inset-border" > /dev/null
node -e '
const fs = require("fs")
const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"))
const [node, none, border] = process.argv.slice(1)
const a = read(node + "/table.json"), b = read(border + "/table.json"), h = read(none + "/table.json")
const s = read(border + "/scores.json")
if (s.shiftMode !== "border" || s.shift[0] !== -2 || s.shift[1] !== -2) { console.error("FAIL: border mode is " + s.shiftMode + " " + JSON.stringify(s.shift)); process.exit(1) }
const ids = Object.keys(a)
if (ids.length !== Object.keys(b).length) { console.error("FAIL: border column scored " + Object.keys(b).length + " rows, node capture " + ids.length); process.exit(1) }
for (const id of ids) {
  const x = a[id], y = b[id]
  if (x.H2.pass !== y.H2.pass) { console.error("FAIL: " + id + " " + x.text + " differs between the node capture and the border column"); process.exit(1) }
  const rx = (x.PA || x.P || {}).rmse, ry = (y.PA || y.P || {}).rmse
  if (rx !== undefined && Math.abs(rx - ry) > 1e-6) { console.error("FAIL: icon " + id + " rmse " + rx + " vs " + ry); process.exit(1) }
  if (x.d && (Math.abs(x.d.x - y.d.x) > 0.01 || Math.abs(x.d.y - y.d.y) > 0.01)) { console.error("FAIL: " + id + " offset " + JSON.stringify(x.d) + " vs " + JSON.stringify(y.d)); process.exit(1) }
}
const moved = ids.filter((id) => a[id].d && h[id].d && Math.abs(h[id].d.x - a[id].d.x + 2) < 0.01 && Math.abs(h[id].d.y - a[id].d.y + 2) < 0.01)
if (moved.length < 50) { console.error("FAIL: the headline carries the 2 px on " + moved.length + " rows, expected most of them"); process.exit(1) }
' "$d/node-none" "$d/inset-none" "$d/inset-border"
mkdir "$d/edge"
node -e '
const fs = require("fs")
const rows = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
for (const o of rows) { o.x -= 2; if (o.tight) o.tight[0] -= 2 }
fs.writeFileSync(process.argv[3] + "/dom.json", JSON.stringify(rows))
fs.copyFileSync(process.argv[2] + "/capture-full.png", process.argv[3] + "/capture-full.png")
fs.copyFileSync(process.argv[2] + "/env.json", process.argv[3] + "/env.json")
' "$p/fixtures/15a/dom.json" "$p/fixtures/15a" "$d/edge"
node "$p/parity.mjs" score 15a "$d/edge" --out "$d/edge-none" > /dev/null
node "$p/parity.mjs" score 15a "$d/edge" --shift border --out "$d/edge-border" > /dev/null
node "$p/parity.mjs" report "$d/edge-none" "$d/edge-border" --out "$d/frame-report" > /dev/null
h2() { node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).H2.kindMean.toFixed(3))' "$1/scores.json"; }
border_h2=$(h2 "$d/edge-border")
raw_h2=$(h2 "$d/edge-none")
[ "$border_h2" != "$raw_h2" ] || { echo "FAIL: border and raw both score $border_h2, so the headline test proves nothing"; exit 1; }
rows() { grep '^| 15a ' "$1/summary.md"; }
case $(rows "$d/frame-report" | sed -n 1p) in "| 15a | web | border (+2,+2) | $border_h2 |"*) ;; *) echo "FAIL: the first row is not the border score $border_h2"; cat "$d/frame-report/summary.md"; exit 1;; esac
case $(rows "$d/frame-report" | sed -n 2p) in "| 15a | web | raw | $raw_h2 |"*) ;; *) echo "FAIL: the second row is not the raw score $raw_h2"; cat "$d/frame-report/summary.md"; exit 1;; esac
node -e '
const h = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).headline["15a"]
if (h.shiftMode !== "border" || h.kindMean !== +process.argv[2]) { console.error("FAIL: report.json headline is " + JSON.stringify(h)); process.exit(1) }
' "$d/frame-report/report.json" "$border_h2"
mutate noframe 'delete b.frame'
if node "$d/noframe/parity.mjs" score 15a "$d/inset" --shift border --out "$d/noframe-out" > "$d/noframe.log" 2>&1; then echo "FAIL: --shift border scored a board with no frame"; exit 1; fi
grep -q 'no frame' "$d/noframe.log" || { echo "FAIL: score did not say the board has no frame"; cat "$d/noframe.log"; exit 1; }
node "$d/noframe/parity.mjs" report "$d/edge-none" --out "$d/noframe-report" > /dev/null
case $(rows "$d/noframe-report" | sed -n 1p) in "| 15a | web | none | $raw_h2 |"*) ;; *) echo "FAIL: a board with no frame does not headline the raw score $raw_h2"; cat "$d/noframe-report/summary.md"; exit 1;; esac

echo "-- report pairs base and head by state id"
cp -R "$p" "$d/two"
node -e '
const fs = require("fs")
const f = process.argv[1] + "/boards/15a/states.json"
const s = JSON.parse(fs.readFileSync(f, "utf8"))
s.states.push({...s.states[0], id: "window2"})
fs.writeFileSync(f, JSON.stringify(s))
' "$d/two"
two="$d/two/parity.mjs"
node "$two" score 15a "$p/fixtures/15a" --state window --shift 0,-2 --out "$d/h1" > /dev/null
node "$two" score 15a "$p/fixtures/15a" --state window2 --shift 0,-2 --out "$d/h2" > /dev/null
node "$two" score 15a "$d/worse" --state window --shift 0,-2 --out "$d/b1" > /dev/null
node "$two" score 15a "$p/fixtures/15a" --state window2 --shift 0,-2 --out "$d/b2" > /dev/null
node "$two" report "$d/h1" "$d/h2" --base "$d/b2" --base "$d/b1" --out "$d/swapped" > /dev/null
node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).boards[0]
const w = r.perState.window, w2 = r.perState.window2
if (!(w.delta > 0)) { console.error("FAIL: state window did not pair with its own base: " + JSON.stringify(r.perState)); process.exit(1) }
if (w2.delta !== 0) { console.error("FAIL: state window2 did not pair with its own base: " + JSON.stringify(r.perState)); process.exit(1) }
' "$d/swapped/report.json"
node "$two" report "$d/h1" "$d/h2" --base "$d/b1" --out "$d/lacking" > /dev/null
grep -q 'base has no state window2' "$d/lacking/summary.md" || { echo "FAIL: summary does not say which state the base lacks"; cat "$d/lacking/summary.md"; exit 1; }
node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).boards[0]
if (Object.keys(r.perState).join() !== "window") { console.error("FAIL: the delta covers " + Object.keys(r.perState)); process.exit(1) }
' "$d/lacking/report.json"
node "$two" report "$d/h1" --base "$d/b1" --base "$d/b2" --out "$d/dropped" > /dev/null
grep -q 'head has no state window2' "$d/dropped/summary.md" || { echo "FAIL: summary does not say which state the head dropped"; cat "$d/dropped/summary.md"; exit 1; }

echo "-- ci.sh: the base and head captures, the A/B summary, and what fails the run"
ci() {
  mkdir -p "$d/stub-$1"
  STUB_DIR="$d/stub-$1" STUB_MODE=$2 PARITY_BOARDS=15a PARITY_DRIVER="$PWD/$p/stub/driver.mjs" REFLEXD_BIN="$PWD/$p/stub/reflexd.mjs" \
    PLAYWRIGHT_MODULE=/bin/true PLAYWRIGHT_CHROMIUM=/bin/true PARITY_OUT="$d/ci-$1" REQUIRE_PARITY=1 sh "$p/ci.sh" "${3:-HEAD}" > "$d/ci-$1.log" 2>&1
}
deltas() {
  node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
console.log(r.boards.map((b) => b.shiftMode + "=" + b.delta.kindMean).join(" "))
' "$d/ci-$1/report/report.json"
}
ci same ok || { echo "FAIL: ci.sh failed on a base equal to the head"; cat "$d/ci-same.log"; exit 1; }
[ "$(deltas same)" = "border=0 none=0" ] || { echo "FAIL: equal base and head gave deltas $(deltas same)"; cat "$d/ci-same.log"; exit 1; }
grep -q 'border (+2,+2)' "$d/ci-same/report/summary.md" || { echo "FAIL: ci.sh summary has no border column"; exit 1; }
ci worse worse || { echo "FAIL: ci.sh failed on a score drop"; cat "$d/ci-worse.log"; exit 1; }
case $(deltas worse) in *border=-0.*) ;; *) echo "FAIL: ci.sh summary does not show the drop: $(deltas worse)"; exit 1;; esac
if ci failhead failhead; then echo "FAIL: ci.sh passed when the head could not be captured"; exit 1; fi
grep -q 'board 15a: a state could not be captured' "$d/ci-failhead.log" || { echo "FAIL: ci.sh did not name the board it could not capture"; cat "$d/ci-failhead.log"; exit 1; }
ci failbase failbase || { echo "FAIL: ci.sh failed when only the base could not be captured"; cat "$d/ci-failbase.log"; exit 1; }
grep -q 'base could not capture 15a/window, so its delta is n/a' "$d/ci-failbase/report/summary.md" || { echo "FAIL: the summary does not name the state the base could not capture"; cat "$d/ci-failbase/report/summary.md"; exit 1; }
rows "$d/ci-failbase/report" | sed -n 1p | grep -q '| 15a | web | border (+2,+2) | 0\.' || { echo "FAIL: the head score is missing from the summary"; cat "$d/ci-failbase/report/summary.md"; exit 1; }
rows "$d/ci-failbase/report" | sed -n 1p | grep -q '| n/a | ' || { echo "FAIL: the delta is not n/a"; cat "$d/ci-failbase/report/summary.md"; exit 1; }
if ci ghost ghost; then echo "FAIL: ci.sh passed with a head state directory that has no scores.json"; exit 1; fi
grep -q 'no scores for 15a/ghost' "$d/ci-ghost.log" || { echo "FAIL: ci.sh did not name the state with no scores"; cat "$d/ci-ghost.log"; exit 1; }
if ( PARITY_DRIVER_TIMEOUT_MS=1500; export PARITY_DRIVER_TIMEOUT_MS; ci hang hang ); then echo "FAIL: ci.sh passed when the driver hung"; exit 1; fi
grep -q 'board 15a: the driver timed out after 1500 ms' "$d/ci-hang.log" || { echo "FAIL: ci.sh did not say the driver timed out"; cat "$d/ci-hang.log"; exit 1; }
if ci crash crash; then echo "FAIL: ci.sh passed when the scorer crashed"; exit 1; fi
grep -q 'dom.json' "$d/ci-crash.log" || { echo "FAIL: the crash did not name the file it could not read"; cat "$d/ci-crash.log"; exit 1; }
if REQUIRE_PARITY=1 PLAYWRIGHT_MODULE="$d/no-playwright" sh "$p/ci.sh" HEAD > "$d/ci-tool.log" 2>&1; then echo "FAIL: ci.sh passed with a missing tool under REQUIRE_PARITY=1"; exit 1; fi
grep -q 'needs' "$d/ci-tool.log" || { echo "FAIL: ci.sh did not name the missing tool"; cat "$d/ci-tool.log"; exit 1; }
PLAYWRIGHT_MODULE="$d/no-playwright" sh "$p/ci.sh" HEAD > "$d/ci-skip.log" 2>&1 || { echo "FAIL: ci.sh failed on a missing tool without REQUIRE_PARITY"; cat "$d/ci-skip.log"; exit 1; }
grep -q '^SKIP' "$d/ci-skip.log" || { echo "FAIL: ci.sh did not say SKIP"; cat "$d/ci-skip.log"; exit 1; }
if ci nobase ok 0123abcd0123abcd0123abcd0123abcd0123abcd; then echo "FAIL: ci.sh passed with a base that is no commit"; exit 1; fi
grep -q 'no commit 0123abcd' "$d/ci-nobase.log" || { echo "FAIL: ci.sh did not name the base that is no commit"; cat "$d/ci-nobase.log"; exit 1; }

echo "-- ci.sh fails the job when the committed data is wrong"
tampered() {
  rm -rf "$d/tree-$1"
  git clone -q --no-hardlinks . "$d/tree-$1"
  cp -R "$p/." "$d/tree-$1/$p/"
  node -e '
const fs = require("fs")
const f = process.argv[1] + "/" + process.argv[2]
fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(process.argv[3], process.argv[4]))
' "$d/tree-$1" "$2" "$3" "$4"
  cmp -s "$d/tree-$1/$2" "$2" && { echo "FAIL: the $1 tamper step changed nothing"; exit 1; }
  mkdir -p "$d/stub-tree-$1"
  if STUB_DIR="$d/stub-tree-$1" STUB_MODE=ok PARITY_BOARDS=15a PARITY_DRIVER="$PWD/$p/stub/driver.mjs" REFLEXD_BIN="$PWD/$p/stub/reflexd.mjs" \
    PLAYWRIGHT_MODULE=/bin/true PLAYWRIGHT_CHROMIUM=/bin/true PARITY_OUT="$d/ci-tree-$1" REQUIRE_PARITY=1 sh "$d/tree-$1/$p/ci.sh" HEAD > "$d/ci-tree-$1.log" 2>&1; then
    echo "FAIL: ci.sh passed with $1"; cat "$d/ci-tree-$1.log"; exit 1
  fi
  grep -q "$5" "$d/ci-tree-$1.log" || { echo "FAIL: ci.sh did not say '$5' for $1"; cat "$d/ci-tree-$1.log"; exit 1; }
}
tampered paper-node "$p/paper/a4IH/a4JE.json" '"fontSize":13' '"fontSize":14' 'does not match its sum'
tampered frame-proof "$p/boards/15a/board.json" '"border": 2,' '"border": 3,' 'states'

echo "-- ci.sh fails the job when report fails on a malformed base classes.json"
rm -rf "$d/tree-badbase"
git clone -q --no-hardlinks . "$d/tree-badbase"
cp -R "$p/." "$d/tree-badbase/$p/"
(
  cd "$d/tree-badbase"
  git config user.email test@local
  git config user.name test
  printf '{ not json
' > "$p/boards/15a/classes.json"
  git add "$p/boards/15a/classes.json"
  git commit -q -m "bad base classes"
) > /dev/null
bad_base=$(git -C "$d/tree-badbase" rev-parse HEAD)
cp "$p/boards/15a/classes.json" "$d/tree-badbase/$p/boards/15a/classes.json"
git -C "$d/tree-badbase" add "$p/boards/15a/classes.json"
git -C "$d/tree-badbase" commit -q -m "good head classes"
mkdir -p "$d/stub-badbase"
if STUB_DIR="$d/stub-badbase" STUB_MODE=ok PARITY_BOARDS=15a PARITY_DRIVER="$PWD/$p/stub/driver.mjs" REFLEXD_BIN="$PWD/$p/stub/reflexd.mjs"   PLAYWRIGHT_MODULE=/bin/true PLAYWRIGHT_CHROMIUM=/bin/true PARITY_OUT="$d/ci-badbase" REQUIRE_PARITY=1 sh "$d/tree-badbase/$p/ci.sh" "$bad_base" > "$d/ci-badbase.log" 2>&1; then
  echo "FAIL: ci.sh passed when report failed on a malformed base classes.json"; cat "$d/ci-badbase.log"; exit 1
fi
grep -q 'is not JSON' "$d/ci-badbase.log" || { echo "FAIL: ci.sh did not name the malformed base classes.json"; cat "$d/ci-badbase.log"; exit 1; }

echo "-- an env change between base and head prints both absolute scores"
mkdir "$d/env"
cp "$p/fixtures/15a/dom.json" "$p/fixtures/15a/capture-full.png" "$d/env/"
echo '{"driver": "playwright-dom", "fonts": "Other Sans"}' > "$d/env/env.json"
node "$p/parity.mjs" score 15a "$d/env" --shift 0,-2 --out "$d/env-head" > /dev/null
node "$p/parity.mjs" report "$d/env-head" --base "$d/base" --out "$d/env-report" > /dev/null
grep -q 'env changed.*base 0.617.*head 0.617' "$d/env-report/summary.md" || { echo "FAIL: summary did not print both scores for the env change"; cat "$d/env-report/summary.md"; exit 1; }

echo "-- an env with font lookup errors is unknown, never a match"
mkdir "$d/fe"
cp "$p/fixtures/15a/dom.json" "$p/fixtures/15a/capture-full.png" "$d/fe/"
echo '{"driver": "playwright-dom", "fonts": "Same Sans", "fontErrors": 2}' > "$d/fe/env.json"
node "$p/parity.mjs" score 15a "$d/fe" --shift 0,-2 --out "$d/fe-base" > /dev/null
node "$p/parity.mjs" score 15a "$d/fe" --shift 0,-2 --out "$d/fe-head" > /dev/null
node "$p/parity.mjs" report "$d/fe-head" --base "$d/fe-base" --out "$d/fe-report" > /dev/null
grep -q 'font lookup failed' "$d/fe-report/summary.md" || { echo "FAIL: summary did not say the fonts are unknown"; cat "$d/fe-report/summary.md"; exit 1; }
node -e '
const b = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).boards[0]
if (b.envMatch !== false) { console.error("FAIL: envMatch is " + b.envMatch + " for an env with font errors"); process.exit(1) }
' "$d/fe-report/report.json"

echo "-- the web driver refuses a board it cannot drive"
cp -R "$p/boards/15a" "$d/drv"
refuse_board() {
  node -e '
const fs = require("fs")
const f = process.argv[1] + "/states.json"
const s = JSON.parse(fs.readFileSync(f, "utf8"))
'"$1"'
fs.writeFileSync(f, JSON.stringify(s))
' "$d/drv"
  if node "$p/drivers/web.mjs" --board "$d/drv" --out "$d/drv-out" > "$d/drv.log" 2>&1; then echo "FAIL: the driver accepted $2"; exit 1; fi
  grep -q "$3" "$d/drv.log" || { echo "FAIL: the driver did not say '$3' for $2"; cat "$d/drv.log"; exit 1; }
}
refuse_board 's.states[0].drive.actions = [{bogus: 1}]' "an action with no known key" 'unknown action {"bogus":1}'
refuse_board 's.states[0].drive.actions = []; s.states[0].notRun = {need: "x", why: "y"}' "a board with no state to capture" 'board 15a has no state to capture'

echo "-- the disposable boot drops the live stack's HC_ and REFLEX_ variables"
(
  export repo="$PWD"
  # shellcheck source=/dev/null
  . linux/tests/e2e/disposable.sh
  HC_SOCKET=/live/hc.sock REFLEX_LIVE_ONLY=1 REFLEX_DATA=/live/data STUB_ENV_OUT="$d/boot-env.json"
  export HC_SOCKET REFLEX_LIVE_ONLY REFLEX_DATA STUB_ENV_OUT
  disposable_boot "$p/boards" "$PWD/$p/stub/reflexd.mjs" "$d/boot.log" > /dev/null
  disposable_stop
)
node -e '
const env = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
const live = Object.keys(env).filter((k) => /^(HC|REFLEX)_/.test(k) && !["REFLEX_SCAN", "REFLEX_DATA", "REFLEX_WEB", "REFLEX_BIND", "REFLEX_PORT", "REFLEX_TOKEN", "REFLEX_EXIT_WITH_PARENT", "REFLEX_CORE_SOCKET"].includes(k))
if (live.length || env.REFLEX_DATA.startsWith("/live")) { console.error("FAIL: the boot passed live variables on: " + live.join(", ") + " REFLEX_DATA=" + env.REFLEX_DATA); process.exit(1) }
' "$d/boot-env.json"

echo "-- a state that names a world nobody defines fails check and the driver"
cp -R "$p" "$d/world"
node -e '
const fs = require("fs")
const f = process.argv[1] + "/boards/16.1/states.json"
const s = JSON.parse(fs.readFileSync(f, "utf8"))
s.states[0].world = "nope"
fs.writeFileSync(f, JSON.stringify(s))
' "$d/world"
if node "$d/world/parity.mjs" check > "$d/world.log" 2>&1; then echo "FAIL: check accepted an undefined world"; exit 1; fi
grep -q 'names world nope' "$d/world.log" || { echo "FAIL: check did not name the world"; cat "$d/world.log"; exit 1; }
rm -rf "$d/drv"
cp -R "$p/boards/15a" "$d/drv"
refuse_board 's.states[0].world = "nope"' "a state naming an undefined world" 'names world nope'

echo "-- fake core: JSON-RPC over its socket, the world's agents, an ask screen, and a key that answers it"
node --input-type=module -e '
import net from "node:net"
import {join} from "node:path"
import {pathToFileURL} from "node:url"
const [root, dir] = process.argv.slice(1)
const {startCore} = await import(pathToFileURL(root + "/fake-core/core.mjs").href)
const {WORLDS} = await import(pathToFileURL(root + "/fake-core/worlds.mjs").href)
const socket = join(dir, "core.sock")
const agents = WORLDS.fleet.agents.map((a, i) => ({address: "t" + (i + 1), name: a.name, kind: "pi", app: "pi", status: a.status, cwd: "/tmp/" + a.name, screenFile: a.screen, screen: a.screen ? undefined : "\n x\n"}))
const core = await startCore({socket, world: {terminals: agents}, calls: join(dir, "calls.jsonl")})
const rpc = (method, params) => new Promise((done, fail) => {
  const c = net.connect(socket)
  let out = ""
  c.on("data", (d) => { out += d })
  c.on("end", () => done(JSON.parse(out)))
  c.on("error", fail)
  c.write(JSON.stringify({jsonrpc: "2.0", id: 7, method, params}) + "\n")
})
const ok = (cond, msg) => { if (!cond) { console.error("FAIL: " + msg); process.exit(1) } }
ok((await rpc("server.status")).result.ok, "server.status")
const list = (await rpc("terminal.list")).result.terminals
ok(list.length === 6 && list[0].status.state === "blocked" && list[0].status.app === "pi", "terminal.list gave " + JSON.stringify(list.map((t) => t.status)))
ok((await rpc("terminal.read", {terminal: "t1"})).result.text.includes("Do you want to proceed?"), "the ask screen is not on t1")
ok((await rpc("terminal.nope")).error.data.kind === "unsupported", "an unknown method is not an error")
ok((await rpc("terminal.get", {terminal: "t9"})).error.data.kind === "not_found", "a missing terminal is not an error")
await rpc("terminal.keys", {terminal: "t1", keys: ["1"]})
ok((await rpc("terminal.get", {terminal: "t1"})).result.status.state === "working", "a key did not answer the ask")
core.set({terminals: agents.slice(0, 2)})
ok((await rpc("terminal.list")).result.terminals.length === 2, "set did not replace the world")
await core.stop()
const calls = (await import("node:fs")).readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
ok(calls.length === 8 && calls[3].ok === false, "the calls log has " + calls.length + " lines")
' "$PWD/$p" "$d"

echo "-- fake world: agents, git projects, media and posts reach reflexd through its API"
node --input-type=module -e '
import {createServer} from "node:http"
import {existsSync, mkdirSync, mkdtempSync, readFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {pathToFileURL} from "node:url"
const [root] = process.argv.slice(1)
const {applyWorld} = await import(pathToFileURL(root + "/fake-core/world.mjs").href)
const {WORLDS} = await import(pathToFileURL(root + "/fake-core/worlds.mjs").href)
const seen = []
const agents = []
const server = createServer((req, res) => {
  let body = ""
  req.on("data", (d) => { body += d })
  req.on("end", () => {
    seen.push({method: req.method, path: req.url, body: body && JSON.parse(body), token: req.headers["x-reflex-token"]})
    res.setHeader("Content-Type", "application/json")
    if (req.url === "/api/state") return res.end(JSON.stringify({agents: new Array(agentCount).fill({})}))
    res.end(JSON.stringify({ok: true, post: {id: "p" + seen.length}}))
  })
})
let agentCount = 0
await new Promise((done) => server.listen(0, "127.0.0.1", done))
const ok = (cond, msg) => { if (!cond) { console.error("FAIL: " + msg); process.exit(1) } }
const run = async (name) => {
  const def = WORLDS[name]
  agentCount = def.agents.length
  const work = mkdtempSync(join(tmpdir(), "world-"))
  seen.length = 0
  const world = await applyWorld({...def, settle: 0}, {port: server.address().port, token: "t", work, calls: join(work, "calls.jsonl")})
  await world.stop()
  return {work, posts: seen.filter((r) => r.path === "/api/feed/post"), seen}
}
let w = await run("decision")
ok(w.posts.length === 18, "the decision world posted " + w.posts.length)
ok(w.seen.filter((r) => r.path === "/api/feed/resolve").length === 12, "12 closed decisions were not resolved")
const files = w.posts.at(-1).body.media
ok(files.length === 3 && files.every((f) => existsSync(f)), "the decision post media are not files: " + files)
ok(w.posts.at(-1).body.pane === "t1" && existsSync(w.posts.at(-1).body.cwd), "the decision post has no pane or folder")
ok(w.seen.every((r) => r.token === "t"), "a call lacked the token")
w = await run("projects")
ok(existsSync(join(w.work, "dirs/reflex/.git")) && existsSync(join(w.work, "dirs/api/.git")) && !existsSync(join(w.work, "dirs/cam-relay/.git")), "git projects are wrong")
w = await run("closed-snooze")
ok(w.seen.filter((r) => r.path === "/api/feed/reply").length === 3 && w.seen.some((r) => r.path === "/api/feed/snooze"), "the snoozed post has no replies or snooze")
w = await run("empty")
ok(w.seen.length === 0, "a world with no core, agents or posts called the API")
const work = mkdtempSync(join(tmpdir(), "world-"))
mkdirSync(join(work, "web"))
seen.length = 0
await (await applyWorld({core: false, agents: [], web: {"awake.json": {on: true}}, settings: {harness: "pi"}, settle: 0}, {port: server.address().port, token: "t", work})).stop()
ok(JSON.parse(readFileSync(join(work, "web/awake.json"), "utf8")).on === true, "awake.json was not written beside the web UI")
ok(seen.length === 1 && seen[0].path === "/api/settings" && seen[0].body.harness === "pi", "the settings were not posted: " + JSON.stringify(seen))
server.close()
' "$PWD/$p"

echo "-- a feed board scores through the same scorer: a crop with an origin, built from its own Paper node"
mkdir "$d/crop"
node --input-type=module -e '
import fs from "node:fs"
import {pathToFileURL} from "node:url"
const [root, p, to] = process.argv.slice(1)
const {encodePng} = await import(pathToFileURL(root + "/lib/png.mjs").href)
const paper = JSON.parse(fs.readFileSync(root + "/paper/a868/a86I.json", "utf8"))
const origin = [364, 64]
const rgba = (hex, a) => { const m = /^#(..)(..)(..)$/.exec(hex || ""); return m ? "rgba(" + parseInt(m[1], 16) + "," + parseInt(m[2], 16) + "," + parseInt(m[3], 16) + "," + a + ")" : "rgba(0,0,0,0)" }
const index = new Map(paper.elements.map((e, i) => [e.id, i]))
const rows = paper.elements.map((e, i) => {
  const at = e.tight || [e.x, e.y, e.w, e.h]
  return {i, p: index.has(e.parent) ? index.get(e.parent) : -1, type: e.kind === "icon" ? "svg" : "div", cls: "", x: origin[0] + e.x, y: origin[1] + e.y, w: e.w, h: e.h, visible: true, effOpacity: 1,
    color: rgba(e.textColor, e.textA ?? 1), fill: rgba(e.fill, e.fillA), px: e.fontSize ?? 0, weight: e.fontWeight ?? 0, family: "x", radius: e.radius, pad: [0, 0, 0, 0],
    borderW: e.border, borderColor: rgba(e.borderColor, e.border ? 1 : 0), ...(e.kind === "text" ? {text: e.text, tight: [origin[0] + at[0], origin[1] + at[1], at[2], at[3]]} : {})}
})
fs.writeFileSync(to + "/dom.json", JSON.stringify(rows))
fs.writeFileSync(to + "/origin.json", JSON.stringify({origin}))
fs.writeFileSync(to + "/env.json", JSON.stringify({driver: "test", fonts: "none"}))
fs.writeFileSync(to + "/capture-full.png", encodePng({w: 1, h: 1, data: Buffer.alloc(3)}))
' "$PWD/$p" "$p" "$d/crop"
node "$p/parity.mjs" score 16.2 "$d/crop" --state A --out "$d/crop-out" > /dev/null
node -e '
const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
if (s.H2.text !== 1 || s.H2.box < 0.9 || s.board !== "16.2" || s.node !== "a86I") { console.error("FAIL: a crop drawn from its own Paper node scored " + JSON.stringify(s.H2)); process.exit(1) }
' "$d/crop-out/scores.json"
echo '{"origin": [0, 0]}' > "$d/crop/origin.json"
node "$p/parity.mjs" score 16.2 "$d/crop" --state A --out "$d/crop-off" > /dev/null
node -e '
const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
if (s.H2.text > 0.1) { console.error("FAIL: the crop still scored " + s.H2.text + " with the wrong origin"); process.exit(1) }
' "$d/crop-off/scores.json"

echo "-- the boot path drops every directory that holds hc, so reflexd never starts the live hc"
mkdir "$d/hcbin"
printf '#!/bin/sh\ntouch "%s/hc-ran"\n' "$d" > "$d/hcbin/hc"
chmod +x "$d/hcbin/hc"
(
  repo=$PWD
  # shellcheck source=/dev/null
  . linux/tests/e2e/disposable.sh
  # shellcheck source=/dev/null
  . "$p/boot.sh"
  PLAYWRIGHT_MODULE=/bin/true PLAYWRIGHT_CHROMIUM=/bin/true PATH="$d/hcbin:$PATH"
  export PLAYWRIGHT_MODULE PLAYWRIGHT_CHROMIUM PATH
  parity_run "$p/boards" "$PWD/$p/stub/reflexd.mjs" "$d/hc-boot.log" sh -c "command -v hc > '$d/hc-path' || :" > /dev/null
)
[ ! -s "$d/hc-path" ] && [ ! -e "$d/hc-ran" ] || { echo "FAIL: the boot kept the hc directory on PATH: $(cat "$d/hc-path")"; exit 1; }

echo "-- the Ask bar boards: a saved tree and capture score through the qml adapter"
node "$p/parity.mjs" score 18.7 "$p/fixtures/18.7" --state s4-would-route --out "$d/qml" > /dev/null
node -e '
const fs = require("fs")
const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"))
const s = read(process.argv[1] + "/scores.json"), c = read(process.argv[1] + "/capture.json")
const bad = (msg) => { console.error("FAIL: " + msg); process.exit(1) }
if (s.elements !== 39 || s.H2.kindMean !== 0.936) bad("the saved 18.7 s4 capture scored " + JSON.stringify([s.elements, s.H2]))
if (c.origin[0] !== 940 || c.origin[1] !== 337) bad("the card origin is " + c.origin)
if (!c.rules || c.rules.dotBoxMax !== 14 || s.shiftMode !== "none" || s.classes.real !== 3) bad("rules, shift or classes are off: " + JSON.stringify([c.rules, s.shiftMode, s.classes]))
' "$d/qml"
node --input-type=module -e '
import {pathToFileURL} from "node:url"
const {normalizeQml, findCard} = await import(pathToFileURL(process.argv[1] + "/adapters/qml.mjs").href)
const bad = (msg) => { console.error("FAIL: " + msg); process.exit(1) }
const row = (o) => ({i: 0, p: -1, d: 0, x: 0, y: 0, w: 10, h: 10, visible: true, opacity: 1, effOpacity: 1, ...o})
const rows = [
  row({i: 0, type: "ProxyWindowContentItem", w: 2560, h: 1440}),
  row({i: 1, p: 0, type: "Column", x: 100, y: 50, w: 680, h: 300}),
  row({i: 2, p: 1, type: "Bead", x: 110, y: 60}),
  row({i: 3, p: 1, type: "Shape", x: 120, y: 60}),
  row({i: 4, p: 1, type: "Text", x: 130, y: 60, text: "hello", color: "#efefef", px: 13, weight: 400}),
  row({i: 5, p: 1, type: "Rectangle", x: 140, y: 60, color: "#ff0000", radius: 3}),
  row({i: 6, p: 1, type: "Text", x: 150, y: 60, text: "gone", color: "#efefef", visible: false}),
  row({i: 7, p: 1, type: "Text", x: 160, y: 60, text: "[redacted]", painted: null, color: "#efefef"}),
]
const cap = normalizeQml(rows, {board: "t", state: "t", env: {driver: "d", fonts: "f"}, surface: "askbar", size: [680, 300]})
const by = (i) => cap.items.find((o) => o.i === i)
if (cap.origin.join() !== "100,50") bad("origin " + cap.origin)
if (by(2).kind !== "icon" || by(3).kind !== "icon" || by(3).anchor !== "topleft" || by(2).anchor) bad("icon kinds or anchors: " + JSON.stringify([by(2), by(3)]))
if (by(4).kind !== "text" || by(5).kind !== "box" || by(5).fill.r !== 255) bad("text and box kinds")
if (by(6).vis !== false || by(7).painted !== undefined) bad("a hidden item or a null painted size leaked through")
if (findCard(cap.items, [300, 300], {cardMinWidth: 100, cardWidthSlack: 4})) bad("a card of another width was found")
let failed = false
try { normalizeQml([row({i: 0, type: "Column", w: 500})], {board: "t", state: "t", env: {}, surface: "askbar", size: [680, 300]}) } catch (e) { failed = /as wide as the Paper node/.test(e.message) }
if (!failed) bad("a tree with no card did not fail")
if (!normalizeQml.length && false) bad("unreachable")
' "$PWD/$p"

echo "-- fake-reflexd: one JSON world per state on a free port, never 47823"
# shellcheck disable=SC2016 # the node script holds a literal $HOME for the world to expand
node --input-type=module -e '
import net from "node:net"
import {mkdtempSync, readFileSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {pathToFileURL} from "node:url"
const {start} = await import(pathToFileURL(process.argv[1] + "/drivers/fake-reflexd.mjs").href)
const bad = (msg) => { console.error("FAIL: " + msg); process.exit(1) }
const dir = mkdtempSync(join(tmpdir(), "fake-reflexd-"))
const worldFile = join(dir, "world.json")
writeFileSync(worldFile, JSON.stringify({config: {harness: "pi", choices: ["pi"]}, folders: {byQ: {x: {ok: true, folders: [{path: "/x"}]}}, all: {ok: true, folders: []}}, candidates: "down",
  answer: {"/api/spawn": {id: 51}}, state: {agents: [{pane: "t1", cwd: "$HOME/work"}]}}))
let refused = false
try { await start({world: worldFile, log: dir, port: 47823}) } catch (e) { refused = /live reflexd/.test(e.message) }
if (!refused) bad("port 47823 was not refused")
const s = await start({world: worldFile, log: join(dir, "log"), home: "/h/me"})
if (s.port === 47823 || !s.port) bad("port " + s.port)
const url = (p) => "http://127.0.0.1:" + s.port + p
const get = async (p, init) => { const r = await fetch(url(p), init); return [r.status, await r.json().catch(() => null)] }
let [code, v] = await get("/api/config")
if (code !== 200 || v.harness !== "pi" || v.ok !== true || !v.machines || v.choices.length !== 1) bad("config " + JSON.stringify(v))
;[code, v] = await get("/api/folders?q=x")
if (v.folders[0].path !== "/x") bad("folders by query " + JSON.stringify(v))
;[code, v] = await get("/api/folders?q=nope")
if (v.folders.length !== 0) bad("folders fallback " + JSON.stringify(v))
;[code, v] = await get("/api/candidates", {method: "POST", body: "{}", headers: {"X-Reflex-Token": "secret-token-value"}})
if (code !== 502 || !/not answering/.test(v.error)) bad("candidates down " + code)
;[code, v] = await get("/api/spawn", {method: "POST", body: "{\"cwd\":\"/x\"}"})
if (v.id !== 51) bad("spawn answer " + JSON.stringify(v))
;[code] = await get("/api/nothing")
if (code !== 404) bad("an unknown GET gave " + code)
const frames = []
const sock = net.connect(s.port, "127.0.0.1")
sock.on("data", (d) => frames.push(d))
sock.write("GET /ws/state?t=x HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n")
await new Promise((r) => setTimeout(r, 300))
const first = Buffer.concat(frames)
if (!first.toString().startsWith("HTTP/1.1 101") || !first.toString().includes("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")) bad("no websocket handshake")
const text = first.toString("latin1")
if (!text.includes("/h/me/work") || !text.includes("\"now\":")) bad("the state frame lacks the expanded home or now")
frames.length = 0
writeFileSync(worldFile, JSON.stringify({state: {agents: [{pane: "t2"}]}}))
await new Promise((r) => setTimeout(r, 700))
if (!Buffer.concat(frames).toString("latin1").includes("t2")) bad("a rewritten world was not pushed")
sock.destroy()
const log = readFileSync(join(dir, "log/requests.jsonl"), "utf8")
if (log.includes("secret-token-value")) bad("a token reached the request log")
if (!log.includes("/api/spawn")) bad("a POST is missing from the request log")
await s.stop()
' "$PWD/$p"

echo "-- the shell-hosted boards: ago stamps, a pane's own screen, a fake Hyprland with one focused monitor, a bar widget as the card"
node --input-type=module -e '
import net from "node:net"
import {mkdtempSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {pathToFileURL} from "node:url"
const base = pathToFileURL(process.argv[1]).href
const {stamp, answerFor, stateOf} = await import(base + "/drivers/fake-reflexd.mjs")
const {start, answer, SIGNATURE} = await import(base + "/drivers/fake-hyprland.mjs")
const {normalizeQml, rulesFor} = await import(base + "/adapters/qml.mjs")
const bad = (msg) => { console.error("FAIL: " + msg); process.exit(1) }
const s = stamp({inbox: [{id: 1, ago: 120}], posts: [{ago: 5, title: "t"}]}, 1000000)
if (s.inbox[0].at !== 880000 || "ago" in s.inbox[0] || s.posts[0].at !== 995000) bad("ago did not become at " + JSON.stringify(s))
const w = {answer: {"/api/pane": {text: "any"}, "/api/pane?id=t2": {text: "t2"}}}
if (answerFor(w, "GET", "/api/pane", "", "t2").body.text !== "t2" || answerFor(w, "GET", "/api/pane", "", "t9").body.text !== "any") bad("a pane without its own screen must fall back to the path")
if (!(stateOf({state: {inbox: [{ago: 1}]}}).inbox[0].at > 0)) bad("stateOf does not stamp")
const mons = JSON.parse(answer("j/monitors", {name: "HEADLESS-1"}))
if (mons.length !== 1 || !mons[0].focused || mons[0].name !== "HEADLESS-1" || mons[0].width !== 3840) bad("monitors " + JSON.stringify(mons))
const dir = mkdtempSync(join(tmpdir(), "fake-hypr-"))
const h = await start({runtime: dir})
const got = await new Promise((ok, no) => { const c = net.connect(join(dir, "hypr", SIGNATURE, ".socket.sock")); let t = ""; c.on("data", (d) => (t += d)); c.on("end", () => ok(t)); c.on("error", no); c.write("j/monitors") })
if (JSON.parse(got)[0].name !== "HEADLESS-1") bad("the request socket answered " + got)
h.stop(); (await import("node:fs")).rmSync(dir, {recursive: true, force: true})
for (const surface of ["peek", "inbox", "bar"]) rulesFor(surface)
const rows = [{i: 0, p: -1, type: "BarWidget", x: 10, y: 0, w: 123, h: 26, visible: true, effOpacity: 1}]
const cap = normalizeQml(rows, {board: "2", state: "calm", env: {driver: "x", fonts: "y"}, surface: "bar", size: [111.2, 26]})
if (cap.origin[0] !== 10) bad("the bar widget is not the card: " + JSON.stringify(cap.origin))
' "$PWD/$p"

echo "-- a qml state that names a world with no file fails check, and the driver says a missing tool"
cp -R "$p" "$d/qworld"
sed 's/"world":"s1-slash-try"/"world":"nope"/' "$d/qworld/boards/18.7/states.json" > "$d/qworld/edited.json"
cmp -s "$d/qworld/edited.json" "$d/qworld/boards/18.7/states.json" && { echo "FAIL: the world tamper step changed nothing"; exit 1; }
mv "$d/qworld/edited.json" "$d/qworld/boards/18.7/states.json"
if node "$d/qworld/parity.mjs" check > "$d/qworld.log" 2>&1; then echo "FAIL: check accepted a qml world with no file"; exit 1; fi
grep -q 'names world nope' "$d/qworld.log" || { echo "FAIL: check did not name the world"; cat "$d/qworld.log"; exit 1; }
status=0
OMARCHY_SHELL_DIR="$d/no-shell" sh "$p/drivers/qml.sh" "$p/boards/18.7" "$d/qml-run" > "$d/qml-tool.log" 2>&1 || status=$?
case $status in 3) ;; 0) echo "SKIP-LIKE: the qml driver found every tool and no shell, which cannot happen"; exit 1 ;; *) grep -q 'missing tool' "$d/qml-tool.log" || { echo "FAIL: the qml driver exit $status without naming a missing tool"; cat "$d/qml-tool.log"; exit 1; } ;; esac
grep -q 'missing tool' "$d/qml-tool.log" || { echo "FAIL: the qml driver did not name the missing tool"; cat "$d/qml-tool.log"; exit 1; }
if command -v shellcheck > /dev/null 2>&1; then shellcheck "$p/drivers/qml.sh"; fi
for f in "$p"/drivers/*.mjs; do node --check "$f"; done

echo "-- speed: parity score on the saved capture"
ms=$(node -e '
const {execFileSync} = require("child_process")
const t = process.hrtime.bigint()
execFileSync("node", process.argv.slice(1), {stdio: "ignore"})
console.log(String((process.hrtime.bigint() - t) / 1000000n))
' "$p/parity.mjs" score 15a "$p/fixtures/15a" --out "$d/speed")
echo "parity score: $ms ms"
case "$ms" in ''|*[!0-9]*) echo "FAIL: parity score time is not a count of ms: $ms"; exit 1;; esac
[ "$ms" -lt 2000 ] || { echo "FAIL: parity score took $ms ms, limit 2000"; exit 1; }

echo "test-parity.sh: ok"
