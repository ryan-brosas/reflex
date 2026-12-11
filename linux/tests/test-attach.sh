#!/bin/sh
# Test linux/bin/reflex-attach with fake hyprctl, hc and terminal: it opens
# `hc attach <pane>` in a window of class reflex.<pane> through a shim, focuses
# that window on the next click instead of opening another, matches the class
# exactly, opens nothing for a second click while the first window is coming,
# says so for a finished or unknown terminal, names a stopped or missing
# herdr-core as such rather than blaming the pane, retries an attach herdr
# refused while a read was in flight before calling the pane held, keeps the
# window of a pane another client holds, and lets no hostile pane id reach hc,
# hyprctl or the terminal.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-attach

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/run"
export LOG="$d/log" CLIENTS="$d/clients" RUNLOG="$d/runlog" XDG_RUNTIME_DIR="$d/run" REFLEX_ATTACH_WAIT=2
# Counts attaches to REFUSE_ONCE's pane, to refuse the first one only.
export REFUSE_ONCE="$d/refuse-once"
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
# STUB_RUN runs what the terminal was told to run, as a real terminal would.
# It runs before the window appears here, so a test never races its output.
if [ -n "${STUB_RUN:-}" ]; then shift 3; "$@" >> "$RUNLOG" 2>&1; fi
jq -c --arg c "$id" '. + [{class: $c, title: "x", address: "0xbeef"}]' "$CLIENTS" > "$CLIENTS.new"
mv "$CLIENTS.new" "$CLIENTS"
exit 0
EOF
cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
echo "hc $*" >> "$LOG"
if [ "$1" = attach ]; then
  case $2 in
    t5) printf 'hc: t5 already has an attached client\n' >&2; exit 1 ;;
    t4)
      # Refused once, as herdr does while a read is in flight, then accepted.
      n=0
      [ -s "$REFUSE_ONCE" ] && n=$(cat "$REFUSE_ONCE")
      n=$((n + 1))
      printf '%s\n' "$n" > "$REFUSE_ONCE"
      if [ "$n" = 1 ]; then printf 'hc: t4 already has an attached client\n' >&2; exit 1; fi
      exit 0 ;;
    --help) printf 'hc attach [--takeover] PANE\n'; exit 0 ;;
    *) exit 0 ;;
  esac
fi
case $2 in
  t4 | t5 | t7 | vps/t7 | w1:p2) printf '{"address":"%s","state":"live"}\n' "$2" ;;
  t9) printf '{"address":"t9","state":"finished","reason":"exited"}\n' ;;
  t6) printf 'hc: server_not_running: connect: no such file or directory\n' >&2; exit 1 ;;
  *) printf '{"error":{"kind":"not_found","message":"no terminal \\"%s\\""}}\n' "$2"; exit 3 ;;
esac
EOF
# shellcheck disable=SC2016 # $* and $LOG expand in the fake, not here
printf '#!/bin/sh\necho "notify $*" >> "$LOG"\n' > "$d/bin/omarchy-notification-send"
chmod +x "$d"/bin/*

fail() { echo "FAIL: $1"; echo "--- log"; cat "$LOG"; echo "--- clients"; cat "$CLIENTS"; exit 1; }
count() { grep -c "$1" "$LOG" || true; }
reset() { : > "$LOG"; printf '%s\n' "${1:-[]}" > "$CLIENTS"; }
# A terminal opened for <pane>: the window's class and title are the pane, and
# it runs the attach shim with the pane as its argument.
opened() { # opened PANE
  grep -q "^term --app-id=reflex\.$1 --title=$1 -- sh -c " "$LOG" &&
    grep -q "reflex-attach $1\$" "$LOG"
}

# No window: one terminal, class reflex.t7, running the attach shim for t7;
# exits 0 once the window is there.
reset
"$subject" t7 || fail "open exited $?"
opened t7 || fail "terminal argv"
[ "$(count '^term')" = 1 ] || fail "expected one terminal"
[ "$(count '^hyprctl')" = 0 ] || fail "focused before it opened"

# Its window is open: focus it by address, open nothing.
: > "$LOG"
"$subject" t7 || fail "focus exited $?"
[ "$(count '^term')" = 0 ] || fail "opened a second window"
grep -q '^hyprctl dispatch .*address:0xbeef' "$LOG" || fail "focus by address"
[ "$(count '^hc')" = 0 ] || fail "asked hc for an open window"

# Another machine's terminal: its own class, its own shim argument.
reset
"$subject" vps/t7 || fail "vps exited $?"
opened vps/t7 || fail "vps argv"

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

# herdr-core down: hc says server_not_running on stderr and nothing on stdout.
# That names the core, not the pane (CoreLink.swift), and opens no window.
reset
if "$subject" t6 2> /dev/null; then fail "core down exited 0"; fi
grep -qx "notify Reflex herdr-core isn't running or isn't installed" "$LOG" || fail "core-down notification"
[ "$(count '^term')" = 0 ] || fail "opened a terminal with the core down"

# hc not installed at all: the same word, not "cannot reach t7".
mkdir -p "$d/nohc"
for x in hyprctl xdg-terminal-exec omarchy-notification-send; do ln -s "$d/bin/$x" "$d/nohc/$x"; done
reset
if PATH="$d/nohc:/usr/bin:/bin" "$subject" t7 2> /dev/null; then fail "no hc exited 0"; fi
grep -qx "notify Reflex herdr-core isn't running or isn't installed" "$LOG" || fail "no-hc notification:
$(cat "$LOG")"
[ "$(count '^term')" = 0 ] || fail "opened a terminal without hc"

# A pane another client holds: the window stays, says so, and offers the
# takeover; it does not close with hc's error (AgentPopout.swift:411).
reset
: > "$RUNLOG"
STUB_RUN=1 "$subject" t5 || fail "held exited $?"
opened t5 || fail "held: no terminal"
grep -qx 'notify Reflex t5 is open in another window' "$LOG" || fail "held notification:
$(cat "$LOG")"
grep -q 'Reflex: t5 is open in another window' "$RUNLOG" || fail "held message in the window:
$(cat "$RUNLOG")"
grep -qx 'Close this window to leave it where it is.' "$RUNLOG" || fail "held window did not stay:
$(cat "$RUNLOG")"

# herdr refuses an attach while reflexd reads the screen, and a client that
# just ended may still hold the pane for a moment: the shim asks twice more
# over 0.4 s before calling the pane held (AgentPopout.swift:429-433), so a
# stub that refuses once then accepts attaches and says nothing.
reset
: > "$RUNLOG"
: > "$REFUSE_ONCE"
STUB_RUN=1 "$subject" t4 || fail "retry exited $?"
opened t4 || fail "retry: no terminal"
! grep -qx 'notify Reflex t4 is open in another window' "$LOG" || fail "a retried attach was called held:
$(cat "$LOG")"
[ ! -s "$RUNLOG" ] || fail "a retried attach said something:
$(cat "$RUNLOG")"
[ "$(count 'hc attach t4')" = 2 ] || fail "expected the refused attach retried once:
$(cat "$LOG")"

# A pane that attaches normally says nothing: hc's stderr is not swallowed for
# no reason.
reset
: > "$RUNLOG"
STUB_RUN=1 "$subject" t7 || fail "plain attach exited $?"
[ ! -s "$RUNLOG" ] || fail "a good attach said something:
$(cat "$RUNLOG")"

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
opened w1:p2 || fail "w1:p2 argv"

echo "ok: reflex-attach"
