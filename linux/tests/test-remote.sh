#!/bin/sh
# Test linux/bin/reflex-remote (F1-remote): the bind switch that lets the phone
# and other browsers reach reflexd, the pairing code, and the token rotation
# that signs every paired browser out. Hermetic: fake systemctl, curl, ip and
# tailscale, so no daemon, unit or network is touched.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-remote

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data"
export REFLEX_DATA="$d/data" LOG="$d/log"
# The helper writes its state beside reflexd.env, not into the served web
# folder: install.sh recopies web/ on every update, so a file there would
# vanish. A shell that still has the unit's REFLEX_WEB exported must not move
# it either.
export REFLEX_WEB="$d/other-web"
export PATH="$d/bin:$PATH"
# Two tries instead of thirty: the wait for reflexd is the slow part. The
# code's lifetime is cut per run below, where it matters.
export REFLEX_REMOTE_TRIES=2
: > "$LOG"

envf=$d/data/reflexd.env
state=$d/data/remote.json
pairf=$d/data/pair.txt
# reflexd.env as install.sh writes it: the token, the port, no bind (the unit
# has that one).
printf '# settings\nREFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$envf"
chmod 600 "$envf"

cat > "$d/bin/systemctl" << 'EOF'
#!/bin/sh
printf 'systemctl %s\n' "$*" >> "$LOG"
exit 0
EOF
cat > "$d/bin/curl" << 'EOF'
#!/bin/sh
printf 'curl %s\n' "$*" >> "$LOG"
[ -n "${STUB_DOWN:-}" ] && exit 7
printf '{"ok":true}'
EOF
cat > "$d/bin/ip" << 'EOF'
#!/bin/sh
printf '2: wlan0    inet 192.168.50.7/24 brd 192.168.50.255 scope global wlan0\n'
EOF
cat > "$d/bin/tailscale" << 'EOF'
#!/bin/sh
[ -n "${STUB_TAILNET:-}" ] || exit 1
case ${1:-} in
  ip) printf '100.101.102.103\n' ;;
esac
exit 0
EOF
chmod +x "$d"/bin/*

fail() {
  echo "FAIL: $1" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  echo "--- env" >&2
  cat "$envf" >&2
  exit 1
}
run() {
  if ! out=$(sh "$subject" "$@" 2> "$d/err"); then
    fail "$* exited nonzero: $(cat "$d/err")"
  fi
}
reset() { : > "$LOG"; }
restarts() { grep -c '^systemctl --user restart reflexd$' "$LOG" || true; }
value() { sed -n "s/^$1=//p" "$envf" | tail -n 1; }
has() { case $out in *"$1"*) ;; *) fail "$2 (got: $out)" ;; esac; }
lacks() { case $out in *"$1"*) fail "$2 (got: $out)" ;; *) ;; esac; }
private() { find "$1" -perm 600 -print 2> /dev/null | grep -q .; }

# Nothing set: reflexd is on loopback, and saying so changes nothing.
run
has 'Remote Access is off' "status did not say off"
lacks 'http://' "status printed an address with the remote off"
[ "$(restarts)" = 0 ] || fail "status restarted reflexd"
grep -q '"on":false' "$state" || fail "the served state does not say off: $(cat "$state" 2> /dev/null)"
grep -q '"bind":"127.0.0.1"' "$state" || fail "the served state has the wrong bind"
[ ! -e "$d/data/web/remote.json" ] || fail "the state went into the web folder, where an update deletes it"
[ ! -e "$d/other-web/remote.json" ] || fail "the state followed REFLEX_WEB instead of sitting beside reflexd.env"
! grep -q tok123 "$LOG" || fail "the token reached a command line"

# On: the bind goes in the private settings file and reflexd restarts.
reset
run on
[ "$(value REFLEX_BIND)" = 0.0.0.0 ] || fail "on did not set REFLEX_BIND=0.0.0.0"
[ "$(restarts)" = 1 ] || fail "on did not restart reflexd once"
private "$envf" || fail "the settings file is no longer private"
has 'Remote Access is on' "on did not say it is on"
has 'http://192.168.50.7:47999' "on did not show the address a phone would use"
grep -q '"on":true' "$state" || fail "the served state does not say on"
grep -q '"url":"http://192.168.50.7:47999"' "$state" || fail "the served state has the wrong address"
grep -q '"tailnet":false' "$state" || fail "the served state claims a tailnet"
! grep -q tok123 "$LOG" || fail "the token reached a command line"

# On again: said so, and nothing was restarted twice.
reset
run on
has 'already on' "a second on did not say it was already on"
[ "$(restarts)" = 0 ] || fail "a second on restarted reflexd"

# A tailnet changes the address, not the bind.
reset
export STUB_TAILNET=1
run
has 'http://100.101.102.103:47999' "status did not use the tailnet address"
has 'Tailscale is up' "status did not mention Tailscale"
grep -q '"tailnet":true' "$state" || fail "the served state does not report the tailnet"
unset STUB_TAILNET

# Off: back to loopback, and the code is gone with it.
printf '%s\n' 0123456789abcdef0123456789abcdef > "$pairf"
reset
run off
[ "$(value REFLEX_BIND)" = 127.0.0.1 ] || fail "off did not set REFLEX_BIND=127.0.0.1"
[ "$(restarts)" = 1 ] || fail "off did not restart reflexd once"
[ ! -f "$pairf" ] || fail "off left a pairing code"
grep -q '"on":false' "$state" || fail "the served state still says on"

# Pairing turns the remote on by itself, writes a private one-time code, and
# prints the URL a phone opens. Twenty seconds instead of ten minutes, so the
# clock this run leaves behind is short.
export REFLEX_REMOTE_LIFE=20
reset
run pair
[ "$(value REFLEX_BIND)" = 0.0.0.0 ] || fail "pair did not turn the remote on"
[ "$(restarts)" = 1 ] || fail "pair did not restart reflexd once"
private "$pairf" || fail "the pairing code is not private"
code=$(cat "$pairf")
printf '%s' "$code" | grep -Eqx '[0-9a-f]{32}' || fail "the code is not 32 hex digits: $code"
has "http://192.168.50.7:47999/?p=$code" "pair printed no URL for the code"
grep -q '"pairing":true' "$state" || fail "the served state does not say a code is live"
! grep -q "$code" "$state" || fail "the pairing code reached the served state"
! grep -q "$code" "$LOG" || fail "the pairing code reached a command line"

# Ten minutes is longer than a test run, so a second code is written on a one
# second clock: it goes by itself, and a newer code is not taken by an older
# one's clock.
REFLEX_REMOTE_LIFE=1 sh "$subject" pair > /dev/null 2> "$d/err" || fail "pair exited nonzero: $(cat "$d/err")"
fresh=$(cat "$pairf" 2> /dev/null || true)
[ -n "$fresh" ] || fail "the second pair wrote no code"
[ "$fresh" != "$code" ] || fail "pair did not write a new code"
unset REFLEX_REMOTE_LIFE
i=0
while [ -f "$pairf" ] && [ "$i" -lt 40 ]; do
  i=$((i + 1))
  sleep 0.25
done
[ ! -f "$pairf" ] || fail "the pairing code did not expire"

# A code whose sleeper never got to run - a terminal closed right after `pair`,
# a reboot - is not live forever: the file's own age is the authority, so every
# run drops a code past its life and stops claiming a pairing is live. A fresh
# code is left alone, or a pairing in progress would be cut short.
printf '%s\n' 0123456789abcdef0123456789abcdef > "$pairf"
reset
run
[ -f "$pairf" ] || fail "status dropped a pairing code that is still live"
grep -q '"pairing":true' "$state" || fail "a live pairing code is not reported"
touch -t 202001010000 "$pairf"
run
[ ! -f "$pairf" ] || fail "status kept a pairing code past its life"
lacks 'pairing code is waiting' "status still announced a code past its life"
grep -q '"pairing":false' "$state" || fail "the served state still claims a live pairing code"

# Sign out: a new token, still private, and every paired browser needs a code.
old=$(value REFLEX_TOKEN)
reset
run sign-out
new=$(value REFLEX_TOKEN)
[ "$new" != "$old" ] || fail "sign-out kept the token"
printf '%s' "$new" | grep -Eqx 'rx[0-9a-f]{32}' || fail "the new token is not one: $new"
[ "$(restarts)" = 1 ] || fail "sign-out did not restart reflexd once"
private "$envf" || fail "the settings file is no longer private"
has 'Signed out every phone and browser' "sign-out did not say so"
! grep -q "$old" "$LOG" || fail "the old token reached a command line"
! grep -q "$new" "$LOG" || fail "the new token reached a command line"
! grep -q "$new" "$state" || fail "the token reached the served state"

# rotate-token is the name the Mac's button uses: same thing, one line only.
run rotate-token
[ "$(grep -c '^REFLEX_TOKEN=' "$envf")" = 1 ] || fail "the env file gained a second token line"

# A hand-edited duplicate bind collapses to one, and a bind that names one
# address is on at that address.
printf 'REFLEX_BIND=127.0.0.1\nREFLEX_BIND=10.0.0.1\n' >> "$envf"
run on
[ "$(grep -c '^REFLEX_BIND=' "$envf")" = 1 ] || fail "two bind lines survived"
[ "$(value REFLEX_BIND)" = 0.0.0.0 ] || fail "on did not replace both bind lines"
printf 'REFLEX_BIND=10.0.0.1\n' >> "$envf"
run
has 'http://10.0.0.1:47999' "a named bind was not used as the address"
grep -q '"url":"http://10.0.0.1:47999"' "$state" || fail "the served state has the wrong named address"

# reflexd that does not come back is said so, not waited on forever.
reset
if STUB_DOWN=1 sh "$subject" on > /dev/null 2> "$d/err"; then
  fail "on exited 0 with reflexd down"
fi
grep -q 'did not come back' "$d/err" || fail "no plain-words failure: $(cat "$d/err")"

# An unknown command is a usage error, not a change.
if sh "$subject" nope 2> "$d/err"; then fail "an unknown command exited 0"; fi
grep -q 'usage: reflex-remote' "$d/err" || fail "no usage line"

echo "ok: reflex-remote"
