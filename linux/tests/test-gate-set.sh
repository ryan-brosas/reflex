#!/bin/sh
# Test linux/bin/reflex-gate-set, the command behind Peek's mode tiles (board
# 13, Settings-1.4). It writes one knob into reflexd.env and restarts reflexd
# so the new value is the one reflexd starts with; --no-restart, which the rail
# passes because its 15 s push already applies the knob live, only writes the
# file. A value reflexd would refuse changes nothing at all, a knob is replaced
# where it already is rather than appended twice, and the token beside it is
# never printed.
set -eu
cd "$(dirname "$0")/../.."
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

bin=$d/bin
data=$d/data
mkdir -p "$bin" "$data"
cp linux/bin/reflex-gate-set "$bin/"
chmod +x "$bin/reflex-gate-set"
envfile=$data/reflexd.env

# A fake systemctl that records the restarts; FAIL=1 makes it fail the way a
# machine without a user manager does.
cat > "$bin/systemctl" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >> "$d/restarts"
[ -z "\${FAIL:-}" ] || exit 1
EOF
chmod +x "$bin/systemctl"

export REFLEX_DATA="$data" PATH="$bin:/usr/bin:/bin"
: > "$d/restarts"
restarts() { wc -l < "$d/restarts" | tr -d ' '; }

fail() {
  echo "FAIL: $1" >&2
  echo "--- env" >&2
  cat "$envfile" >&2 2> /dev/null || true
  echo "--- out" >&2
  cat "$d/out" >&2 2> /dev/null || true
  exit 1
}

# A fresh install's file, as install.sh writes it: the knobs commented out.
cat > "$envfile" <<'EOF'
# Reflex settings
REFLEX_TOKEN=tok123
REFLEX_PORT=47823
# REFLEX_GATE_MODE=off
EOF
chmod 600 "$envfile"

# No arguments: the knobs as they are, and nothing else.
"$bin/reflex-gate-set" > "$d/out" || fail "reading the knobs exited $?"
for line in mode=off away=auto away_idle_sec=600 undo_ms=0 shadow=0; do
  grep -qx "$line" "$d/out" || fail "reading the knobs did not print $line"
done
if grep -q tok123 "$d/out"; then
  fail "reading the knobs printed the token"
fi
[ "$(restarts)" = 0 ] || fail "reading the knobs restarted reflexd"

# A mode: written, printed, and made the one reflexd starts with.
"$bin/reflex-gate-set" mode harmless > "$d/out" || fail "setting the mode exited $?"
grep -qx 'mode=harmless' "$d/out" || fail "setting the mode did not print it"
grep -qx 'REFLEX_GATE_MODE=harmless' "$envfile" || fail "the mode was not written to reflexd.env"
[ "$(restarts)" = 1 ] || fail "setting the mode did not restart reflexd"
[ "$(cat "$d/restarts")" = "--user restart reflexd" ] || fail "the restart was not systemctl --user restart reflexd"
[ "$(grep -c '^REFLEX_GATE_MODE=' "$envfile")" = 1 ] || fail "the mode was written more than once"
grep -qx '# REFLEX_GATE_MODE=off' "$envfile" || fail "the commented hint was changed"
[ "$(stat -c %a "$envfile")" = 600 ] || fail "reflexd.env stopped being private (mode $(stat -c %a "$envfile"))"

# --no-restart, what the rail passes: the file only, and no second line.
"$bin/reflex-gate-set" --no-restart mode intent > "$d/out" || fail "setting the mode without a restart exited $?"
grep -qx 'mode=intent' "$d/out" || fail "the mode without a restart was not printed"
[ "$(restarts)" = 1 ] || fail "--no-restart restarted reflexd anyway"
[ "$(grep -c '^REFLEX_GATE_MODE=' "$envfile")" = 1 ] || fail "the mode was appended instead of replaced"
grep -qx 'REFLEX_GATE_MODE=intent' "$envfile" || fail "the second mode was not written"

# Every other knob, each in the name reflexd reads.
"$bin/reflex-gate-set" --no-restart away on > "$d/out" || fail "setting When away exited $?"
grep -qx 'REFLEX_GATE_AWAY=on' "$envfile" || fail "When away was not written"
grep -qx 'away=on' "$d/out" || fail "When away was not printed"
"$bin/reflex-gate-set" --no-restart away-idle 120 > "$d/out" || fail "setting the away idle time exited $?"
grep -qx 'REFLEX_GATE_AWAY_IDLE_SEC=120' "$envfile" || fail "the away idle time was not written"
"$bin/reflex-gate-set" --no-restart undo 2000 > "$d/out" || fail "setting the undo delay exited $?"
grep -qx 'REFLEX_GATE_UNDO_MS=2000' "$envfile" || fail "the undo delay was not written"
grep -qx 'undo_ms=2000' "$d/out" || fail "the undo delay was not printed"
"$bin/reflex-gate-set" --no-restart shadow on > "$d/out" || fail "turning shadow mode on exited $?"
grep -qx 'REFLEX_GATE_SHADOW=1' "$envfile" || fail "shadow mode was not written as 1"
"$bin/reflex-gate-set" --no-restart shadow off > "$d/out" || fail "turning shadow mode off exited $?"
grep -qx 'REFLEX_GATE_SHADOW=0' "$envfile" || fail "shadow mode off was not written as 0"

# reflexd's older name for the undo window is still read back.
printf 'REFLEX_TOKEN=tok123\nREFLEX_UNDO_MS=1500\n' > "$envfile"
"$bin/reflex-gate-set" > "$d/out" || fail "reading the knobs exited $?"
grep -qx 'undo_ms=1500' "$d/out" || fail "REFLEX_UNDO_MS was not read as the undo delay"

# Values reflexd would refuse: nothing written, nothing restarted.
cp "$envfile" "$d/before"
: > "$d/restarts"
for bad in "mode open" "mode" "mode harmless extra" "away maybe" "away-idle 10" "away-idle ten" "undo 20000" "undo -1" "shadow maybe" "nonsense on"; do
  # shellcheck disable=SC2086 # the words are the point: each one argument of a bad call
  set -- $bad
  if "$bin/reflex-gate-set" "$@" > "$d/out" 2> "$d/err"; then
    fail "accepted a value reflexd would refuse: $bad"
  fi
  cmp -s "$envfile" "$d/before" || fail "$bad changed reflexd.env"
done
[ "$(restarts)" = 0 ] || fail "a refused value restarted reflexd"
grep -q 'usage: reflex-gate-set' "$d/err" || fail "a refused value did not say how the command is used"

# A first run with no reflexd.env at all writes a private one.
fresh=$d/fresh
mkdir -p "$fresh"
REFLEX_DATA="$fresh" "$bin/reflex-gate-set" --no-restart mode harmless > "$d/out" ||
  fail "setting a mode without a reflexd.env exited $?"
grep -qx 'REFLEX_GATE_MODE=harmless' "$fresh/reflexd.env" || fail "no reflexd.env was created"
[ "$(stat -c %a "$fresh/reflexd.env")" = 600 ] || fail "the created reflexd.env is not private"

# Reading the knobs before there is a file says the defaults, not an error.
empty=$d/empty
mkdir -p "$empty"
REFLEX_DATA="$empty" "$bin/reflex-gate-set" > "$d/out" || fail "reading the knobs with no reflexd.env exited $?"
grep -qx 'mode=off' "$d/out" || fail "no reflexd.env did not read as the default mode"
[ ! -e "$empty/reflexd.env" ] || fail "reading the knobs created a reflexd.env"

# A restart that fails says so, keeps the value, and exits non-zero.
: > "$d/restarts"
if FAIL=1 "$bin/reflex-gate-set" mode off > "$d/out" 2> "$d/err"; then
  fail "a failed restart exited 0"
fi
grep -qx 'REFLEX_GATE_MODE=off' "$envfile" || fail "a failed restart lost the value"
grep -q 'did not restart' "$d/err" || fail "a failed restart did not say so"

echo "test-gate-set: ok"
