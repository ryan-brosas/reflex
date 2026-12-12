#!/bin/sh
# Test linux/bin/reflex-web with fake curl and Omarchy launchers: it focuses
# an open window without minting a grant, opens a new one on a single-use
# grant, never puts the token in an argument, and says so when reflexd is down
# or answers with something that isn't a grant.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-web

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data"
export REFLEX_DATA="$d/data" LOG="$d/log"
export PATH="$d/bin:$PATH"
: > "$LOG"
printf '# settings\nREFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"
grant=0123456789abcdef0123456789abcdef

cat > "$d/bin/curl" <<EOF
#!/bin/sh
echo "curl \$* | \$(cat)" >> "\$LOG"
[ -n "\${STUB_DOWN:-}" ] && exit 7
case "\$*" in *auth/grant*) [ -n "\${STUB_REFUSED:-}" ] && exit 22 ;; esac
printf '{"ok":true,"grant":"%s","baseUrl":"https://elsewhere.example"}' "\${STUB_GRANT:-$grant}"
EOF
cat > "$d/bin/omarchy-launch-or-focus" <<'EOF'
#!/bin/sh
echo "focus $*" >> "$LOG"
[ -n "${STUB_OPEN:-}" ] && exit 0
shift 2
exec "$@"
EOF
cat > "$d/bin/omarchy-webapp-window-class" <<'EOF'
#!/bin/sh
echo "chrome-127.0.0.1__-Default"
EOF
for t in omarchy-launch-webapp omarchy-notification-send; do
  # shellcheck disable=SC2016 # $* and $LOG expand in the fake, not here
  printf '#!/bin/sh\necho "%s $*" >> "$LOG"\n' "$t" > "$d/bin/$t"
done
chmod +x "$d"/bin/*

fail() { echo "FAIL: $1"; echo "--- log"; cat "$LOG"; exit 1; }
count() { grep -c "$1" "$LOG" || true; }
reset() { : > "$LOG"; }

# No window yet: launch-or-focus on the web app's class, which reruns it with
# --open; that mints a grant and opens the local URL with it, on this port.
"$subject" || fail "open exited $?"
grep -q "^focus chrome-127.0.0.1__-Default -- $subject --open\$" "$LOG" || fail "focus call"
[ "$(count '^curl')" = 1 ] || fail "expected one grant request"
grep -q '^curl .*http://127.0.0.1:47999/api/auth/grant' "$LOG" || fail "grant url"
grep -q 'X-Reflex-Token: tok123' "$LOG" || fail "token header on stdin"
grep -qx "omarchy-launch-webapp http://127.0.0.1:47999/?g=$grant" "$LOG" || fail "opened url"
grep -v '^curl' "$LOG" | grep -q tok123 && fail "token in an argument"
grep '^curl' "$LOG" | cut -d'|' -f1 | grep -q tok123 && fail "token in curl argv"

# Window already open: focus only, no grant minted.
reset
STUB_OPEN=1 "$subject" || fail "focus exited $?"
[ "$(count '^focus')" = 1 ] || fail "expected a focus call"
[ "$(count '^curl')" = 0 ] || fail "minted a grant for an open window"
[ "$(count '^omarchy-launch-webapp')" = 0 ] || fail "opened a second window"

# reflexd down: one notification, nothing opened, nonzero exit.
reset
if STUB_DOWN=1 "$subject" --open 2>/dev/null; then fail "down exited 0"; fi
[ "$(count '^omarchy-notification-send')" = 1 ] || fail "expected one notification"
grep -q 'not running' "$LOG" || fail "notification text"
[ "$(count '^omarchy-launch-webapp')" = 0 ] || fail "opened with reflexd down"

# Up but refusing the token: says so, not "not running".
reset
if STUB_REFUSED=1 "$subject" --open 2>/dev/null; then fail "refused exited 0"; fi
grep -q 'refused its token' "$LOG" || fail "refused: wrong notification"
! grep -q 'not running' "$LOG" || fail "refused: said not running"
[ "$(count '^omarchy-launch-webapp')" = 0 ] || fail "opened with the token refused"
! grep -q 'omarchy-notification-send.*tok123' "$LOG" || fail "token in the notification"

# Anything but 32 hex digits is refused, never opened.
reset
if STUB_GRANT='abc";rm -rf x;"' "$subject" --open 2>/dev/null; then fail "bad grant exited 0"; fi
[ "$(count '^omarchy-launch-webapp')" = 0 ] || fail "opened a bad grant"

# web/ is shipped to the Mac app as well (scripts/build-app.sh copies it), so
# the Permission Guard's Settings section has to hang off the platform check: a
# Mac that sees it would offer knobs it does not have.
grep -qF 'if (isLinuxHost) h += renderGateSection()' web/app.js || fail "the Permission Guard section is not gated on Linux"
grep -qF "} else if (next === 'settings' && isLinuxHost) {" web/app.js || fail "the Permission Guard is read on every platform"

echo "ok: reflex-web"
