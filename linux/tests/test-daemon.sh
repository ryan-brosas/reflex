#!/bin/sh
# Test linux/bin/reflex-daemon: the order restart runs its systemctl calls in,
# the tunnel gate, a refused restart, the log window's exact argv and its
# fallback, quit's two units, the usage exit, and reflexd's token staying out
# of every stub's argv and environment.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-daemon

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
mkdir -p "$d/bin" "$d/empty" "$d/tools" "$HOME"
export LOG="$d/calls"
: > "$LOG"
# A shell that loaded reflexd.env has its token; the helper must not hand it on.
token=secret-tok-daemon
# Omarchy ships omarchy-launch-or-focus and xdg-terminal-exec in /usr/bin, so a
# real launcher left on PATH would open a window instead of the stub, and the
# fallback below (the stub moved away) could never be reached. Only the stubs
# and the base tools the helper and the stubs read stay reachable.
for x in basename cat chmod cmp dirname env grep mkdir mktemp mv printf rm sed sh; do
  p=$(command -v "$x" 2> /dev/null) || continue
  case $p in /*) ln -s "$p" "$d/tools/$x" ;; esac
done
export PATH="$d/bin:$d/tools"

stub() {
  cat > "$d/bin/$1"
  chmod +x "$d/bin/$1"
}

stub systemctl <<SH
#!/bin/sh
{ printf 'systemctl|'; printf '%s|' "\$@"; printf '\n'; } >> "$LOG"
env | grep -q '^REFLEX_TOKEN=' && printf 'token-in-env|\n' >> "$LOG"
case "\$*" in
  '--user restart reflexd.service')
    if [ -f "$d/badrestart" ]; then
      printf 'Job for reflexd.service failed because the control process exited with error code.\n' >&2
      exit 1
    fi
    ;;
  '--user is-enabled --quiet reflex-machines-tunnel.service')
    [ -f "$d/tunnel-off" ] && exit 1
    ;;
esac
exit 0
SH

stub journalctl <<SH
#!/bin/sh
{ printf 'journalctl|'; printf '%s|' "\$@"; printf '\n'; } >> "$LOG"
exit 0
SH

stub omarchy-launch-or-focus <<SH
#!/bin/sh
printf 'cwd|%s|\n' "\$PWD" >> "$LOG"
{ printf 'omarchy-launch-or-focus|'; printf '%s|' "\$@"; printf '\n'; } >> "$LOG"
env | grep -q '^REFLEX_TOKEN=' && printf 'token-in-env|\n' >> "$LOG"
exit 0
SH

stub xdg-terminal-exec <<SH
#!/bin/sh
printf 'cwd|%s|\n' "\$PWD" >> "$LOG"
{ printf 'xdg-terminal-exec|'; printf '%s|' "\$@"; printf '\n'; } >> "$LOG"
env | grep -q '^REFLEX_TOKEN=' && printf 'token-in-env|\n' >> "$LOG"
exit 0
SH

stub hc <<SH
#!/bin/sh
{ printf 'hc|'; printf '%s|' "\$@"; printf '\n'; } >> "$LOG"
exit 0
SH

stub herdr <<SH
#!/bin/sh
{ printf 'herdr|'; printf '%s|' "\$@"; printf '\n'; } >> "$LOG"
exit 0
SH

fail() {
  printf 'FAIL: %s\n--- calls\n' "$1" >&2
  cat "$LOG" >&2
  exit 1
}

# One run: what it exited with, and what the stubs were handed.
status=0
run() {
  : > "$LOG"
  status=0
  REFLEX_TOKEN=$token "$@" < /dev/null > "$d/out" 2> "$d/err" || status=$?
}

# The exact calls, in order: nothing extra, nothing missing.
expect_calls() {
  want=$1
  printf '%s\n' "$want" > "$d/want"
  cmp -s "$d/want" "$LOG" || {
    printf 'want:\n' >&2
    cat "$d/want" >&2
    printf 'got:\n' >&2
    cat "$LOG" >&2
    fail "$2"
  }
}

# reflexd's token never reaches a helper, in argv or in a child's environment.
expect_no_token() {
  if grep -q "$token" "$LOG"; then
    fail "$1: the token reached a stub"
  fi
  if grep -q 'token-in-env' "$LOG"; then
    fail "$1: the token reached a child's environment"
  fi
}

# restart: clear a spent start limit, restart, then reopen the tunnel only
# because it is enabled.
run "$subject" restart
expect_calls "systemctl|--user|reset-failed|reflexd.service|
systemctl|--user|restart|reflexd.service|
systemctl|--user|is-enabled|--quiet|reflex-machines-tunnel.service|
systemctl|--user|start|--no-block|reflex-machines-tunnel.service|" "restart order"
[ "$status" -eq 0 ] || fail "restart exited $status"
expect_no_token restart

# A disabled tunnel is not started behind the user's back.
: > "$d/tunnel-off"
run "$subject" restart
expect_calls "systemctl|--user|reset-failed|reflexd.service|
systemctl|--user|restart|reflexd.service|
systemctl|--user|is-enabled|--quiet|reflex-machines-tunnel.service|" "a disabled tunnel stays off"
[ "$status" -eq 0 ] || fail "restart with a disabled tunnel exited $status"
rm -f "$d/tunnel-off"

# A refused restart says why, in systemctl's own words, and exits non-zero.
: > "$d/badrestart"
run "$subject" restart
[ "$status" -eq 1 ] || fail "a refused restart exited $status, not 1"
grep -q 'Job for reflexd.service failed' "$d/err" || fail "systemctl's message did not reach stderr"
rm -f "$d/badrestart"

# Open log: Omarchy's terminal on reflexd's journal, from the home folder, so a
# second click focuses the window already open.
log_calls="cwd|$HOME|
omarchy-launch-or-focus|reflexd-log|--|omarchy-launch-tui|--app-id=reflexd-log|--title=reflexd log|journalctl|--user|-u|reflexd.service|-n|200|-f|"
run "$subject" log
expect_calls "$log_calls" "log"
[ "$status" -eq 0 ] || fail "log exited $status"
expect_no_token log

# Without omarchy-launch-or-focus, xdg-terminal-exec opens the same journal.
mv "$d/bin/omarchy-launch-or-focus" "$d/keep"
run "$subject" log
expect_calls "cwd|$HOME|
xdg-terminal-exec|--app-id=reflexd-log|--title=reflexd log|--|journalctl|--user|-u|reflexd.service|-n|200|-f|" "log fallback"
[ "$status" -eq 0 ] || fail "log fallback exited $status"
mv "$d/keep" "$d/bin/omarchy-launch-or-focus"

# With neither launcher there is nothing to open, and it says so.
: > "$LOG"
status=0
PATH="$d/empty" "$subject" log < /dev/null > "$d/out" 2> "$d/err" || status=$?
[ "$status" -eq 1 ] || fail "log without a launcher exited $status, not 1"
grep -q 'no terminal launcher' "$d/err" || fail "no launcher went unmentioned"
if [ -s "$LOG" ]; then
  fail "a launcher ran with none on PATH"
fi

# Quit: reflexd and Machines' tunnels, and nothing else.
run "$subject" quit
expect_calls "systemctl|--user|stop|reflexd.service|reflex-machines-tunnel.service|" "quit"
[ "$status" -eq 0 ] || fail "quit exited $status"
if grep -q '^hc|' "$LOG"; then
  fail "quit called hc"
fi
if grep -q '^herdr|' "$LOG"; then
  fail "quit called herdr"
fi
expect_no_token quit

# An unknown verb is a usage error, and runs nothing.
run "$subject" restartd
[ "$status" -eq 2 ] || fail "an unknown verb exited $status, not 2"
grep -q 'usage: reflex-daemon restart|log|quit' "$d/err" || fail "no usage line"
if [ -s "$LOG" ]; then
  fail "an unknown verb ran a command"
fi

# No verb at all is the same usage error.
run "$subject"
[ "$status" -eq 2 ] || fail "no verb exited $status, not 2"

echo "test-daemon: ok"
