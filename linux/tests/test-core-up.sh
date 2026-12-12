#!/bin/sh
# reflex-core-up: herdr-core is started again when it has stopped answering
# and left alone when it answers. With a fake hc: a quiet core (no start), a
# dead one (one start, without reflexd's token, for the session reflexd
# watches), a core that will not start (20 s, then 40 s before the next try,
# and a minute at most, so a crash-looping core is not hammered), --force, the
# startCore switch, a machine with no hc, and the install that puts the helper
# and its timer in place (the unit files themselves are in
# linux/tests/test-units.sh).
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-core-up
# reflex-core-up reads HC_SESSION and REFLEX_START_CORE from the environment
# before reflexd.env, and a shell inside an hc terminal has HC_SESSION. Each
# case below sets what it needs, so start without the caller's.
unset HC_SESSION REFLEX_START_CORE
# linux/check.sh runs this file directly, so it has to be mode 755 like every
# other test here; the helper itself is run through sh below, so what this
# measures is reflex-core-up's own work: one status probe, a start only when
# the core is gone, and the 20 s floor.

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
export REFLEX_DATA="$d/data"
export LOG="$d/log"
export PATH="$d/bin:$PATH"
mkdir -p "$d/bin" "$d/data" "$HOME"
: > "$LOG"
printf 'REFLEX_TOKEN=tok123\nHC_SESSION=alt\n' > "$d/data/reflexd.env"

cat > "$d/bin/hc" <<EOF
#!/bin/sh
printf 'hc %s\n' "\$*" >> "\$LOG"
env | grep '^REFLEX_TOKEN=\|^HC_SESSION=' | sed 's/^/hc saw /' >> "\$LOG"
case "\$1 \$2" in
  "server status") [ -n "\${STUB_STATUS_DOWN:-}" ] && exit 1; exit 0 ;;
  "server start") [ -n "\${STUB_START_FAIL:-}" ] && exit 1; exit 0 ;;
esac
exit 0
EOF
chmod +x "$d/bin/hc"

state=$REFLEX_DATA/core-watch
fail() { echo "FAIL: $1"; echo "--- log"; cat "$LOG"; exit 1; }
count() { grep -c "$1" "$LOG" || true; }
reset() {
  : > "$LOG"
  rm -rf "$state"
}

# A core that answers is left alone: one status call, no start, and no token
# in hc's environment (a core keeps it for every agent terminal it starts).
# The token is handed to the helper the way the unit's EnvironmentFile hands it
# over, so this fails if reflex-core-up stops unsetting it.
reset
REFLEX_TOKEN=tok123 sh "$subject" || fail "answering core exited $?"
[ "$(count '^hc server status')" = 1 ] || fail "no status probe:
$(cat "$LOG")"
[ "$(count '^hc server start')" = 0 ] || fail "started a core that answers"
grep -qx 'hc saw HC_SESSION=alt' "$LOG" || fail "hc did not get the session reflexd watches:
$(cat "$LOG")"
[ "$(count 'hc saw REFLEX_TOKEN')" = 0 ] || fail "hc got reflexd's token"
[ "$(cat "$state/strikes")" = 0 ] || fail "a healthy core left strikes"

# A core that has gone away is started once, for that same session, and the
# start carries no token either.
reset
out=$(STUB_STATUS_DOWN=1 REFLEX_TOKEN=tok123 sh "$subject") || fail "dead core exited $?"
[ "$(count '^hc server start')" = 1 ] || fail "started it $(count '^hc server start') times"
printf '%s\n' "$out" | grep -qx 'herdr-core: started it again' || fail "said nothing about starting it: $out"
grep -qx 'hc saw HC_SESSION=alt' "$LOG" || fail "start did not get the session"
[ "$(count 'hc saw REFLEX_TOKEN')" = 0 ] || fail "the start got reflexd's token"
[ "$(cat "$state/strikes")" = 0 ] || fail "a core that came back left strikes"

# A core that will not start: the first retry waits the Mac's 20 s and the
# helper reports failure (a red unit is the truth).
reset
if STUB_STATUS_DOWN=1 STUB_START_FAIL=1 sh "$subject" 2> "$d/err"; then fail "a core that would not start exited 0"; fi
grep -qx 'herdr-core: not answering, and hc server start failed; trying again in 20 s' "$d/err" ||
  fail "wrong failure line: $(cat "$d/err")"
[ "$(cat "$state/strikes")" = 1 ] || fail "no strike recorded"
due1=$(cat "$state/due")
[ "$due1" -gt "$(date +%s)" ] || fail "no wait before the next try"

# Inside the backoff nothing is tried again: a crash-looping core is not
# hammered.
: > "$LOG"
STUB_STATUS_DOWN=1 sh "$subject" || fail "backoff run exited $?"
[ ! -s "$LOG" ] || fail "hc was called during the backoff:
$(cat "$LOG")"

# --force tries now anyway, and the next wait grows (40 s).
: > "$LOG"
if STUB_STATUS_DOWN=1 STUB_START_FAIL=1 sh "$subject" --force 2> /dev/null; then fail "--force failure exited 0"; fi
[ "$(count '^hc server status')" = 1 ] || fail "--force did not try"
[ "$(cat "$state/strikes")" = 2 ] || fail "--force did not add a strike"
due2=$(cat "$state/due")
[ "$due2" -gt "$due1" ] || fail "the wait did not grow: $due1 then $due2"

# But it stops growing at a minute: a core that comes back after a long outage
# is picked up within a minute, never five (HerdrServer-1.1).
now=$(date +%s)
for i in 1 2; do
  if STUB_STATUS_DOWN=1 STUB_START_FAIL=1 sh "$subject" --force 2> /dev/null; then
    fail "--force failure $i exited 0"
  fi
done
[ "$(cat "$state/strikes")" = 4 ] || fail "two more failures did not add strikes: $(cat "$state/strikes")"
due4=$(cat "$state/due")
[ "$((due4 - now))" -le 65 ] || fail "the wait grew past a minute: $((due4 - now)) s"

# The core comes back: the clock resets, so the next failure waits 20 s again.
# A plain tick cannot see that from inside the backoff (it does nothing, above),
# so --force makes the try.
: > "$LOG"
sh "$subject" --force || fail "recovered core exited $?"
[ "$(cat "$state/strikes")" = 0 ] || fail "recovery did not clear strikes"
[ "$(cat "$state/due")" = 0 ] || fail "recovery did not clear the wait"
if STUB_STATUS_DOWN=1 STUB_START_FAIL=1 sh "$subject" 2> "$d/err"; then fail "second failure exited 0"; fi
grep -q 'trying again in 20 s' "$d/err" || fail "recovery did not reset the backoff:
$(cat "$d/err")"

# The startCore switch, off: nothing runs, in the env file or the environment.
reset
printf 'REFLEX_START_CORE=0\n' > "$d/data/reflexd.env"
sh "$subject" || fail "switch off in reflexd.env exited $?"
[ ! -s "$LOG" ] || fail "hc was called with the switch off in reflexd.env:
$(cat "$LOG")"
printf 'HC_SESSION=alt\n' > "$d/data/reflexd.env"
REFLEX_START_CORE=0 sh "$subject" || fail "switch off in the environment exited $?"
[ ! -s "$LOG" ] || fail "hc was called with the switch off in the environment"

# No hc: it refuses to pretend it can start a core, says so once, and keeps
# quiet on the next tick. Once hc is back, the note is due again if it goes.
mkdir "$d/nohc"
PATH="$d/nohc:/usr/bin:/bin" sh "$subject" 2> "$d/err" || fail "no hc exited $?"
grep -qx 'herdr-core: hc is not installed, so nothing here can start it' "$d/err" ||
  fail "no word about a missing hc: $(cat "$d/err")"
PATH="$d/nohc:/usr/bin:/bin" sh "$subject" 2> "$d/err2" || fail "no hc, second run, exited $?"
[ ! -s "$d/err2" ] || fail "nagged twice about a missing hc: $(cat "$d/err2")"
sh "$subject" || fail "run with hc back exited $?"
[ ! -e "$state/no-hc" ] || fail "kept the missing-hc note with hc back"

# It never stops a core: the terminals and your agents live there (ADR 0001).
! grep -q 'server stop' "$LOG" || fail "stopped a core"
! grep -q 'server stop\|server kill' linux/bin/reflex-core-up || fail "reflex-core-up stops a core"

# The units that run it are covered by linux/tests/test-units.sh; this is the
# install that puts the helper and its timer where they look for them.
grep -q 'reflex-core-up' linux/install.sh || fail "install.sh does not install reflex-core-up"
grep -q 'reflex-core.timer' linux/install.sh || fail "install.sh does not enable the timer"

echo "ok: core-up"
