#!/bin/sh
# Test linux/bin/reflex through a link, as install.sh lays it out: it runs
# the copied scripts/reflex.sh with every argument intact, points it at
# reflexd's data folder (your real home's, also inside a profile), and keeps a
# REFLEX_DATA you set.
set -eu
cd "$(dirname "$0")/../.."
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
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

# home, move and on ask the Reflex that moved the session, which nothing on
# Linux answers (on is the same ask aimed at one machine: reflex.sh dispatches
# it to `home --on`): they fail at once and say so, instead of waiting.
for v in home move on; do
  if env -u REFLEX_DATA HOME="$d/home" "$d/local/reflex" "$v" self > "$d/out" 2>&1; then
    fail "reflex $v exited 0"
  fi
  grep -q 'not available on Linux yet' "$d/out" || fail "reflex $v did not say it is not here yet"
  ! grep -q '^data=\|^arg=' "$d/out" || fail "reflex $v reached scripts/reflex.sh"
done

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
