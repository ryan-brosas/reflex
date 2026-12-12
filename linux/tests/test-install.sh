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
cmd=reflex-remote
grep -q "ln -sfn \"\$share/bin/$cmd\" \"\$bin/$cmd\"" linux/install.sh ||
  fail "$cmd is not linked into ~/.local/bin, so the bare command the web Settings prints is not found"

# The web Settings reads these out of the folder reflexd serves. Both files sit
# beside reflexd.env, so install.sh links them into web/ after it recopies it:
# without the links an update hides their rows.
for f in awake remote; do
  grep -q "ln -sfn \.\./$f\.json \"\$share/web/$f\.json\"" linux/install.sh ||
    fail "web/$f.json is not linked into the served web folder: an update that recopies web/ hides its rows"
done

# One run at install writes the Remote Access state, so the rows are there on
# the first page load instead of only after you happen to run the helper.
grep -q "\"\$bin/reflex-remote\" status" linux/install.sh ||
  fail "install.sh never runs reflex-remote, so its rows wait for you to run it"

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
