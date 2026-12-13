#!/bin/sh
# Test linux/bin/reflex-stall and the units behind it. The Omarchy shell is
# asked for the rail's state; an answer in milliseconds is nothing, one past
# 250 ms is logged, and one past 300 ms is sampled to a state file with the
# shell pid, a stack sample and the dump -- at most once a minute, keeping the
# newest 20. A dump killed by the deadline is a stall too. Fakes omarchy-shell,
# pgrep, ps, gdb and (for the boundaries) the clock; checks that install.sh
# ships the helper and its timer.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-stall

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/dated" "$d/state"
export XDG_STATE_HOME="$d/state" LOG="$d/log" D="$d"
state=$d/state/reflex
: > "$LOG"

cat > "$d/bin/omarchy-shell" <<'EOF'
#!/bin/sh
echo "omarchy-shell $*" >> "$LOG"
case "$*" in
  'reflex.rail dump')
    # exec, so the deadline kills the sleeping process itself and the pipe
    # closes at once: a fake that kept its own child alive would make the
    # command substitution wait for it after the kill.
    [ -n "${STUB_DUMP_SLEEP:-}" ] && exec sleep "$STUB_DUMP_SLEEP"
    printf '{"build":"abc","beads":[]}\n'
    exit 0
    ;;
esac
exit 0
EOF
cat > "$d/bin/pgrep" <<'EOF'
#!/bin/sh
echo "pgrep $*" >> "$LOG"
[ -n "${STUB_NO_SHELL:-}" ] && exit 1
printf '%s\n' 4242
EOF
cat > "$d/bin/ps" <<'EOF'
#!/bin/sh
echo "ps $*" >> "$LOG"
printf '  PID STAT ELAPSED WCHAN                    COMMAND\n'
printf ' 4242 Sl      3600 do_wait                  quickshell\n'
EOF
cat > "$d/bin/gdb" <<'EOF'
#!/bin/sh
echo "gdb $*" >> "$LOG"
printf 'Thread 1 (Thread 0x7f0001):\n#0  0x000000000 in QQuickWindow::update()\n'
EOF
# The clock, so a hundred milliseconds of margin does not depend on how busy
# this machine is: the first ask is at 1 s, the answer at STUB_NS_END.
cat > "$d/dated/date" <<'EOF'
#!/bin/sh
case "$1" in
  +%s%N)
    n=$(cat "$D/counter" 2> /dev/null || echo 0)
    printf '%s\n' "$((n + 1))" > "$D/counter"
    if [ "$n" -eq 0 ]; then printf '1000000000\n'; else printf '%s\n' "${STUB_NS_END:-1100000000}"; fi
    ;;
  +%s) printf '%s\n' "${STUB_EPOCH:-1700000000}" ;;
  *) printf '%s\n' "${STUB_STAMP:-20251211T000000Z}" ;;
esac
EOF
chmod +x "$d"/bin/* "$d"/dated/*

fail() {
  echo "FAIL: $1" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  echo "--- output" >&2
  cat "$d/err" >&2
  exit 1
}
count() { grep -c "$1" "$LOG" || true; }
files() { find "$state" -maxdepth 1 -name 'stall-*.txt' 2> /dev/null | wc -l; }
# The helper is run through sh, as the unit runs it
# (ExecStart=-/bin/sh -c 'exec "$REFLEX_DATA/bin/reflex-stall"'). Only runs
# that need the boundary cases get the fake clock.
run() {
  : > "$LOG"
  rm -f "$D/counter"
  PATH="$d/dated:$d/bin:$PATH" sh "$subject" > "$d/out" 2> "$d/err" || fail "stall exited $?"
}
runreal() {
  : > "$LOG"
  PATH="$d/bin:$PATH" sh "$subject" > "$d/out" 2> "$d/err" || fail "stall exited $?"
}
# No shell process to time: nothing asked, nothing written.
export STUB_NO_SHELL=1
run
unset STUB_NO_SHELL
[ "$(count 'reflex.rail dump')" = 0 ] || fail "asked when no shell is running"
[ "$(files)" = 0 ] || fail "wrote a file with no shell running"

# 50 ms: a bar that answers. Silent, and not sampled.
export STUB_NS_END=1050000000
run
[ "$(count 'reflex.rail dump')" = 1 ] || fail "did not ask the shell"
[ -s "$d/err" ] && fail "said something about a shell that answered"
[ "$(count '^gdb')" = 0 ] || fail "sampled a shell that answered"
[ "$(files)" = 0 ] || fail "wrote a file for a 50 ms answer"

# 270 ms: past the log line, short of the sample (StallWatch's 250/300).
export STUB_NS_END=1270000000
run
grep -q 'took 270 ms' "$d/err" || fail "no stall line at 270 ms"
[ "$(count '^gdb')" = 0 ] || fail "sampled a 270 ms stall"
[ "$(files)" = 0 ] || fail "wrote a file for a 270 ms stall"

# 400 ms: stuck, so sampled while it lasts, with the pid and a backtrace.
export STUB_NS_END=1400000000 STUB_STAMP=20251211T000100Z
run
[ "$(files)" = 1 ] || fail "no sample for a 400 ms stall"
file=$(find "$state" -maxdepth 1 -name 'stall-*.txt' | head -n 1)
grep -q 'stalled: 400 ms' "$file" || fail "the wait is not in the sample"
grep -q 'shell pid 4242' "$file" || fail "the shell pid is not in the sample"
grep -q 'QQuickWindow' "$file" || fail "no backtrace in the sample"
grep -q 'reflex.rail dump' "$file" || fail "no dump in the sample"
grep -q 'stalled 400 ms; sampled it to' "$d/err" || fail "no line saying what was sampled"
[ "$(count '^gdb.*-p 4242')" = 1 ] || fail "gdb did not get the shell pid"
[ -f "$state/stall-sampled-at" ] || fail "no sample stamp"

# The same stall a moment later: one sample a minute, not one per tick.
run
[ "$(count '^gdb')" = 0 ] || fail "sampled twice within a minute"
[ "$(files)" = 1 ] || fail "wrote a second file within a minute"

# A minute on: sampled again, under its own stamp.
export STUB_EPOCH=1700000061 STUB_STAMP=20251211T000200Z
run
[ "$(files)" = 2 ] || fail "no sample after a minute"

# The newest 20 only, as the Mac's StallWatch keeps.
export STUB_EPOCH=1700000131 STUB_STAMP=20251211T000300Z
i=1
while [ "$i" -le 25 ]; do
  printf 'old\n' > "$state/stall-$(printf '20200101T%02d0000Z' "$i").txt"
  i=$((i + 1))
done
run
[ "$(files)" = 20 ] || fail "$(files) stall files kept, not 20"
[ -f "$state/stall-20200101T010000Z.txt" ] && fail "the oldest sample was kept"
[ -f "$state/stall-20200101T250000Z.txt" ] || fail "a newer sample was dropped"

# A dump that never comes back is a stall of the whole deadline.
rm -rf "$state"
export STUB_EPOCH=1700000200 REFLEX_STALL_TIMEOUT=1 STUB_DUMP_SLEEP=3 STUB_STAMP=20251211T000400Z
run
unset REFLEX_STALL_TIMEOUT STUB_DUMP_SLEEP STUB_STAMP
[ "$(files)" = 1 ] || fail "no sample for a dump that never answered"
file=$(find "$state" -maxdepth 1 -name 'stall-*.txt' | head -n 1)
grep -q 'stalled: 1000 ms' "$file" || fail "the deadline is not the wait"
grep -q 'did not answer within 1 s' "$file" || fail "no word that it never answered"
grep -q 'reflex.rail dump (first' "$file" && fail "kept a dump that never came"

# The real clock too: 0.5 s with no fake date is a stall this machine can
# measure itself (the boundary cases above would be jitter otherwise).
rm -rf "$state"
export STUB_DUMP_SLEEP=0.5
runreal
unset STUB_DUMP_SLEEP
[ "$(files)" = 1 ] || fail "no sample from the real clock"
file=$(find "$state" -maxdepth 1 -name 'stall-*.txt' | head -n 1)
grep -q 'shell pid 4242' "$file" || fail "no pid in the real-clock sample"

# The units and the install, as every other helper's are checked.
[ "$(sed -n 's/^Type=//p' linux/systemd/reflex-stall.service)" = oneshot ] ||
  fail "reflex-stall.service is not oneshot"
grep -qx 'OnUnitActiveSec=5s' linux/systemd/reflex-stall.timer ||
  fail "reflex-stall.timer is not every 5 s"
grep -qx 'WantedBy=timers.target' linux/systemd/reflex-stall.timer ||
  fail "reflex-stall.timer is not wanted by timers.target"
for want in reflex-stall.service reflex-stall.timer linux/bin/reflex-stall; do
  grep -q "$want" linux/install.sh || fail "install.sh does not install $want"
done
# The enable command may wrap with backslashes as more units join it: read it
# as one line, and want the stall timer in that command itself.
enable_cmd=$(sed -e ':a' -e '/\\$/{N' -e 's/\\\n//' -e 'ba' -e '}' linux/install.sh |
  grep 'systemctl --user enable --quiet ')
case " $enable_cmd " in
  *" reflex-stall.timer "*) ;;
  *) fail "install.sh does not enable the stall timer" ;;
esac

if command -v systemd-analyze > /dev/null 2>&1; then
  u=$d/unit
  mkdir -p "$u/run" "$u/.local/share/reflex/bin"
  printf '#!/bin/sh\n' > "$u/.local/share/reflex/bin/reflex-stall"
  chmod +x "$u/.local/share/reflex/bin/reflex-stall"
  env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$u/run" HOME="$u" \
    systemd-analyze --user verify \
    linux/systemd/reflex-stall.service linux/systemd/reflex-stall.timer > /dev/null ||
    fail "systemd-analyze rejects the stall units"
fi

# Bounded log rotation (reflex.log -> reflex.1.log past REFLEX_LOG_MAX_BYTES)
# and bounded stall sample capture size (REFLEX_STALL_SAMPLE_MAX_BYTES) with
# no idle polling loop in reflex-stall.
! grep -q 'while true\|sleep [0-9]' "$subject" || fail "reflex-stall contains an idle polling loop"
mkdir -p "$state"
printf '12345678901234567890\n' > "$state/reflex.log"
REFLEX_LOG_MAX_BYTES=10 STUB_NS_END=1050000000 run
[ -f "$state/reflex.1.log" ] || fail "reflex.log was not rotated to reflex.1.log"
[ ! -e "$state/reflex.log" ] || fail "reflex.log remained after rotation"

rm -rf "$state"
export STUB_EPOCH=1700000300 REFLEX_STALL_SAMPLE_MAX_BYTES=120 STUB_NS_END=1400000000 STUB_STAMP=20251211T000500Z
run
unset REFLEX_STALL_SAMPLE_MAX_BYTES STUB_EPOCH STUB_NS_END STUB_STAMP
file=$(find "$state" -maxdepth 1 -name 'stall-*.txt' | head -n 1)
[ -n "$file" ] || fail "bounded stall sample not written"
[ "$(wc -c < "$file" | tr -d '[:space:]')" -le 120 ] || fail "stall sample exceeded bound: $(wc -c < "$file")"

echo "ok: stall watch"
