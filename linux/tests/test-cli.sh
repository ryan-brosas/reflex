#!/bin/sh
# Test linux/bin/reflex through a link, as install.sh lays it out: it runs
# the copied scripts/reflex.sh with every argument intact, points it at
# reflexd's data folder (your real home's, also inside a profile), and keeps a
# REFLEX_DATA you set.
#
# Then the shared scripts themselves, called as an agent's shell or a harness
# hook does, with no REFLEX_DATA: they default to reflexd's folder on Linux
# (~/.local/share/reflex), not the Mac's, and `reflex feed` / `reflex post` run
# the local feed socket instead of asking a Reflex that is not on this machine.
set -eu
cd "$(dirname "$0")/../.."
d=$(mktemp -d)
cleanup() {
  if [ -f "$d/pids" ]; then
    while read -r p; do
      kill "$p" 2> /dev/null || true
    done < "$d/pids"
  fi
  rm -rf "$d"
}
trap cleanup EXIT
mkdir -p "$d/share/bin" "$d/share/scripts" "$d/local" "$d/home"
cp linux/bin/reflex "$d/share/bin/reflex"
cat > "$d/share/scripts/reflex.sh" <<'EOF'
#!/bin/sh
echo "data=$REFLEX_DATA"
for a; do echo "arg=$a"; done
EOF
chmod +x "$d/share/scripts/reflex.sh"
ln -s "$d/share/bin/reflex" "$d/local/reflex"

fail() {
  echo "FAIL: $1" >&2
  cat "$d/out" >&2
  exit 1
}

env -u REFLEX_DATA HOME="$d/home" "$d/local/reflex" feed reply f_1 "two words" > "$d/out"
grep -qx "data=$d/home/.local/share/reflex" "$d/out" || fail "wrong data folder"
[ "$(grep -c '^arg=' "$d/out")" = 4 ] || fail "arguments changed"
grep -qx "arg=two words" "$d/out" || fail "argument split"

env -u REFLEX_DATA HOME="$d/home/.reflex/profiles/agy/tom/home" "$d/local/reflex" id > "$d/out"
grep -qx "data=$d/home/.local/share/reflex" "$d/out" || fail "profile home not mapped to your real home"

REFLEX_DATA=/elsewhere HOME="$d/home" "$d/local/reflex" id > "$d/out"
grep -qx "data=/elsewhere" "$d/out" || fail "REFLEX_DATA overridden"

# home, move and on are the shared script's again: they ask this machine's
# Reflex over its bus (ask_home), which linux/bin/reflex-bus answers (see
# test-bus.sh). So each reaches scripts/reflex.sh with its words intact.
env -u REFLEX_DATA HOME="$d/home" "$d/local/reflex" home machines > "$d/out"
grep -qx "data=$d/home/.local/share/reflex" "$d/out" || fail "reflex home did not reach scripts/reflex.sh"
grep -qx "arg=home" "$d/out" || fail "reflex home lost its verb"
grep -qx "arg=machines" "$d/out" || fail "reflex home lost its argument"

env -u REFLEX_DATA HOME="$d/home" "$d/local/reflex" move self --to vps with "two words" > "$d/out"
grep -qx "arg=move" "$d/out" || fail "reflex move lost its verb"
grep -qx "arg=--to" "$d/out" || fail "reflex move lost --to"
grep -qx "arg=vps" "$d/out" || fail "reflex move lost the machine"
grep -qx "arg=two words" "$d/out" || fail "reflex move split an argument"

env -u REFLEX_DATA HOME="$d/home" "$d/local/reflex" on vps fetch /tmp/x > "$d/out"
grep -qx "arg=on" "$d/out" || fail "reflex on lost its verb"
grep -qx "arg=vps" "$d/out" || fail "reflex on lost the machine"
grep -qx "arg=/tmp/x" "$d/out" || fail "reflex on lost the path"

# The shared scripts, called the way an agent's shell or a harness hook calls
# them (no REFLEX_DATA at all), find reflexd on Linux: ~/.local/share/reflex,
# never the Mac's Application Support. With the Mac's folder they saw no
# socket, so post/feed asked a Reflex that is not here and waited 30 s.
if command -v python3 > /dev/null 2>&1; then
  f=$d/f
  mkdir -p "$f/shim" "$f/home/.local/bin" "$f/share/bin" "$f/share/scripts" "$f/local"
  : > "$d/pids"
  # A python3 that only records its arguments: it shows the socket each script
  # would talk to.
  cat > "$f/shim/python3" <<'EOF'
#!/bin/sh
printf '%s\n' "$@" > "$SHIM_OUT"
cat > /dev/null
EOF
  chmod +x "$f/shim/python3"

  SHIM_OUT=$d/out env -u REFLEX_DATA -u REFLEX_FEED_SOCKET HOME="$f/home" PATH="$f/shim:$PATH" \
    sh scripts/reflex-feed.sh feed --json
  grep -qx "$f/home/.local/share/reflex/feed.sock" "$d/out" || fail "feed script's socket"

  SHIM_OUT=$d/out env -u REFLEX_DATA -u REFLEX_GATE_SOCKET HOME="$f/home" PATH="$f/shim:$PATH" \
    sh scripts/reflex-gate.sh log
  grep -qx "$f/home/.local/share/reflex/gate.sock" "$d/out" || fail "gate script's socket"
  grep -qx "$f/home/.local/share/reflex/gate-log.jsonl" "$d/out" || fail "gate script's log"

  SHIM_OUT=$d/out env -u REFLEX_FEED_SOCKET REFLEX_DATA="$f/elsewhere" HOME="$f/home" \
    PATH="$f/shim:$PATH" sh scripts/reflex-feed.sh feed --json
  grep -qx "$f/elsewhere/feed.sock" "$d/out" || fail "the feed script ignored REFLEX_DATA"

  # reflexd's feed socket here, and the CLI as install.sh lays it out:
  # `reflex feed` and `reflex post` exec the local feed script.
  sock=$f/home/.local/share/reflex/feed.sock
  mkdir -p "${sock%/*}"
  python3 - "$sock" <<'EOF' &
import socket, sys, time
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.bind(sys.argv[1])
s.listen(1)
time.sleep(120)
EOF
  printf '%s\n' "$!" >> "$d/pids"
  n=0
  while [ ! -S "$sock" ]; do
    n=$((n + 1))
    [ "$n" -lt 100 ] || fail "the feed socket did not start"
    sleep 0.05
  done

  cp scripts/reflex.sh "$f/share/scripts/reflex.sh"
  chmod +x "$f/share/scripts/reflex.sh"
  cat > "$f/share/scripts/reflex-feed.sh" <<'EOF'
#!/bin/sh
echo "local $*"
EOF
  chmod +x "$f/share/scripts/reflex-feed.sh"
  cp linux/bin/reflex "$f/share/bin/reflex"
  ln -s "$f/share/bin/reflex" "$f/local/reflex"

  env -u REFLEX_DATA -u REFLEX_FEED_SOCKET HOME="$f/home" "$f/local/reflex" feed --json > "$d/out"
  grep -qx 'local feed --json' "$d/out" || fail "reflex feed did not use the local feed socket"
  env -u REFLEX_DATA -u REFLEX_FEED_SOCKET HOME="$f/home" "$f/local/reflex" post title --json > "$d/out"
  grep -qx 'local post title --json' "$d/out" || fail "reflex post did not use the local feed socket"
else
  echo "skip: feed and gate paths (no python3)"
fi

# `reflex machine add` is a machine you reach yourself, added by the script
# beside it (reflex-machine-add); reflex.sh's own machine verbs still go there.
cat > "$d/share/bin/reflex-machine-add" <<'EOF'
#!/bin/sh
echo "add=$*"
EOF
chmod +x "$d/share/bin/reflex-machine-add"
env -u REFLEX_DATA HOME="$d/home" "$d/local/reflex" machine add box > "$d/out"
grep -qx 'add=box' "$d/out" || fail "reflex machine add did not reach reflex-machine-add"
env -u REFLEX_DATA HOME="$d/home" "$d/local/reflex" machine new box > "$d/out"
grep -qx 'arg=machine' "$d/out" || fail "reflex machine new did not reach scripts/reflex.sh"

echo "ok: reflex"
