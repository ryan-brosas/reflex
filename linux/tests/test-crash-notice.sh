#!/bin/sh
# Test linux/bin/reflexd-crash-notify and the units behind it. reflexd is
# restarted after a growing wait and stops after a burst (reflexd.service);
# each failure rings one notice, never a manual stop's; the notice says
# whether Reflex is still trying or has given up, and names a second reflexd
# that holds the port with its pid. Fakes systemctl, ss and the notification
# command; checks that install.sh ships the units and helpers.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflexd-crash-notify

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
if [ "$1" = is-active ]; then printf '%s\n' "${STUB_ACTIVE:-activating}"; fi
exit 0
EOF
cat > "$d/bin/omarchy-notification-send" <<'EOF'
#!/bin/sh
# The real CLI takes options, then <headline> [description], then --action
# after them; --action first makes it the headline and the call fails.
echo "notify $*" >> "$LOG"
while [ $# -gt 0 ]; do
  case $1 in
    --app-name | -u | -g | -i | -t | -r | --image) shift 2 ;;
    -p | --transient | --sticky) shift ;;
    --action | --exec) echo "omarchy-notification-send: no headline before $1" >&2; exit 1 ;;
    *) break ;;
  esac
done
[ $# -ge 1 ] || exit 1
EOF
cat > "$d/bin/ss" <<'EOF'
#!/bin/sh
printf 'State Recv-Q Send-Q Local-Address:Port Peer-Address:Port Process\n'
[ -n "${STUB_HOLDER:-}" ] || exit 0
printf 'LISTEN 0 4096 127.0.0.1:47999 0.0.0.0:* users:(("reflexd",pid=%s,fd=8))\n' "$STUB_HOLDER"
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
notices() { grep -c '^notify' "$LOG" || true; }
# The helper is run through sh, as the unit runs it
# (ExecStart=-/bin/sh -c 'exec "$REFLEX_DATA/bin/reflexd-crash-notify"').
run() {
  : > "$LOG"
  sh "$subject" > "$d/out" 2>&1 || fail "crash notice exited $?"
}

# systemd is starting reflexd again: one notice, in words that say so.
run
[ "$(notices)" = 1 ] || fail "expected one notification"
grep -q 'Reflex is starting it again' "$LOG" || fail "no restarting words"
grep -q 'Open its log to see why' "$LOG" || fail "no log hint"
grep -q -e '--action Open log omarchy-shell reflex.rail openReflexdLog' "$LOG" || fail "no Open log action"
grep -q -e '-u critical [^-].* --action Open log' "$LOG" || fail "actions must follow the headline and description"
! grep -q 'notify-send' "$LOG" || fail "fell back to notify-send, so the actions never rendered"
! grep -q tok123 "$LOG" "$d/out" || fail "token leaked"

# The same crash again: told once, not once per retry.
: > "$LOG"
sh "$subject" > /dev/null 2>&1 || fail "second run exited $?"
[ "$(notices)" = 0 ] || fail "told twice about the same crash"

# systemd gave up on the burst: said every time, with the way out.
: > "$LOG"
STUB_ACTIVE=failed sh "$subject" > /dev/null 2>&1 || fail "give-up run exited $?"
[ "$(notices)" = 1 ] || fail "giving up said nothing"
grep -q "reflexd didn't come back" "$LOG" || fail "no give-up words"
grep -q -e '--action Restart omarchy-shell reflex.rail restartReflexd' "$LOG" || fail "no Restart action"
if grep '^notify' "$LOG" | grep -q 'systemctl --user'; then fail "the give-up notice sends the user to systemctl"; fi

# A second reflexd holds the port: named with its pid, so the loop explains it.
: > "$LOG"
rm -f "$XDG_STATE_HOME/reflex/crash-notified"
STUB_HOLDER=4242 sh "$subject" > /dev/null 2>&1 || fail "holder run exited $?"
grep -q 'pid 4242' "$LOG" || fail "second reflexd not named"
grep -q '47999' "$LOG" || fail "port not named"
grep -q 'systemctl --user stop reflexd' "$LOG" || fail "no stop hint"

# The unit restarts reflexd with backoff and rings the notice on failure.
unit=linux/systemd/reflexd.service
for want in \
  'Restart=on-failure' 'RestartSec=3' 'RestartSteps=3' 'RestartMaxDelaySec=15' \
  'StartLimitIntervalSec=300' 'StartLimitBurst=5' \
  'OnFailure=reflexd-crash-notify.service'; do
  grep -qx "$want" "$unit" || fail "reflexd.service has no $want"
done

# The notice unit runs this helper, and the timer asks reflexd for its state
# every 20 s.
notice=linux/systemd/reflexd-crash-notify.service
[ -f "$notice" ] || fail "no $notice"
grep -qx 'Type=oneshot' "$notice" || fail "$notice is not oneshot"
grep -q 'reflexd-crash-notify' "$notice" || fail "$notice does not run the helper"
watch=linux/systemd/reflexd-watch.service
timer=linux/systemd/reflexd-watch.timer
[ -f "$watch" ] || fail "no $watch"
[ -f "$timer" ] || fail "no $timer"
grep -q 'reflexd-watch' "$watch" || fail "$watch does not run the helper"
grep -qx 'OnUnitActiveSec=20s' "$timer" || fail "$timer is not every 20 s"

# install.sh installs all three units and both helpers, and starts the timer.
for want in reflexd-watch.service reflexd-watch.timer reflexd-crash-notify.service \
  linux/bin/reflexd-watch linux/bin/reflexd-crash-notify; do
  grep -q "$want" linux/install.sh || fail "install.sh does not install $want"
done
# The enable command may wrap with backslashes as more units join it: read
# it as one line, and want the watch timer in that command itself.
enable_cmd=$(sed -e ':a' -e '/\\$/{N' -e 's/\\\n//' -e 'ba' -e '}' linux/install.sh |
  grep 'systemctl --user enable --quiet ')
case " $enable_cmd " in
  *" reflexd.service "*" reflexd-watch.timer "*) ;;
  *) fail "install.sh does not enable the watch timer" ;;
esac

echo "ok: crash notice"
