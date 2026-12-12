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

# `reflex keys install` on Linux (Boat-1.9, the Mac's Boat.installKeys): the
# binary linux/install.sh built and linked into ~/.local/bin, and its service
# started. This used to die with "a Mac's" on Linux, so no login holder ran.
kk=$d/keys
mkdir -p "$kk/home/.local/bin" "$kk/share/bin" "$kk/share/scripts" "$kk/local" "$kk/shim"
printf '#!/bin/sh\necho Linux\n' > "$kk/shim/uname"
cat > "$kk/shim/systemctl" <<'EOF'
#!/bin/sh
if [ "$*" != "--user enable --now reflex-keys.service" ]; then
  echo "unexpected systemctl args: $*" >&2
  exit 2
fi
if [ "${SHIM_SYSCTL_FAIL:-0}" = 1 ]; then
  echo "Failed to enable unit" >&2
  exit 1
fi
printf 'systemctl %s\n' "$*" >> "$SHIM_LOG"
EOF
chmod +x "$kk/shim/uname" "$kk/shim/systemctl"
cat > "$kk/share/bin/reflex-keys" <<'EOF'
#!/bin/sh
echo "reflex-keys $*"
EOF
chmod +x "$kk/share/bin/reflex-keys"
cp scripts/reflex.sh "$kk/share/scripts/reflex.sh"
cp linux/bin/reflex "$kk/share/bin/reflex"
chmod +x "$kk/share/bin/reflex"
ln -s "$kk/share/bin/reflex" "$kk/local/reflex"

# 1. Normal install via linux/bin/reflex wrapper: links ~/.local/bin/reflex-keys and enables service.
: > "$d/sysctl"
SHIM_LOG="$d/sysctl" env -u REFLEX_DATA HOME="$kk/home" PATH="$kk/shim:$PATH" \
  "$kk/local/reflex" keys install > "$d/out" 2>&1 ||
  fail "reflex keys install failed on Linux: $(cat "$d/out")"
grep -qx 'systemctl --user enable --now reflex-keys.service' "$d/sysctl" ||
  fail "reflex keys install did not start reflex-keys.service"
[ -L "$kk/home/.local/bin/reflex-keys" ] ||
  fail "reflex keys install did not link reflex-keys into ~/.local/bin"
[ "$(readlink "$kk/home/.local/bin/reflex-keys")" = "$(cd "$kk/share/bin" && pwd -P)/reflex-keys" ] ||
  fail "reflex keys install linked something else"
grep -q 'running as reflex-keys.service' "$d/out" || fail "reflex keys install never said what runs it"

# 2. Existing non-link ~/.local/bin/reflex-keys stays intact while service still enables.
rm -f "$kk/home/.local/bin/reflex-keys"
printf '#!/bin/sh\n# custom\n' > "$kk/home/.local/bin/reflex-keys"
chmod +x "$kk/home/.local/bin/reflex-keys"
: > "$d/sysctl"
SHIM_LOG="$d/sysctl" env -u REFLEX_DATA HOME="$kk/home" PATH="$kk/shim:$PATH" \
  "$kk/local/reflex" keys install > "$d/out" 2>&1 ||
  fail "reflex keys install failed with custom binary: $(cat "$d/out")"
[ ! -L "$kk/home/.local/bin/reflex-keys" ] || fail "reflex keys install replaced custom ~/.local/bin/reflex-keys"
grep -q '# custom' "$kk/home/.local/bin/reflex-keys" || fail "reflex keys install overwrote custom ~/.local/bin/reflex-keys"
grep -qx 'systemctl --user enable --now reflex-keys.service' "$d/sysctl" ||
  fail "reflex keys install did not enable service with custom binary"

# 3. Only ~/.local/bin/reflex-keys present (no share/bin/reflex-keys): no self-link failure.
rm -f "$kk/share/bin/reflex-keys"
: > "$d/sysctl"
SHIM_LOG="$d/sysctl" env -u REFLEX_DATA HOME="$kk/home" PATH="$kk/shim:$PATH" \
  "$kk/local/reflex" keys install > "$d/out" 2>&1 ||
  fail "reflex keys install failed when only ~/.local/bin/reflex-keys exists: $(cat "$d/out")"
grep -q '# custom' "$kk/home/.local/bin/reflex-keys" || fail "reflex keys install touched ~/.local/bin/reflex-keys during fallback"
grep -qx 'systemctl --user enable --now reflex-keys.service' "$d/sysctl" ||
  fail "reflex keys install did not enable service during fallback"

# 4. No reflex-keys anywhere: dies cleanly without calling systemctl.
rm -f "$kk/home/.local/bin/reflex-keys"
: > "$d/sysctl"
if SHIM_LOG="$d/sysctl" env -u REFLEX_DATA HOME="$kk/home" PATH="$kk/shim:$PATH" \
  "$kk/local/reflex" keys install > "$d/out" 2>&1; then
  fail "reflex keys install succeeded with no binary"
fi
[ ! -s "$d/sysctl" ] || fail "reflex keys install called systemctl with no binary"

# 5. systemctl failure propagates as non-zero exit.
cat > "$kk/share/bin/reflex-keys" <<'EOF'
#!/bin/sh
echo "reflex-keys $*"
EOF
chmod +x "$kk/share/bin/reflex-keys"
if SHIM_LOG="$d/sysctl" SHIM_SYSCTL_FAIL=1 env -u REFLEX_DATA HOME="$kk/home" PATH="$kk/shim:$PATH" \
  "$kk/local/reflex" keys install > "$d/out" 2>&1; then
  fail "reflex keys install succeeded when systemctl failed"
fi

# 6. `reflex keys status` finds $share/bin/reflex-keys via keys_bin even when not on PATH.
rm -f "$kk/home/.local/bin/reflex-keys"
env -u REFLEX_DATA HOME="$kk/home" PATH="$kk/shim:/usr/bin:/bin" \
  "$kk/local/reflex" keys status > "$d/out" 2>&1 ||
  fail "reflex keys status failed via keys_bin: $(cat "$d/out")"
grep -qx 'reflex-keys status' "$d/out" || fail "reflex keys status did not run share/bin/reflex-keys"

echo "ok: reflex"
