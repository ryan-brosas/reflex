#!/bin/sh
# Test linux/bin/reflex-image with fake wl-paste, magick and hc: a clipboard
# image becomes a PNG of at most 2048 px in $XDG_RUNTIME_DIR/reflex (0700),
# text on the clipboard is left for the field, a file copied in a file
# manager keeps its own path, and --on MACHINE copies the file there through
# hc and prints the path there. Nothing but words reaches that machine.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-image

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/run" "$d/tmp" "$d/clip"
mkdir -p "$d/data"
export REFLEX_DATA="$d/data"
export XDG_RUNTIME_DIR="$d/run" TMPDIR="$d/tmp" CLIP_DIR="$d/clip" LOG="$d/log" D="$d"
export PATH="$d/bin:$PATH"
: > "$LOG"

# wl-paste: the clipboard is a folder of files named after their mime type,
# with "/" as "_", and a "types" file listing what is on it.
cat > "$d/bin/wl-paste" <<'EOF'
#!/bin/sh
case ${1:-} in
  --list-types)
    [ -f "$CLIP_DIR/types" ] || exit 1
    cat "$CLIP_DIR/types"
    ;;
  --no-newline) cat "$CLIP_DIR/text_plain" ;;
  --type)
    f=$(printf '%s' "$2" | tr '/' '_')
    [ -f "$CLIP_DIR/$f" ] || exit 1
    cat "$CLIP_DIR/$f"
    ;;
  *) exit 1 ;;
esac
EOF

# magick: writes the destination it was given, and says what it was asked.
cat > "$d/bin/magick" <<'EOF'
#!/bin/sh
echo "magick $*" >> "$LOG"
for a in "$@"; do last=$a; done
printf 'PNG\n' > "${last#png:}"
EOF

# hc: keeps the argv and the bytes it was given, and names the path there.
cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
echo "hc $*" >> "$LOG"
cat > "$D/hc-stdin"
[ -n "${STUB_HC_FAIL:-}" ] && exit 1
printf '/tmp/Reflex/image-1a2b3c4d.png\n'
EOF
cat > "$d/bin/ssh" <<'EOF'
#!/bin/sh
echo "ssh $*" >> "$LOG"
cat > "$D/ssh-stdin"
EOF
chmod +x "$d/bin"/*

fail() {
  echo "FAIL: $1"
  echo "--- out: $out"
  echo "--- log"
  cat "$LOG" 2> /dev/null || true
  echo "--- err"
  cat "$d/err" 2> /dev/null || true
  exit 1
}
status=0
out=
run() {
  status=0
  out=$("$subject" "$@" 2> "$d/err") || status=$?
}
reset() { : > "$LOG"; }
clip() { cp "$1" "$CLIP_DIR/$2"; }
empty_clip() { rm -rf "$CLIP_DIR"; mkdir -p "$CLIP_DIR"; }

# A PNG on the clipboard, nothing else: one PNG written, in the bar's own
# folder, named as the Mac names it, and private to you.
mkdir -p "$d/src"
printf 'PNGDATA' > "$d/src/a.png"
clip "$d/src/a.png" image_png
printf 'image/png\n' > "$d/clip/types"
reset
run --clip
[ "$status" = 0 ] || fail "--clip exited $status: $(cat "$d/err")"
case $out in "$XDG_RUNTIME_DIR/reflex/"image-*.png) ;; *) fail "wrote $out" ;; esac
[ -f "$out" ] || fail "no file at $out"
[ "$(cat "$out")" = PNG ] || fail "not the PNG magick wrote"
[ "$(stat -c %a "$d/run/reflex")" = 700 ] || fail "the folder is $(stat -c %a "$d/run/reflex"), not 700"
grep -q "magick .* -resize 2048x2048> .*png:" "$LOG" || fail "no 2048 cap in: $(cat "$LOG")"

# Two pastes are two files: one name each.
first=$out
run --clip
[ "$status" = 0 ] || fail "second --clip exited $status"
[ "$out" != "$first" ] || fail "the same name twice: $out"

# Plain text on the clipboard is for the field, image data or not.
reset
clip "$d/src/a.png" image_png
printf 'image/png\ntext/plain\n' > "$d/clip/types"
printf 'hello\n' > "$d/clip/text_plain"
run --clip
[ "$status" = 3 ] || fail "text with an image: exited $status, not 3"
[ -z "$out" ] || fail "text with an image gave $out"
[ ! -s "$LOG" ] || fail "wrote a PNG for a text paste"

# A file copied in a file manager keeps its own path, as it does on the Mac.
reset
printf 'file:///home/me/a%%20b.png\n' > "$d/clip/text_uri-list"
printf 'text/uri-list\n' > "$d/clip/types"
run --clip
[ "$status" = 0 ] || fail "--clip of a file URI exited $status"
[ "$out" = "file:///home/me/a%20b.png" ] || fail "file URI came back as $out"
[ ! -s "$LOG" ] || fail "converted a file that was already an image"

# A URI that is not an image, and nothing else: nothing to give.
reset
printf 'file:///home/me/notes.txt\n' > "$d/clip/text_uri-list"
printf 'text/uri-list\n' > "$d/clip/types"
run --clip
[ "$status" = 3 ] || fail "a text file: exited $status, not 3"

# An empty clipboard: nothing, and no error to show.
reset
empty_clip
run --clip
[ "$status" = 3 ] || fail "empty clipboard: exited $status, not 3"

# The text, as it is, without the newline wl-paste adds.
printf 'say this' > "$d/clip/text_plain"
printf 'text/plain\n' > "$d/clip/types"
run --text
[ "$status" = 0 ] || fail "--text exited $status"
[ "$out" = "say this" ] || fail "--text gave [$out]"

# Files as they are: a dropped image keeps its own path.
reset
run "$d/src/a.png"
[ "$status" = 0 ] || fail "a file exited $status"
[ "$out" = "$d/src/a.png" ] || fail "a file came back as $out"
run --exists "$d/src/a.png" "$d/src/gone.png"
[ "$status" = 0 ] || fail "--exists exited $status, not 0"
[ "$out" = "$d/src/a.png" ] || fail "--exists gave [$out]"
run --exists "$d/src/gone.png"
[ "$status" = 3 ] || fail "--exists with nothing left exited $status, not 3"
printf 'nope' > "$d/src/notes.txt"
run "$d/src/notes.txt"
[ "$status" = 4 ] || fail "a text file exited $status, not 4"

# Without an image tool, a PNG already is one; anything else is a no.
reset
mkdir -p "$d/nobin"
cp "$d/bin/wl-paste" "$d/nobin/wl-paste"
cp "$subject" "$d/nobin/reflex-image"
# Only the two copies are ours to chmod: the rest are symlinks to the system's
# own tools, and chmod would follow them to a file we do not own.
chmod +x "$d/nobin/wl-paste" "$d/nobin/reflex-image"
for t in cat tr date od cp mkdir chmod rm mktemp grep sed dirname; do
  ln -sf "$(command -v "$t")" "$d/nobin/$t" 2> /dev/null || true
done
printf 'PNGDATA' > "$d/src/b.png"
clip "$d/src/b.png" image_png
printf 'image/png\n' > "$d/clip/types"
status=0
out=$(PATH="$d/nobin" "$d/nobin/reflex-image" --clip 2> "$d/err") || status=$?
[ "$status" = 0 ] || fail "a PNG without ImageMagick exited $status: $(cat "$d/err")"
[ "$(cat "$out")" = PNGDATA ] || fail "the PNG was not copied as it was"
# Anything else needs one, and says so.
printf 'JPEGDATA' > "$d/src/c.jpg"
clip "$d/src/c.jpg" image_jpeg
printf 'image/jpeg\n' > "$d/clip/types"
status=0
out=$(PATH="$d/nobin" "$d/nobin/reflex-image" --clip 2> "$d/err") || status=$?
[ "$status" = 4 ] || fail "a JPEG without ImageMagick exited $status, not 4"
grep -q 'ImageMagick' "$d/err" || fail "no word about ImageMagick: $(cat "$d/err")"

# --on vps: the file goes there, and the path there is what comes back.
reset
run --on vps "$d/src/a.png"
[ "$status" = 0 ] || fail "--on exited $status: $(cat "$d/err")"
[ "$out" = "/tmp/Reflex/image-1a2b3c4d.png" ] || fail "--on gave $out"
grep -q '^hc exec --on vps ' "$LOG" || fail "no hc call: $(cat "$LOG")"
grep -q '/tmp/Reflex' "$LOG" || fail "the far path is not /tmp/Reflex: $(cat "$LOG")"
[ "$(cat "$d/hc-stdin")" = PNGDATA ] || fail "the file did not go over: $(cat "$d/hc-stdin")"
grep -q "a.png" "$LOG" || fail "the name did not go over: $(cat "$LOG")"

# A machine hc does not know: no call at all.
reset
run --on 'bad machine' "$d/src/a.png"
[ "$status" = 2 ] || fail "a bad machine exited $status, not 2"
[ ! -s "$LOG" ] || fail "called hc with a bad machine name"

# A name that would reach that machine's shell as more than a word: refused.
reset
cp "$d/src/a.png" "$d/src/a b.png"
run --on vps "$d/src/a b.png"
[ "$status" = 5 ] || fail "a spaced name exited $status, not 5"
[ ! -s "$LOG" ] || fail "called hc with a spaced name"

# hc failing: said, and nonzero.
reset
status=0
out=$(STUB_HC_FAIL=1 "$subject" --on vps "$d/src/a.png" 2> "$d/err") || status=$?
[ "$status" = 5 ] || fail "a failed copy exited $status, not 5"
[ -z "$out" ] || fail "a failed copy gave $out"
grep -q 'could not copy' "$d/err" || fail "no word about the failed copy: $(cat "$d/err")"

# hc failing but the machine has an ssh target: the same copy goes over ssh.
printf '{"rows":[{"id":"1","key":"vps","label":"vps","target":"me@vps.example"}]}' > "$d/data/machines.json"
cat > "$d/bin/ssh" <<'EOF'
#!/bin/sh
echo "ssh $*" >> "$LOG"
cat > "$D/ssh-stdin"
printf '/tmp/Reflex/image-1a2b3c4d.png\n'
EOF
reset
status=0
out=$(STUB_HC_FAIL=1 "$subject" --on vps "$d/src/a.png" 2> "$d/err") || status=$?
[ "$status" = 0 ] || fail "ssh fallback exited $status: $(cat "$d/err")"
[ "$out" = "/tmp/Reflex/image-1a2b3c4d.png" ] || fail "ssh fallback gave $out"
grep -q '^ssh -o BatchMode=yes -o ConnectTimeout=10 -- me@vps.example ' "$LOG" || fail "no ssh call: $(cat "$LOG")"
[ "$(cat "$d/ssh-stdin")" = PNGDATA ] || fail "the file did not go over ssh"
printf '{"rows":[{"key":"vps","label":"vps","target":"-oProxyCommand=x"}]}' > "$d/data/machines.json"
reset
status=0
out=$(STUB_HC_FAIL=1 "$subject" --on vps "$d/src/a.png" 2> "$d/err") || status=$?
[ "$status" = 5 ] || fail "an option-looking target exited $status, not 5"
! grep -q '^ssh ' "$LOG" || fail "ssh ran with a bad target"

echo "ok: reflex-image"
