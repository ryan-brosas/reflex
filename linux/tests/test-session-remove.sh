#!/bin/sh
# Test linux/bin/reflex-session-remove: the Remove on a `claude --bg` row
# (EdgeStrip.swift:1576 → Sessions.removeBackground) which until now had no
# Linux caller. A fake `claude` logs its arguments, so this asserts exactly
# which commands go out and in what order:
#   - a running session is stopped (`claude stop`) and then removed
#     (`claude rm`), which is the pair the Mac runs;
#   - a stopped background session is still stopped first (harmless) and then
#     removed;
#   - a plain past session is only removed, never stopped;
#   - a session open in another terminal is not stopped;
#   - when claude's own list says nothing, the indexer's row decides;
#   - an id that is not an id (a path, a shell word, a leading dash, empty) is
#     refused before claude is run at all;
#   - claude's rm failure and its exit code are not swallowed;
#   - a missing claude is said out loud, not a silent success.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-session-remove

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
export REFLEX_DATA="$d/data"
export LOG="$d/log"
export AGENTS="$d/agents.json"
mkdir -p "$d/bin" "$d/noclaude" "$REFLEX_DATA" "$HOME"
export PATH="$d/bin:$PATH"
: > "$LOG"
: > "$AGENTS"

# A fake claude: logs the argv word by word (so a split id would show), and
# answers `agents` from $AGENTS. `rm` of boom* fails the way claude does.
cat > "$d/bin/claude" << 'EOF'
#!/bin/sh
printf 'claude' >> "$LOG"
for a in "$@"; do printf '\t%s' "$a" >> "$LOG"; done
printf '\n' >> "$LOG"
case ${1:-} in
  agents) cat "$AGENTS" ;;
  stop)
    case ${2:-} in
      stopsad*) echo "claude: not running" >&2; exit 5 ;;
    esac
    ;;
  rm)
    case ${2:-} in
      boom*) echo "claude: rm failed" >&2; exit 3 ;;
    esac
    ;;
esac
exit 0
EOF
chmod +x "$d/bin/claude"

fail() {
  echo "FAIL: $1" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  exit 1
}
# calls: how many claude invocations so far. has ARGS-TABBED: the exact argv.
calls() { grep -c '^claude' "$LOG" || true; }
has() { grep -qx -- "$1" "$LOG"; }
reset() { : > "$LOG"; }
agents() { printf '%s\n' "$1" > "$AGENTS"; }
run() { sh "$subject" "$@"; }
# run_bad ID: the id must be refused before claude runs.
run_bad() {
  reset
  rc=0
  sh "$subject" "$1" > /dev/null 2>&1 || rc=$?
  [ "$rc" = 2 ] || fail "a refused id exited $rc, not 2"
  [ "$(calls)" = 0 ] || fail "claude was run for a refused id"
}
# order ID: that session's stop went out before its rm (so a stop after the
# rm cannot pass by both being present).
order() {
  s=$(grep -n "$(printf '^claude\tstop\t%s$' "$1")" "$LOG" | cut -d: -f1 | head -n 1)
  r=$(grep -n "$(printf '^claude\trm\t%s$' "$1")" "$LOG" | cut -d: -f1 | head -n 1)
  [ -n "$s" ] && [ -n "$r" ] && [ "$s" -lt "$r" ]
}

# --- a running background session: stop, then rm --------------------------
agents '[{"sessionId":"aaaa","kind":"background","state":"running"}]'
reset
run aaaa > /dev/null || fail "removing a running background session exited $?"
has "$(printf 'claude\tagents\t--json\t--all')" || fail "claude's own list was not consulted"
has "$(printf 'claude\tstop\taaaa')" || fail "a running session was not stopped before rm"
has "$(printf 'claude\trm\taaaa')" || fail "the session was not removed"
[ "$(calls)" = 3 ] || fail "expected agents, stop and rm and nothing else: $(cat "$LOG")"
order aaaa || fail "rm ran before stop"
# The id went out as one argv word: the log has three fields, not four.
grep -qx "$(printf 'claude\trm\taaaa')" "$LOG" || fail "the id was not one argv word"

# --- a stopped background session ----------------------------------------
agents '[{"sessionId":"bbbb","kind":"background","state":"stopped"}]'
reset
run bbbb > /dev/null || fail "removing a stopped background session exited $?"
has "$(printf 'claude\tstop\tbbbb')" || fail "a background row was not stopped first"
has "$(printf 'claude\trm\tbbbb')" || fail "a stopped background row was not removed"
[ "$(calls)" = 3 ] || fail "a background row took $(calls) claude calls, not 3"

# --- a plain past session: no stop ---------------------------------------
agents '[]'
printf 'claude\tcccc\t/w/one\told\tlast\t3\tpast\t\n' > "$REFLEX_DATA/sessions.tsv"
reset
run cccc > /dev/null || fail "removing a past session exited $?"
has "$(printf 'claude\trm\tcccc')" || fail "a past session was not removed"
[ "$(calls)" = 2 ] || fail "a past session was stopped: $(cat "$LOG")"

# --- claude's list is silent: the indexer's row decides -------------------
agents ''
printf 'claude\tdddd\t/w/one\tbg\tlast\t1\trunning\t\n' > "$REFLEX_DATA/sessions.tsv"
reset
run dddd > /dev/null || fail "removing a session claude's list omits exited $?"
has "$(printf 'claude\tstop\tdddd')" || fail "sessions.tsv's running state was not used"
has "$(printf 'claude\trm\tdddd')" || fail "the session from sessions.tsv was not removed"

# --- open in another terminal: not stopped -------------------------------
agents '[{"sessionId":"eeee","kind":"interactive","pid":4242}]'
: > "$REFLEX_DATA/sessions.tsv"
reset
run eeee > /dev/null || fail "removing an elsewhere session exited $?"
has "$(printf 'claude\trm\teeee')" || fail "the elsewhere session was not handed to rm"
[ "$(calls)" = 2 ] || fail "a terminal's own session was stopped: $(cat "$LOG")"

# --- an id that is not an id ---------------------------------------------
# shellcheck disable=SC2016 # the `id` is a hostile id, never a substitution
for bad in '' '-x' 'a b' 'a/b' '../etc/passwd' 'a;rm -rf /' 'a*' "$(printf 'a\nb')" 'a"b' 'a`id`'; do
  run_bad "$bad"
done
# 300 characters is over the limit as well.
run_bad "$(awk 'BEGIN { for (i = 0; i < 300; i++) printf "a" }')"

# --- claude's failure is not swallowed -----------------------------------
agents '[{"sessionId":"boom1","kind":"background","state":"stopped"}]'
reset
rc=0
run boom1 > /dev/null 2>&1 || rc=$?
[ "$rc" = 3 ] || fail "claude rm's failure came back as $rc, not 3"

# --- a stop that has nothing to do still removes -------------------------
agents '[{"sessionId":"stopsad1","kind":"background","state":"running"}]'
reset
run stopsad1 > /dev/null || fail "a failed stop blocked the removal"
has "$(printf 'claude\trm\tstopsad1')" || fail "rm was not run after a failed stop"

# --- claude missing ------------------------------------------------------
# $d/noclaude is empty, so claude is on no PATH here at all. The subject is
# started by the shell's own path (a command word without a slash is not looked
# up on PATH), because a shell that is itself looked up on that empty PATH would
# exit 127 for `sh`, which says nothing about claude.
shell=$(command -v sh) || fail "no sh on PATH to run the subject with"
rc=0
PATH="$d/noclaude" "$shell" "$subject" aaaa > /dev/null 2>&1 || rc=$?
[ "$rc" = 1 ] || fail "a missing claude exited $rc, not 1"
message=$(PATH="$d/noclaude" "$shell" "$subject" aaaa 2>&1 > /dev/null) || true
case $message in
  *"claude is not installed"*) ;;
  *) fail "a missing claude said nothing useful: $message" ;;
esac

# --- installed, executable, and named in the installer -------------------
[ -x "$subject" ] || fail "linux/bin/reflex-session-remove is not executable (chmod 755 it)"
grep -q 'reflex-session-remove' linux/install.sh ||
  fail "install.sh does not install reflex-session-remove"

echo "ok: session-remove"
