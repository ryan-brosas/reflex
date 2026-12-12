#!/bin/sh
# Test linux/bin/reflex-machine-add with a fake ssh, hc, systemctl and scan:
# the target reaches ssh as one word, each of ssh's own mistakes gets its plain
# cause and its one command, --help says what the other machine needs first,
# only a ready machine is added, `hc machine add` is the only add, the folder
# scan is started once hc calls it connected (through the unit, else the
# script), a failed add keeps hc's words, and the reflexd token never reaches hc.
set -eu
cd "$(dirname "$0")/../.."
repo=$PWD

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home" LOG="$d/log"
PATH="$d/share/bin:$d/bin:$PATH"
export PATH
mkdir -p "$HOME" "$d/share/bin" "$d/bin"
: > "$LOG"

# install.sh copies the script beside reflex-machines.sh, so the copy is what
# runs here: its own folder is where the fallback scan is looked for.
subject=$d/share/bin/reflex-machine-add
cp "$repo/linux/bin/reflex-machine-add" "$d/share/bin/"
chmod +x "$subject"

cat > "$d/bin/ssh" <<'EOF'
#!/bin/sh
echo "ssh $*" >> "$LOG"
case ${STUB_SSH:-} in
  ready) printf 'os=Linux\narch=x86_64\nherdr-yes\n'; echo 'debug1: Authenticated to box ([10.0.0.2]:22).' >&2 ;;
  nohc) printf 'os=Linux\narch=aarch64\nherdr-no\n' ;;
  arch) printf 'os=Linux\narch=i686\nherdr-no\n' ;;
  hostkey) echo 'Host key verification failed.' >&2; exit 255 ;;
  nokey) echo 'box: Permission denied (publickey).' >&2; exit 255 ;;
  refused) echo 'debug1: Authenticated to box ([10.0.0.2]:22).' >&2; echo 'Connection closed by 10.0.0.2 port 22' >&2; exit 255 ;;
  sshoff) echo 'ssh: connect to host box port 22: Connection refused' >&2; exit 255 ;;
  unreachable) echo 'ssh: Could not resolve hostname box: Name or service not known' >&2; exit 255 ;;
  other) echo 'debug1: Trying private key: /home/u/.ssh/id_ed25519' >&2; echo 'ssh: Broken pipe' >&2; exit 255 ;;
esac
EOF
cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
echo "hc $*" >> "$LOG"
env | grep -q '^REFLEX_TOKEN=' && echo "hc saw the token" >> "$LOG"
# hc calls a machine connected only once its core has dialled it: STUB_LS is
# the first read, STUB_LS2 every read after it (a machine slow to connect).
default='{"machines":[{"name":"box","target":"box","state":"connected"}]}'
case "$*" in
  'machine ls'*)
    if [ -e "${LOG}.ls" ]; then printf '%s\n' "${STUB_LS2:-${STUB_LS:-$default}}"
    else : > "${LOG}.ls"; printf '%s\n' "${STUB_LS:-$default}"; fi ;;
  'machine add'*)
    if [ "${STUB_ADD:-}" = fail ]; then
      echo 'different core answers on that machine' >&2
      exit 1
    fi
    echo '{"machines":[]}' ;;
  *) echo '{"machines":[]}' ;;
esac
EOF
cat > "$d/bin/systemctl" <<'EOF'
#!/bin/sh
echo "systemctl $*" >> "$LOG"
if [ "${STUB_SYSTEMD:-}" = absent ]; then
  echo 'Failed to start reflex-machines.service: Unit reflex-machines.service not found.' >&2
  exit 5
fi
EOF
chmod +x "$d/bin/ssh" "$d/bin/hc" "$d/bin/systemctl"

fail() {
  echo "FAIL: $1"
  echo "--- log"
  cat "$LOG"
  exit 1
}
count() { grep -c "$1" "$LOG" || true; }

# --help says what the other machine needs first: sshd on, this machine's key
# installed once, then add (MachineSteps in MachineSetup.swift:206).
: > "$LOG"
"$subject" --help > "$d/help" 2>&1 || fail "--help exited nonzero: $(cat "$d/help")"
grep -q 'systemctl enable --now sshd' "$d/help" || fail "--help doesn't say to turn sshd on: $(cat "$d/help")"
grep -q 'ssh-copy-id HOST' "$d/help" || fail "--help doesn't say to install the key: $(cat "$d/help")"
grep -q 'reflex machine add HOST' "$d/help" || fail "--help doesn't say to add it: $(cat "$d/help")"
grep -q 'hc keeps a tunnel' "$d/help" || fail "--help doesn't say hc keeps the tunnel: $(cat "$d/help")"
# Every command it prints is spelled the way install.sh exposes it: ~/.local/bin
# holds `reflex`, and the wrapper dispatches `reflex machine add`, so the
# helper's own name is on no PATH (MachineSetup-1.2's exact command).
if grep -q 'reflex-machine-add' "$d/help"; then
  fail "--help prints a command nothing puts on PATH: $(cat "$d/help")"
fi
grep -q '^reflex machine add HOST' "$d/help" || fail "--help's own usage lines aren't the command on PATH: $(cat "$d/help")"
# …and that name is real: install.sh links linux/bin/reflex into ~/.local/bin,
# and that wrapper sends `machine add` here instead of to scripts/reflex.sh
# (and links the helper itself, so the spelled-out command works without it).
grep -q "ln -sfn \"\$share/bin/reflex\" \"\$bin/reflex\"" "$repo/linux/install.sh" ||
  fail "install.sh doesn't put reflex on PATH, so no printed command works"
grep -q "ln -sfn \"\$share/bin/reflex-machine-add\" \"\$bin/reflex-machine-add\"" "$repo/linux/install.sh" ||
  fail "install.sh doesn't link the machine helper by its own name"
grep -q 'reflex-machine-add' "$repo/linux/bin/reflex" ||
  fail "the reflex wrapper doesn't dispatch 'reflex machine add'"

# A machine ssh gets into, with hc on it: added with `hc machine add`, then the
# hourly folder scan is started so its folders reach the Ask bar at once.
: > "$LOG"
STUB_SSH=ready "$subject" box > "$d/out" 2> "$d/err" || fail "ready machine exited nonzero: $(cat "$d/err")"
[ "$(count '^ssh -v -o BatchMode=yes -o ConnectTimeout=10 box ')" = 1 ] ||
  fail "ssh not called once with the target as one word: $(grep '^ssh' "$LOG")"
grep -qx 'hc machine add box --json' "$LOG" || fail "hc machine add was not run with the target: $(grep '^hc' "$LOG")"
grep -q '^systemctl --user start --no-block reflex-machines.service' "$LOG" || fail "the folder scan was not started"
grep -q 'Added box' "$d/out" || fail "no added line: $(cat "$d/out")"

# hc's list says "connecting" first: the scan waits for "connected" instead of
# starting where it would find nothing to scan (a slow link).
rm -f "${LOG}.ls"
: > "$LOG"
if ! STUB_SSH=ready STUB_LS='{"machines":[{"name":"box","state":"connecting"}]}' \
  STUB_LS2='{"machines":[{"name":"box","state":"connected"}]}' \
  "$subject" box > "$d/out" 2> "$d/err"; then
  fail "a machine slow to connect exited nonzero: $(cat "$d/err")"
fi
[ "$(count '^systemctl --user start --no-block')" = 1 ] ||
  fail "the scan was not started once it connected: $(grep '^hc' "$LOG")"
grep -q 'being scanned now' "$d/out" || fail "no word that it is scanned: $(cat "$d/out")"

# One that never connects: said, not waited on, and no scan that finds nothing.
rm -f "${LOG}.ls"
: > "$LOG"
if ! REFLEX_MACHINE_CONNECT_WAIT=1 STUB_SSH=ready \
  STUB_LS='{"machines":[{"name":"box","state":"connecting"}]}' \
  "$subject" box > "$d/out" 2> "$d/err"; then
  fail "a machine hc never reached made the add fail: $(cat "$d/err")"
fi
grep -q 'next hourly scan' "$d/err" || fail "no word about the hourly wait: $(cat "$d/err")"
grep -q 'reflex machine add box' "$d/err" || fail "no command to run again as it is spelled on PATH: $(cat "$d/err")"
[ "$(count '^systemctl')" = 0 ] || fail "scanned a machine hc never reached"

# Signed in, but hc isn't there: not added, and the command that fixes it.
: > "$LOG"
if STUB_SSH=nohc "$subject" box > /dev/null 2> "$d/err"; then fail "machine without hc exited 0"; fi
[ "$(count '^hc machine add')" = 0 ] || fail "machine without hc was added"
[ "$(count '^systemctl')" = 0 ] || fail "scanned after a failed test"
grep -q "hc isn't on it" "$d/err" || fail "no plain cause for missing hc: $(cat "$d/err")"
grep -q 'hc machine add box' "$d/err" || fail "no command for missing hc: $(cat "$d/err")"

# herdr-core has no 32-bit build: said as that, not as a failed add.
if STUB_SSH=arch "$subject" box > /dev/null 2> "$d/err"; then fail "32-bit machine was added"; fi
grep -q 'no build for' "$d/err" || fail "no plain cause for a 32-bit machine: $(cat "$d/err")"
grep -q 'i686' "$d/err" || fail "the processor not named: $(cat "$d/err")"
[ "$(count '^hc machine add')" = 0 ] || fail "32-bit machine was added"

# Each of ssh's own ways of failing, as the cause and the one command
# (MachineSetup.advice): host key, no key, sshd off, only some users,
# unreachable, and anything else in ssh's own words.
set -- \
  'hostkey|hasn.t met that one|ssh box' \
  'nokey|SSH key yet|ssh-copy-id box' \
  'sshoff|Nothing answers SSH|sudo systemctl start sshd' \
  'refused|allows only some users|AllowUsers' \
  'unreachable|Can.t reach it|tailnet' \
  'other|ssh didn.t get through: ssh: Broken pipe|ssh didn.t get through'
for c in "$@"; do
  stub=${c%%|*}
  : > "$LOG"
  if STUB_SSH=$stub "$subject" box > /dev/null 2> "$d/err"; then fail "$stub exited 0"; fi
  [ "$(count '^hc machine add')" = 0 ] || fail "$stub machine was added"
  rest=${c#*|}
  want=${rest%%|*}
  have=${rest#*|}
  grep -q "$want" "$d/err" || fail "no cause for $stub: $(cat "$d/err")"
  grep -q "$have" "$d/err" || fail "no command for $stub: $(cat "$d/err")"
done

# --test only says what it found, and how to add it.
: > "$LOG"
STUB_SSH=ready "$subject" --test box > "$d/out" 2>&1 || fail "--test exited nonzero: $(cat "$d/out")"
[ "$(count '^hc ')" = 0 ] || fail "--test added the machine"
grep -q 'reflex machine add --add box' "$d/out" || fail "--test did not say how to add it: $(cat "$d/out")"

# --add skips the test, and takes user@host as one word.
: > "$LOG"
if ! STUB_SSH=unreachable "$subject" --add me@box > /dev/null; then fail "--add exited nonzero"; fi
[ "$(count '^ssh ')" = 0 ] || fail "--add ran a test"
[ "$(count '^hc machine add me@box --json')" = 1 ] || fail "--add did not add user@host: $(grep '^hc' "$LOG")"

# Nothing that isn't a machine name reaches ssh or hc.
for bad in 'box;touch pwn' "box\$(id)" '-oProxyCommand=sh' 'a b' '@box' 'box@' 'a@b@c' ''; do
  : > "$LOG"
  if "$subject" --add "$bad" > /dev/null 2>&1; then fail "accepted [$bad]"; fi
  [ "$(count '^ssh')" = 0 ] || fail "ran ssh for [$bad]"
  [ "$(count '^hc')" = 0 ] || fail "ran hc for [$bad]"
done

# reflexd's token is not needed for adding, and hc keeps its environment for
# every agent terminal it opens.
: > "$LOG"
if ! REFLEX_TOKEN=tok123 STUB_SSH=ready "$subject" box > /dev/null; then fail "ready machine with a token exited nonzero"; fi
[ "$(count 'hc saw the token')" = 0 ] || fail "hc got the token in its environment"

# hc not adding it: its own words, the command to run in a terminal, no scan.
: > "$LOG"
if STUB_SSH=ready STUB_ADD=fail "$subject" box > /dev/null 2> "$d/err"; then fail "a failed add exited 0"; fi
grep -q 'different core answers on that machine' "$d/err" || fail "hc's words not shown: $(cat "$d/err")"
grep -q 'Run this in a terminal' "$d/err" || fail "no command to run by hand: $(cat "$d/err")"
[ "$(count '^systemctl')" = 0 ] || fail "scanned after a failed add"

# No reflex-machines unit (an old install, or no systemd here): the scan script
# beside it is started instead.
cat > "$d/share/bin/reflex-machines.sh" <<'EOF'
#!/bin/sh
echo "reflex-machines ran $*" >> "$LOG"
EOF
chmod +x "$d/share/bin/reflex-machines.sh"
: > "$LOG"
STUB_SYSTEMD=absent "$subject" --add box > /dev/null || fail "--add with no unit exited nonzero"
grep -q '^systemctl --user start --no-block reflex-machines.service' "$LOG" || fail "the unit was not tried"
i=0
while [ "$(count '^reflex-machines ran')" = 0 ] && [ "$i" -lt 50 ]; do
  sleep 0.1
  i=$((i + 1))
done
[ "$(count '^reflex-machines ran')" != 0 ] || fail "the scan script was not started"

# Neither: the machine's folders wait for the hourly timer, and that is said.
# (A narrow PATH, so a reflex-machines.sh already installed on the machine
# running the tests is not found where an install would have put it.)
rm -f "$d/share/bin/reflex-machines.sh"
: > "$LOG"
if ! env PATH="$d/bin:/usr/bin:/bin" HOME="$HOME" LOG="$LOG" STUB_SYSTEMD=absent \
  "$subject" --add box > /dev/null 2> "$d/err"; then
  fail "--add with no scan script exited nonzero: $(cat "$d/err")"
fi
grep -q 'next hourly scan' "$d/err" || fail "no word about the hourly scan: $(cat "$d/err")"

# No hc here at all: said before anything is dialled.
: > "$LOG"
if env PATH=/usr/bin:/bin HOME="$HOME" LOG="$LOG" "$subject" --add box > /dev/null 2> "$d/err"; then
  fail "added with no hc on PATH"
fi
grep -q "hc (herdr-core) isn't on PATH" "$d/err" || fail "no cause for a missing hc: $(cat "$d/err")"
[ "$(count '^hc')" = 0 ] || fail "ran hc without hc"

echo "ok: reflex-machine-add"
