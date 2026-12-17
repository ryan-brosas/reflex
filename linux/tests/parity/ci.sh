#!/bin/sh
# Everything the CI parity job does, runnable locally: capture every board on the PR base and on the
# head in one run, score both with the head's scorer, write report.json and summary.md.
# It exits nonzero for a head state that cannot be captured or has no scores, a scorer crash, a
# schema or sum failure, and a missing tool when REQUIRE_PARITY=1. A lower score never fails it, and
# neither does a state the base cannot capture: the summary names it and prints delta n/a.
#
# usage: ci.sh BASE_SHA
# env:   PARITY_OUT (default /tmp/reflex-parity), REFLEXD_BIN (head reflexd, built when absent),
#        PARITY_KIND (dom, the web boards, or qml, the Ask bar boards on a private sway; default dom),
#        OMARCHY_SHELL_DIR and the quickshell, sway and grim tools for qml, which builds no reflexd,
#        PARITY_BOARDS (board ids, default every board of that kind), PARITY_JOBS (captures at once, default 4), REQUIRE_PARITY=1, PLAYWRIGHT_MODULE, PLAYWRIGHT_CHROMIUM
set -u

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
cd "$repo" || exit 1
started=$(node -e 'console.log(Date.now())' 2> /dev/null || echo 0)

[ $# -eq 1 ] || { echo "usage: $0 BASE_SHA" >&2; exit 2; }
# shellcheck source=/dev/null
. "$repo/linux/tests/e2e/disposable.sh"

kind=${PARITY_KIND:-dom}
case $kind in dom | qml) ;; *) echo "FAIL: PARITY_KIND is dom or qml, not $kind" >&2; exit 2 ;; esac
missing=""
for tool in git node curl jq; do
  command -v "$tool" > /dev/null 2>&1 || missing="$missing $tool"
done
if [ "$kind" = qml ]; then
  for tool in quickshell sway grim; do
    command -v "$tool" > /dev/null 2>&1 || missing="$missing $tool"
  done
  [ -f "${OMARCHY_SHELL_DIR:-/usr/share/omarchy/shell}/shell.qml" ] || missing="$missing OMARCHY_SHELL_DIR"
elif [ -n "${PLAYWRIGHT_MODULE:-}" ] && [ ! -e "$PLAYWRIGHT_MODULE" ]; then missing="$missing PLAYWRIGHT_MODULE=$PLAYWRIGHT_MODULE"
elif ! discover_playwright > /dev/null 2>&1; then missing="$missing playwright-core"; fi
if [ "$kind" = dom ]; then
  if [ -n "${PLAYWRIGHT_CHROMIUM:-}" ] && [ ! -x "$PLAYWRIGHT_CHROMIUM" ]; then missing="$missing PLAYWRIGHT_CHROMIUM=$PLAYWRIGHT_CHROMIUM"
  elif ! discover_chromium > /dev/null 2>&1; then missing="$missing chromium"; fi
fi
head_bin=${REFLEXD_BIN:-$repo/build/reflexd-linux-x64}
if [ "$kind" = dom ] && [ ! -x "$head_bin" ] && ! command -v bun > /dev/null 2>&1; then missing="$missing bun"; fi
if [ -n "$missing" ]; then
  if [ "${REQUIRE_PARITY:-}" = 1 ]; then echo "FAIL: parity needs$missing (REQUIRE_PARITY=1)" >&2; exit 1; fi
  echo "SKIP parity: needs$missing"
  exit 0
fi

base=$1
case $base in *[!0]*) ;; *) base=HEAD^1 ;; esac
base=$(git rev-parse --verify --quiet "$base^{commit}") || { echo "FAIL: no commit $1 to compare against" >&2; exit 1; }

out=${PARITY_OUT:-/tmp/reflex-parity}
work=$(mktemp -d)
# shellcheck disable=SC2329 # invoked via trap
cleanup() {
  git worktree remove --force "$work/base" > /dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT INT TERM
rm -rf "$out/head" "$out/base" "$out/report"
mkdir -p "$out"

echo "-- parity data: schema, MANIFEST sums, size budget"
node "$here/parity.mjs" check || exit 1

echo "-- the base worktree at $base"
git worktree add --detach "$work/base" "$base" > /dev/null 2>&1 || { echo "FAIL: could not check out $base" >&2; exit 1; }

build() {
  (cd "$1/daemon" && bun install --frozen-lockfile > /dev/null && bun run build:linux > /dev/null) || { echo "FAIL: reflexd build failed in $1" >&2; return 1; }
}
base_bin=$head_bin
if [ "$kind" = qml ]; then
  :
elif [ ! -x "$head_bin" ]; then
  build "$repo" || exit 1
fi
if [ "$kind" = qml ] || git diff --quiet "$base" -- daemon; then
  :
else
  build "$work/base" || exit 1
  base_bin=$work/base/build/reflexd-linux-x64
fi

mkdir -p "$work/capture"
kind_boards() {
  for f in "$here"/boards/*/board.json; do
    [ "$(jq -r .kind "$f")" = "$kind" ] && basename "$(dirname "$f")"
  done
}
boards=${PARITY_BOARDS:-$(kind_boards)}
for id in $boards; do
  printf 'head %s\nbase %s\n' "$id" "$id"
done > "$work/jobs"
echo "-- capture every board on the head and the base, ${PARITY_JOBS:-4} at a time"
export here repo out work head_bin base_bin kind
xargs -P "${PARITY_JOBS:-4}" -L 1 sh "$here/capture.sh" < "$work/jobs"
for id in $boards; do
  if [ -e "$work/capture/head-$id.failed" ]; then
    cat "$work/capture/head-$id.log" >&2
    exit 1
  fi
  if [ -e "$work/capture/base-$id.failed" ]; then
    echo "WARN: the base could not be captured for board $id, so its delta is n/a"
  fi
  cat "$work/capture/head-$id.log"
done

set --
: > "$work/no-base"
for state in "$out"/head/*/*; do
  [ -d "$state" ] || continue
  name=${state#"$out"/head/}
  scored=0
  for dir in "$state"/*/; do
    dir=${dir%/}
    [ -d "$dir" ] || continue
    [ -f "$dir/scores.json" ] || { echo "FAIL: no scores for $name/${dir##*/}" >&2; exit 1; }
    scored=1
    if [ -f "$out/base/${dir#"$out"/head/}/scores.json" ]; then set -- "$@" "$dir" --base "$out/base/${dir#"$out"/head/}"
    else set -- "$@" "$dir"; echo "$name" >> "$work/no-base"; fi
  done
  [ "$scored" = 1 ] || { echo "FAIL: no scores for $name" >&2; exit 1; }
done
[ $# -gt 0 ] || { echo "FAIL: no board was scored" >&2; exit 1; }
node "$here/parity.mjs" report "$@" --base-boards "$work/base/linux/tests/parity/boards" --out "$out/report" > /dev/null || exit 1
sort -u "$work/no-base" | while read -r name; do
  printf '\nbase could not capture %s, so its delta is n/a.\n' "$name" >> "$out/report/summary.md"
done

if ! git diff --quiet "$base" -- linux/tests/parity/paper; then
  printf '\npaper changed: paper/ differs from the base, so the PR must say it ran parity.mjs freeze.\n' >> "$out/report/summary.md"
fi
cat "$out/report/summary.md"
ended=$(node -e 'console.log(Date.now())')
echo "parity ci: $(( (ended - started) / 1000 )) s"
