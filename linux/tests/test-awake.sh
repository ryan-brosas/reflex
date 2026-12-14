#!/bin/sh
# Test linux/bin/reflex-awake (A3-keep-awake): the mode, the 60 s grace, the
# battery floor and the display toggle, decided the way
# app/Sources/Reflex/KeepAwake.swift decides them. Hermetic: a fake
# REFLEX_AWAKE_POWER tree stands in for /sys/class/power_supply and a fake
# systemd-inhibit records the lock it was asked for, so no real power daemon
# or DBus is needed.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-awake

d=$(mktemp -d)
pid=
cleanup() {
  if [ -n "$pid" ]; then
    kill "$pid" 2> /dev/null || true
    wait "$pid" 2> /dev/null || true
  fi
  rm -rf "$d"
}
trap cleanup EXIT

mkdir -p "$d/data" "$d/bin"
export REFLEX_DATA="$d/data" REFLEX_AWAKE_POWER="$d/power"
# No lock in a real runtime dir, so two test runs never meet.
unset XDG_RUNTIME_DIR
: > "$d/inhibit.log"

# The real thing only takes the lock; a fake that parks until TERM, so the
# helper's child is a process that lives as long as the hold does.
cat > "$d/bin/systemd-inhibit" << EOF
#!/bin/sh
printf 'start %s\n' "\$*" >> "$d/inhibit.log"
trap 'printf "gone\n" >> "$d/inhibit.log"; exit 0' TERM
while :; do sleep 1; done
EOF
cat > "$d/bin/gdbus" << EOF
#!/bin/sh
printf 'gdbus %s\n' "\$*" >> "$d/display.log"
case "\$*" in
  *ScreenSaver.Inhibit*) printf '(uint32 42,)\n' ;;
  *ScreenSaver.UnInhibit*) printf '()\n' ;;
esac
EOF
cat > "$d/bin/busctl" << EOF
#!/bin/sh
printf 'busctl %s\n' "\$*" >> "$d/display.log"
case "\$*" in
  *Inhibit*) printf 'u 77\n' ;;
esac
EOF
cat > "$d/bin/omarchy-toggle-idle" << EOF
#!/bin/sh
printf 'omarchy-toggle-idle %s\n' "\$*" >> "$d/display.log"
case "\${1:-}" in
  status)
    if [ -n "\${STUB_OMARCHY_AWAKE:-}" ]; then
      printf '{"enabled":true}\n'
    else
      printf '{"enabled":false}\n'
    fi
    ;;
esac
EOF
chmod +x "$d/bin/systemd-inhibit" "$d/bin/gdbus" "$d/bin/busctl" "$d/bin/omarchy-toggle-idle"
export PATH="$d/bin:$PATH"

fail() {
  echo "FAIL: $1" >&2
  echo "--- last state: $(cat "$d/data/awake.json" 2> /dev/null)" >&2
  echo "--- inhibit log" >&2
  cat "$d/inhibit.log" >&2
  exit 1
}

# reflexd.env as install.sh writes it: KEY=value lines, last one wins.
settings() {
  : > "$d/data/reflexd.env"
  for line in "$@"; do printf '%s\n' "$line" >> "$d/data/reflexd.env"; done
}
working() { printf '%s\n' "$1" > "$d/data/awake.working"; }
battery() { # status capacity
  rm -rf "$d/power"
  mkdir -p "$d/power/BAT0"
  printf '%s\n' "$1" > "$d/power/BAT0/status"
  printf '%s\n' "$2" > "$d/power/BAT0/capacity"
}
nobattery() {
  rm -rf "$d/power"
  mkdir -p "$d/power"
}
run_once() {
  if ! out=$(sh "$subject" --once 2> "$d/err"); then
    fail "--once exited nonzero: $(cat "$d/err")"
  fi
}
has() { case $out in *"$1"*) ;; *) fail "$2 (got: $out)" ;; esac; }
lacks() { case $out in *"$1"*) fail "$2 (got: $out)" ;; *) ;; esac; }
# A running helper rewrites its state every tick, so wait for a line to change.
wait_for() { # pattern, quarter-seconds, file
  i=0
  while [ "$i" -lt "$2" ]; do
    if grep -q "$1" "$3" 2> /dev/null; then return 0; fi
    i=$((i + 1))
    sleep 0.25
  done
  return 1
}

# --- mode agents (the default): a working agent holds, nothing else does
nobattery
settings
working 3
run_once
has '"holding":true' "agents mode with 3 agents working should hold"
has '"why":"3 agents are working"' "the reason names the working agents"
has '"mode":"agents"' "agents is the default mode"
has '"floor":20' "20 is the default floor"
has '"battery":false' "no battery is found without one"
has '"what":"sleep"' "the default blocks sleep only, not the display"

working 1
run_once
has '"why":"1 agent is working"' "one agent reads as one"

working 0
run_once
lacks '"holding":true' "nothing working and nothing held before should not hold"
has '"what":""' "no lock to name when it is not holding"
has '"why":""' "nothing to explain when it is not holding"

# --- the display is a separate, opt-in lock (KeepAwake.swift:89)
settings REFLEX_AWAKE_DISPLAY=1
working 1
run_once
has '"what":"sleep:idle"' "display on adds the idle lock"
has '"display":1' "the display toggle is reported"

# --- mode always: awake whatever the agents do
settings REFLEX_AWAKE_MODE=always
working 0
run_once
has '"holding":true' "always holds with no agent working"
has '"why":"Always on"' "always says always"

# --- mode off: nothing is ever held
settings REFLEX_AWAKE_MODE=off
working 2
run_once
lacks '"holding":true' "off holds nothing"
has '"why":""' "off explains nothing"
has '"what":""' "off takes no lock"

# --- the battery floor drops the hold, in every mode
battery Discharging 15
settings
working 1
run_once
lacks '"holding":true' "unplugged at 15% under a 20% floor lets go"
has '"why":"On battery at 15% — letting the machine sleep"' "the battery reason in plain words"
has '"percent":15' "the charge is reported"
has '"battery":true' "a battery is reported"

settings REFLEX_AWAKE_MODE=always
run_once
lacks '"holding":true' "the floor drops the hold in always mode too"

settings REFLEX_AWAKE_BATTERY=15
run_once
lacks '"holding":true' "at the floor exactly it lets go"
has '"why":"On battery at 15% — letting the machine sleep"' "the floor is inclusive"

settings REFLEX_AWAKE_BATTERY=0
run_once
has '"holding":true' "floor 0 never releases"
has '"why":"1 agent is working"' "floor 0 keeps the mode's own reason"

# --- plugged in is not low, however low the charge is
settings
battery Charging 5
working 1
run_once
has '"holding":true' "charging at 5% still holds"

battery Full 5
run_once
has '"holding":true' "a full battery on AC still holds"

# --- running: the grace period, settings re-read, and the lock it takes
battery Charging 80
settings
working 1
: > "$d/inhibit.log"
# Through sh, so the test does not depend on this checkout's mode bit.
export REFLEX_AWAKE_TICK=1 REFLEX_AWAKE_GRACE=12
sh "$subject" > "$d/loop.out" 2>&1 &
pid=$!
wait_for '"holding":true' 40 "$d/data/awake.json" || fail "the running helper never held the lock"
grep -q '^start --what=sleep --mode=block --who=Reflex --why=Reflex: keeping the machine awake for your agents sleep infinity$' "$d/inhibit.log" ||
  fail "the hold is not the sleep-only systemd-inhibit lock"

# A settings change is picked up on the next tick, with no restart.
settings REFLEX_AWAKE_DISPLAY=1
wait_for '^start --what=sleep:idle ' 40 "$d/inhibit.log" || fail "display=1 did not add the idle lock while running"
has2=$(sh "$subject" --once)
case $has2 in *'"what":"sleep:idle"'*) ;; *) fail "the reloaded settings were not reported (got: $has2)" ;; esac

# The last agent stops: the hold stays for the grace period, then goes.
working 0
# The next tick says so; under load it can come late, so wait for it (10 s at
# most) instead of a fixed sleep. Holding and the reason come from one read.
wait_for '"holding":true.*letting go in a minute' 40 "$d/data/awake.json" ||
  fail "inside the grace period it should hold and say 'letting go in a minute'"
wait_for '"holding":false' 120 "$d/data/awake.json" || fail "kept holding past the grace period"

kill "$pid" 2> /dev/null || true
wait "$pid" 2> /dev/null || true
pid=
starts=$(grep -c '^start ' "$d/inhibit.log" || true)
i=0
while [ "$i" -lt 20 ] && [ "$(grep -c '^gone$' "$d/inhibit.log" || true)" -lt "$starts" ]; do
  i=$((i + 1))
  sleep 0.25
done
gone=$(grep -c '^gone$' "$d/inhibit.log" || true)
[ "$gone" -ge "$starts" ] || fail "the helper exited with its inhibitor still running ($starts asked for, $gone released)"

# --- display=1 pairs systemd-inhibit with D-Bus ScreenSaver + omarchy-toggle-idle
# and releases both cleanly on display=0 and on EXIT trap ---
: > "$d/display.log"
: > "$d/inhibit.log"
battery Charging 80
settings REFLEX_AWAKE_MODE=always REFLEX_AWAKE_DISPLAY=1
sh "$subject" > "$d/loop2.out" 2>&1 &
pid=$!
wait_for 'ScreenSaver.Inhibit' 40 "$d/display.log" || fail "display=1 did not inhibit ScreenSaver via gdbus"
grep -q '^omarchy-toggle-idle stay-awake$' "$d/display.log" || fail "display=1 did not invoke omarchy-toggle-idle stay-awake"

# Toggling display off while running releases ScreenSaver + omarchy-toggle-idle
settings REFLEX_AWAKE_MODE=always REFLEX_AWAKE_DISPLAY=0
wait_for 'ScreenSaver.UnInhibit 42' 40 "$d/display.log" || fail "display=0 did not uninhibit ScreenSaver"
grep -q '^omarchy-toggle-idle allow-idle$' "$d/display.log" || fail "display=0 did not release omarchy-toggle-idle"

# Toggling back on then killing reflex-awake releases cleanly on EXIT trap
settings REFLEX_AWAKE_MODE=always REFLEX_AWAKE_DISPLAY=1
wait_for 'omarchy-toggle-idle stay-awake' 40 "$d/display.log"
# Wait for second Inhibit
i=0
while [ "$i" -lt 40 ] && [ "$(grep -c 'ScreenSaver.Inhibit' "$d/display.log" || true)" -lt 2 ]; do
  i=$((i + 1)); sleep 0.25
done
[ "$(grep -c 'ScreenSaver.Inhibit' "$d/display.log" || true)" -ge 2 ] || fail "second display=1 did not re-inhibit"
kill "$pid" 2> /dev/null || true
wait "$pid" 2> /dev/null || true
pid=
[ "$(grep -c 'ScreenSaver.UnInhibit 42' "$d/display.log" || true)" -ge 2 ] || fail "EXIT trap did not release ScreenSaver inhibit"
[ "$(grep -c '^omarchy-toggle-idle allow-idle$' "$d/display.log" || true)" -ge 2 ] || fail "EXIT trap did not release omarchy-toggle-idle"

# busctl fallback when gdbus is missing, and respect existing omarchy stay-awake
: > "$d/display.log"
mkdir -p "$d/nobus"
for c in sh sleep date tr sed cat mv mkdir rm kill grep cut wc head tail; do
  p=$(command -v "$c") && ln -sf "$p" "$d/nobus/$c"
done
for c in systemd-inhibit busctl omarchy-toggle-idle; do
  ln -sf "$d/bin/$c" "$d/nobus/$c"
done
STUB_OMARCHY_AWAKE=1 PATH="$d/nobus" sh "$subject" > "$d/loop3.out" 2>&1 &
pid=$!
wait_for 'busctl --user call org.freedesktop.ScreenSaver' 40 "$d/display.log" || fail "busctl fallback did not inhibit ScreenSaver"
kill "$pid" 2> /dev/null || true
wait "$pid" 2> /dev/null || true
pid=
grep -q 'UnInhibit u 77' "$d/display.log" || fail "busctl fallback did not release cookie 77"
if grep -q 'allow-idle' "$d/display.log"; then
  fail "released omarchy stay-awake when user already had it enabled"
fi

echo "ok: reflex-awake"
