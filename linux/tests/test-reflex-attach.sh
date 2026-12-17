#!/bin/sh
# reflex-attach's core session, deadlines and window supervisor, and
# reflex-core-socket.
#
# The core reflexd watches is the one a bead's terminal talks to: HC_SESSION and
# the core's socket are exported (from reflexd.env, else REFLEX_HC_SESSION, else
# the environment) and HC_TERMINAL_ID is cleared, so a click answers the agent
# reflexd shows and never another core hc would find by itself. Every short hc
# call is given a deadline, so a stuck core cannot hold the click. A stream the core lost is reattached by the window itself,
# quietly, and a window that has run out of retries keeps its last screen and
# says why. A pane that had already finished opens on the screen hc read gives
# it, with the reason. An attach client whose terminal is gone is ended before
# a new window opens, and a window you opened yourself with `hc attach` is
# focused rather than a second one opening. reflex-core-socket resolves the
# socket the way herdr-core does: HC_SOCKET, its config.toml, the runtime dir,
# /run/user/<uid>, the state dir. A pane on another machine opens in
# reflex-web at that pane instead (typing there is predicted before the link's
# echo returns it, OptimisticEcho-1.0); a pane on this machine keeps the local
# terminal.
set -eu
cd "$(dirname "$0")/../.."
# Start without the caller's core: a shell inside an hc terminal has
# HC_SOCKET, HC_SESSION and HC_TERMINAL_ID, which the helpers read first,
# and a CI runner sets XDG_CONFIG_HOME, which would hide each case's
# $HOME/.config/herdr-core/config.toml.
unset HC_SOCKET HC_SESSION HC_TERMINAL_ID REFLEX_HC_SESSION REFLEX_CORE_SOCKET XDG_CONFIG_HOME
attach=$PWD/linux/bin/reflex-attach
socket=$PWD/linux/bin/reflex-core-socket

d=$(mktemp -d)
LOG=$d/log
pids=
cleanup() {
  rm -rf "$d"
  for p in $pids; do kill "$p" 2> /dev/null || true; done
}
trap cleanup EXIT
fail() {
  echo "FAIL: $1" >&2
  echo "--- log" >&2
  cat "$LOG" >&2 2> /dev/null || true
  exit 1
}

# --- reflex-core-socket -----------------------------------------------------

mkdir -p "$d/home/.config/herdr-core" "$d/bare"
printf 'socket = "~/cfg.sock"\n[ui]\nsocket = "/nowhere"\n' > "$d/home/.config/herdr-core/config.toml"

# HC_SOCKET first, whatever the config says.
out=$(HOME="$d/home" HC_SOCKET="$d/env.sock" "$socket")
[ "$out" = "$d/env.sock" ] || fail "HC_SOCKET not used: $out"

# Else the core's own `socket =` at the top of its config: quotes off, a
# leading ~ to your home, and one inside a table is another program's.
out=$(HOME="$d/home" env -u HC_SOCKET XDG_RUNTIME_DIR="$d/run" "$socket")
[ "$out" = "$d/home/cfg.sock" ] || fail "config.toml socket not used: $out"

# Else <runtime dir>/herdr-core/<session>.sock, for the session in HC_SESSION.
out=$(HOME="$d/bare" XDG_RUNTIME_DIR="$d/run" HC_SESSION=work env -u HC_SOCKET "$socket")
[ "$out" = "$d/run/herdr-core/work.sock" ] || fail "runtime dir socket: $out"

# A session named on the line, and the default when nothing names one.
out=$(HOME="$d/bare" XDG_RUNTIME_DIR="$d/run" env -u HC_SOCKET -u HC_SESSION "$socket" spare)
[ "$out" = "$d/run/herdr-core/spare.sock" ] || fail "session argument: $out"

# No runtime dir: /run/user/<uid> when it is there, the way the core falls back.
if [ -d "/run/user/$(id -u)" ]; then
  out=$(HOME="$d/bare" env -u HC_SOCKET -u XDG_RUNTIME_DIR -u HC_SESSION "$socket")
  [ "$out" = "/run/user/$(id -u)/herdr-core/default.sock" ] || fail "/run/user socket: $out"
fi
# The state dir is the core's last fallback, reached only on a machine without
# /run/user/<uid> (a container): not reachable here, so not tested here.

# The two lines install.sh writes into reflexd.env, and the session alone.
out=$(HOME="$d/bare" XDG_RUNTIME_DIR="$d/run" HC_SESSION=work "$socket" --session)
[ "$out" = work ] || fail "--session: $out"
out=$(HOME="$d/bare" XDG_RUNTIME_DIR="$d/run" HC_SESSION=work "$socket" --env)
want=$(printf 'HC_SESSION=work\nREFLEX_CORE_SOCKET=%s/run/herdr-core/work.sock' "$d")
[ "$out" = "$want" ] || fail "--env: $out"

# A session name is never handed to a shell or a path: one that is not a name
# is refused.
if HOME="$d/bare" "$socket" '../x' 2> /dev/null; then fail "took a bad session name"; fi

# --- reflex-attach ----------------------------------------------------------

mkdir -p "$d/bin" "$d/data" "$d/run" "$d/counts"
export LOG="$d/log" CLIENTS="$d/clients" RUNLOG="$d/runlog" COUNTS="$d/counts"
export XDG_RUNTIME_DIR="$d/run" REFLEX_DATA="$d/data" PATH="$d/bin:$PATH" REFLEX_ATTACH_WAIT=2
# Nothing in the runner's environment may stand in for a setting: what hc sees
# is what the script exported.
unset HC_SOCKET HC_SESSION HC_TERMINAL_ID REFLEX_HC_SESSION
printf '[]\n' > "$CLIENTS"
: > "$LOG"
: > "$RUNLOG"

cat > "$d/bin/hyprctl" <<'EOF'
#!/bin/sh
if [ "$1" = clients ]; then cat "$CLIENTS"; exit 0; fi
echo "hyprctl $*" >> "$LOG"
EOF
# A terminal that logs its argv, runs what it was told when STUB_RUN says so,
# then shows its window.
cat > "$d/bin/xdg-terminal-exec" <<'EOF'
#!/bin/sh
echo "term $*" >> "$LOG"
[ -n "${STUB_NOWINDOW:-}" ] && exit 0
id=$(printf '%s' "$1" | sed 's/^--app-id=//')
if [ -n "${STUB_RUN:-}" ]; then shift 3; "$@" >> "$RUNLOG" 2>&1; fi
jq -c --arg c "$id" '. + [{class: $c, title: "x", address: "0xbeef"}]' "$CLIENTS" > "$CLIENTS.new"
mv "$CLIENTS.new" "$CLIENTS"
exit 0
EOF
# hc: what each pane says, and what each attach does. The env it was given is
# logged with every call, since the session and the socket are the point.
cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
echo "hc $*" >> "$LOG"
printf 'hc env session=%s term=%s sock=%s\n' "${HC_SESSION:-<none>}" "${HC_TERMINAL_ID-<unset>}" "${HC_SOCKET-<unset>}" >> "$LOG"
tick() { # tick NAME: how many times this one has been asked
  n=1
  if [ -s "$COUNTS/$1" ]; then
    n=$(cat "$COUNTS/$1")
    n=$((n + 1))
  fi
  printf '%s\n' "$n" > "$COUNTS/$1"
  printf '%s' "$n"
}
if [ "$1" = attach ]; then
  case $2 in
    back2)
      if [ "$(tick attach-back2)" -le 2 ]; then
        printf 'hc: server_not_running: connect: no such file or directory\n' >&2
        exit 1
      fi
      exit 0 ;;
    dead1)
      # Only the last attempt draws: what it leaves on the screen is what the
      # give-up must not wipe.
      if [ "$(tick attach-dead1)" -ge 2 ]; then printf 'the last attempt said this\n'; fi
      printf 'hc: server_not_running: connect: no such file or directory\n' >&2
      exit 1 ;;
    --help) printf 'hc attach [--takeover] PANE\n'; exit 0 ;;
    *) exit 0 ;;
  esac
fi
# The screen of a pane is terminal.read (hc read), the only call that answers
# with text; hc get never carries it.
if [ "$1" = read ]; then
  case $2 in
    fin1) printf 'the last screen: the agent said bye\n' ;;
  esac
  exit 0
fi
case $2 in
  tt1) printf '{"address":"tt1","state":"live","labels":{"reflex.kind":"pi"},"cwd":"/home/me/w/reflex"}\n' ;;
  rem1) printf '{"address":"rem1","state":"live","machine":"vps","labels":{"reflex.kind":"pi"},"cwd":"/srv/app"}\n' ;;
  dead1 | back2) printf '{"address":"%s","state":"live"}\n' "$2" ;;
  fin1) printf '{"address":"fin1","state":"finished","reason":"exited"}\n' ;;
  slow1) sleep "${SLOW_SLEEP:-5}"; printf '{"state":"live"}\n' ;;
  vps/r7) printf '{"address":"r7","state":"live","labels":{"reflex.kind":"pi"}}\n' ;;
  down1)
    if [ -f "$COUNTS/core-recovered" ]; then
      printf '{"address":"down1","state":"live","labels":{"reflex.kind":"pi"},"cwd":"/home/me/w/reflex"}\n'
    else
      printf 'hc: server_not_running: connect: no such file or directory\n' >&2
      exit 1
    fi
    ;;
  *) printf '{"error":{"kind":"not_found","message":"no terminal"}}\n'; exit 3 ;;
esac
EOF
# The processes a test says exist: none by default.
cat > "$d/bin/pgrep" <<'EOF'
#!/bin/sh
case $1 in
  -fx) out=${PGREP_ATTACH:-} ;;
  *) out=${PGREP_SHIM:-} ;;
esac
[ -n "$out" ] || exit 1
printf '%s\n' "$out"
EOF
# shellcheck disable=SC2016 # $* and $LOG expand in the fake, not here
printf '#!/bin/sh\necho "notify $*" >> "$LOG"\n' > "$d/bin/omarchy-notification-send"
# The web terminal a pane on another machine opens in (reflex-web --pane).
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
echo "web $*" >> "$LOG"
EOF
chmod +x "$d"/bin/*

count() { grep -c "$1" "$LOG" || true; }
reset() { : > "$LOG"; : > "$RUNLOG"; printf '[]\n' > "$CLIENTS"; }

# The core reflexd watches: its session and its socket from reflexd.env, and no
# terminal id, even when the caller has one and names another session.
printf 'REFLEX_TOKEN=tok\nHC_SESSION=work\nREFLEX_CORE_SOCKET=%s/run/herdr-core/work.sock\n' "$d" > "$d/data/reflexd.env"
reset
HC_TERMINAL_ID=term9 HC_SESSION=other "$attach" tt1 || fail "session run exited $?"
grep -qx "hc env session=work term=<unset> sock=$d/run/herdr-core/work.sock" "$LOG" || fail "hc env:
$(grep 'hc env' "$LOG")"
[ "$(count '^term ')" = 1 ] || fail "no window for a live pane"

# REFLEX_HC_SESSION names one for a call, over the file's setting. Another
# session is another core, so the file's socket is not handed to hc with it:
# hc works that core's socket out itself.
reset
REFLEX_HC_SESSION=spare HC_SESSION=other "$attach" tt1 || fail "override exited $?"
grep -qx 'hc env session=spare term=<unset> sock=<unset>' "$LOG" || fail "REFLEX_HC_SESSION not used:
$(grep 'hc env' "$LOG")"

# A stuck hc is killed at its deadline and the pane is said to be unreachable,
# instead of the click waiting for as long as the core does. The script asks hc
# three times, 1 s each here, so a killed hc takes about 3 s and one left to
# sleep takes 3 x 5 s. The clock counts whole seconds, which can add 1 to the
# 3, so the bound sits between the two and not at the edge of the first.
if command -v timeout > /dev/null 2>&1; then
  reset
  start=$(date +%s)
  if REFLEX_ATTACH_DEADLINE=1 REFLEX_ATTACH_RETRIES=1 "$attach" slow1 2> /dev/null; then
    fail "a stuck hc exited 0"
  fi
  end=$(date +%s)
  [ $((end - start)) -lt 10 ] || fail "a stuck hc was not killed at its deadline"
  grep -qx 'notify Reflex cannot reach slow1' "$LOG" || fail "stuck hc notification:
$(cat "$LOG")"
  [ "$(count '^term ')" = 0 ] || fail "a window for a pane hc never answered for"
fi

# A pane on another machine opens in the web terminal at that pane, where
# typing is predicted before the echo returns (OptimisticEcho-1.0), not in a
# local terminal that has no echo: no hc call, no window here, and the pane
# handed over as one argv word.
reset
"$attach" vps/r7 || fail "machine pane exited $?"
grep -qx 'web --pane vps/r7' "$LOG" || fail "a machine's pane did not open reflex-web:
$(cat "$LOG")"
[ "$(count '^term ')" = 0 ] || fail "a local terminal for a machine's pane"
[ "$(count '^hc ')" = 0 ] || fail "asked hc for a pane the web terminal serves"
[ "$(count '^notify')" = 0 ] || fail "a machine pane was called unreachable:
$(cat "$LOG")"
[ "$(count '^hyprctl dispatch')" = 0 ] || fail "tried to focus a window for a machine's pane"

# No reflex-web (not installed, not on PATH): said, not a click that does
# nothing.
reset
mv "$d/bin/reflex-web" "$d/bin/reflex-web.off"
if "$attach" vps/r7 2> /dev/null; then fail "no reflex-web exited 0"; fi
grep -qx "notify Reflex reflex-web isn't installed, so vps/r7 has no terminal here" "$LOG" ||
  fail "missing reflex-web:
$(cat "$LOG")"
[ "$(count '^term ')" = 0 ] || fail "a local terminal with no reflex-web"
mv "$d/bin/reflex-web.off" "$d/bin/reflex-web"

# A stream the core lost comes back by itself: hc's "not yet" is retried with
# the screen cleared, quietly, and nothing is said when it works.
reset
STUB_RUN=1 "$attach" back2 || fail "reconnect exited $?"
[ "$(count 'hc attach back2')" = 3 ] || fail "expected three attaches, got $(count 'hc attach back2')"
! grep -q -e 'Reflex:' -e 'Press Enter' -e 'Session ended' "$RUNLOG" ||
  fail "a lost stream said something:
$(cat "$RUNLOG")"

# It gives up after the tries the window was given, and says so instead of
# closing: the last screen and the reason stay readable. The screen is only
# cleared when another attach follows, so the last attempt's output is still
# above the reason that ended the window.
reset
STUB_RUN=1 REFLEX_ATTACH_FAST=1 REFLEX_ATTACH_TRIES=2 "$attach" dead1 || fail "give-up exited $?"
[ "$(count 'hc attach dead1')" = 2 ] || fail "tries: $(count 'hc attach dead1')"
grep -q 'dead1 lost its terminal' "$RUNLOG" || fail "give-up message:
$(cat "$RUNLOG")"
grep -q 'Press Enter to close.' "$RUNLOG" || fail "the give-up window did not stay:
$(cat "$RUNLOG")"
sed -n '/the last attempt said this/,$p' "$RUNLOG" | grep -q 'lost its terminal' ||
  fail "the give-up reason came before the last screen:
$(cat "$RUNLOG")"
if sed -n '/the last attempt said this/,$p' "$RUNLOG" | grep -qF "$(printf '\033[2J')"; then
  fail "the give-up window wiped the last screen:
$(cat "$RUNLOG")"
fi

# A pane that had already finished opens on its last screen, read with the call
# that has one (hc read), with why it ended below it, instead of only a
# notification (AgentPopout.swift:1556).
reset
STUB_RUN=1 "$attach" fin1 || fail "finished pane exited $?"
grep -q 'the last screen: the agent said bye' "$RUNLOG" || fail "the finished window printed no screen:
$(cat "$RUNLOG")"
grep -q 'Session ended: exited' "$RUNLOG" || fail "the finished window says no reason:
$(cat "$RUNLOG")"
grep -qx 'hc read --lines 60 fin1' "$LOG" || fail "the screen was not read with hc read:
$(grep '^hc ' "$LOG")"
grep -q 'Press Enter to close.' "$RUNLOG" || fail "the finished window did not stay:
$(cat "$RUNLOG")"

# A client whose terminal is gone still holds the pane: it is ended before the
# new window opens, as the Mac ends its orphans (AgentPopout.swift:608). The pid
# is a real process; only its parent is the test's (init, in a made-up /proc).
sleep 5 &
orphan=$!
pids="$pids $orphan"
mkdir -p "$d/proc/$orphan"
printf '%s (sleep) S 1 0 0 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 123 0 0\n' "$orphan" > "$d/proc/$orphan/stat"
reset
PGREP_ATTACH="$orphan" REFLEX_ATTACH_PROC="$d/proc" "$attach" tt1 || fail "reap exited $?"
if wait "$orphan"; then fail "an attach client with no window was left holding the pane"; fi
[ "$(count '^term ')" = 1 ] || fail "no window after reaping an orphan"

# A window you opened yourself (`hc attach tt1` in your own terminal) hosts the
# client: that window is focused, and no second one opens.
sleep 5 &
client=$!
pids="$pids $client"
reset
printf '[{"class":"Alacritty","title":"hc attach tt1","address":"0xcafe","pid":%s}]\n' "$$" > "$CLIENTS"
PGREP_ATTACH="$client" "$attach" tt1 || fail "ancestor focus exited $?"
grep -q '^hyprctl dispatch .*address:0xcafe' "$LOG" || fail "did not focus the window hosting the client:
$(cat "$LOG")"
[ "$(count '^hc')" = 0 ] || fail "asked hc about a pane a window already shows"
[ "$(count '^term ')" = 0 ] || fail "opened a second window for a pane one already shows"
kill "$client" 2> /dev/null || true

# Remote pane (.machine != "") defaults REFLEX_ATTACH_REMOTE=1 (tries=230),
# while local panes default to 30, and env override REFLEX_ATTACH_TRIES wins.
cat > "$d/bin/xdg-terminal-exec" <<'EOF'
#!/bin/sh
echo "term $*" >> "$LOG"
printf 'REMOTE=%s TRIES=%s\n' "${REFLEX_ATTACH_REMOTE:-}" "${REFLEX_ATTACH_TRIES:-}" >> "$RUNLOG"
id=$(printf '%s' "$1" | sed 's/^--app-id=//')
jq -c --arg c "$id" '. + [{class: $c, title: "x", address: "0xbeef"}]' "$CLIENTS" > "$CLIENTS.new"
mv "$CLIENTS.new" "$CLIENTS"
exit 0
EOF
chmod +x "$d/bin/xdg-terminal-exec"
reset
"$attach" rem1 || fail "rem1 exited $?"
grep -qx 'REMOTE=1 TRIES=' "$RUNLOG" || fail "rem1 did not set REFLEX_ATTACH_REMOTE=1: $(cat "$RUNLOG")"
reset
"$attach" tt1 || fail "tt1 local exited $?"
grep -qx 'REMOTE=0 TRIES=' "$RUNLOG" || fail "tt1 did not set REFLEX_ATTACH_REMOTE=0: $(cat "$RUNLOG")"

# If hc socket is down on attach, invoke reflex-core-up before failing; if
# reflex-core-up recovers the socket, attach proceeds.
cat > "$d/bin/reflex-core-up" <<EOF
#!/bin/sh
echo "reflex-core-up \$*" >> "\$LOG"
: > "$COUNTS/core-recovered"
exit 0
EOF
chmod +x "$d/bin/reflex-core-up"
reset
rm -f "$COUNTS/core-recovered"
"$attach" down1 || fail "down1 recovery exited $?"
grep -q '^reflex-core-up --force$' "$LOG" || fail "did not invoke reflex-core-up on socket down: $(cat "$LOG")"
[ "$(count '^term ')" = 1 ] || fail "did not open terminal after core recovery"

echo "ok: reflex-attach"
