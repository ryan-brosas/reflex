#!/bin/sh
# Test linux/bin/reflex-attach with fake hyprctl, hc and terminal: it opens
# `hc attach <pane>` in a window of class reflex.<pane> through a shim, titles
# that window with the agent's name (the pane when it has none) and keeps the
# pane as the class, so a second click still finds the window, focuses
# that window on the next click instead of opening another, matches the class
# exactly, opens nothing for a second click while the first window is coming,
# keeps the window of a finished terminal on the last screen and the reason it
# ended, says so for
# an unknown terminal, names a stopped or missing herdr-core as such rather
# than blaming the pane, retries an attach herdr refused while a read was in
# flight before calling the pane held, keeps the window of a pane another
# client holds, keeps control characters in a folder name out of the title,
# and lets no hostile pane id reach hc, hyprctl or the terminal.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-attach

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/run"
export LOG="$d/log" CLIENTS="$d/clients" RUNLOG="$d/runlog" XDG_RUNTIME_DIR="$d/run" REFLEX_ATTACH_WAIT=2
# Counts attaches to REFUSE_ONCE's pane, to refuse the first one only.
export REFUSE_ONCE="$d/refuse-once"
# Two hc answers are enough to prove a retry here; the reconnect loop has its
# own test (test-reflex-attach.sh).
export REFLEX_ATTACH_RETRIES=2
export PATH="$d/bin:$PATH"

cat > "$d/bin/hyprctl" <<'EOF'
#!/bin/sh
if [ "$1" = clients ]; then cat "$CLIENTS"; exit 0; fi
printf '%s\n' "hyprctl $*" >> "$LOG"
EOF
# A terminal that logs its argv, then shows a window of its app id after
# STUB_DELAY seconds, unless STUB_NOWINDOW.
cat > "$d/bin/xdg-terminal-exec" <<'EOF'
#!/bin/sh
printf '%s\n' "term $*" >> "$LOG"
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
printf '%s\n' "hc $*" >> "$LOG"
# The screen of a pane is terminal.read (hc read), the only call that answers
# with text; hc get never carries it.
if [ "$1" = read ]; then
  case $2 in
    t5) printf 't5 live screen content\n' ;;
    t9) printf 'the last screen: it said bye\n' ;;
  esac
  exit 0
fi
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
  # A live pane says what herdr-core says about it: the label Reflex started
  # the terminal with, what its program reports, its folder and profile.
  t7) printf '{"address":"t7","state":"live","labels":{"reflex.kind":"pi"},"cwd":"/home/me/w/reflex"}\n' ;;
  t4) printf '{"address":"t4","state":"live","status":{"app":"claude-code","state":"idle"},"foreground":{"cwd":"/home/me/w/reflex","argv":["/usr/bin/claude"]}}\n' ;;
  t5) printf '{"address":"t5","state":"live","foreground":{"cwd":"/home/me/w/reflex","argv":["/bin/zsh"]}}\n' ;;
  vps/t7) printf '{"address":"t7","state":"live","labels":{"reflex.kind":"pi","reflex.profile":"work"},"cwd":"/home/vps/reflex"}\n' ;;
  w1:p2) printf '{"address":"w1:p2","state":"live"}\n' ;;
  t2)
    # A folder name with an escape and a newline in it, written as JSON.
    jq -nc --arg c "$(printf '/home/me/w/re\033flex\nx')" \
      '{address: "t2", state: "live", labels: {"reflex.kind": "pi"}, cwd: $c}' ;;
  t9) printf '{"address":"t9","state":"finished","reason":"exited"}\n' ;;
  t6) printf 'hc: server_not_running: connect: no such file or directory\n' >&2; exit 1 ;;
  *) printf '{"error":{"kind":"not_found","message":"no terminal \\"%s\\""}}\n' "$2"; exit 3 ;;
esac
EOF
# shellcheck disable=SC2016 # $* and $LOG expand in the fake, not here
printf '#!/bin/sh\necho "notify $*" >> "$LOG"\n' > "$d/bin/omarchy-notification-send"
# The web terminal a pane on another machine opens in (reflex-web --pane),
# where typing is predicted before the link's echo returns (OptimisticEcho-1.0).
cat > "$d/bin/reflex-web" <<'EOF'
#!/bin/sh
case ${1:-} in
  --pane)
    [ $# -eq 2 ] || exit 2
    case $2 in *[!A-Za-z0-9._:/-]* | *..*) exit 2 ;; esac
    printf '%s\n' "$2" |
      grep -Eqx '[A-Za-z0-9][A-Za-z0-9._:-]{0,63}(/[A-Za-z0-9][A-Za-z0-9._:-]{0,63})?' || exit 2
    ;;
  *) exit 2 ;;
esac
printf '%s\n' "web $*" >> "$LOG"
if [ -n "${STUB_WEB_BG:-}" ]; then
  sleep 5 >/dev/null 2>&1 &
  printf '%s\n' "$!" > "$STUB_WEB_BG"
fi
EOF
# No `hc attach` process by default: nothing is taken for the pane's window,
# and no leftover is reaped, unless a test says which pid (the walk up /proc is
# tested in test-reflex-attach.sh).
cat > "$d/bin/pgrep" <<'EOF'
#!/bin/sh
case $1 in
  -fx) out=${PGREP_ATTACH:-} ;;
  *) out=${PGREP_SHIM:-} ;;
esac
[ -n "$out" ] || exit 1
printf '%s\n' "$out"
EOF
chmod +x "$d"/bin/*

fail() { echo "FAIL: $1"; echo "--- log"; cat "$LOG"; echo "--- clients"; cat "$CLIENTS"; exit 1; }
count() { grep -c "$1" "$LOG" || true; }
reset() { : > "$LOG"; printf '%s\n' "${1:-[]}" > "$CLIENTS"; }
# A terminal opened for <pane>: the window's class is the pane, its title the
# agent's name (the pane when it has none, or TITLE where the test says so),
# and it runs the attach shim with the pane as its argument.
opened() { # opened PANE [TITLE]
  grep -qF "term --app-id=reflex.$1 --title=${2:-$1} -- sh -c" "$LOG" &&
    grep -q "reflex-attach $1\$" "$LOG"
}

# No window: one terminal, class reflex.t7, titled "pi · reflex" from what herdr
# says about the pane, running the attach shim for t7; exits 0 once the window
# is there.
reset
"$subject" t7 || fail "open exited $?"
opened t7 'pi · reflex' || fail "terminal argv: $(grep '^term' "$LOG")"
[ "$(count '^term')" = 1 ] || fail "expected one terminal"
[ "$(count '^hyprctl')" = 0 ] || fail "focused before it opened"

# Its window is open: focus it by address, open nothing. The title says pi ·
# reflex there, so this is also the class being the key, not the title.
: > "$LOG"
"$subject" t7 || fail "focus exited $?"
[ "$(count '^term')" = 0 ] || fail "opened a second window"
grep -q '^hyprctl dispatch .*address:0xbeef' "$LOG" || fail "focus by address"
[ "$(count '^hc')" = 0 ] || fail "asked hc for an open window"

# A pane on another machine opens no terminal here: it opens in the web
# terminal at that pane, where typing is predicted before the link's echo
# returns it (OptimisticEcho-1.0), so herdr is not asked about it at all.
# A background child spawned by reflex-web (e.g. a browser via xdg-open) must
# not inherit a per-pane flock FD that would block subsequent clicks.
reset
STUB_WEB_BG="$d/web-bg.pid" "$subject" vps/t7 || fail "vps exited $?"
grep -qx 'web --pane vps/t7' "$LOG" || fail "vps did not go to the web terminal: $(grep '^web' "$LOG")"
[ "$(count '^term')" = 0 ] || fail "a local terminal for another machine's pane"
[ "$(count '^hc')" = 0 ] || fail "asked hc for a pane the web terminal serves"
"$subject" vps/t7 || fail "second vps click exited $?"
[ "$(count '^web --pane vps/t7$')" = 2 ] || fail "second vps click was blocked by a held lock"
if [ -s "$d/web-bg.pid" ]; then kill "$(cat "$d/web-bg.pid")" 2> /dev/null || true; fi

# An agent is what its program reports itself as (status.app "claude-code" is
# "claude"): Reflex's label is not the only word for what runs in a pane.
reset
"$subject" t4 || fail "t4 exited $?"
opened t4 'claude · reflex' || fail "reported kind in the title: $(grep '^term' "$LOG")"

# A pane with no agent (its foreground is a shell, nothing reported) is titled
# with its own id, as the Mac falls back to the pane.
reset
"$subject" t5 || fail "t5 exited $?"
opened t5 || fail "a shell pane's title: $(grep '^term' "$LOG")"

# A folder name with an escape and a newline in it stays one plain line: a
# title may not break the window list or reach the terminal as an escape (and
# focus never reads it: it matches the exact class).
reset
"$subject" t2 || fail "control exited $?"
opened t2 'pi · re flex x' || fail "control characters in the title: $(grep '^term' "$LOG")"
if LC_ALL=C grep -q "$(printf '\033')" "$LOG"; then
  fail "an escape reached the terminal: $(grep '^term' "$LOG")"
fi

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

# A finished terminal: the window stays on the reason it ended rather than a
# notification that vanishes, keeps the last screen above it (read with hc
# read, the only call that has one) and never tries to attach what is not there
# (AgentPopout.swift:1556).
reset
: > "$RUNLOG"
STUB_RUN=1 "$subject" t9 || fail "finished exited $?"
grep -qF "term --app-id=reflex.t9 --title=t9 -- sh -c" "$LOG" || fail "finished: no terminal"
grep -q 'reflex-attach t9 exited' "$LOG" || fail "finished: wrong argv:
$(grep '^term' "$LOG")"
grep -q 'the last screen: it said bye' "$RUNLOG" || fail "finished screen:
$(cat "$RUNLOG")"
grep -q 'Session ended: exited' "$RUNLOG" || fail "finished reason:
$(cat "$RUNLOG")"
[ "$(grep -n 'the last screen' "$RUNLOG" | cut -d: -f1)" -lt "$(grep -n 'Session ended' "$RUNLOG" | cut -d: -f1)" ] ||
  fail "the reason came before the screen:
$(cat "$RUNLOG")"
grep -qx 'Press Enter to close.' "$RUNLOG" || fail "finished window did not stay:
$(cat "$RUNLOG")"
[ "$(count 'hc attach t9')" = 0 ] || fail "attached a finished terminal"
[ "$(count '^notify')" = 0 ] || fail "notified instead of showing the window"

# An unknown terminal: a notification, no window, nonzero exit.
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

# A pane another client holds: the window stays, shows the live screen above
# the status banner without clearing to 1 line, and offers the takeover.
reset
: > "$RUNLOG"
STUB_RUN=1 "$subject" t5 || fail "held exited $?"
opened t5 || fail "held: no terminal"
grep -qx 'notify Reflex t5 is open in another window' "$LOG" || fail "held notification:
$(cat "$LOG")"
grep -q 't5 live screen content' "$RUNLOG" || fail "held view did not show screen:
$(cat "$RUNLOG")"
grep -q 'Reflex: t5 is open in another window' "$RUNLOG" || fail "held message in the window:
$(cat "$RUNLOG")"
grep -qx 'Close this window to leave it where it is.' "$RUNLOG" || fail "held window did not stay:
$(cat "$RUNLOG")"
if grep -qF "$(printf '\033[2J')" "$RUNLOG"; then
  fail "held view cleared the screen: $(cat "$RUNLOG")"
fi

# herdr refuses an attach while reflexd reads the screen, and a client that
# just ended may still hold the pane for a moment: the shim asks twice more
# over 0.4 s before calling the pane held (AgentPopout.swift:429-433), so a
# stub that refuses once then accepts attaches and says nothing.
reset
: > "$RUNLOG"
: > "$REFUSE_ONCE"
STUB_RUN=1 "$subject" t4 || fail "retry exited $?"
opened t4 'claude · reflex' || fail "retry: no terminal"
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
