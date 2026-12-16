#!/bin/sh
# action-contract.sh: the three-way contract of ADR 0004's /api/action.
#   (a) every action the web UI (web/*.js) posts is on reflexd's allowlist
#       (daemon/src/action-queue.ts)
#   (b) every allowlisted action has a runner in linux/bin/reflex-actions
#   (c) every action reflex-actions runs is on the allowlist
# Reads text only, so it needs no daemon, queue or network. The web half is
# action-contract-web.mjs: it parses web/*.js with the acorn bundled in Node
# (node --expose-internals, no install) and reads every runAction(...),
# runHooksAction(...) and queueAction(...) call (queueAction's action is its
# second argument), and every post to /api/action, by scope. When the value
# that reaches /api/action could differ from what it reads at the call, the
# call fails as unreadable, with its file:line. Code after the call is
# trusted: the function given '/api/action' and every function it hands the
# body to must send the body as it is. The name must be a string literal, a
# template without holes, a const holding one (in the call's own function or
# an outer one), or a ternary of those. Inside a wrapper, a bare 'action' is
# its own argument (a plain parameter, never a catch parameter), and a rename
# like action === L ? X : action or action !== L ? action : X (== or !=, L on
# either side, a literal or a const holding one) maps L to X for its callers.
# It fails on: any write to a wrapper's action (=, +=, ++, a destructure, a
# for-in or for-of target) or 'arguments', 'eval' or 'with' inside a wrapper;
# a post body that is not one object literal with one 'action' key and no
# spread or computed key; and any use of the three names other than a direct
# call or its own definition (an alias, say), except settings-panes.js's
# export. Comments and strings are not calls.
# The rail posts no /api/action today: any mention of it in
# linux/plugin/reflex.rail/*.qml or *.js outside a comment fails, so a future
# post gets this contract extended before it ships.
#
#   linux/tests/action-contract.sh [ROOT]   ROOT defaults to the repo; the same
#                                           layout in a temp copy works too
#
# Exit 0 the three sets agree, 1 a gap (each is printed), 2 a source could
# not be read.
set -eu

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
root=${1:-$(CDPATH='' cd -- "$here/../.." && pwd)}
allow_file="$root/daemon/src/action-queue.ts"
runner_file="$root/linux/bin/reflex-actions"
rail_dir="$root/linux/plugin/reflex.rail"
web_dir="$root/web"

for f in "$allow_file" "$runner_file"; do
  [ -f "$f" ] || { echo "action-contract: cannot read $f" >&2; exit 2; }
done
command -v node > /dev/null 2>&1 || { echo "action-contract: node is required (it parses web/*.js)" >&2; exit 2; }

tmp=$(mktemp -d "${TMPDIR:-/tmp}/action-contract.XXXXXX")
trap 'rm -rf -- "$tmp"' EXIT HUP INT TERM

# The allowlist: the keys of `export const ACTIONS = Object.freeze({ ... })`.
sed -n '/^export const ACTIONS = /,/^} satisfies/p' "$allow_file" |
  sed -n 's/^  \([A-Za-z][A-Za-z0-9]*\): {.*/\1/p' | sort -u > "$tmp/allow"

# The runner: the top-level labels of dispatch_action's case, `a|b)` as two.
sed -n '/^dispatch_action() {/,/^}/p' "$runner_file" |
  sed -n 's/^    \([A-Za-z][A-Za-z0-9|]*\))$/\1/p' | tr '|' '\n' | sort -u > "$tmp/runner"

[ -s "$tmp/allow" ] || { echo "action-contract: no actions found in $allow_file" >&2; exit 2; }
[ -s "$tmp/runner" ] || { echo "action-contract: no runners found in $runner_file" >&2; exit 2; }

# The web UI's calls: "post<TAB>NAME<TAB>FILE:LINE" for each name posted,
# "bad<TAB>FILE:LINE<TAB>WHY" for each call or use it cannot read.
tab=$(printf '\t')
: > "$tmp/posted"
bad=0

set --
for f in "$web_dir"/*.js; do
  [ -f "$f" ] || continue
  case $f in */xterm*) continue ;; esac
  set -- "$@" "$f"
done
[ $# -gt 0 ] || { echo "action-contract: no web/*.js in $web_dir" >&2; exit 2; }
node --expose-internals "$here/action-contract-web.mjs" "$@" > "$tmp/web.out" || { echo "action-contract: the web scan failed" >&2; exit 2; }
while IFS=$tab read -r kind a b; do
  case $kind in
    post) echo "$a ${b#"$root"/}" >> "$tmp/posted" ;;
    bad)
      echo "action-contract: ${a#"$root"/} unreadable: $b" >&2
      echo "$a" >> "$tmp/unreadable"
      ;;
  esac
done < "$tmp/web.out"
[ -s "$tmp/posted" ] || { echo "action-contract: the web scan found no posted action" >&2; exit 2; }

# The rail: it posts nothing to /api/action today. A mention outside a comment
# (a line that starts with // * or /*, or the part after a ' //') fails, so the
# post gets read here before it ships.
for f in "$rail_dir"/*.qml "$rail_dir"/*.js; do
  [ -f "$f" ] || continue
  awk '/\/api\/action/ {
    s = $0
    if (s ~ /^[ \t]*(\/\/|\*|\/\*)/) next
    c = match(s, /[ \t]\/\//)
    if (c) s = substr(s, 1, c - 1)
    if (s ~ /\/api\/action/) print FNR
  }' "$f" > "$tmp/railhits"
  while read -r n; do
    echo "FAIL (rail): ${f#"$root"/}:$n the rail now posts /api/action: extend action-contract.sh to check it" >&2
    bad=1
  done < "$tmp/railhits"
done

if [ -e "$tmp/unreadable" ]; then
  echo "FAIL: action-contract: a call or use the scan cannot read (each is printed above)" >&2
  bad=1
fi

sort -u "$tmp/posted" > "$tmp/posted.sorted"
while read -r name where; do
  grep -qx "$name" "$tmp/allow" || {
    echo "FAIL (a): $where posts '$name', which reflexd's allowlist lacks" >&2
    bad=1
  }
done < "$tmp/posted.sorted"

while read -r name; do
  grep -qx "$name" "$tmp/runner" || {
    echo "FAIL (b): allowlisted '$name' has no runner in linux/bin/reflex-actions" >&2
    bad=1
  }
done < "$tmp/allow"

while read -r name; do
  grep -qx "$name" "$tmp/allow" || {
    echo "FAIL (c): reflex-actions runs '$name', which reflexd's allowlist lacks" >&2
    bad=1
  }
done < "$tmp/runner"

[ "$bad" = 0 ] || exit 1
echo "action-contract: ok ($(wc -l < "$tmp/allow") allowlisted, $(wc -l < "$tmp/runner") runners, $(awk '$2 ~ /^web\// {print $1}' "$tmp/posted.sorted" | sort -u | wc -l) posted by web, the rail posts none)"
