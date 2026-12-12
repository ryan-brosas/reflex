#!/bin/sh
# Test linux/bin/reflex-paste-image and install.sh's paste-image binding with
# fake hyprctl, wl-paste, wl-copy, hc, magick, and omarchy-notification-send.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-paste-image

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/run" "$d/tmp" "$d/clip" "$d/data" "$d/src"
unset HC_SOCKET HC_SESSION HC_TERMINAL_ID REFLEX_HC_SESSION REFLEX_CORE_SOCKET
export XDG_RUNTIME_DIR="$d/run" TMPDIR="$d/tmp" CLIP_DIR="$d/clip"
export LOG="$d/log" HC_ENV_LOG="$d/hc-env" D="$d"
export CLIP_AT_PASTE="$d/clip-at-paste" CLIP_TYPE_AT_PASTE="$d/clip-type-at-paste"
export REFLEX_DATA="$d/data" REFLEX_PASTE_RESTORE_DELAY=0
export HYPR_ACTIVE_JSON="$d/active.json"
export PATH="$d/bin:$PATH"
: > "$LOG"
: > "$HC_ENV_LOG"

cat > "$d/bin/hyprctl" <<'EOF'
#!/bin/sh
case "${1:-}" in
  activewindow)
    [ "${2:-}" = "-j" ] || exit 2
    cat "$HYPR_ACTIVE_JSON"
    ;;
  binds)
    [ "${2:-}" = "-j" ] || exit 2
    [ -z "${HYPR_SILENT:-}" ] || exit 1
    cat "$HYPR_BINDS_JSON"
    ;;
  reload)
    echo reload >> "$HYPR_LOG"
    ;;
  dispatch)
    shift
    [ $# -ge 1 ] || exit 2
    cmd=$1
    if [ -n "${STUB_HYPR_LEGACY:-}" ]; then
      case $cmd in
        o.universal_paste | 'function() '*) exit 7 ;;
        sendshortcut)
          shift
          [ $# -eq 1 ] || exit 2
          cmd="sendshortcut $1"
          ;;
        *) exit 2 ;;
      esac
    else
      case $cmd in
        o.universal_paste)
          [ $# -eq 1 ] || exit 2
          [ -z "${STUB_HYPR_NO_UNIVERSAL:-}" ] || exit 7
          ;;
        'function() hl.dispatch(hl.dsp.send_key_state({'*'state = "down"'*'hl.timer(function() hl.dispatch(hl.dsp.send_key_state({'*'state = "up"'*'})) end, { timeout = 50, type = "oneshot" }) end')
          [ $# -eq 1 ] || exit 2
          ;;
        *) exit 2 ;;
      esac
    fi
    echo "hyprctl dispatch $cmd" >> "$LOG"
    if [ -f "$CLIP_DIR/current_bytes" ]; then cp "$CLIP_DIR/current_bytes" "$CLIP_AT_PASTE"; fi
    if [ -f "$CLIP_DIR/current_type" ]; then cp "$CLIP_DIR/current_type" "$CLIP_TYPE_AT_PASTE"; fi
    exit 0
    ;;
  *)
    echo "unexpected hyprctl args: $*" >&2
    exit 2
    ;;
esac
EOF

cat > "$d/bin/wl-paste" <<'EOF'
#!/bin/sh
case ${1:-} in
  --list-types)
    [ $# -eq 1 ] || exit 2
    [ -f "$CLIP_DIR/types" ] || exit 1
    cat "$CLIP_DIR/types"
    ;;
  --type)
    [ $# -eq 2 ] && [ -n "$2" ] || exit 2
    f=$(printf '%s' "$2" | tr '/' '_')
    [ -f "$CLIP_DIR/$f" ] || exit 1
    cat "$CLIP_DIR/$f"
    ;;
  *)
    exit 2
    ;;
esac
EOF

cat > "$d/bin/wl-copy" <<'EOF'
#!/bin/sh
mime=text/plain
while [ $# -gt 0 ]; do
  case $1 in
    --type)
      [ $# -ge 2 ] && [ -n "$2" ] || exit 2
      mime=$2
      shift 2
      ;;
    -*)
      exit 2
      ;;
    *)
      exit 2
      ;;
  esac
done
cat > "$CLIP_DIR/current_bytes"
printf '%s\n' "$mime" > "$CLIP_DIR/current_type"
echo "wl-copy type=$mime" >> "$LOG"
EOF

cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
[ $# -eq 3 ] && [ "$1" = "put" ] || {
  echo "hc stub: expected: hc put <terminal> <file>, got: $*" >&2
  exit 2
}
case $2 in '' | -*) echo "hc stub: bad terminal: $2" >&2; exit 2 ;; esac
[ -f "$3" ] || { echo "hc stub: missing file: $3" >&2; exit 2; }
echo "hc $*" >> "$LOG"
printf 'HC_SESSION=%s HC_SOCKET=%s HC_TERMINAL_ID=%s REFLEX_TOKEN=%s\n' \
  "${HC_SESSION:-}" "${HC_SOCKET:-}" "${HC_TERMINAL_ID:-UNSET}" "${REFLEX_TOKEN:-UNSET}" >> "$HC_ENV_LOG"
if [ -n "${STUB_HC_FAIL:-}" ]; then
  printf '{"error":{"kind":"not_found","message":"no terminal \\"%s\\""}}\n' "$2" >&2
  exit 3
fi
if [ -n "${STUB_HC_PLAIN_ERR:-}" ]; then
  printf 'error: %s\n' "$STUB_HC_PLAIN_ERR" >&2
  exit 1
fi
if [ -n "${STUB_HC_EMPTY:-}" ]; then
  printf '{}\n'
  exit 0
fi
if [ -n "${STUB_HC_PLAIN_OUT:-}" ]; then
  printf '%s\n' "${STUB_HC_PATH:-/tmp/hc/vps/t3/img.png}"
  exit 0
fi
jq -nc --arg p "${STUB_HC_PATH:-/tmp/hc/vps/t3/img.png}" '{path: $p, bytes: 42}'
EOF

cat > "$d/bin/magick" <<'EOF'
#!/bin/sh
[ $# -ge 2 ] || exit 2
for a in "$@"; do last=$a; done
printf 'PNGDATA\n' > "${last#png:}"
EOF

cat > "$d/bin/omarchy-notification-send" <<'EOF'
#!/bin/sh
[ $# -ge 2 ] || exit 2
printf 'notify %s | %s\n' "$1" "$2" >> "$LOG"
EOF

chmod +x "$d/bin"/*

fail() {
  echo "FAIL: $1" >&2
  echo "--- log" >&2
  cat "$LOG" 2> /dev/null || true
  echo "--- err" >&2
  cat "$d/err" 2> /dev/null || true
  exit 1
}

reset() {
  : > "$LOG"
  : > "$HC_ENV_LOG"
  : > "$d/err"
  rm -f "$CLIP_AT_PASTE" "$CLIP_TYPE_AT_PASTE" "$CLIP_DIR/current_bytes" "$CLIP_DIR/current_type"
  rm -rf "$CLIP_DIR"
  mkdir -p "$CLIP_DIR"
}

run_paste() {
  status=0
  "$subject" 2> "$d/err" || status=$?
}

set_win() {
  jq -nc --arg c "$1" --arg a "$2" --argjson tags "${3:-[]}" '{class: $c, address: $a, tags: $tags}' > "$HYPR_ACTIVE_JSON"
}

want_send_key_state() {
  mods=$1
  addr=${2:-}
  if [ -n "$addr" ]; then
    printf 'hyprctl dispatch function() hl.dispatch(hl.dsp.send_key_state({ mods = "%s", key = "V", state = "down", window = "address:%s" })); hl.timer(function() hl.dispatch(hl.dsp.send_key_state({ mods = "%s", key = "V", state = "up", window = "address:%s" })) end, { timeout = 50, type = "oneshot" }) end\n' \
      "$mods" "$addr" "$mods" "$addr"
  else
    printf 'hyprctl dispatch function() hl.dispatch(hl.dsp.send_key_state({ mods = "%s", key = "V", state = "down" })); hl.timer(function() hl.dispatch(hl.dsp.send_key_state({ mods = "%s", key = "V", state = "up" })) end, { timeout = 50, type = "oneshot" }) end\n' \
      "$mods" "$mods"
  fi
}

cat > "$d/data/reflexd.env" <<'EOF'
REFLEX_TOKEN=rxsecret123
HC_SESSION=workcore
REFLEX_CORE_SOCKET=/run/user/1000/herdr-core/workcore.sock
EOF

# 1. Focused local agent terminal (reflex.t7 from reflex-attach) + clipboard PNG +
# special chars & Unicode in the returned path: calls `hc put t7 <png>`,
# exports HC_SESSION/HC_SOCKET, unsets HC_TERMINAL_ID & REFLEX_TOKEN, puts
# escaped path on clipboard (no newline), sends one CTRL SHIFT + V down/up
# paste to 0x55a1b2c3, and restores the PNG.
reset
set_win "reflex.t7" "0x55a1b2c3"
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
raw_remote=$(cat <<'EOF'
/tmp/hc/t7/café (1)&$;\'"@+,_-./img.png
EOF
)
want_esc=$(cat <<'EOF'
/tmp/hc/t7/café\ \(1\)\&\$\;\\\'\"@+,_-./img.png
EOF
)
export STUB_HC_PATH="$raw_remote"
HC_TERMINAL_ID=t99 REFLEX_TOKEN=rxsecret123 run_paste
unset STUB_HC_PATH
[ "$status" = 0 ] || fail "case 1 exited $status"
grep -q '^hc put t7 .*/image-.*\.png$' "$LOG" || fail "case 1 missing hc put t7"
grep -qx 'HC_SESSION=workcore HC_SOCKET=/run/user/1000/herdr-core/workcore.sock HC_TERMINAL_ID=UNSET REFLEX_TOKEN=UNSET' "$HC_ENV_LOG" ||
  fail "case 1 hc env mismatch: $(cat "$HC_ENV_LOG")"
[ -f "$CLIP_AT_PASTE" ] || fail "case 1 never snapped clipboard at paste time"
got_at_paste=$(cat "$CLIP_AT_PASTE")
[ "$got_at_paste" = "$want_esc" ] || fail "case 1 escaped path mismatch: [$got_at_paste] != [$want_esc]"
[ "$(wc -l < "$CLIP_AT_PASTE")" -eq 0 ] || fail "case 1 pasted a trailing newline"
[ "$(grep -c '^hyprctl dispatch ' "$LOG")" -eq 1 ] || fail "case 1 did not send exactly one paste"
[ "$(grep '^hyprctl dispatch ' "$LOG")" = "$(want_send_key_state "CTRL SHIFT" "0x55a1b2c3")" ] ||
  fail "case 1 wrong paste shortcut"
[ "$(cat "$CLIP_DIR/current_type")" = "image/png" ] || fail "case 1 clipboard type not restored"
[ "$(cat "$CLIP_DIR/current_bytes")" = "PNGORIG" ] || fail "case 1 clipboard PNG bytes not restored"
! grep -q '^notify ' "$LOG" || fail "case 1 sent unexpected notification"

# 1a. Focused remote shell window (reflex.vps/t3 opened by reflex-open-in with
# --app-id=reflex.<address>; NOT a remote agent window, since reflex-attach
# opens remote agent panes in reflex-web): calls `hc put vps/t3 <png>`, puts
# escaped remote path on clipboard, sends one CTRL SHIFT + V paste, restores PNG.
reset
set_win "reflex.vps/t3" "0x55a1b2c4"
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
export STUB_HC_PATH='/tmp/hc/vps t3/shot (1).png'
run_paste
unset STUB_HC_PATH
[ "$status" = 0 ] || fail "case 1a exited $status"
grep -q '^hc put vps/t3 .*/image-.*\.png$' "$LOG" || fail "case 1a missing hc put vps/t3"
[ "$(cat "$CLIP_AT_PASTE")" = '/tmp/hc/vps\ t3/shot\ \(1\).png' ] || fail "case 1a escaped path mismatch"
[ "$(grep -c '^hyprctl dispatch ' "$LOG")" -eq 1 ] || fail "case 1a did not send exactly one paste"
[ "$(grep '^hyprctl dispatch ' "$LOG")" = "$(want_send_key_state "CTRL SHIFT" "0x55a1b2c4")" ] ||
  fail "case 1a wrong paste shortcut"
[ "$(cat "$CLIP_DIR/current_type")" = "image/png" ] || fail "case 1a clipboard type not restored"
[ "$(cat "$CLIP_DIR/current_bytes")" = "PNGORIG" ] || fail "case 1a clipboard PNG bytes not restored"
! grep -q '^notify ' "$LOG" || fail "case 1a sent unexpected notification"

# 1b. Per-call REFLEX_HC_SESSION never inherits REFLEX_CORE_SOCKET from env or reflexd.env.
reset
set_win "reflex.t7" "0x55a1b2c3"
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
REFLEX_HC_SESSION=altcore REFLEX_CORE_SOCKET=/wrong.sock run_paste
[ "$status" = 0 ] || fail "case 1b exited $status"
grep -qx 'HC_SESSION=altcore HC_SOCKET= HC_TERMINAL_ID=UNSET REFLEX_TOKEN=UNSET' "$HC_ENV_LOG" ||
  fail "case 1b leaked REFLEX_CORE_SOCKET: $(cat "$HC_ENV_LOG")"

# 1c. When reflexd.env has no REFLEX_CORE_SOCKET, env REFLEX_CORE_SOCKET is NOT
# used as fallback (matches reflex-attach).
reset
mkdir -p "$d/data_nosock"
printf 'HC_SESSION=workcore\n' > "$d/data_nosock/reflexd.env"
set_win "reflex.t7" "0x55a1b2c3"
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
REFLEX_DATA="$d/data_nosock" REFLEX_CORE_SOCKET=/wrong.sock run_paste
[ "$status" = 0 ] || fail "case 1c exited $status"
grep -qx 'HC_SESSION=workcore HC_SOCKET= HC_TERMINAL_ID=UNSET REFLEX_TOKEN=UNSET' "$HC_ENV_LOG" ||
  fail "case 1c used env REFLEX_CORE_SOCKET fallback: $(cat "$HC_ENV_LOG")"

# 2. Focused reflex.t7 + text/uri-list (file:// URI with %20): decodes URI,
# calls `hc put t7 "<dir>/my pic.png"`, pastes escaped path, restores uri-list.
reset
set_win "reflex.t7" "0xdeadbeef"
printf 'FILEPNG' > "$d/src/my pic.png"
printf 'file://%s/src/my%%20pic.png\n' "$d" > "$CLIP_DIR/text_uri-list"
printf 'text/uri-list\n' > "$CLIP_DIR/types"
STUB_HC_PATH="/tmp/hc/t7/my pic.png"
export STUB_HC_PATH
run_paste
unset STUB_HC_PATH
[ "$status" = 0 ] || fail "case 2 exited $status"
grep -qx "hc put t7 $d/src/my pic.png" "$LOG" || fail "case 2 missing decoded file path in hc put"
[ "$(cat "$CLIP_AT_PASTE")" = '/tmp/hc/t7/my\ pic.png' ] || fail "case 2 escaped path mismatch"
[ "$(cat "$CLIP_DIR/current_type")" = "text/uri-list" ] || fail "case 2 uri-list type not restored"

# 3. Text on clipboard (even with image/png present) in a reflex terminal
# (e.g. reflex.t7 or a reflex-open-in remote shell reflex.vps/t3):
# only the paste shortcut is sent, no hc and no wl-copy.
reset
set_win "reflex.t7" "0x55a1b2c3"
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'hello' > "$CLIP_DIR/text_plain"
printf 'image/png\ntext/plain\n' > "$CLIP_DIR/types"
run_paste
[ "$status" = 0 ] || fail "case 3 exited $status"
! grep -q '^hc ' "$LOG" || fail "case 3 called hc for text clipboard"
! grep -q '^wl-copy ' "$LOG" || fail "case 3 called wl-copy for text clipboard"
[ "$(grep -c '^hyprctl dispatch ' "$LOG")" -eq 1 ] || fail "case 3 did not send exactly one paste"
[ "$(grep '^hyprctl dispatch ' "$LOG")" = "$(want_send_key_state "CTRL SHIFT" "0x55a1b2c3")" ] ||
  fail "case 3 wrong paste shortcut"

# 4a. Non-reflex browser window (including the reflex-web Chrome web app) with
# image on clipboard: o.universal_paste, no hc.
for browser_class in "google-chrome" "chrome-127.0.0.1__-Default"; do
  reset
  set_win "$browser_class" "0x112233"
  printf 'PNGORIG' > "$CLIP_DIR/image_png"
  printf 'image/png\n' > "$CLIP_DIR/types"
  run_paste
  [ "$status" = 0 ] || fail "case 4a ($browser_class) exited $status"
  ! grep -q '^hc ' "$LOG" || fail "case 4a ($browser_class) called hc for non-reflex window"
  ! grep -q '^wl-copy ' "$LOG" || fail "case 4a ($browser_class) called wl-copy for non-reflex window"
  [ "$(grep -c '^hyprctl dispatch ' "$LOG")" -eq 1 ] || fail "case 4a ($browser_class) did not send exactly one paste"
  grep -qx 'hyprctl dispatch o.universal_paste' "$LOG" ||
    fail "case 4a ($browser_class) did not use o.universal_paste"
done

# 4b. Non-reflex browser window when o.universal_paste is unavailable: CTRL+V fallback.
reset
set_win "google-chrome" "0x112233"
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
STUB_HYPR_NO_UNIVERSAL=1 run_paste
[ "$status" = 0 ] || fail "case 4b exited $status"
! grep -q '^hc ' "$LOG" || fail "case 4b called hc for non-reflex window"
! grep -q '^wl-copy ' "$LOG" || fail "case 4b called wl-copy for non-reflex window"
[ "$(grep -c '^hyprctl dispatch ' "$LOG")" -eq 1 ] || fail "case 4b did not send exactly one paste"
[ "$(grep '^hyprctl dispatch ' "$LOG")" = "$(want_send_key_state "CTRL" "0x112233")" ] ||
  fail "case 4b wrong browser paste shortcut"

# 5a. Non-reflex terminal window (Alacritty, tagged terminal*): o.universal_paste, no hc.
reset
set_win "Alacritty" "0x445566" '["terminal*"]'
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
run_paste
[ "$status" = 0 ] || fail "case 5a exited $status"
! grep -q '^hc ' "$LOG" || fail "case 5a called hc for plain terminal"
[ "$(grep -c '^hyprctl dispatch ' "$LOG")" -eq 1 ] || fail "case 5a did not send exactly one paste"
grep -qx 'hyprctl dispatch o.universal_paste' "$LOG" ||
  fail "case 5a did not use o.universal_paste"

# 5b. Non-reflex terminal window when o.universal_paste is unavailable: CTRL SHIFT+V fallback.
reset
set_win "Alacritty" "0x445566" '["terminal*"]'
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
STUB_HYPR_NO_UNIVERSAL=1 run_paste
[ "$status" = 0 ] || fail "case 5b exited $status"
! grep -q '^hc ' "$LOG" || fail "case 5b called hc for plain terminal"
[ "$(grep -c '^hyprctl dispatch ' "$LOG")" -eq 1 ] || fail "case 5b did not send exactly one paste"
[ "$(grep '^hyprctl dispatch ' "$LOG")" = "$(want_send_key_state "CTRL SHIFT" "0x445566")" ] ||
  fail "case 5b wrong terminal paste shortcut"

# 5c. Local shell window (reflex.shell from reflex-open-in) with image on clipboard:
# treated as a plain terminal (no hc, no wl-copy, no notice, one CTRL SHIFT+V).
reset
set_win "reflex.shell" "0x778899" '[]'
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
run_paste
[ "$status" = 0 ] || fail "case 5c exited $status"
! grep -q '^hc ' "$LOG" || fail "case 5c called hc for reflex.shell"
! grep -q '^wl-copy ' "$LOG" || fail "case 5c called wl-copy for reflex.shell"
! grep -q '^notify ' "$LOG" || fail "case 5c sent notification for reflex.shell"
[ "$(grep -c '^hyprctl dispatch ' "$LOG")" -eq 1 ] || fail "case 5c did not send exactly one paste"
[ "$(grep '^hyprctl dispatch ' "$LOG")" = "$(want_send_key_state "CTRL SHIFT" "0x778899")" ] ||
  fail "case 5c wrong reflex.shell paste shortcut"

# 5d. Local terminal-editor window (reflex.editor from reflex-open-in) with image on clipboard:
# treated as a plain terminal (no hc, no wl-copy, no notice, one CTRL SHIFT+V).
reset
set_win "reflex.editor" "0x8899aa" '[]'
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
run_paste
[ "$status" = 0 ] || fail "case 5d exited $status"
! grep -q '^hc ' "$LOG" || fail "case 5d called hc for reflex.editor"
! grep -q '^wl-copy ' "$LOG" || fail "case 5d called wl-copy for reflex.editor"
! grep -q '^notify ' "$LOG" || fail "case 5d sent notification for reflex.editor"
[ "$(grep -c '^hyprctl dispatch ' "$LOG")" -eq 1 ] || fail "case 5d did not send exactly one paste"
[ "$(grep '^hyprctl dispatch ' "$LOG")" = "$(want_send_key_state "CTRL SHIFT" "0x8899aa")" ] ||
  fail "case 5d wrong reflex.editor paste shortcut"

# 6. Hostile window classes: refused with exit 2; hc, wl-copy, and dispatch never run.
for bad in 'reflex.;rm' 'reflex.' 'reflex.-flag' 'reflex.a/../b' 'reflex.t3
evil' 'reflex.t3
' 'reflex.shell
evil'; do
  reset
  set_win "$bad" "0x999999"
  printf 'PNGORIG' > "$CLIP_DIR/image_png"
  printf 'image/png\n' > "$CLIP_DIR/types"
  run_paste
  [ "$status" = 2 ] || fail "case 6 bad class [$bad] exited $status, not 2"
  [ ! -s "$LOG" ] || fail "case 6 bad class [$bad] ran commands: $(cat "$LOG")"
done

# 7. Failures: only hc put errors get "Couldn't put the image there: "; missing
# files, empty paths, and control-byte paths match Mac Attachments.swift without
# the prefix, leave clipboard alone, and send no paste shortcut.
reset
set_win "reflex.t7" "0x55a1b2c3"
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
STUB_HC_FAIL=1 run_paste
[ "$status" = 1 ] || fail "case 7a exited $status, not 1"
grep -qF 'notify Reflex | Couldn'\''t put the image there: no terminal "t7"' "$LOG" ||
  fail "case 7a missing failure notification"
! grep -q '^wl-copy ' "$LOG" || fail "case 7a touched clipboard after hc put failure"
! grep -q '^hyprctl dispatch ' "$LOG" || fail "case 7a pasted after hc put failure"

reset
set_win "reflex.t7" "0x55a1b2c3"
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
STUB_HC_EMPTY=1 run_paste
[ "$status" = 1 ] || fail "case 7b exited $status, not 1"
grep -qF "notify Reflex | herdr-core didn't say where it put the image." "$LOG" ||
  fail "case 7b missing empty-path notification"
! grep -qF "Couldn't put the image there:" "$LOG" || fail "case 7b wrongly prefixed empty-path notification"
! grep -q '^hyprctl dispatch ' "$LOG" || fail "case 7b pasted after empty path"

# 7c. Missing file in text/uri-list: notifies without prefix, no hc, no paste.
reset
set_win "reflex.t7" "0x55a1b2c3"
printf 'file://%s/src/missing.png\n' "$d" > "$CLIP_DIR/text_uri-list"
printf 'text/uri-list\n' > "$CLIP_DIR/types"
run_paste
[ "$status" = 1 ] || fail "case 7c exited $status, not 1"
grep -qF "notify Reflex | Couldn't read missing.png." "$LOG" ||
  fail "case 7c missing unreadable-file notification"
! grep -qF "Couldn't put the image there:" "$LOG" || fail "case 7c wrongly prefixed unreadable-file notification"
! grep -q '^hc ' "$LOG" || fail "case 7c called hc for missing file"
! grep -q '^wl-copy ' "$LOG" || fail "case 7c touched clipboard for missing file"
! grep -q '^hyprctl dispatch ' "$LOG" || fail "case 7c pasted for missing file"

# 7d. Control bytes in returned hc put path (embedded/trailing newline, ESC
# bracketed-paste breakout, plain text ESC): refused before escaping/pasting.
for bad_kind in json-nl json-trail-nl json-esc plain-esc; do
  reset
  set_win "reflex.t7" "0x55a1b2c3"
  printf 'PNGORIG' > "$CLIP_DIR/image_png"
  printf 'image/png\n' > "$CLIP_DIR/types"
  case $bad_kind in
    json-nl)
      STUB_HC_PATH=$(printf '/tmp/hc/t7/a\nb.png')
      unset STUB_HC_PLAIN_OUT
      ;;
    json-trail-nl)
      STUB_HC_PATH=$(printf '/tmp/hc/t7/a.png\nx')
      STUB_HC_PATH=${STUB_HC_PATH%x}
      unset STUB_HC_PLAIN_OUT
      ;;
    json-esc)
      STUB_HC_PATH=$(printf '/tmp/hc/t7/a\033[201~evil.png')
      unset STUB_HC_PLAIN_OUT
      ;;
    plain-esc)
      STUB_HC_PATH=$(printf '/tmp/hc/t7/a\033[201~evil.png')
      export STUB_HC_PLAIN_OUT=1
      ;;
  esac
  export STUB_HC_PATH
  run_paste
  unset STUB_HC_PATH STUB_HC_PLAIN_OUT
  [ "$status" = 1 ] || fail "case 7d ($bad_kind) exited $status, not 1"
  grep -qF "notify Reflex | herdr-core returned an invalid path." "$LOG" ||
    fail "case 7d ($bad_kind) missing invalid-path notification"
  ! grep -q '^wl-copy ' "$LOG" || fail "case 7d ($bad_kind) touched clipboard"
  ! grep -q '^hyprctl dispatch ' "$LOG" || fail "case 7d ($bad_kind) sent paste"
done

# 7e. Valid plain-text hc put output succeeds and escapes the path.
reset
set_win "reflex.t7" "0x55a1b2c3"
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
STUB_HC_PLAIN_OUT=1 STUB_HC_PATH="/tmp/hc/t7/plain pic.png"
export STUB_HC_PLAIN_OUT STUB_HC_PATH
run_paste
unset STUB_HC_PLAIN_OUT STUB_HC_PATH
[ "$status" = 0 ] || fail "case 7e exited $status"
[ "$(cat "$CLIP_AT_PASTE")" = '/tmp/hc/t7/plain\ pic.png' ] || fail "case 7e plain-text escaped path mismatch"

# 8. Legacy Hyprland sendshortcut fallback (when Lua send_key_state is unavailable).
reset
set_win "reflex.t7" "0x55a1b2c3"
printf 'PNGORIG' > "$CLIP_DIR/image_png"
printf 'image/png\n' > "$CLIP_DIR/types"
STUB_HYPR_LEGACY=1 run_paste
[ "$status" = 0 ] || fail "case 8 exited $status"
grep -qx 'hyprctl dispatch sendshortcut CTRL SHIFT, V, address:0x55a1b2c3' "$LOG" ||
  fail "case 8 legacy sendshortcut fallback failed"

# 9. install.sh bindPasteImage + printKeysCrib tests: SUPER+CTRL+V when free,
# SUPER+ALT+V when SUPER+CTRL+V is taken (e.g. Omarchy Clipboard manager),
# idempotent on rerun, silent/taken/missing bindings.lua, and recovery when
# bindings.lua lost the line.
sed -n '/^# ask-bar-functions-start$/,/^# ask-bar-functions-end$/p' linux/install.sh > "$d/ask.sh"
[ -s "$d/ask.sh" ] || fail "case 9 could not extract ask-bar functions from linux/install.sh"
sed -n '/^# paste-image-functions-start$/,/^# paste-image-functions-end$/p' linux/install.sh > "$d/paste.sh"
[ -s "$d/paste.sh" ] || fail "case 9 could not extract paste-image functions from linux/install.sh"

mkdir -p "$d/cfg/hypr" "$d/share"
binds=$d/cfg/hypr/bindings.lua
hypr_json=$d/binds.json
hypr_log=$d/hypr.log
export HYPR_BINDS_JSON="$hypr_json" HYPR_LOG="$hypr_log"

run_bind() {
  : > "$hypr_log"
  XDG_CONFIG_HOME="$d/cfg" share="$d/share" HYPR_SILENT="${1:-}" \
    sh -eu -c '. "$1"; . "$2"; bindPasteImage; printKeysCrib' _ "$d/ask.sh" "$d/paste.sh" > "$d/bind.out"
}

# 9a. SUPER+CTRL+V free -> binds SUPER + CTRL + V, reloads Hyprland, idempotent on rerun.
printf '%s\n' '[]' > "$hypr_json"
printf '%s\n' '-- user binds' > "$binds"
run_bind
# shellcheck disable=SC2016 # $HOME is literal in the Lua bind line
grep -qF 'o.bind("SUPER + CTRL + V", "Reflex Paste Image", '\''"$HOME/.local/share/reflex/bin/reflex-paste-image"'\'')' "$binds" ||
  fail "case 9a did not append SUPER+CTRL+V bind"
[ "$(wc -l < "$hypr_log")" -eq 1 ] || fail "case 9a did not reload Hyprland"
grep -qxF 'Terminal image paste: SUPER+CTRL+V' "$d/bind.out" || fail "case 9a output mismatch"
cp "$binds" "$d/binds.before"
run_bind
cmp -s "$binds" "$d/binds.before" || fail "case 9a rerun modified bindings.lua"
[ ! -s "$hypr_log" ] || fail "case 9a rerun reloaded Hyprland"

# 9b. SUPER+CTRL+V taken (Omarchy modmask 68) -> binds SUPER + ALT + V (modmask 72)
# and prints it in printKeysCrib.
printf '%s\n' '[{"modmask":68,"submap":"","key":"V","description":"Clipboard manager"}]' > "$hypr_json"
printf '%s\n' '-- user binds' > "$binds"
run_bind
# shellcheck disable=SC2016 # $HOME is literal in the Lua bind line
grep -qF 'o.bind("SUPER + ALT + V", "Reflex Paste Image", '\''"$HOME/.local/share/reflex/bin/reflex-paste-image"'\'')' "$binds" ||
  fail "case 9b did not fall back to SUPER+ALT+V"
[ "$(wc -l < "$hypr_log")" -eq 1 ] || fail "case 9b did not reload Hyprland"
grep -qxF 'Terminal image paste: SUPER+ALT+V' "$d/bind.out" || fail "case 9b output mismatch"
grep -qxF '  SUPER+ALT+V    paste a clipboard image into an agent terminal' "$d/bind.out" ||
  fail "case 9b crib missing SUPER+ALT+V"

# 9c. Both taken -> binds nothing, no reload, crib omits paste line.
printf '%s\n' '[{"modmask":68,"submap":"","key":"V","description":"Clipboard manager"},{"modmask":72,"submap":"","key":"V","description":"Other"}]' > "$hypr_json"
printf '%s\n' '-- user binds' > "$binds"
run_bind
! grep -q 'reflex-paste-image' "$binds" || fail "case 9c bound despite both taken"
[ ! -s "$hypr_log" ] || fail "case 9c reloaded Hyprland"
! grep -q 'paste a clipboard image' "$d/bind.out" || fail "case 9c crib wrongly listed paste chord"

# 9d. Hyprland silent -> binds nothing.
printf '%s\n' '-- user binds' > "$binds"
run_bind 1
! grep -q 'reflex-paste-image' "$binds" || fail "case 9d bound when Hyprland silent"

# 9e. Missing bindings.lua -> does not create it.
rm -f "$binds"
run_bind
[ ! -e "$binds" ] || fail "case 9e created missing bindings.lua"

# 9f. Recovery when bindings.lua lost the line while Reflex Paste Image is live.
printf '%s\n' '[{"modmask":68,"submap":"","key":"V","description":"Reflex Paste Image"}]' > "$hypr_json"
printf '%s\n' '-- rewritten' > "$binds"
run_bind
grep -qF 'o.bind("SUPER + CTRL + V", "Reflex Paste Image"' "$binds" ||
  fail "case 9f recovery did not restore SUPER+CTRL+V"

echo "ok: reflex-paste-image"
