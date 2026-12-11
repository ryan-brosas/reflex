#!/bin/sh
# Test linux/bin/reflex-attach with fake hyprctl, hc and terminal: it opens
# `hc attach <pane>` in a window of class reflex.<pane>, focuses that window
# on the next click instead of opening another, matches the class exactly,
# opens nothing for a second click while the first window is coming, says so
# for a finished or unknown terminal, and lets no hostile pane id reach hc,
# hyprctl or the terminal.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-attach

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/run"
export LOG="$d/log" CLIENTS="$d/clients" XDG_RUNTIME_DIR="$d/run" REFLEX_ATTACH_WAIT=2
export PATH="$d/bin:$PATH"

cat > "$d/bin/hyprctl" <<'EOF'
#!/bin/sh
if [ "$1" = clients ]; then cat "$CLIENTS"; exit 0; fi
echo "hyprctl $*" >> "$LOG"
EOF
# A terminal that logs its argv, then shows a window of its app id after
# STUB_DELAY seconds, unless STUB_NOWINDOW.
cat > "$d/bin/xdg-terminal-exec" <<'EOF'
#!/bin/sh
echo "term $*" >> "$LOG"
[ -n "${STUB_NOWINDOW:-}" ] && exit 0
sleep "${STUB_DELAY:-0}"
id=$(printf '%s' "$1" | sed 's/^--app-id=//')
jq -c --arg c "$id" '. + [{class: $c, title: "x", address: "0xbeef"}]' "$CLIENTS" > "$CLIENTS.new"
mv "$CLIENTS.new" "$CLIENTS"
EOF
cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
echo "hc $*" >> "$LOG"
case $2 in
  t7 | vps/t7 | w1:p2) printf '{"address":"%s","state":"live"}\n' "$2" ;;
  t9) printf '{"address":"t9","state":"finished","reason":"exited"}\n' ;;
  *) printf '{"error":{"kind":"not_found","message":"no terminal \\"%s\\""}}\n' "$2"; exit 3 ;;
esac
EOF
# shellcheck disable=SC2016 # $* and $LOG expand in the fake, not here
printf '#!/bin/sh\necho "notify $*" >> "$LOG"\n' > "$d/bin/omarchy-notification-send"
chmod +x "$d"/bin/*

fail() { echo "FAIL: $1"; echo "--- log"; cat "$LOG"; echo "--- clients"; cat "$CLIENTS"; exit 1; }
count() { grep -c "$1" "$LOG" || true; }
reset() { : > "$LOG"; printf '%s\n' "${1:-[]}" > "$CLIENTS"; }

# No window: one terminal, class reflex.t7, running hc attach t7; exits 0 once
# the window is there.
reset
"$subject" t7 || fail "open exited $?"
grep -qx 'term --app-id=reflex.t7 --title=t7 -- hc attach t7' "$LOG" || fail "terminal argv"
[ "$(count '^term')" = 1 ] || fail "expected one terminal"
[ "$(count '^hyprctl')" = 0 ] || fail "focused before it opened"

# Its window is open: focus it by address, open nothing.
: > "$LOG"
"$subject" t7 || fail "focus exited $?"
[ "$(count '^term')" = 0 ] || fail "opened a second window"
grep -q '^hyprctl dispatch .*address:0xbeef' "$LOG" || fail "focus by address"
[ "$(count '^hc')" = 0 ] || fail "asked hc for an open window"

# Another machine's terminal: hc attach vps/t7, its own class.
reset
"$subject" vps/t7 || fail "vps exited $?"
grep -qx 'term --app-id=reflex.vps/t7 --title=vps/t7 -- hc attach vps/t7' "$LOG" || fail "vps argv"

# Exact class: t77's window, a window titled reflex.t7, or a plain t7 class
# are not t7's window.
reset '[{"class":"reflex.t77","title":"a","address":"0x1"},{"class":"Alacritty","title":"reflex.t7","address":"0x2"},{"class":"t7","title":"t7","address":"0x3"}]'
"$subject" t7 || fail "exact exited $?"
[ "$(count '^term')" = 1 ] || fail "took another window for t7's"
[ "$(count '^hyprctl')" = 0 ] || fail "focused another window"

# Two clicks while the window is still coming: one window.
reset
STUB_DELAY=1 "$subject" t7 &
first=$!
sleep 0.3
"$subject" t7 || fail "second click exited $?"
wait "$first" || fail "first click exited $?"
[ "$(count '^term')" = 1 ] || fail "double click opened $(count '^term') windows"

# Finished or unknown terminal: a notification, no window, nonzero exit.
reset
if "$subject" t9 2> /dev/null; then fail "finished exited 0"; fi
grep -qx 'notify Reflex t9 has finished' "$LOG" || fail "finished notification"
[ "$(count '^term')" = 0 ] || fail "opened a finished terminal"
reset
if "$subject" t8 2> /dev/null; then fail "unknown exited 0"; fi
grep -qx 'notify Reflex no terminal "t8"' "$LOG" || fail "unknown notification"
[ "$(count '^term')" = 0 ] || fail "opened an unknown terminal"

# The terminal never shows a window: say so after the wait.
reset
if STUB_NOWINDOW=1 REFLEX_ATTACH_WAIT=1 "$subject" t7 2> /dev/null; then fail "no window exited 0"; fi
grep -q '^notify Reflex no terminal window opened for t7' "$LOG" || fail "no-window notification"

# Hostile ids reach nothing: not hc, not hyprctl, not the terminal, not a
# notification.
nl='
'
# shellcheck disable=SC2016 # the $(id) and `id` are the hostile ids, unexpanded
for bad in '' -x --help 'vps/-x' 't7;id' '$(id)' '`id`' 't7 t8' "t7${nl}t8" ../t7 'vps/../t7' 't..7' a/b/c /t7 vps/ .t7 '<b>t7</b>' "$(printf 'x%.0s' $(seq 65))"; do
  reset
  if "$subject" "$bad" 2> /dev/null; then fail "accepted [$bad]"; fi
  [ -s "$LOG" ] && fail "[$bad] reached: $(cat "$LOG")"
done
[ ! -e "$d/run/reflex-attach..lock" ] || fail "lock for a bad id"

# Good ids beyond t7 pass: w1:p2.
reset
"$subject" w1:p2 || fail "w1:p2 exited $?"
grep -qx 'term --app-id=reflex.w1:p2 --title=w1:p2 -- hc attach w1:p2' "$LOG" || fail "w1:p2 argv"

echo "ok: reflex-attach"
