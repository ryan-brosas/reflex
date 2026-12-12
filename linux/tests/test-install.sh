#!/bin/sh
# Test linux/install.sh's install list: every helper in linux/bin is copied to
# ~/.local/share/reflex/bin, and every bare command the web Settings prints is
# linked into ~/.local/bin, so no Settings row can tell you to run something an
# installed machine does not have, and exercises install.sh's Ask-bar bind
# and Keys crib against stubbed hyprctl JSON in a temp directory.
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

# The Ask bar's chord (SettingsView-1.4, Hotkey-1.1/1.2): wire-up in install.sh
# and real execution of install.sh's own Ask-bar bind + crib functions against
# stubbed hyprctl JSON in a temp XDG_CONFIG_HOME and $share.
grep -qF "ln -sfn ../ask-key \"\$share/web/ask-key\"" linux/install.sh ||
  fail "the recorded chord is not served beside the web UI"
grep -qE '^[[:space:]]*bindAskBar$' linux/install.sh ||
  fail "install.sh never calls bindAskBar"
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
rm -f "$askkey"
share="$d/share" sh -eu -c '. "$1"; printKeysCrib' _ "$d/ask.sh" > "$d/out"
grep -q 'SUPER+R *the Ask bar' "$d/out" || fail "no ask-key crib did not default to SUPER+R"

echo "ok: install"
