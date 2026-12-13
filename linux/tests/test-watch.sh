#!/bin/sh
# Test linux/bin/reflexd-watch with fake systemctl and curl: a reflexd that
# answers with its state is left alone, a refused token counts as an answer,
# one that holds the socket and answers nothing is asked again with the same
# 8 s deadline and then restarted -- never twice within two minutes -- with its
# open files written down first. One that answers `herdr:false` for over 30 s
# is restarted too, but only while herdr-core is really listening; the core
# probe reads a fake AF_UNIX table, so no core is needed. The token reaches
# curl on stdin, never its arguments.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflexd-watch

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data"
export REFLEX_DATA="$d/data" XDG_STATE_HOME="$d/state" LOG="$d/log"
export PATH="$d/bin:$PATH"
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"
: > "$LOG"

cat > "$d/bin/systemctl" <<'EOF'
#!/bin/sh
echo "systemctl $*" >> "$LOG"
# Drop only --user, so $1 is the verb, as in: systemctl --user is-active reflexd
[ "$1" = --user ] && shift
case $1 in
  is-active) printf '%s\n' "${STUB_ACTIVE:-active}" ;;
  show) printf 'MainPID=%s\n' "${STUB_PID:-4242}" ;;
esac
exit 0
EOF
cat > "$d/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $*" >> "$LOG"
printf 'stdin: %s\n' "$(cat)" >> "$LOG"
[ -n "${STUB_SILENT:-}" ] && exit 7
# What reflexd sends: its own state, then -w's code on a line of its own.
# Client.answers decodes that state (Client.swift:42), so a code with no body
# behind it is not an answer -- a 200 is no use without the state.
body=${STUB_BODY:-}
[ -n "$body" ] || body='{"herdr":true,"agents":[]}'
printf '%s\n' "$body"
printf '%s' "${STUB_CODE:-200}"
EOF
cat > "$d/bin/ps" <<'EOF'
#!/bin/sh
printf '%s\n' "${STUB_AGE:-999}"
EOF
chmod +x "$d"/bin/*

fail() {
  echo "FAIL: $1" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  echo "--- output" >&2
  cat "$d/out" >&2
  exit 1
}
count() { grep -c "$1" "$LOG" || true; }
# The helper is run through sh, as the unit runs it
# (ExecStart=-/bin/sh -c 'exec "$REFLEX_DATA/bin/reflexd-watch"').
run() {
  : > "$LOG"
  sh "$subject" > "$d/out" 2>&1 || fail "watch exited $?"
}

# Just started: give it the same 30 s the Mac's DaemonWatch does.
export STUB_AGE=5
run
unset STUB_AGE
[ "$(count '^curl')" = 0 ] || fail "probed a daemon that had just started"
[ "$(count 'restart')" = 0 ] || fail "restarted a daemon that had just started"

# Silent twice: asked again with the deadline, then restarted, evidence first.
export STUB_SILENT=1
run
unset STUB_SILENT
[ "$(count 'systemctl --user restart reflexd')" = 1 ] || fail "no restart"
[ "$(count '^curl')" = 2 ] || fail "not asked twice"
grep -q -- '-m 8' "$LOG" || fail "no 8 s deadline"
grep -q 'http://127.0.0.1:47999/api/state' "$LOG" || fail "wrong url"
grep -q 'stdin: X-Reflex-Token: tok123' "$LOG" || fail "token not sent on stdin"
grep -q '^curl.*tok123' "$LOG" && fail "token in curl arguments"
grep -q 'restarted it' "$d/out" || fail "no line saying why"
state=$XDG_STATE_HOME/reflex
evidence=$(find "$state" -maxdepth 1 -name 'reflexd-stuck-*.txt' | head -n 1)
[ -n "$evidence" ] || fail "no evidence file"
grep -q 'pid 4242' "$evidence" || fail "pid missing from the evidence"
[ -f "$state/restarted-at" ] || fail "no restart stamp"

# A moment later, still silent: no second restart within two minutes.
: > "$LOG"
export STUB_SILENT=1
sh "$subject" > /dev/null 2>&1 || fail "second run exited $?"
unset STUB_SILENT
[ "$(count 'restart reflexd')" = 0 ] || fail "restarted twice in two minutes"
[ "$(count '^curl')" = 0 ] || fail "probed again only to wait"

# Answering: nothing to do.
rm -f "$state/restarted-at"
run
[ "$(count '^curl')" = 1 ] || fail "not asked once"
[ "$(count 'restart')" = 0 ] || fail "restarted a daemon that answered"

# Answering, but wrong: herdr:false while the core answers. reflexd is the one
# to blame, but only after 30 s of it and only when the core is really there
# (Stalls.recover: "...but it answers"). core_up checks socket existence,
# AF_UNIX listening state, and `timeout 3 hc ls --json` (terminal.list RPC).
core=$d/core.sock
proc=$d/proc-net-unix
export REFLEX_CORE_SOCKET="$core" REFLEX_PROC_NET_UNIX="$proc"
cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
echo "hc $*" >> "$LOG"
[ -n "${STUB_HC_FAIL:-}" ] && exit 1
printf '{"terminals":[]}\n'
EOF
chmod +x "$d/bin/hc"
sock_pid=
start_sock() {
  rm -f "$core"
  python3 - "$core" <<'PY' &
import socket, sys, time
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.bind(sys.argv[1])
s.listen(1)
time.sleep(60)
PY
  sock_pid=$!
  i=0
  while [ ! -S "$core" ] && [ "$i" -lt 40 ]; do
    sleep 0.05
    i=$((i + 1))
  done
  [ -S "$core" ] || fail "fake core socket did not appear"
}
stop_sock() {
  if [ -n "${sock_pid:-}" ]; then
    kill "$sock_pid" 2> /dev/null || true
    wait "$sock_pid" 2> /dev/null || true
    sock_pid=
  fi
  rm -f "$core"
}
trap 'stop_sock; rm -rf "$d"' EXIT
# $1 is the AF_UNIX flags word: 00010000 while the core accepts connections.
listen() {
  {
    printf 'Num       RefCount Protocol Flags    Type St Inode Path\n'
    printf '0000000000000000: 00000002 00000000 %s 0001 01 4242 %s\n' "$1" "$core"
  } > "$proc"
}
start_sock
rm -f "$state/restarted-at" "$state/herdr-off-since"
listen 00010000
export STUB_BODY='{"herdr":false,"agents":[]}'
run
[ "$(count 'restart')" = 0 ] || fail "restarted on the first sight of herdr:false"
[ -f "$state/herdr-off-since" ] || fail "no herdr-off-since stamp"
# The same 30 s on: the core answers, so reflexd is the broken one.
printf '%s\n' "$(( $(date +%s) - 60 ))" > "$state/herdr-off-since"
run
[ "$(count 'systemctl --user restart reflexd')" = 1 ] ||
  fail "no restart while the core was up"
[ "$(count '^curl')" = 1 ] || fail "not asked once while herdr was false"
[ "$(count '^hc ls --json')" = 1 ] || fail "did not probe core with hc ls --json"
grep -q 'said herdr-core was unreachable' "$d/out" || fail "no core-up line"
grep -q 'but the core is up' "$d/out" || fail "no core-up line"
[ ! -f "$state/herdr-off-since" ] || fail "herdr-off-since kept after a restart"

# /proc/net/unix alone says 00010000, but hc terminal.list fails: no restart.
rm -f "$state/restarted-at" "$state/herdr-off-since"
printf '%s\n' "$(( $(date +%s) - 60 ))" > "$state/herdr-off-since"
STUB_HC_FAIL=1 run
[ "$(count 'restart')" = 0 ] || fail "restarted reflexd when hc probe failed"

# The core is down too (stale socket / 00000000): hc is NOT invoked, no restart.
rm -f "$state/restarted-at" "$state/herdr-off-since"
listen 00000000
run
[ "$(count 'restart')" = 0 ] || fail "restarted on the first sight of herdr:false"
printf '%s\n' "$(( $(date +%s) - 60 ))" > "$state/herdr-off-since"
run
[ "$(count 'restart')" = 0 ] || fail "restarted reflexd while the core was down"
[ "$(count '^hc ')" = 0 ] || fail "invoked hc when /proc/net/unix showed core down"
[ -f "$state/herdr-off-since" ] || fail "herdr-off-since dropped while the core was down"

# Missing socket: hc is NOT invoked (must not auto-start a stopped core).
stop_sock
listen 00010000
run
[ "$(count 'restart')" = 0 ] || fail "restarted reflexd when socket missing"
[ "$(count '^hc ')" = 0 ] || fail "invoked hc when core socket did not exist"

# herdr:true again: the clock goes with it.
unset STUB_BODY
printf '%s\n' "$(( $(date +%s) - 60 ))" > "$state/herdr-off-since"
run
[ "$(count 'restart')" = 0 ] || fail "restarted a daemon that said the core was up"
[ ! -f "$state/herdr-off-since" ] || fail "herdr-off-since kept while herdr was true"

# A refused token is an answer: the socket is alive, a restart would not help.
: > "$LOG"
rm -f "$state/restarted-at"
STUB_CODE=401 sh "$subject" > /dev/null 2>&1 || fail "refused run exited $?"
[ "$(count 'restart')" = 0 ] || fail "restarted on a refused token"

# Not running: a crash is reflexd.service's job, not this one's.
: > "$LOG"
STUB_ACTIVE=inactive sh "$subject" > /dev/null 2>&1 || fail "stopped run exited $?"
[ "$(count '^curl')" = 0 ] || fail "probed a stopped reflexd"

echo "ok: reflexd watch"
