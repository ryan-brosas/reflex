#!/bin/sh
# Test linux/bin/reflex-pair with fake tailscale, curl, ip, systemctl and
# Omarchy tools: it mints a 32-hex code in a 0600 pair.txt, uses the HTTPS
# Serve link that already points at reflexd (and never runs `tailscale serve`
# without --yes), never opens reflexd to this network on --yes (that is a plain
# http bind, so only --lan takes it, and both the terminal and the run say it is
# unencrypted), says why when nothing can reach the machine instead of printing
# a dead link, notices the phone wiping the code and the ten-minute expiry,
# drops the code when it is killed and drops a code left over from an earlier
# run, prints the link when qrencode is missing, removes only Reflex's own Serve
# port on --off, and never puts the token anywhere.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-pair

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data"
export REFLEX_DATA="$d/data" LOG="$d/log" PATH="$d/bin:$PATH"
: > "$LOG"

env_reset() {
  printf '# settings\nREFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"
  rm -f "$d/data/pair.txt"
}

fail() {
  echo "FAIL: $1"
  echo "--- log"
  cat "$LOG"
  echo "--- out"
  cat "$d/out" 2> /dev/null || true
  echo "--- err"
  cat "$d/err" 2> /dev/null || true
  exit 1
}
count() { grep -c "$1" "$LOG" || true; }
reset() { : > "$LOG"; }

cat > "$d/bin/curl" << 'EOF'
#!/bin/sh
echo "curl $*" >> "$LOG"
printf '{"ok":true}'
EOF

cat > "$d/bin/systemctl" << 'EOF'
#!/bin/sh
echo "systemctl $*" >> "$LOG"
EOF

# Asked only: `status --json` is empty when Tailscale is not running here,
# `serve status --json` is whatever the test wrote to $REFLEX_DATA, and only
# an --bg call would change anything.
cat > "$d/bin/tailscale" << 'EOF'
#!/bin/sh
echo "tailscale $*" >> "$LOG"
fx=${REFLEX_DATA:-/nonexistent}
case $1 in
  status) [ -f "$fx/stub-ts.json" ] && cat "$fx/stub-ts.json" ;;
  serve)
    case $2 in
      status)
        if [ -f "$fx/stub-serve.json" ]; then
          cat "$fx/stub-serve.json"
        else
          printf '%s' '{}'
        fi
        ;;
      --bg*)
        if [ -f "$fx/stub-serve.err" ]; then
          cat "$fx/stub-serve.err" >&2
          exit 1
        fi
        ;;
    esac
    ;;
esac
exit 0
EOF

cat > "$d/bin/ip" << 'EOF'
#!/bin/sh
[ -n "${STUB_NO_IP:-}" ] && exit 1
echo "1.1.1.1 via 192.168.1.1 dev wlan0 src 192.168.1.20 uid 1000"
EOF

cat > "$d/bin/hostname" << 'EOF'
#!/bin/sh
echo ""
EOF

cat > "$d/bin/qrencode" << 'EOF'
#!/bin/sh
echo "qrencode $*" >> "$LOG"
EOF

cat > "$d/bin/omarchy-notification-send" << 'EOF'
#!/bin/sh
echo "omarchy-notification-send $*" >> "$LOG"
EOF

chmod +x "$d"/bin/*

# What Tailscale would answer, written where the stub reads it: a file keeps
# JSON out of shell variables (shellcheck SC2089/SC2090), and removing it means
# "not running here".
ts_up() {
  printf '%s\n' '{"BackendState":"Running","TUN":true,"Self":{"DNSName":"box.tail1234.ts.net.","TailscaleIPs":["100.64.1.2","fd7a::1"]}}' > "$d/data/stub-ts.json"
}

ts_userspace() {
  printf '%s\n' '{"BackendState":"Running","TUN":false,"Self":{"DNSName":"box.tail1234.ts.net.","TailscaleIPs":["100.64.1.2"]}}' > "$d/data/stub-ts.json"
}

no_tailscale() { rm -f "$d/data/stub-ts.json"; }

serve_mine() {
  printf '%s\n' '{"Web":{"box.tail1234.ts.net:8443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:47999"}}}}}' > "$d/data/stub-serve.json"
}

serve_other() {
  printf '%s\n' '{"Web":{"other.tail1234.ts.net:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:8080"}}}}}' > "$d/data/stub-serve.json"
}

no_serve() { rm -f "$d/data/stub-serve.json"; }

serve_fails() { printf '%s\n' 'HTTPS is not enabled on this tailnet' > "$d/data/stub-serve.err"; }

serve_ok() { rm -f "$d/data/stub-serve.err"; }

# Runs reflex-pair in the background (it waits for the phone) and remembers it
# in $pid. Not `pid=$(start_pair)`: command substitution forks, so the job would
# not be this shell's child and `wait` could not read its exit code.
start_pair() {
  sh "$subject" "$@" < /dev/null > "$d/out" 2> "$d/err" &
  pid=$!
}

wait_code() {
  n=0
  while [ ! -f "$d/data/pair.txt" ] && [ "$n" -lt 60 ]; do
    sleep 0.1
    n=$((n + 1))
  done
  [ -f "$d/data/pair.txt" ] || fail "no pairing code appeared"
}

# Waits until the code, the link and the promise are all out.
wait_shown() {
  n=0
  while ! grep -Fq 'expires in' "$d/out" 2> /dev/null && [ "$n" -lt 60 ]; do
    sleep 0.1
    n=$((n + 1))
  done
  grep -Fq 'expires in' "$d/out" 2> /dev/null || fail "the link was never printed"
}

# 1. An HTTPS Serve handler already forwards to reflexd: use it, change
# nothing, print a QR and the one-time link, then notice the phone's trade.
ts_up
serve_mine
env_reset
reset
start_pair
wait_code
code=$(cat "$d/data/pair.txt")
printf '%s\n' "$code" | grep -Eqx '[0-9a-f]{32}' || fail "code is not 32 hex digits"
[ "$(stat -c %a "$d/data/pair.txt")" = 600 ] || fail "pair.txt is not 0600"
wait_shown
grep -Fxq "https://box.tail1234.ts.net:8443/?p=$code" "$d/out" || fail "no https link"
grep -Fq "qrencode -t ANSIUTF8 https://box.tail1234.ts.net:8443/?p=$code" "$LOG" ||
  fail "no QR drawn"
[ "$(count '^tailscale serve --bg')" = 0 ] || fail "ran tailscale serve for a handler that exists"
[ "$(count '^systemctl')" = 0 ] || fail "restarted reflexd: Serve proxies to loopback already"
[ "$(count '^tailscale serve --https')" = 0 ] || fail "touched a serve port while pairing"
: > "$d/data/pair.txt"
wait "$pid" || fail "the paired run exited $?"
[ ! -f "$d/data/pair.txt" ] || fail "pair.txt survived the trade"
grep -Fq 'omarchy-notification-send Reflex Your phone is in' "$LOG" || fail "no paired notice"
grep -Fq 'Your phone is in' "$d/out" || fail "no paired line"

# 2. --yes turns on the free Serve port under the MagicDNS name, and the code
# still dies at its ten minutes.
no_serve
env_reset
reset
if REFLEX_PAIR_TTL=1 sh "$subject" --yes < /dev/null > "$d/out" 2> "$d/err"; then
  fail "expiry exited 0"
fi
grep -Fxq 'tailscale serve --bg --yes --https=443 http://127.0.0.1:47999' "$LOG" ||
  fail "did not enable Serve on the first free port"
grep -Fq 'https://box.tail1234.ts.net/?p=' "$d/out" || fail "no 443 https link"
[ "$(count '^systemctl')" = 0 ] || fail "restarted reflexd for an https link"
grep -Fq 'This code expired' "$d/err" || fail "no expired line"
[ ! -f "$d/data/pair.txt" ] || fail "an expired code was left behind"

# 3. TUN mode with no Serve handler: the phone link would need reflexd on this
# network, which is a plain http bind, so it is never taken silently and --yes
# does not take it (Tailnet.swift keeps the Mac's bind on loopback). Without
# --lan: no restart, no REFLEX_BIND, no link that a phone cannot reach. Case 5b
# is the --lan counterpart, where the bind does change and the run says so.
ts_up
no_serve
serve_ok
env_reset
reset
if REFLEX_PAIR_TTL=1 sh "$subject" < /dev/null > "$d/out" 2> "$d/err"; then
  fail "no-consent run exited 0"
fi
[ "$(count '^tailscale serve --bg')" = 0 ] || fail "ran tailscale serve without --yes"
grep -Fq 'reflex-pair --yes' "$d/err" || fail "no --yes hint"
[ "$(count '^systemctl')" = 0 ] || fail "opened reflexd to the network without asking"
if grep -Fq '^REFLEX_BIND=' "$d/data/reflexd.env"; then
  fail "widened the bind without asking"
fi
grep -Fq "can't reach this machine" "$d/err" || fail "no reachability sentence"
if grep -Fq '?p=' "$d/out"; then fail "printed a link the phone cannot reach"; fi
[ ! -f "$d/data/pair.txt" ] || fail "left a code nobody can reach"

# 4. A userspace tailscaled hands tailnet traffic to localhost: the loopback
# bind stays, and a link over the tailnet name still works.
ts_userspace
env_reset
reset
if REFLEX_PAIR_TTL=1 sh "$subject" < /dev/null > "$d/out" 2> "$d/err"; then
  fail "userspace run exited 0"
fi
[ "$(count '^systemctl')" = 0 ] || fail "restarted reflexd in userspace mode: localhost is reachable"
grep -Fq 'http://box.tail1234.ts.net:47999/?p=' "$d/out" || fail "no userspace link"

# 5. --yes allows `tailscale serve` and nothing else: with Serve failing there
# is no https link, and the plain-http fallback to the tailnet name is not
# taken, because reflexd on 0.0.0.0 answers this Wi-Fi in cleartext too. The
# certificate state and the --lan switch are named instead.
ts_up
no_serve
serve_fails
env_reset
reset
if REFLEX_PAIR_TTL=1 sh "$subject" --yes < /dev/null > "$d/out" 2> "$d/err"; then
  fail "serve-failure run exited 0"
fi
grep -Fq "HTTPS certificates aren't enabled" "$d/err" || fail "did not name the certificate state"
grep -Fq 'reflex-pair --lan' "$d/err" || fail "no --lan hint for the plain-http fallback"
if grep -Fq '^REFLEX_BIND=' "$d/data/reflexd.env"; then
  fail "--yes opened reflexd to this Wi-Fi"
fi
[ "$(count '^systemctl')" = 0 ] || fail "restarted reflexd on --yes alone"
if grep -Fq '?p=' "$d/out"; then fail "printed a cleartext link nobody agreed to"; fi
[ ! -f "$d/data/pair.txt" ] || fail "left a code with no link"
grep -Fxq 'REFLEX_TOKEN=tok123' "$d/data/reflexd.env" || fail "lost the token line"

# 5b. The same Serve failure with --lan, which is the user saying yes to plain
# http: the tailnet-name link, the bind and the restart, and both the terminal
# and the printed link say it is unencrypted (SettingsView.swift:1627).
env_reset
reset
if REFLEX_PAIR_TTL=1 sh "$subject" --yes --lan < /dev/null > "$d/out" 2> "$d/err"; then
  fail "serve-failure --lan run exited 0"
fi
grep -Fq 'http://box.tail1234.ts.net:47999/?p=' "$d/out" || fail "no fallback link with --lan"
grep -Fxq 'REFLEX_BIND=0.0.0.0' "$d/data/reflexd.env" || fail "REFLEX_BIND was not set with --lan"
grep -Fxq 'REFLEX_TOKEN=tok123' "$d/data/reflexd.env" || fail "lost the token line on --lan"
[ "$(stat -c %a "$d/data/reflexd.env")" = 600 ] || fail "the env file is not 0600"
grep -Fxq 'systemctl --user restart reflexd.service' "$LOG" || fail "no restart after binding the network"
grep -Fq 'Unencrypted: anyone on this network could read what passes' "$d/err" ||
  fail "never said the bind is unencrypted"
grep -Fq 'Unencrypted: this link is plain http' "$d/out" || fail "the link did not say it is unencrypted"
grep -Fq 'reflexd also answers on this Wi-Fi' "$d/out" || fail "opened the network without saying so"
serve_ok

# 6. No Tailscale and no consent to open this Wi-Fi: say why, and leave no
# code that nobody can scan.
no_tailscale
env_reset
reset
if REFLEX_PAIR_TTL=1 sh "$subject" < /dev/null > "$d/out" 2> "$d/err"; then
  fail "unreachable run exited 0"
fi
grep -Fq "can't reach this machine" "$d/err" || fail "no reachability sentence"
grep -Fq 'omarchy-notification-send -u critical Reflex' "$LOG" || fail "no critical notification"
[ ! -f "$d/data/pair.txt" ] || fail "left a code nobody can reach"
if grep -Fq '?p=' "$d/out"; then fail "printed a dead link"; fi
[ "$(count '^systemctl')" = 0 ] || fail "opened the bind without consent"

# 6b. --yes is consent to `tailscale serve`, not to a LAN bind: with no
# Tailscale at all it refuses exactly like case 6, and names --lan as the switch
# that would open this Wi-Fi over plain http.
env_reset
reset
if REFLEX_PAIR_TTL=1 sh "$subject" --yes < /dev/null > "$d/out" 2> "$d/err"; then
  fail "--yes-only run exited 0"
fi
grep -Fq "can't reach this machine" "$d/err" || fail "no reachability sentence on --yes"
grep -Fq 'reflex-pair --lan' "$d/err" || fail "the reachability sentence did not name --lan"
if grep -Fq '^REFLEX_BIND=' "$d/data/reflexd.env"; then
  fail "--yes widened the bind without --lan"
fi
[ "$(count '^systemctl')" = 0 ] || fail "restarted reflexd on --yes alone"
if grep -Fq '?p=' "$d/out"; then fail "printed a LAN link on --yes alone"; fi
[ ! -f "$d/data/pair.txt" ] || fail "left a code nobody agreed to scan"

# 7. No Tailscale, but --lan allows this Wi-Fi: the LAN address, the bind and
# the restart, the unencrypted promise at the link and at the paired exit, and
# the phone's trade.
env_reset
reset
start_pair --lan
wait_code
wait_shown
grep -Fxq 'REFLEX_BIND=0.0.0.0' "$d/data/reflexd.env" || fail "REFLEX_BIND was not set on the LAN"
grep -Fq 'http://192.168.1.20:47999/?p=' "$d/out" || fail "no LAN link"
grep -Fq 'same Wi-Fi this machine is on' "$d/out" || fail "the LAN link did not name this Wi-Fi"
grep -Fq 'Unencrypted: this link is plain http' "$d/out" || fail "the LAN link did not say it is unencrypted"
grep -Fq 'reflexd also answers on this Wi-Fi' "$d/out" || fail "did not say the bind stays open"
grep -Fxq 'systemctl --user restart reflexd.service' "$LOG" || fail "no restart after binding the LAN"
: > "$d/data/pair.txt"
wait "$pid" || fail "the LAN paired run exited $?"
grep -Fq 'Your phone is in' "$d/out" || fail "no paired line on the LAN"
grep -Fq 'reflex-pair --off' "$d/out" || fail "the paired exit did not say how to close the bind"

# 8. Nothing can reach the machine at all: the same sentence, no link.
export STUB_NO_IP=1
env_reset
reset
if REFLEX_PAIR_TTL=1 sh "$subject" --lan < /dev/null > "$d/out" 2> "$d/err"; then
  fail "no-address run exited 0"
fi
grep -Fq "can't reach this machine" "$d/err" || fail "no reachability sentence without an address"
if grep -Fq '?p=' "$d/out"; then fail "printed a link with no address"; fi
unset STUB_NO_IP

# 9. A code never outlives the run: a kill or a hangup drops it (Pairing-1.6).
# SIGINT is not tried here: a non-interactive shell starts an asynchronous
# child with SIGINT ignored, so the script could not trap it.
ts_up
serve_mine
for sig in TERM HUP; do
  env_reset
  reset
  start_pair
  wait_code
  kill -s "$sig" "$pid"
  wait "$pid" || true
  [ ! -f "$d/data/pair.txt" ] || fail "kill -$sig left the code behind"
done

# 10. A code left over from an earlier run is dead after its ten minutes, and
# the old one is never shown again.
env_reset
old_code=0123456789abcdef0123456789abcdef
printf '%s\n' "$old_code" > "$d/data/pair.txt"
touch -t 202001010000 "$d/data/pair.txt"
reset
start_pair
n=0
while :; do
  new=$(cat "$d/data/pair.txt" 2> /dev/null || true)
  if [ -n "$new" ] && [ "$new" != "$old_code" ]; then break; fi
  n=$((n + 1))
  [ "$n" -lt 100 ] || break
  sleep 0.1
done
[ "$new" != "$old_code" ] || fail "an old code was reused"
printf '%s\n' "$new" | grep -Eqx '[0-9a-f]{32}' || fail "the new code is not 32 hex digits"
wait_shown
if grep -Fq "?p=$old_code" "$d/out"; then fail "printed the stale code"; fi
: > "$d/data/pair.txt"
wait "$pid" || fail "the stale-code run exited $?"

# 11. Without qrencode the link and the promise still print, and nothing calls
# qrencode. A PATH of stubs with no qrencode in it, so a qrencode installed on
# the machine running the tests cannot be found.
mkdir -p "$d/min"
for c in sh sed grep tail cat rm mv chmod mktemp date stat od tr head awk sleep jq; do
  p=$(command -v "$c" 2> /dev/null) || continue
  ln -sf "$p" "$d/min/$c"
done
for c in curl systemctl tailscale ip hostname omarchy-notification-send; do
  ln -sf "$d/bin/$c" "$d/min/$c"
done
if [ -e "$d/min/qrencode" ]; then fail "the no-qrencode PATH still has qrencode"; fi
env_reset
reset
if REFLEX_PAIR_TTL=1 PATH="$d/min" "$d/min/sh" "$subject" < /dev/null > "$d/out" 2> "$d/err"; then
  fail "no-qrencode run exited 0"
fi
grep -Fq 'https://box.tail1234.ts.net:8443/?p=' "$d/out" || fail "no link without qrencode"
grep -Fq 'expires in' "$d/out" || fail "no promise without qrencode"
if grep -Fq 'qrencode' "$LOG"; then fail "called qrencode"; fi

# 12. --off removes only the Serve port that proxies to reflexd, and puts the
# bind back on loopback.
ts_up
serve_mine
env_reset
printf 'REFLEX_BIND=0.0.0.0\n' >> "$d/data/reflexd.env"
reset
sh "$subject" --off < /dev/null > "$d/out" 2> "$d/err" || fail "--off exited $?"
grep -Fxq 'tailscale serve --https=8443 off' "$LOG" || fail "did not stop Reflex's own serve port"
grep -Fxq 'REFLEX_BIND=127.0.0.1' "$d/data/reflexd.env" || fail "bind not back on loopback"
grep -Fxq 'systemctl --user restart reflexd.service' "$LOG" || fail "no restart after --off"

# 13. --off with no Reflex handler touches no Serve port at all.
serve_other
reset
sh "$subject" --off < /dev/null > "$d/out" 2> "$d/err" || fail "--off (other handler) exited $?"
[ "$(count '^tailscale serve --https')" = 0 ] || fail "turned off a serve port that is not Reflex's"

# 14. reflexd.env may point the daemon at another data folder (the unit sets
# one, a user may override it): the code goes where reflexd reads pair.txt.
ts_up
serve_mine
env_reset
mkdir -p "$d/elsewhere"
printf 'REFLEX_DATA=%s\n' "$d/elsewhere" >> "$d/data/reflexd.env"
reset
start_pair
n=0
while [ ! -f "$d/elsewhere/pair.txt" ] && [ "$n" -lt 60 ]; do
  sleep 0.1
  n=$((n + 1))
done
[ -f "$d/elsewhere/pair.txt" ] || fail "the code did not go where reflexd reads it"
kill -s TERM "$pid"
wait "$pid" || true
[ ! -f "$d/elsewhere/pair.txt" ] || fail "the code outlived the run in reflexd's folder"

# 15. The token never leaves the env file: not in an argument, the link, the
# code or a notification.
if grep -Fq tok123 "$LOG" "$d/out" "$d/err"; then fail "the token leaked"; fi
if grep -Fq tok123 "$d/data/pair.txt" 2> /dev/null; then fail "the code carries the token"; fi

# 16. install.sh installs it, and says whether a QR comes with it.
grep -Fq 'linux/bin/reflex-pair' linux/install.sh || fail "install.sh does not install reflex-pair"
grep -Fq 'qrencode' linux/install.sh || fail "install.sh says nothing about qrencode"

# 17. It is reachable without knowing the folder: install.sh links it beside
# reflex, and the web Settings row that names it shows only on a Linux hub.
# grep -F reads these lines literally: $share and $bin are install.sh's, not
# ours, so SC2016 (info) is what we mean here.
# shellcheck disable=SC2016
grep -Fq 'ln -sfn "$share/bin/reflex-pair" "$bin/reflex-pair"' linux/install.sh ||
  fail "install.sh does not link reflex-pair into ~/.local/bin"
# shellcheck disable=SC2016
grep -Fq '"$share/web.new/linux-hub.json"' linux/install.sh ||
  fail "install.sh writes no linux-hub.json beside the web UI"
grep -Fq "fetch('/linux-hub.json'" web/app.js || fail "the web UI never reads linux-hub.json"
grep -Fq 'if (linuxHubHere()' web/app.js || fail "no web Settings section is gated on Linux"

# 17b. --no-wait returns immediately, preserves pair.txt, updates remote.json
# to open -> paired when traded, and open -> expired on TTL.
ts_up
serve_mine
env_reset
reset
mkdir -p "$d/web"
REFLEX_WEB="$d/web" REFLEX_PAIR_TTL=10 REFLEX_PAIR_POLL=0.1 \
  sh "$subject" --yes --no-wait < /dev/null > "$d/out" 2> "$d/err" || fail "--no-wait exited $?"
[ -s "$d/data/pair.txt" ] || fail "--no-wait deleted pair.txt on exit"
nw_code=$(cat "$d/data/pair.txt")
grep -Fxq "https://box.tail1234.ts.net:8443/?p=$nw_code" "$d/out" || fail "--no-wait missing pairing URL"
jq -e '.pairing == true and .pairState == "open" and .url == "https://box.tail1234.ts.net:8443"' \
  "$d/data/remote.json" > /dev/null || fail "bad remote.json open state: $(cat "$d/data/remote.json")"
jq -e '.pairing == true and .pairState == "open"' \
  "$d/web/remote.json" > /dev/null || fail "REFLEX_WEB/remote.json not updated on open"
: > "$d/data/pair.txt"
n=0
while [ "$n" -lt 40 ]; do
  if jq -e '.pairing == false and .pairState == "paired"' "$d/data/remote.json" > /dev/null 2>&1; then
    break
  fi
  sleep 0.1
  n=$((n + 1))
done
jq -e '.pairing == false and .pairState == "paired"' "$d/data/remote.json" > /dev/null ||
  fail "watcher did not transition remote.json to paired: $(cat "$d/data/remote.json")"
[ ! -f "$d/data/pair.txt" ] || fail "watcher did not remove empty pair.txt after pairing"

REFLEX_WEB="$d/web" REFLEX_PAIR_TTL=1 REFLEX_PAIR_POLL=0.1 \
  sh "$subject" --yes --no-wait < /dev/null > "$d/out" 2> "$d/err" || fail "--no-wait expiry setup exited $?"
n=0
while [ "$n" -lt 40 ]; do
  if jq -e '.pairing == false and .pairState == "expired"' "$d/data/remote.json" > /dev/null 2>&1; then
    break
  fi
  sleep 0.1
  n=$((n + 1))
done
jq -e '.pairing == false and .pairState == "expired"' "$d/data/remote.json" > /dev/null ||
  fail "watcher did not transition remote.json to expired: $(cat "$d/data/remote.json")"
[ ! -f "$d/data/pair.txt" ] || fail "watcher did not remove expired pair.txt"
REFLEX_WEB="$d/web" sh "$subject" --off < /dev/null > "$d/out" 2> "$d/err" || fail "--off after --no-wait exited $?"
jq -e '.pairing == false and .pairState == "off"' "$d/data/remote.json" > /dev/null ||
  fail "--off did not update remote.json: $(cat "$d/data/remote.json")"

# 18. No Linux-only marker ships in the shared web folder: install.sh writes it.
if [ -e web/linux-hub.json ]; then fail "web/ carries a Linux-only marker into the Mac app"; fi

echo "ok: reflex-pair"
