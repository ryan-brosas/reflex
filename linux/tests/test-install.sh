#!/bin/sh
# Test linux/install.sh's install list and Alacritty hints configuration:
# every helper in linux/bin is copied to ~/.local/share/reflex/bin, every bare
# command the web Settings prints is linked into ~/.local/bin, and
# --configure-alacritty-hints writes valid TOML into a temp alacritty.toml
# (idempotent on rerun, skipped when hints already exist, version-gated).
set -eu
cd "$(dirname "$0")/../.."
fail() {
  echo "FAIL: $1" >&2
  exit 1
}

[ -f linux/install.sh ] || fail "no linux/install.sh"
[ -d linux/bin ] || fail "no linux/bin"

# Everything in linux/bin is a command install.sh puts on the machine. The one
# exception runs from the checkout: install.sh calls it from $repo to copy the
# rail into the shell, so it is never in $share/bin and never on PATH.
for f in linux/bin/*; do
  cmd=${f##*/}
  case $cmd in
    reflex-rail-sync) continue ;;
  esac
  grep -q "linux/bin/$cmd\"" linux/install.sh ||
    fail "linux/bin/$cmd is never installed: an installed machine has no such command"
done

# The bare name has to answer too, since that is what the web Settings prints.
for cmd in reflex-remote reflex-roots; do
  grep -q "ln -sfn \"\$share/bin/$cmd\" \"\$bin/$cmd\"" linux/install.sh ||
    fail "$cmd is not linked into ~/.local/bin, so the bare command the web Settings prints is not found"
done

# The web Settings reads these out of the folder reflexd serves. These files sit
# beside reflexd.env, so install.sh links them into web/ after it recopies it:
# without the links an update hides their rows.
for f in awake remote setup; do
  grep -q "ln -sfn \.\./$f\.json \"\$share/web/$f\.json\"" linux/install.sh ||
    fail "web/$f.json is not linked into the served web folder: an update that recopies web/ hides its rows"
done

# One run at install writes the Remote Access and setup states, so the rows are
# there on the first page load instead of only after you happen to run the helper.
grep -q "\"\$bin/reflex-remote\" status" linux/install.sh ||
  fail "install.sh never runs reflex-remote, so its rows wait for you to run it"
grep -q "\"\$share/bin/reflex-roots\" --refresh" linux/install.sh ||
  fail "install.sh never refreshes setup.json, so the Setup/Roots state waits for a manual run"

# Real multi-run install.sh verification in a staged temp repo: REFLEX_ROOTS set
# on a rerun rewrites REFLEX_ROOTS in reflexd.env at mode 0600, keeps the token,
# links setup.json into web/, and updates setup.json; a subsequent rerun without
# REFLEX_ROOTS preserves the explicit roots.
command -v jq >/dev/null 2>&1 || {
  echo "ok: install (static only; no jq)"
  exit 0
}

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/repo/build" "$d/repo/daemon" "$d/home" "$d/bin" "$d/sys" "$d/src" "$d/work"
cp -R linux scripts web integrations "$d/repo/"
printf '#!/bin/sh\nexit 0\n' >"$d/repo/build/reflexd-linux-x64"
chmod 755 "$d/repo/build/reflexd-linux-x64"

for t in sh bash sed grep awk tail head cut tr jq mktemp install cp mv rm mkdir ln chmod stat cat date id getent sleep dirname readlink uname od python3; do
  p=$(command -v "$t" 2>/dev/null || true)
  case $p in
    /*) ln -s "$p" "$d/sys/$t" ;;
  esac
done

printf '#!/bin/sh\nexit 0\n' >"$d/bin/bun"
printf '#!/bin/sh\nexit 0\n' >"$d/bin/hc"
printf '#!/bin/sh\nprintf "jev-fabric 0.11.2\\n"\n' >"$d/bin/jev-fabric"
printf '#!/bin/sh\nexit 0\n' >"$d/bin/systemctl"
cat >"$d/bin/curl" <<'EOF'
#!/bin/sh
case " $* " in
  *"/api/health"*) exit 0 ;;
esac
exit 0
EOF
chmod 755 "$d"/bin/*

run_install() {
  env -i HOME="$d/home" USER=tester PATH="$d/bin:$d/sys" "$@" \
    sh "$d/repo/linux/install.sh" </dev/null >"$d/out" 2>&1 ||
    fail "staged install.sh failed: $(cat "$d/out")"
}

envfile="$d/home/.local/share/reflex/reflexd.env"
setupjson="$d/home/.local/share/reflex/setup.json"
websetup="$d/home/.local/share/reflex/web/setup.json"

# Run 1: initial install defaults to REFLEX_ROOTS=auto.
run_install
[ -f "$envfile" ] || fail "install.sh did not create reflexd.env"
[ "$(stat -c %a "$envfile")" = 600 ] || fail "reflexd.env mode is not 600"
grep -qFx 'REFLEX_ROOTS=auto' "$envfile" || fail "initial install did not write REFLEX_ROOTS=auto"
token1=$(sed -n 's/^REFLEX_TOKEN=//p' "$envfile" | tail -n 1)
[ -n "$token1" ] || fail "initial install wrote empty REFLEX_TOKEN"
[ -L "$websetup" ] || fail "web/setup.json symlink missing"
[ "$(readlink "$websetup")" = "../setup.json" ] || fail "web/setup.json symlink target mismatch"
[ "$(jq -r '.rootsMode' "$setupjson")" = "auto" ] || fail "setup.json rootsMode not auto on Run 1"

# Run 2: rerun with REFLEX_ROOTS explicitly set rewrites REFLEX_ROOTS and keeps token & 0600.
run_install REFLEX_ROOTS="$d/src:$d/work"
[ "$(stat -c %a "$envfile")" = 600 ] || fail "reflexd.env mode changed after rerun"
grep -qFx "REFLEX_ROOTS=$d/src:$d/work" "$envfile" || fail "rerun ignored REFLEX_ROOTS"
token2=$(sed -n 's/^REFLEX_TOKEN=//p' "$envfile" | tail -n 1)
[ "$token1" = "$token2" ] || fail "rerun rotated REFLEX_TOKEN"
[ "$(jq -r '.rootsMode' "$setupjson")" = "explicit" ] || fail "setup.json rootsMode not explicit on Run 2"
[ "$(jq -c '.roots' "$setupjson")" = "[\"$d/src\",\"$d/work\"]" ] || fail "setup.json roots mismatch on Run 2"

# Run 3: rerun without REFLEX_ROOTS preserves explicit roots and token.
run_install
grep -qFx "REFLEX_ROOTS=$d/src:$d/work" "$envfile" || fail "rerun without REFLEX_ROOTS clobbered explicit roots"
[ "$(sed -n 's/^REFLEX_TOKEN=//p' "$envfile" | tail -n 1)" = "$token1" ] || fail "Run 3 changed REFLEX_TOKEN"

# Fresh first install with unnormalized REFLEX_ROOTS normalizes in reflexd.env and setup.json.
mkdir -p "$d/home-first/work"
env -i HOME="$d/home-first" USER=tester PATH="$d/bin:$d/sys" REFLEX_ROOTS="$d/src/:~/work/" \
  sh "$d/repo/linux/install.sh" </dev/null >"$d/out" 2>&1 ||
  fail "first install with unnormalized REFLEX_ROOTS failed: $(cat "$d/out")"
env_first="$d/home-first/.local/share/reflex/reflexd.env"
setup_first="$d/home-first/.local/share/reflex/setup.json"
[ "$(stat -c %a "$env_first")" = 600 ] || fail "first install reflexd.env mode is not 600"
grep -qFx "REFLEX_ROOTS=$d/src:$d/home-first/work" "$env_first" || fail "first install did not normalize REFLEX_ROOTS: $(cat "$env_first")"
[ "$(jq -c '.roots' "$setup_first")" = "[\"$d/src\",\"$d/home-first/work\"]" ] || fail "first install setup.json roots not normalized: $(cat "$setup_first")"

# Fresh first install with invalid REFLEX_ROOTS fails cleanly without leaving reflexd.env.
mkdir -p "$d/home-bad"
if env -i HOME="$d/home-bad" USER=tester PATH="$d/bin:$d/sys" REFLEX_ROOTS="rel/path" \
  sh "$d/repo/linux/install.sh" </dev/null >"$d/out" 2>&1; then
  fail "first install accepted invalid relative REFLEX_ROOTS"
fi
[ ! -e "$d/home-bad/.local/share/reflex/reflexd.env" ] || fail "invalid first install left reflexd.env behind"

# A link in the bar's terminal opens on a ctrl+click, as a command-click opens
# one in the Mac's agent window (AgentPopout-2.3). Exercise the real hints
# branch against temp alacritty.toml fixtures with a fake alacritty binary and
# validate every generated file with Python's tomllib.
command -v python3 > /dev/null 2>&1 || fail "python3 with tomllib is required"
[ "$(grep -c 'configure_alacritty_hints' linux/install.sh)" -ge 3 ] ||
  fail "configure_alacritty_hints must be defined and called in linux/install.sh"

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/cfg/alacritty"
cat > "$d/bin/alacritty" <<'EOF'
#!/bin/sh
if [ "${1:-}" = "--version" ]; then
  echo "${ALACRITTY_STUB_VER:-alacritty 0.17.0 (94e7c887)}"
  exit 0
fi
exit 2
EOF
chmod +x "$d/bin/alacritty"

alac="$d/cfg/alacritty/alacritty.toml"
run_hints() {
  PATH="$d/bin:/usr/bin:/bin" XDG_CONFIG_HOME="$d/cfg" ALACRITTY_STUB_VER="$1" \
    sh linux/install.sh --configure-alacritty-hints
}

# Fixture 1: Omarchy default + existing [mouse] table.
cat > "$alac" <<'EOF'
[env]
TERM = "xterm-256color"

[mouse]
hide_when_typing = true
EOF
out=$(run_hints "alacritty 0.17.0 (94e7c887)")
printf '%s\n' "$out" | grep -qF "added a hints block" || fail "expected hints block added"
python3 - "$alac" <<'PY' || fail "Fixture 1 TOML validation failed"
import re, sys, tomllib
with open(sys.argv[1], "rb") as f:
    raw = f.read().decode("utf-8")
for bad in ('action = "Open"', 'action = "Hint"', '[[mouse.bindings]]'):
    assert bad not in raw, f"unexpected {bad}"
data = tomllib.loads(raw)
assert data["mouse"]["hide_when_typing"] is True
hints = data["hints"]["enabled"]
assert len(hints) == 1
h = hints[0]
assert h["command"] == "xdg-open"
assert h["hyperlinks"] is True
assert h["post_processing"] is True
assert h["persist"] is False
assert h["mouse"] == {"enabled": True, "mods": "Control"}
assert h["binding"] == {"key": "O", "mods": "Control|Shift"}
assert "action" not in h
rx = re.compile(h["regex"])
for u in ("https://example.com/a", "http://127.0.0.1:47823", "file:///tmp/notes.txt", "mailto:you@example.com"):
    assert rx.search(u), f"regex missed {u}"
PY

# Fixture 2: Idempotent on rerun.
cp "$alac" "$d/alac.before"
out=$(run_hints "alacritty 0.17.0 (94e7c887)")
cmp -s "$alac" "$d/alac.before" || fail "rerun modified alacritty.toml"
printf '%s\n' "$out" | grep -qF "Links: ctrl+click opens one in the bar's terminal" ||
  fail "rerun output mismatch"

# Fixture 3: Existing [hints] table is left untouched and guidance uses valid syntax.
printf '[hints]\nalphabet = "asdf"\n' > "$alac"
cp "$alac" "$d/alac.before"
out=$(run_hints "alacritty 0.17.0 (94e7c887)")
cmp -s "$alac" "$d/alac.before" || fail "modified existing [hints]"
printf '%s\n' "$out" | grep -qF '[[hints.enabled]]' || fail "skip guidance missing [[hints.enabled]]"
printf '%s\n' "$out" | grep -qF 'command = "xdg-open"' || fail "skip guidance missing xdg-open"
! printf '%s\n' "$out" | grep -qE 'action = "Open"|"Hint"' || fail "skip guidance has invalid action"

# Fixture 4: Existing [[hints.enabled]] is detected and not corrupted.
printf '[[hints.enabled]]\ncommand = "xdg-open"\nhyperlinks = true\n' > "$alac"
cp "$alac" "$d/alac.before"
run_hints "alacritty 0.17.0 (94e7c887)" > /dev/null
cmp -s "$alac" "$d/alac.before" || fail "modified existing [[hints.enabled]]"
python3 -c 'import sys, tomllib; tomllib.load(open(sys.argv[1], "rb"))' "$alac" || fail "Fixture 4 invalid TOML"

# Fixture 5: Existing dotted hints.enabled = [...] is detected and not corrupted.
printf 'hints.enabled = [{ command = "xdg-open", hyperlinks = true }]\n' > "$alac"
cp "$alac" "$d/alac.before"
run_hints "alacritty 0.17.0 (94e7c887)" > /dev/null
cmp -s "$alac" "$d/alac.before" || fail "modified existing dotted hints.enabled"
python3 -c 'import sys, tomllib; tomllib.load(open(sys.argv[1], "rb"))' "$alac" || fail "Fixture 5 invalid TOML"

# Fixture 6: Commented # [hints] does not block adding Reflex hints.
printf '# [hints]\n[window]\ndecorations = "None"\n' > "$alac"
run_hints "alacritty 0.17.0 (94e7c887)" > /dev/null
python3 -c 'import sys, tomllib; d = tomllib.load(open(sys.argv[1], "rb")); assert len(d["hints"]["enabled"]) == 1' "$alac" ||
  fail "commented # [hints] skipped hints"

# Fixture 7 & 8: Version gate (< 0.13 skipped, == 0.13 added).
printf '[window]\ndecorations = "None"\n' > "$alac"
cp "$alac" "$d/alac.before"
out=$(run_hints "alacritty 0.12.3")
cmp -s "$alac" "$d/alac.before" || fail "modified config for alacritty 0.12.3"
printf '%s\n' "$out" | grep -qF "0.13" || fail "0.12.3 message missing 0.13"
printf '%s\n' "$out" | grep -qF "0.12" || fail "0.12.3 message missing 0.12"

run_hints "alacritty 0.13.0" > /dev/null
python3 -c 'import sys, tomllib; d = tomllib.load(open(sys.argv[1], "rb")); assert len(d["hints"]["enabled"]) == 1' "$alac" ||
  fail "0.13.0 did not add hints"

echo "ok: install"
