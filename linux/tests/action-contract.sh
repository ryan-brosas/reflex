#!/bin/sh
# action-contract.sh: the three-way contract of ADR 0004's /api/action.
#   (a) every action the rail (linux/plugin/reflex.rail/*.qml, *.js) or the web
#       UI (web/*.js) posts is on reflexd's allowlist (daemon/src/action-queue.ts)
#   (b) every allowlisted action has a runner in linux/bin/reflex-actions
#   (c) every action reflex-actions runs is on the allowlist
# Reads text only, so it needs no daemon, queue or network. The action name of
# a runAction(...) / runHooksAction(...) call, or of a post or ask to
# /api/action, must be a string literal, a const of the same function holding
# one, or a ternary of two; any other form (a let, a const of another
# function) fails as unreadable, with its file:line. Comments and string
# literals are not calls. The rail posts no /api/action today (0 by rail in
# the ok line); its scan only guards a future post, which needs a literal
# action: "name" inside its own call.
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

# The web UI's calls. scan.awk prints "LINE<TAB>EXPR" for every runAction(...)
# and runHooksAction(...) call, and for every post or ask to '/api/action' the
# expression bound to its action key, across lines and nesting.
cat > "$tmp/scan.awk" << 'AWK'
function scan(p,   depth, c, q, start) {
  start = p
  depth = 0
  while (p <= len) {
    c = substr(buf, p, 1)
    if (c == "\"" || c == "'" || c == "`") {
      q = c
      p++
      while (p <= len && substr(buf, p, 1) != q) {
        if (substr(buf, p, 1) == "\\") p++
        p++
      }
    } else if (c == "(" || c == "[" || c == "{") depth++
    else if (c == ")" || c == "]" || c == "}") {
      if (depth == 0) break
      depth--
    } else if (c == "," && depth == 0) break
    p++
  }
  S_TXT = substr(buf, start, p - start)
  S_END = p
  gsub(/[ \t\n]+/, " ", S_TXT)
  sub(/^ /, "", S_TXT)
  sub(/ $/, "", S_TXT)
}
function lineno(p,   t) {
  t = substr(buf, 1, p - 1)
  gsub(/[^\n]/, "", t)
  return length(t) + 1
}
# One source line. kinds gets one letter per character: c code, s string,
# m comment. A // right after a colon is not a comment. Every { and } in code
# is logged (the ${ } of a template aside), a { opening a function body (a function header or an arrow before
# it) apart from the others, so a call can name the function it sits in.
function lex(s,   i, n, c, d, k) {
  n = length(s)
  k = ""
  for (i = 1; i <= n; i++) {
    c = substr(s, i, 1)
    d = substr(s, i + 1, 1)
    if (st == "blk") {
      k = k "m"
      if (c == "*" && d == "/") {
        k = k "m"
        i++
        st = "c"
      }
    } else if (st == "c") {
      if (c == "/" && d == "/" && (i == 1 || substr(s, i - 1, 1) != ":")) {
        for (; i <= n; i++) k = k "m"
        break
      } else if (c == "/" && d == "*") {
        k = k "mm"
        i++
        st = "blk"
      } else if (c == "\"" || c == "'" || c == "`") {
        k = k "s"
        st = c
      } else if (c == "}" && tsp > 0 && tbd[tsp] == 0) {
        k = k "s"
        st = "`"
        tsp--
      } else {
        k = k "c"
        if (tsp > 0) tbd[tsp] += (c == "{") - (c == "}")
        if (c == "{" || c == "}") {
          nev++
          evpos[nev] = base + i
          evline[nev] = NR
          evt[nev] = c == "}" ? "C" : ((hdr ~ /(^|[^A-Za-z0-9_$])function([^A-Za-z0-9_$]|$)/ || hdr ~ /=>[ \t]*$/) ? "F" : "B")
          hdr = ""
        } else if (c == ";") hdr = ""
        else hdr = hdr c
      }
    } else {
      k = k "s"
      if (c == "\\" && i < n) {
        k = k "s"
        i++
      } else if (st == "`" && c == "$" && d == "{") {
        k = k "s"
        i++
        tsp++
        tbd[tsp] = 0
        st = "c"
      } else if (c == st) st = "c"
    }
  }
  if (st == "'" || st == "\"") st = "c"
  hdr = hdr " "
  kinds = kinds k (st == "`" ? "s" : "c")
}
function fnline(p,   j) {
  while (evi < nev && evpos[evi + 1] < p) {
    evi++
    if (evt[evi] == "C") {
      if (sp > 0) sp--
    } else {
      sp++
      stk[sp] = evt[evi] == "F" ? evline[evi] : 0
    }
  }
  for (j = sp; j > 0; j--) if (stk[j]) return stk[j]
  return 0
}
function skipped(p) {
  if (p > 9 && substr(buf, p - 9, 9) == "function ") return 1
  return 0
}
BEGIN {
  st = "c"
  tsp = 0
}
{
  base = length(buf)
  lex($0)
  buf = buf $0 "\n"
}
END {
  len = length(buf)
  off = 1
  while (off <= len) {
    rest = substr(buf, off)
    s1 = match(rest, /run(Hooks)?Action\(/)
    l1 = RLENGTH
    s2 = match(rest, /\/api\/action['"`?#]/)
    if (!s1 && !s2) break
    kind = (s1 && (!s2 || s1 < s2)) ? 1 : 2
    p = off + (kind == 1 ? s1 : s2) - 1
    e = p + (kind == 1 ? l1 : 11)
    off = e
    if (kind == 1 && (substr(kinds, p, 1) != "c" || skipped(p))) continue
    if (kind == 2 && substr(kinds, p, 1) != "s") continue
    if (kind == 1) {
      scan(e)
      print lineno(p) "\t" fnline(p) "\t" S_TXT
      off = S_END
      continue
    }
    while (e <= len && substr(kinds, e, 1) == "s") e++
    off = e
    scan(e)
    if (substr(buf, S_END, 1) == ")") continue
    p2 = S_END + 1
    while (p2 <= len && substr(buf, p2, 1) ~ /[ \t\n]/) p2++
    expr = ""
    if (substr(buf, p2, 1) == "{") {
      p2++
      while (p2 <= len) {
        scan(p2)
        if (S_TXT == "action") expr = "action"
        else if (match(S_TXT, /^action ?:/)) {
          expr = substr(S_TXT, RLENGTH + 1)
          sub(/^ /, "", expr)
        }
        if (substr(buf, S_END, 1) != ",") break
        p2 = S_END + 1
      }
    }
    print lineno(p) "\t" fnline(p) "\t" expr
  }
}
AWK

tab=$(printf '\t')

# The quoted name of an expression that is exactly one string literal.
lit() {
  printf '%s\n' "$1" | sed -n "s/^['\"]\([A-Za-z][A-Za-z0-9]*\)['\"]\$/\1/p"
}

# The wrappers that hand their own action argument on: their callers are the
# calls this scan reads, so `action` inside them is not a name to read again.
passthrough() {
  case $(sed -n "1,${2}p" "$1" | grep -E 'function [A-Za-z0-9_]+\(' | tail -n 1 || true) in
    *"function runHooksAction(action"* | *"function queueAction(call, action"*) return 0 ;;
  esac
  return 1
}

# One call at $1:$2, inside the function whose body opens on line $3 (0: none),
# whose action expression is $4: a string literal, a bare const of that same
# function holding one, or a ternary of two (const id = x ? 'a' : 'b'). Any
# other form, a let included, is unreadable and fails the test.
classify() {
  f=$1
  n=$2
  fl=$3
  e=$4
  out=""
  ok=1
  name=$(lit "$e")
  if [ -n "$name" ]; then
    out=$name
  elif [ "$e" = action ] && passthrough "$f" "$n"; then
    return 0
  else
    rhs=$e
    case $e in
      *[!A-Za-z0-9_]* | "") ;;
      *)
        def=$(sed -n "$((fl + 1)),${n}p" "$f" | grep -E "(^|[^A-Za-z0-9_])(const|let) $e = " | tail -n 1 || true)
        case $def in
          *const" $e = "*) rhs=${def#*= } ;;
          *) rhs="" ;;
        esac
        ;;
    esac
    rhs=${rhs%;}
    name=$(lit "$rhs")
    if [ -n "$name" ]; then
      out=$name
    else
      pair=$(printf '%s\n' "$rhs" | sed -n "s/^[^?]*? *\(['\"][A-Za-z][A-Za-z0-9]*['\"]\|action\) *: *\(['\"][A-Za-z][A-Za-z0-9]*['\"]\|action\)\$/\1 \2/p")
      [ -n "$pair" ] || ok=0
      for b in $pair; do
        lb=$(lit "$b")
        if [ -n "$lb" ]; then
          out="$out $lb"
        elif [ "$b" = action ] && passthrough "$f" "$n"; then
          :
        else
          ok=0
        fi
      done
    fi
  fi
  if [ "$ok" = 0 ]; then
    echo "action-contract: ${f#"$root"/}:$n unreadable action name '$e'" >&2
    echo "$f:$n" >> "$tmp/unreadable"
    return 0
  fi
  for a in $out; do
    [ "$a" = hooksReinstall ] || echo "$a ${f#"$root"/}:$n" >> "$tmp/posted"
  done
}

: > "$tmp/posted"
bad=0

for f in "$web_dir"/*.js; do
  [ -f "$f" ] || continue
  case $f in */xterm*) continue ;; esac
  awk -f "$tmp/scan.awk" "$f" > "$tmp/calls"
  while IFS=$tab read -r n fl e; do
    classify "$f" "$n" "$fl" "$e"
  done < "$tmp/calls"
done

# Rail: a post to /api/action carries a literal `action: "name"` inside its own
# call, up to the call's closing paren. rail.awk prints "LINE<TAB>NAME" for each
# /api/action in code, with an empty NAME when the call has no such literal.
cat > "$tmp/rail.awk" << 'AWK'
function lineno(p,   t) {
  t = substr(buf, 1, p - 1)
  gsub(/[^\n]/, "", t)
  return length(t) + 1
}
{ buf = buf $0 "\n" }
END {
  len = length(buf)
  off = 1
  while (match(substr(buf, off), /\/api\/action/)) {
    p = off + RSTART - 1
    i = p + RLENGTH
    off = i
    t = substr(buf, 1, p - 1)
    sub(/.*\n/, "", t)
    if (t ~ /^[ \t]*(\/\/|\*|\/\*)/) continue
    while (i <= len && substr(buf, i, 1) !~ /["'\x60]/) i++
    i++
    depth = 0
    while (i <= len) {
      c = substr(buf, i, 1)
      if (c == "\"" || c == "'" || c == "\x60") {
        q = c
        i++
        while (i <= len && substr(buf, i, 1) != q) {
          if (substr(buf, i, 1) == "\\") i++
          i++
        }
      } else if (c == "(" || c == "[" || c == "{") depth++
      else if (c == ")" || c == "]" || c == "}") {
        if (depth == 0) break
        depth--
      }
      i++
    }
    call = substr(buf, p, i - p)
    gsub(/[ \t\n]+/, " ", call)
    found = 0
    while (match(call, /action: *"[A-Za-z][A-Za-z0-9]*" *([,}]|$)/)) {
      name = substr(call, RSTART, RLENGTH)
      call = substr(call, RSTART + RLENGTH)
      sub(/^action: *"/, "", name)
      sub(/".*/, "", name)
      print lineno(p) "\t" name
      found = 1
    }
    if (!found) print lineno(p) "\t"
  }
}
AWK

for f in "$rail_dir"/*.qml "$rail_dir"/*.js; do
  [ -f "$f" ] || continue
  awk -f "$tmp/rail.awk" "$f" > "$tmp/railcalls"
  while IFS=$tab read -r n a; do
    if [ -z "$a" ]; then
      echo "action-contract: ${f#"$root"/}:$n unreadable: posts /api/action with no action literal inside its own call" >&2
      echo "$f:$n" >> "$tmp/unreadable"
    else
      echo "$a ${f#"$root"/}:$n" >> "$tmp/posted"
    fi
  done < "$tmp/railcalls"
done

if [ -e "$tmp/unreadable" ]; then
  echo "FAIL: action-contract: unreadable action name (read: a string literal, or a const holding one or a ternary of two)" >&2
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
echo "action-contract: ok ($(wc -l < "$tmp/allow") allowlisted, $(wc -l < "$tmp/runner") runners, $(awk '$2 ~ /^web\// {print $1}' "$tmp/posted.sorted" | sort -u | wc -l) posted by web, $(awk '$2 ~ /^linux\/plugin\// {print $1}' "$tmp/posted.sorted" | sort -u | wc -l) by rail)"
