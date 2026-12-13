#!/bin/sh
# Test linux/install.sh's install list: every helper in linux/bin is copied to
# ~/.local/share/reflex/bin, and every bare command the web Settings prints is
# linked into ~/.local/bin, so no Settings row can tell you to run something an
# installed machine does not have; --configure-alacritty-hints writes valid
# TOML into a temp alacritty.toml (idempotent on rerun, skipped when hints
# already exist, version-gated); and install.sh's Ask-bar bind and Keys crib
# run against stubbed hyprctl JSON in a temp directory.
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

# reflex-keys, the login holder (Boat-1.9, the Mac's `keys install`): install.sh
# builds it for Linux into share/bin, where reflex-profiles' keys_bin looks, and
# links it into ~/.local/bin, where reflex-keys.service runs it.
grep -qF -e "--target=bun-linux-x64 src/cli.ts --outfile \"\$repo/build/reflex-keys-linux-x64\"" linux/install.sh ||
  fail "install.sh never builds reflex-keys for Linux"
grep -qF -e "--target=bun-linux-x64 linux/link/reflex-link.ts --outfile \"\$repo/build/reflex-link-linux-x64\"" linux/install.sh ||
  fail "install.sh never builds reflex-link for Linux"
grep -qF "ln -sfn \"\$share/bin/reflex-keys\" \"\$bin/reflex-keys\"" linux/install.sh ||
  fail "install.sh never links reflex-keys into ~/.local/bin, where its service runs it"

# The web Settings reads these out of the folder reflexd serves. These files sit
# beside reflexd.env, so install.sh links them into web/ after it recopies it:
# without the links an update hides their rows.
for f in awake remote; do
  grep -q "ln -sfn \.\./$f\.json \"\$share/web/$f\.json\"" linux/install.sh ||
    fail "web/$f.json is not linked into the served web folder: an update that recopies web/ hides its rows"
done
# setup.json, machines.json and profile-usage.json are the private ones: no link.
for f in setup machines profile-usage; do
  grep -q "ln -sfn .*$f\.json" linux/install.sh &&
    fail "install.sh links $f.json into web/, which reflexd serves without a token"
done

# One run at install writes the Remote Access and setup states, so the rows are
# there on the first page load instead of only after you happen to run the helper.
grep -q "\"\$bin/reflex-remote\" status" linux/install.sh ||
  fail "install.sh never runs reflex-remote, so its rows wait for you to run it"
grep -q "\"\$share/bin/reflex-roots\" --refresh" linux/install.sh ||
  fail "install.sh never refreshes setup.json, so the Setup/Roots state waits for a manual run"

# About shows the build this install came from (the Mac's Version line), so the
# marker beside the page carries version, build and commit from reflex-updates
# --stamp. A run that cannot read them still writes the OS-only marker.
# For the two lines below: the $ signs are install.sh's own, matched as text.
# -e keeps the leading --stamp out of grep's own options.
# shellcheck disable=SC2016
grep -qF -e '--stamp "$repo" > "$share/web.new/linux-hub.json"' linux/install.sh ||
  fail "install.sh does not write the build into linux-hub.json through reflex-updates --stamp"
grep -qF "printf '%s\\n' '{\"os\":\"linux\"}' > \"\$share/web.new/linux-hub.json\"" linux/install.sh ||
  fail "install.sh has no OS-only fallback for linux-hub.json"

# Real multi-run install.sh verification in a staged temp repo: REFLEX_ROOTS set
# on a rerun rewrites REFLEX_ROOTS in reflexd.env at mode 0600, keeps the token,
# keeps setup.json out of web/, and updates setup.json; a subsequent rerun without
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
# keys/ needs to exist for bun build to cd into it; the stub bun writes the
# Linux binary itself when invoked with the exact Linux compile arguments.
mkdir -p "$d/repo/keys"

for t in sh bash sed grep awk tail head cut tr jq mktemp install cp mv rm mkdir ln chmod stat cat date id getent sleep dirname readlink uname od python3; do
  p=$(command -v "$t" 2>/dev/null || true)
  case $p in
    /*) ln -s "$p" "$d/sys/$t" ;;
  esac
done

cat >"$d/bin/bun" <<'EOF'
#!/bin/sh
if [ "$#" -eq 3 ] && [ "$1" = "run" ] && [ "$2" = "--silent" ] && [ "$3" = "build:linux" ]; then
  case $PWD in
    */daemon) exit 0 ;;
  esac
  echo "bun stub: build:linux expected cwd */daemon, got $PWD" >&2
  exit 2
fi
if [ "$#" -eq 6 ] && [ "$1" = "build" ] && [ "$2" = "--compile" ] &&
   [ "$3" = "--target=bun-linux-x64" ] && [ "$4" = "src/cli.ts" ] && [ "$5" = "--outfile" ]; then
  if [ "${BUN_FAIL_KEYS:-0}" = 1 ]; then
    echo "bun: simulated keys build error" >&2
    exit 1
  fi
  out=$6
  mkdir -p "${out%/*}"
  printf '#!/bin/sh\nexit 0\n' >"$out"
  chmod 755 "$out"
  exit 0
fi
if [ "$#" -eq 6 ] && [ "$1" = "build" ] && [ "$2" = "--compile" ] &&
   [ "$3" = "--target=bun-linux-x64" ] && [ "$4" = "linux/link/reflex-link.ts" ] && [ "$5" = "--outfile" ]; then
  out=$6
  mkdir -p "${out%/*}"
  printf '#!/bin/sh\nexit 0\n' >"$out"
  chmod 755 "$out"
  exit 0
fi
echo "bun stub: unexpected args: $*" >&2
exit 2
EOF
printf '#!/bin/sh\nexit 0\n' >"$d/bin/hc"
printf '#!/bin/sh\nprintf "jev-fabric 0.11.2\\n"\n' >"$d/bin/jev-fabric"
cat >"$d/bin/systemctl" <<'EOF'
#!/bin/sh
[ "${1:-}" = "--user" ] || {
  echo "systemctl stub: expected --user, got: $*" >&2
  exit 2
}
if [ -n "${SYSCTL_LOG:-}" ]; then
  printf 'systemctl %s\n' "$*" >>"$SYSCTL_LOG"
fi
exit 0
EOF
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
webdir="$d/home/.local/share/reflex/web"

# Run 1: initial install defaults to REFLEX_ROOTS=auto.
: >"$d/sysctl.log"
run_install SYSCTL_LOG="$d/sysctl.log"
[ -f "$envfile" ] || fail "install.sh did not create reflexd.env"
[ "$(stat -c %a "$envfile")" = 600 ] || fail "reflexd.env mode is not 600"
grep -qFx 'REFLEX_ROOTS=auto' "$envfile" || fail "initial install did not write REFLEX_ROOTS=auto"
token1=$(sed -n 's/^REFLEX_TOKEN=//p' "$envfile" | tail -n 1)
[ -n "$token1" ] || fail "initial install wrote empty REFLEX_TOKEN"
# machines.json, setup.json and profile-usage.json are private: reflexd serves
# web/ without the token, so none of them is linked there (GET /api/data/<name>).
for f in machines.json setup.json profile-usage.json; do
  [ ! -e "$webdir/$f" ] && [ ! -L "$webdir/$f" ] ||
    fail "install.sh links $f into web/, which reflexd serves without a token"
done
[ "$(jq -r '.rootsMode' "$setupjson")" = "auto" ] || fail "setup.json rootsMode not auto on Run 1"

# reflex-keys: the binary in share/bin (reflex-profiles looks there), the
# ~/.local/bin link its service runs it from, the systemd user unit, and the
# enable/restart calls (as the Mac's `keys install` links and starts LaunchAgent).
keysbin="$d/home/.local/share/reflex/bin/reflex-keys"
[ -x "$keysbin" ] || fail "install.sh did not install reflex-keys into share/bin"
[ -L "$d/home/.local/bin/reflex-keys" ] || fail "install.sh did not link reflex-keys into ~/.local/bin"
[ "$(readlink "$d/home/.local/bin/reflex-keys")" = "$keysbin" ] ||
  fail "the reflex-keys link does not point at share/bin"
[ -f "$d/home/.config/systemd/user/reflex-keys.service" ] ||
  fail "install.sh did not install reflex-keys.service"
grep -qx 'systemctl --user enable --quiet reflex-keys.service' "$d/sysctl.log" ||
  fail "install.sh did not enable reflex-keys.service"
grep -qx 'systemctl --user restart reflex-keys.service' "$d/sysctl.log" ||
  fail "install.sh did not restart reflex-keys.service"

linkbin="$d/home/.local/share/reflex/bin/reflex-link"
[ -x "$linkbin" ] || fail "install.sh did not install reflex-link into share/bin"
[ -f "$d/home/.config/systemd/user/reflex-link.service" ] ||
  fail "install.sh did not install reflex-link.service"
grep -q 'reflex-link\.service' "$d/sysctl.log" ||
  fail "install.sh did not enable or restart reflex-link.service"

# Plan usage for the Profiles accounts: both units installed, the timer enabled
# and restarted. Its file (written 0600 by reflex profiles usage) is NOT linked
# into web/, which reflexd serves without the token; the page reads it through
# GET /api/data/profile-usage.json.
unitsdir="$d/home/.config/systemd/user"
[ -f "$unitsdir/reflex-profile-usage.service" ] ||
  fail "install.sh did not install reflex-profile-usage.service"
[ -f "$unitsdir/reflex-profile-usage.timer" ] ||
  fail "install.sh did not install reflex-profile-usage.timer"
grep -q 'systemctl --user enable --quiet .*reflex-profile-usage\.timer' "$d/sysctl.log" ||
  fail "install.sh did not enable reflex-profile-usage.timer"
grep -q 'systemctl --user restart .*reflex-profile-usage\.timer' "$d/sysctl.log" ||
  fail "install.sh did not restart reflex-profile-usage.timer"
# Links an earlier install made are gone after the next one: web/ is rebuilt
# from the checkout on every run (no line of install.sh removes them by name).
for f in machines.json setup.json profile-usage.json; do
  ln -s "../$f" "$webdir/$f"
done

# Run 2: rerun with REFLEX_ROOTS explicitly set rewrites REFLEX_ROOTS and keeps token & 0600.
run_install REFLEX_ROOTS="$d/src:$d/work"
for f in machines.json setup.json profile-usage.json; do
  [ ! -e "$webdir/$f" ] && [ ! -L "$webdir/$f" ] ||
    fail "a rerun left the stale web/$f link"
done
[ "$(stat -c %a "$envfile")" = 600 ] || fail "reflexd.env mode changed after rerun"
grep -qFx "REFLEX_ROOTS=$d/src:$d/work" "$envfile" || fail "rerun ignored REFLEX_ROOTS"
token2=$(sed -n 's/^REFLEX_TOKEN=//p' "$envfile" | tail -n 1)
[ "$token1" = "$token2" ] || fail "rerun rotated REFLEX_TOKEN"
[ "$(jq -r '.rootsMode' "$setupjson")" = "explicit" ] || fail "setup.json rootsMode not explicit on Run 2"
[ "$(jq -c '.roots' "$setupjson")" = "[\"$d/src\",\"$d/work\"]" ] || fail "setup.json roots mismatch on Run 2"

# Run 3: rerun without REFLEX_ROOTS preserves explicit roots and token, and
# leaves a reflex-keys you linked or wrote yourself alone (the same rule as
# reflex itself: only the link install.sh made is replaced).
rm -f "$d/home/.local/bin/reflex-keys"
printf '#!/bin/sh\n# custom\nexit 0\n' >"$d/home/.local/bin/reflex-keys"
chmod 755 "$d/home/.local/bin/reflex-keys"
run_install
[ ! -L "$d/home/.local/bin/reflex-keys" ] || fail "install.sh replaced your own ~/.local/bin/reflex-keys"
grep -q '# custom' "$d/home/.local/bin/reflex-keys" || fail "install.sh overwrote your own ~/.local/bin/reflex-keys"
grep -qFx "REFLEX_ROOTS=$d/src:$d/work" "$envfile" || fail "rerun without REFLEX_ROOTS clobbered explicit roots"
[ "$(sed -n 's/^REFLEX_TOKEN=//p' "$envfile" | tail -n 1)" = "$token1" ] || fail "Run 3 changed REFLEX_TOKEN"

# Run 4: failed reflex-keys build on fresh install warns and skips reflex-keys
# without failing the whole install or starting reflex-keys.service.
mkdir -p "$d/home-nokeys"
: >"$d/sysctl-nokeys.log"
env -i HOME="$d/home-nokeys" USER=tester PATH="$d/bin:$d/sys" \
  BUN_FAIL_KEYS=1 SYSCTL_LOG="$d/sysctl-nokeys.log" \
  sh "$d/repo/linux/install.sh" </dev/null >"$d/out" 2>&1 ||
  fail "install.sh failed when reflex-keys build failed: $(cat "$d/out")"
grep -qF 'install: reflex-keys did not build: bun: simulated keys build error' "$d/out" ||
  fail "install.sh did not warn with reflex-keys build error: $(cat "$d/out")"
[ ! -e "$d/home-nokeys/.local/share/reflex/bin/reflex-keys" ] ||
  fail "failed build still installed share/bin/reflex-keys"
[ ! -e "$d/home-nokeys/.local/bin/reflex-keys" ] ||
  fail "failed build still linked ~/.local/bin/reflex-keys"
[ -f "$d/home-nokeys/.config/systemd/user/reflex-keys.service" ] ||
  fail "failed build did not copy reflex-keys.service"
! grep -q 'reflex-keys\.service' "$d/sysctl-nokeys.log" ||
  fail "failed build enabled or restarted reflex-keys.service"

# Run 5: failed reflex-keys build on rerun preserves existing share/bin/reflex-keys
# and skips enabling/restarting reflex-keys.service.
: >"$d/sysctl-rerun-fail.log"
run_install BUN_FAIL_KEYS=1 SYSCTL_LOG="$d/sysctl-rerun-fail.log"
grep -qF 'install: reflex-keys did not build: bun: simulated keys build error' "$d/out" ||
  fail "rerun did not warn on reflex-keys build failure: $(cat "$d/out")"
[ -x "$keysbin" ] || fail "rerun with failed build wiped existing share/bin/reflex-keys"
! grep -q 'reflex-keys\.service' "$d/sysctl-rerun-fail.log" ||
  fail "rerun with failed build enabled or restarted reflex-keys.service"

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

# The Ask bar's chord (SettingsView-1.4, Hotkey-1.1/1.2): wire-up in install.sh
# and real execution of install.sh's own Ask-bar bind + crib functions against
# stubbed hyprctl JSON in a temp XDG_CONFIG_HOME and $share.
grep -qF "ln -sfn ../ask-key \"\$share/web/ask-key\"" linux/install.sh ||
  fail "the recorded chord is not served beside the web UI"
grep -qE '^[[:space:]]*bindAskBar$' linux/install.sh ||
  fail "install.sh never calls bindAskBar"
grep -qE '^[[:space:]]*bindFind$' linux/install.sh ||
  fail "install.sh never calls bindFind"
grep -qE '^[[:space:]]*printKeysCrib$' linux/install.sh ||
  fail "install.sh never calls printKeysCrib"

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

sed -n '/^# ask-bar-functions-start$/,/^# ask-bar-functions-end$/p' linux/install.sh > "$d/ask.sh"
[ -s "$d/ask.sh" ] || fail "could not extract Ask-bar functions from linux/install.sh"

mkdir -p "$d/bin" "$d/share" "$d/cfg/hypr"
cat > "$d/bin/hyprctl" <<'EOF'
#!/bin/sh
case "$*" in
  'binds -j')
    if [ -n "${HYPR_RAW:-}" ]; then
      printf '%s\n' "$HYPR_RAW"
      exit "${HYPR_EXIT:-0}"
    fi
    if [ -n "${HYPR_SILENT:-}" ]; then
      exit 1
    fi
    cat "$HYPR_BINDS_JSON"
    ;;
  'reload')
    echo reload >> "$HYPR_LOG"
    ;;
  *)
    echo "unexpected hyprctl args: $*" >&2
    exit 1
    ;;
esac
EOF
chmod +x "$d/bin/hyprctl"

binds=$d/cfg/hypr/bindings.lua
askkey=$d/share/ask-key
hypr_json=$d/binds.json
hypr_log=$d/hypr.log

run_ask() {
  : > "$hypr_log"
  XDG_CONFIG_HOME="$d/cfg" share="$d/share" \
    HYPR_BINDS_JSON="$hypr_json" HYPR_LOG="$hypr_log" HYPR_SILENT="${1:-}" \
    PATH="$d/bin:$PATH" \
    sh -eu -c '. "$1"; bindAskBar; printKeysCrib' _ "$d/ask.sh" > "$d/out"
}

assert_key() {
  got=$(cat "$askkey" 2> /dev/null || :)
  [ "$got" = "$1" ] || fail "ask-key: expected '$1', got '$got' ($2)"
}

# 1. SUPER+R free -> binds SUPER+R, reloads Hyprland, echoes SUPER+R, crib names SUPER+R.
printf '%s\n' '[]' > "$hypr_json"
printf '%s\n' '-- user binds' > "$binds"
run_ask
assert_key "SUPER+R" "SUPER+R free"
grep -qF 'o.bind("SUPER + R", "Reflex Ask", { ipc = "reflex.rail.ask" })' "$binds" ||
  fail "SUPER+R free did not append o.bind line"
[ "$(wc -l < "$hypr_log")" -eq 1 ] || fail "SUPER+R free did not reload Hyprland"
grep -qxF 'Ask bar: SUPER+R' "$d/out" || fail "SUPER+R free did not echo bound chord"
grep -q 'SUPER+R *the Ask bar' "$d/out" || fail "SUPER+R free crib missing SUPER+R"

# 2. SUPER+R taken by another app -> falls back to SUPER+ALT+R.
printf '%s\n' '[{"modmask":64,"submap":"","key":"R","description":"Other App"}]' > "$hypr_json"
printf '%s\n' '-- user binds' > "$binds"
run_ask
assert_key "SUPER+ALT+R" "SUPER+R taken"
grep -qF 'o.bind("SUPER + ALT + R", "Reflex Ask", { ipc = "reflex.rail.ask" })' "$binds" ||
  fail "SUPER+R taken did not append SUPER+ALT+R"
[ "$(wc -l < "$hypr_log")" -eq 1 ] || fail "SUPER+ALT+R fallback did not reload Hyprland"
grep -qxF 'Ask bar: SUPER+ALT+R' "$d/out" || fail "fallback did not echo SUPER+ALT+R"
grep -q 'SUPER+ALT+R *the Ask bar' "$d/out" || fail "fallback crib missing SUPER+ALT+R"
! grep -q 'SUPER+R *the Ask bar' "$d/out" || fail "fallback crib wrongly named SUPER+R"

# 3. Both SUPER+R and SUPER+ALT+R taken -> records taken, binds nothing, crib never names SUPER+R.
printf '%s\n' '[{"modmask":64,"submap":"","key":"R","description":"App1"},{"modmask":72,"submap":"","key":"R","description":"App2"}]' > "$hypr_json"
printf '%s\n' '-- user binds' > "$binds"
run_ask
assert_key "taken" "both taken"
! grep -q 'reflex\.rail\.ask' "$binds" || fail "both taken still wrote a bind line"
[ ! -s "$hypr_log" ] || fail "both taken still reloaded Hyprland"
! grep -q 'SUPER+R *the Ask bar' "$d/out" || fail "both taken crib wrongly named SUPER+R"
grep -q 'omarchy-shell reflex\.rail ask.*the Ask bar' "$d/out" || fail "both taken crib missing unbound hint"

# 4. Hyprland silent -> records unasked, binds nothing, crib never names SUPER+R.
printf '%s\n' '-- user binds' > "$binds"
run_ask 1
assert_key "unasked" "Hyprland silent"
! grep -q 'reflex\.rail\.ask' "$binds" || fail "Hyprland silent still wrote a bind line"
! grep -q 'SUPER+R *the Ask bar' "$d/out" || fail "unasked crib wrongly named SUPER+R"
grep -q 'omarchy-shell reflex\.rail ask.*the Ask bar' "$d/out" || fail "unasked crib missing unbound hint"

# 5. Missing bindings.lua -> records missing, does not create file, crib never names SUPER+R.
rm -f "$binds"
run_ask
assert_key "missing" "missing bindings.lua"
[ ! -e "$binds" ] || fail "missing bindings.lua was created"
! grep -q 'SUPER+R *the Ask bar' "$d/out" || fail "missing crib wrongly named SUPER+R"
grep -q 'omarchy-shell reflex\.rail ask.*the Ask bar' "$d/out" || fail "missing crib missing unbound hint"

# 6. Hotkey-1.2 recovery: bindings.lua lost the line while hyprctl still has Reflex Ask live.
printf '%s\n' '[{"modmask":64,"submap":"","key":"R","description":"Reflex Ask"}]' > "$hypr_json"
printf '%s\n' '-- rewritten bindings' > "$binds"
run_ask
assert_key "SUPER+R" "recovery with live Reflex Ask on SUPER+R"
grep -qF 'o.bind("SUPER + R", "Reflex Ask", { ipc = "reflex.rail.ask" })' "$binds" ||
  fail "recovery demoted SUPER+R despite Reflex Ask owning it"

# 6b. Recovery when another app owns SUPER+R and Reflex Ask is live on SUPER+ALT+R.
printf '%s\n' '[{"modmask":64,"submap":"","key":"R","description":"Other"},{"modmask":72,"submap":"","key":"R","description":"Reflex Ask"}]' > "$hypr_json"
printf '%s\n' '-- rewritten bindings' > "$binds"
run_ask
assert_key "SUPER+ALT+R" "recovery with live Reflex Ask on SUPER+ALT+R"
grep -qF 'o.bind("SUPER + ALT + R", "Reflex Ask", { ipc = "reflex.rail.ask" })' "$binds" ||
  fail "recovery failed when Reflex Ask owned SUPER+ALT+R"

# 6c. Non-root submap bind does not block SUPER+R.
printf '%s\n' '[{"modmask":64,"submap":"resize","key":"R","description":"Reset"}]' > "$hypr_json"
printf '%s\n' '-- user binds' > "$binds"
run_ask
assert_key "SUPER+R" "non-root submap ignored"

# 7. Existing o.rebind line with a named key is preserved and echoed, not marked unread.
printf '%s\n' '[]' > "$hypr_json"
printf 'o.rebind("SUPER + SEMICOLON", "Reflex Ask", { ipc = "reflex.rail.ask" })\n' > "$binds"
run_ask
assert_key "SUPER+SEMICOLON" "o.rebind named chord"
[ "$(grep -c 'reflex\.rail\.ask' "$binds")" -eq 1 ] || fail "o.rebind line was duplicated"
grep -qxF 'Ask bar: SUPER+SEMICOLON' "$d/out" || fail "o.rebind chord was not echoed"
grep -q 'SUPER+SEMICOLON *the Ask bar' "$d/out" || fail "o.rebind crib missing SUPER+SEMICOLON"

# 8. Unreadable existing line -> records unread, crib never names SUPER+R.
printf 'custom_bind("reflex.rail.ask")\n' > "$binds"
run_ask
assert_key "unread" "unreadable bind line"
! grep -q 'SUPER+R *the Ask bar' "$d/out" || fail "unread crib wrongly named SUPER+R"

# 9. No ask-key file at all (no omarchy-shell) -> crib defaults to SUPER+R.
rm -f "$askkey" "$d/share/find-key"
share="$d/share" sh -eu -c '. "$1"; printKeysCrib' _ "$d/ask.sh" > "$d/out"
grep -q 'SUPER+R *the Ask bar' "$d/out" || fail "no ask-key crib did not default to SUPER+R"
grep -q 'SUPER+SHIFT+R *Find on the rail' "$d/out" || fail "no find-key crib did not default to SUPER+SHIFT+R"

# Find on the rail's chord (SUPER+SHIFT+R): bindFind and printKeysCrib.
findkey=$d/share/find-key
run_find() {
  : > "$hypr_log"
  XDG_CONFIG_HOME="$d/cfg" share="$d/share" \
    HYPR_BINDS_JSON="$hypr_json" HYPR_LOG="$hypr_log" HYPR_SILENT="${1:-}" \
    HYPR_RAW="${2:-}" HYPR_EXIT="${3:-0}" PATH="$d/bin:$PATH" \
    sh -eu -c '. "$1"; bindFind; printKeysCrib' _ "$d/ask.sh" > "$d/out"
}
assert_find_key() {
  got=$(cat "$findkey" 2> /dev/null || :)
  [ "$got" = "$1" ] || fail "find-key: expected '$1', got '$got' ($2)"
}

# 10. Free (commented Omarchy SSH example + trailing comment without newline) -> appends on a fresh line.
printf '%s\n' '[]' > "$hypr_json"
printf '%s\n%s' '-- o.bind("SUPER + SHIFT + R", "SSH", "xdg-terminal-exec -e ssh your-server")' '-- trailing comment' > "$binds"
run_find
assert_find_key "SUPER+SHIFT+R" "SUPER+SHIFT+R free"
grep -qxF 'o.bind("SUPER + SHIFT + R", "Reflex Find", { ipc = "reflex.rail.find" })' "$binds" ||
  fail "SUPER+SHIFT+R free did not append o.bind on its own line"
[ "$(wc -l < "$hypr_log")" -eq 1 ] || fail "SUPER+SHIFT+R free did not reload Hyprland"
grep -qxF 'Find: SUPER+SHIFT+R' "$d/out" || fail "SUPER+SHIFT+R free did not echo bound chord"
grep -q 'SUPER+SHIFT+R *Find on the rail' "$d/out" || fail "SUPER+SHIFT+R free crib missing chord"

# 10b. Rerun is idempotent and does not duplicate or reload.
run_find
assert_find_key "SUPER+SHIFT+R" "SUPER+SHIFT+R rerun"
[ "$(grep -c 'reflex\.rail\.find' "$binds")" -eq 1 ] || fail "SUPER+SHIFT+R rerun duplicated bind"
[ ! -s "$hypr_log" ] || fail "SUPER+SHIFT+R rerun still reloaded Hyprland"
grep -qxF 'Find: SUPER+SHIFT+R' "$d/out" || fail "SUPER+SHIFT+R rerun did not echo bound chord"

# 11. Taken in Hyprland -> records taken, leaves bindings.lua untouched, crib uses ipc fallback.
printf '%s\n' '[{"modmask":65,"submap":"","key":"r","description":"SSH"}]' > "$hypr_json"
printf '%s\n' '-- user binds' > "$binds"
run_find
assert_find_key "taken" "SUPER+SHIFT+R taken in hyprctl"
! grep -q 'reflex\.rail\.find' "$binds" || fail "taken chord still wrote a bind line"
[ ! -s "$hypr_log" ] || fail "taken chord still reloaded Hyprland"
! grep -q 'SUPER+SHIFT+R *Find on the rail' "$d/out" || fail "taken crib wrongly named SUPER+SHIFT+R"
grep -q 'omarchy-shell reflex\.rail find.*Find on the rail' "$d/out" || fail "taken crib missing fallback"

# 11b. Taken by an uncommented bind in bindings.lua even when hyprctl lists [] -> skips bind.
printf '%s\n' '[]' > "$hypr_json"
printf 'o.bind("SUPER + SHIFT + R", "SSH", "xdg-terminal-exec -e ssh box")\n' > "$binds"
run_find
assert_find_key "taken" "SUPER+SHIFT+R taken in bindings.lua"
! grep -q 'reflex\.rail\.find' "$binds" || fail "file-taken chord still wrote a bind line"

# 12. Hyprland silent, non-JSON stdout (e.g. HYPRLAND_INSTANCE_SIGNATURE not set!), or non-array JSON -> unasked, binds nothing.
for mode in silent raw0 raw1 nonarray; do
  printf '%s\n' '-- user binds' > "$binds"
  case "$mode" in
    silent) run_find 1 ;;
    raw0) run_find "" 'HYPRLAND_INSTANCE_SIGNATURE not set!' 0 ;;
    raw1) run_find "" 'HYPRLAND_INSTANCE_SIGNATURE not set!' 1 ;;
    nonarray) run_find "" '{}' 0 ;;
  esac
  assert_find_key "unasked" "$mode"
  ! grep -q 'reflex\.rail\.find' "$binds" || fail "$mode still wrote a bind line"
  [ ! -s "$hypr_log" ] || fail "$mode still reloaded Hyprland"
  grep -q 'omarchy-shell reflex\.rail find' "$d/out" || fail "$mode missing manual command hint"
  ! grep -q 'SUPER+SHIFT+R *Find on the rail' "$d/out" || fail "$mode crib wrongly named SUPER+SHIFT+R"
done

# 13. Recovery when live Reflex Find owns SUPER+SHIFT+R, and non-root submaps do not block.
printf '%s\n' '[{"modmask":65,"submap":"","key":"R","description":"Reflex Find"},{"modmask":65,"submap":"resize","key":"R","description":"Other"}]' > "$hypr_json"
printf '%s\n' '-- rewritten bindings' > "$binds"
run_find
assert_find_key "SUPER+SHIFT+R" "recovery and non-root submap"
grep -qxF 'o.bind("SUPER + SHIFT + R", "Reflex Find", { ipc = "reflex.rail.find" })' "$binds" ||
  fail "recovery did not restore SUPER+SHIFT+R"

# 14. Existing o.rebind line preserves custom chord in find-key and crib.
printf '%s\n' '[]' > "$hypr_json"
printf 'o.rebind("SUPER + SHIFT + F", "Reflex Find", { ipc = "reflex.rail.find" })\n' > "$binds"
run_find
assert_find_key "SUPER+SHIFT+F" "o.rebind named chord"
[ "$(grep -c 'reflex\.rail\.find' "$binds")" -eq 1 ] || fail "o.rebind line was duplicated"
grep -qxF 'Find: SUPER+SHIFT+F' "$d/out" || fail "o.rebind chord was not echoed"
grep -q 'SUPER+SHIFT+F *Find on the rail' "$d/out" || fail "o.rebind crib missing SUPER+SHIFT+F"

# 15. Missing bindings.lua -> records missing, does not create file, crib uses fallback.
rm -f "$binds"
run_find
assert_find_key "missing" "missing bindings.lua"
[ ! -e "$binds" ] || fail "missing bindings.lua was created by bindFind"
! grep -q 'SUPER+SHIFT+R *Find on the rail' "$d/out" || fail "missing crib wrongly named SUPER+SHIFT+R"
grep -q 'omarchy-shell reflex\.rail find.*Find on the rail' "$d/out" || fail "missing crib missing fallback"

echo "ok: install"
