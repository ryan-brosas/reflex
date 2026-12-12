#!/bin/sh
# Test linux/bin/reflex-machines-tunnel with a fake herdr and ssh: one ssh per
# enabled herdr machine with the Mac's options, the key each machine gets (long
# labels, clashes, the socket path limit), machines/list holding a machine for
# the grace after its tunnel dropped, the 0700 folder and umask, the sweep of a
# tunnel left behind, and the cleanup on exit.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-machines-tunnel

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
mkdir -p "$d/bin" "$d/data" "$HOME"
export REFLEX_DATA="$d/data" LOG="$d/log" PATH="$d/bin:$PATH"
# A shell with reflexd's token set (as one that loaded reflexd.env has) would
# hand it to the test's own ssh below and fail the check for the helper.
unset REFLEX_TOKEN
: > "$LOG"
# reflexd's token has no business on another machine: the helper is started
# with one (`REFLEX_TOKEN=tok123 "$subject"`, as a token in reflexd's own
# environment would be) and must not hand it to ssh. Nothing else here gets
# one, so the test's own ssh (a tunnel left behind, below) starts as a real
# one does: without it.
# One tick a second, so the test does not wait 10 s a state.
export REFLEX_TUNNEL_TICK=1
# The helper's own lock, in the test's own runtime directory.
mkdir -p "$d/run"
XDG_RUNTIME_DIR=$d/run
export XDG_RUNTIME_DIR

# Each run says which machines herdr has; $d/down makes herdr fail.
cat > "$d/machines.json" <<'JSON'
[
  {"id": "vps-id", "label": "Work Bench", "target": "me@vps", "session": "default", "enabled": true},
  {"id": "box-id", "label": "box", "target": "me@box", "session": "main", "enabled": true},
  {"id": "off-id", "label": "off", "target": "me@off", "session": "", "enabled": false},
  {"id": "dup-id", "label": "Work Bench", "target": "me@dup", "session": "", "enabled": true},
  {"id": "drop-id", "label": "drop", "target": "me@drop", "session": "", "enabled": true}
]
JSON

cat > "$d/bin/herdr" <<EOF
#!/bin/sh
printf 'herdr %s\n' "\$*" >> "$LOG"
case "\$*" in
  'machine list --json')
    [ -f "$d/down" ] && exit 1
    cat "$d/machines.json"
    ;;
esac
EOF

# Logs what it was given, and answers a probe with a socket pair. A tunnel to
# me@drop dies at once, so a machine that lost its tunnel can be checked; a
# tunnel that stays up loops, so its pid is this script's own.
cat > "$d/bin/ssh" <<EOF
#!/bin/sh
umask >> "$d/umask"
printf 'ssh %s\n' "\$*" >> "$LOG"
env | grep -q '^REFLEX_TOKEN=' && echo 'ssh saw token' >> "$LOG"
last=
for arg in "\$@"; do last=\$arg; done
case "\$*" in
  *"status server --json"*)
    printf '{"socket":"/run/user/1000/herdr.sock"}\n'
    exit 0
    ;;
esac
case \$last in
  me@drop) exit 1 ;;
esac
while :; do sleep 1; done
EOF
chmod +x "$d/bin/herdr" "$d/bin/ssh"

fail() {
  echo "FAIL: $1" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  exit 1
}
# A pid that is alive and not a zombie, as the helper reads a process.
running() {
  case "$(ps -o stat= -p "$1" 2> /dev/null)" in
    '' | Z*) return 1 ;;
  esac
  return 0
}
# Wait for a file to hold a line, up to ~10 s.
waitfor() {
  i=0
  while [ ! -s "$1" ] && [ "$i" -lt 100 ]; do
    i=$((i + 1))
    sleep 0.1
  done
  [ -s "$1" ]
}

# A tunnel a crashed helper left behind: it forwards into machines/ and is
# nobody's child any more.
"$d/bin/ssh" -N -o BatchMode=yes -L "$d/data/machines/old.sock:/run/user/1000/herdr.sock" me@old &
leftover=$!
sleep 0.2
# Only what the helper itself runs is read below.
: > "$d/umask"

REFLEX_TOKEN=tok123 "$subject" 2> "$d/err" &
pid=$!
list=$d/data/machines/list
waitfor "$list" || fail "no machines/list: $(cat "$d/err")"

# The machines with a tunnel: each enabled one, by its key (lowercased, spaces
# and the rest as '-', 20 at most, -xxxx on a clash). The disabled one is not
# there, and one that just lost its tunnel is still held for the grace.
want=$(printf 'box\ndrop\nwork-bench\nwork-bench-dup-')
[ "$(cat "$list")" = "$want" ] || fail "list was:
$(cat "$list")"
# The leftover from before is gone.
running "$leftover" && fail "a tunnel left behind was not swept"

# One ssh per machine, with the Mac's options: its own socket pair into
# machines/, no control connection, and sockets only you can open.
grep -qF -- "-L $d/data/machines/work-bench.sock:/run/user/1000/herdr.sock" "$LOG" || fail "no API forward"
grep -qF -- "-L $d/data/machines/work-bench-client.sock:/run/user/1000/herdr-client.sock" "$LOG" ||
  fail "no client forward"
for opt in '-N' 'BatchMode=yes' 'ExitOnForwardFailure=yes' 'StreamLocalBindUnlink=yes' \
  'StreamLocalBindMask=0177' 'ControlMaster=no' 'ControlPath=none'; do
  grep -qF -- "$opt" "$LOG" || fail "ssh was not given $opt"
done
[ "$(sort -u "$d/umask")" = "0077" ] || fail "ssh ran with umask $(sort -u "$d/umask"): the sockets are not private"
[ "$(stat -c %a "$d/data/machines")" = 700 ] || fail "machines/ is $(stat -c %a "$d/data/machines"), not 700"

# The machine's own herdr says where its socket is: the session is only passed
# when herdr has one that is not the default, and it is quoted on that machine.
grep -qF -- 'me@box' "$LOG" || fail "box was never reached over ssh"
grep -qF -- "me@box PATH=" "$LOG" || fail "no herdr status probe on box"
grep -qF -- "--session 'main'" "$LOG" || fail "box's session was not passed"
if grep -F -- 'me@vps' "$LOG" | grep -qF -- '--session'; then fail "a default session was passed"; fi

# reflexd's token never reaches ssh.
grep -q 'ssh saw token' "$LOG" && fail "ssh was given REFLEX_TOKEN"

# herdr not answering (a core that stopped, a herdr being upgraded): the
# tunnels it has are kept, and the list with them.
: > "$d/down"
sleep 2.5
[ "$(cat "$list")" = "$want" ] || fail "herdr down changed the list:
$(cat "$list")"
if ! grep -q "keeping the tunnels it has" "$d/err"; then fail "herdr down said nothing"; fi
rm -f "$d/down"

# A helper that ends leaves no socket, no list naming a machine, and no tunnel.
kill "$pid" 2> /dev/null || true
wait "$pid" 2> /dev/null || true
[ -f "$list" ] || fail "the list went with the helper"
[ -s "$list" ] && fail "the list still names machines:
$(cat "$list")"
if [ -n "$(ls "$d/data/machines"/*.sock 2> /dev/null)" ]; then fail "a socket outlived the helper"; fi
[ ! -e "$d/data/machines/.tunnels" ] || fail "the tunnels' own records outlived the helper"
# Nothing still forwards into this machines/ folder: pgrep reads the same command
# lines without shelling out to grep on ps output.
command -v pgrep > /dev/null 2>&1 || fail "pgrep is needed to look for a tunnel left behind"
left=$(pgrep -f -d ' ' "$d/data/machines/" 2> /dev/null || true)
[ -z "$left" ] || fail "a tunnel outlived the helper: $left"

# A label whose socket path is too long for a unix socket is reported in words
# and not retried every tick, as Machines.open has it.
longpart=$(awk 'BEGIN { for (i = 0; i < 70; i++) printf "d" }')
cat > "$d/machines.json" <<'JSON'
[{"id": "far-id", "label": "far", "target": "me@far", "session": "", "enabled": true}]
JSON
: > "$LOG"
REFLEX_DATA="$d/$longpart" REFLEX_TOKEN=tok123 "$subject" 2> "$d/err2" &
pid2=$!
i=0
until grep -q 'too long for a socket path' "$d/err2" || [ "$i" -gt 100 ]; do
  i=$((i + 1))
  sleep 0.1
done
kill "$pid2" 2> /dev/null || true
wait "$pid2" 2> /dev/null || true
grep -qF -- 'far: its name is too long for a socket path; rename it in herdr' "$d/err2" ||
  fail "a too-long socket path was not said in words:
$(cat "$d/err2")"
if grep -qF -- ' -L ' "$LOG"; then fail "a tunnel was opened for a path that cannot hold one"; fi
[ -s "$d/$longpart/machines/list" ] && fail "a machine that cannot have a socket was listed"

# The units: 15 minutes after login, and 15 minutes apart, and a service that
# runs the helper that was installed.
grep -qx 'OnStartupSec=2min' linux/systemd/reflex-machines.timer || fail "timer lost its startup run"
grep -qx 'OnUnitActiveSec=15min' linux/systemd/reflex-machines.timer || fail "timer is not 15 minutes"
grep -qx 'ExecStart=%h/.local/share/reflex/bin/reflex-machines-tunnel' \
  linux/systemd/reflex-machines-tunnel.service || fail "the tunnel unit starts something else"
grep -q 'reflex-machines-tunnel' linux/install.sh || fail "install.sh does not ship the tunnel helper"

echo "ok: reflex-machines-tunnel"
