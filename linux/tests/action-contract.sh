#!/bin/sh
# action-contract.sh: the three-way contract of ADR 0004's /api/action.
#   (a) every action the rail (linux/plugin/reflex.rail/*.qml, *.js) or the web
#       UI (web/*.js) posts is on reflexd's allowlist (daemon/src/action-queue.ts)
#   (b) every allowlisted action has a runner in linux/bin/reflex-actions
#   (c) every action reflex-actions runs is on the allowlist
# Reads text only, so it needs no daemon, queue or network.
#
#   linux/tests/action-contract.sh [ROOT]   ROOT defaults to the repo; the same
#                                           layout in a temp copy works too
#
# Exit 0 the three sets agree, 1 a gap (each is printed), 2 a source could not be read.
set -eu

root=${1:-$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)}
allow_file="$root/daemon/src/action-queue.ts"
runner_file="$root/linux/bin/reflex-actions"
rail_dir="$root/linux/plugin/reflex.rail"
web_dir="$root/web"

for f in "$allow_file" "$runner_file"; do
  [ -f "$f" ] || { echo "action-contract: cannot read $f" >&2; exit 2; }
done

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

# Quoted words of one expression. Only what follows a `?` counts, so the
# condition of `a === 'x' ? 'one' : 'two'` is not an action.
literals() {
  case $1 in
    *\?*) set -- "${1#*\?}" ;;
  esac
  printf '%s\n' "$1" | grep -o "['\"][A-Za-z][A-Za-z0-9]*['\"]" | tr -d "'\"" || true
}

: > "$tmp/posted"
bad=0

# Web: runAction(NAME, ...) and runHooksAction(NAME, ...). A bare identifier
# is read from the nearest `const id = ...` line above the call.
for f in "$web_dir"/*.js; do
  [ -f "$f" ] || continue
  case $f in */xterm*) continue ;; esac
  grep -n 'run\(Hooks\)\{0,1\}Action(' "$f" | grep -v 'function run' |
    sed 's/^\([0-9]*\):.*run\(Hooks\)\{0,1\}Action(\(.*\)$/\1 \3/' |
    while IFS= read -r line; do
      n=${line%% *}
      expr=${line#* }
      expr=$(printf '%s\n' "$expr" | sed 's/, *\[.*//; s/, *{.*//; s/, *args.*//; s/)[^)]*$//')
      case $expr in
        [A-Za-z]*[!A-Za-z0-9]* | "") : ;;
        [A-Za-z]*)
          case $expr in
            [\'\"]*) : ;;
            *)
              def=$(sed -n "1,${n}p" "$f" | grep -E "(const|let) $expr = " | tail -n 1 || true)
              if [ -z "$def" ]; then
                echo "action-contract: $f:$n runs a name held in '$expr' that has no const to read" >&2
                echo "$f:$n" >> "$tmp/unreadable"
                continue
              fi
              expr=${def#*= }
              ;;
          esac
          ;;
      esac
      literals "$expr" | grep -vx 'hooksReinstall' | sed "s|\$| ${f#"$root"/}:$n|" >> "$tmp/posted" || true
    done
done

# Rail: a post to /api/action carries an `action: "name"` in its next few lines.
for f in "$rail_dir"/*.qml "$rail_dir"/*.js; do
  [ -f "$f" ] || continue
  grep -n '/api/action' "$f" | grep -v '^[0-9]*:[[:space:]]*//' | while IFS= read -r hit; do
    n=${hit%%:*}
    names=$(sed -n "${n},$((n + 4))p" "$f" | grep -o 'action: *"[A-Za-z][A-Za-z0-9]*"' | sed 's/.*"\(.*\)"/\1/' || true)
    if [ -z "$names" ]; then
      echo "action-contract: $f:$n posts /api/action with no readable action name" >&2
      echo "$f:$n" >> "$tmp/unreadable"
    fi
    for a in $names; do
      echo "$a ${f#"$root"/}:$n" >> "$tmp/posted"
    done
  done
done

if [ -e "$tmp/unreadable" ]; then
  echo "FAIL: action-contract: a post names its action in a form this test cannot read" >&2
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
echo "action-contract: ok ($(wc -l < "$tmp/allow") allowlisted, $(wc -l < "$tmp/runner") runners, $(cut -d' ' -f1 "$tmp/posted.sorted" | sort -u | wc -l) posted by rail or web)"
