#!/bin/sh
# Test linux/bin/reflex-scan: automatic discovery of $HOME and mount roots
# (/mnt/*, /media/*, /run/media/$USER/*), explicit REFLEX_ROOTS override,
# deduplication, lost+found skipping, and inclusion of existing local non-git
# folders from usage.tsv.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-scan
real_scan=$PWD/scripts/reflex-scan.sh

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

mkrepo() {
  mkdir -p "$1"
  git -C "$1" init -q
  git -C "$1" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
}

mkdir -p "$d/home" "$d/mnt/ssd/work" "$d/mnt/hdd2/projects" "$d/mnt/lost+found" \
  "$d/run-media/alice/usb" "$d/plain-dir"
ln -s "$d/mnt/ssd" "$d/mnt/ssd-link"
mkrepo "$d/home/app-home"
mkrepo "$d/mnt/ssd/work/app-ssd"
mkrepo "$d/mnt/hdd2/projects/app-hdd2"
mkrepo "$d/run-media/alice/usb/app-usb"
mkrepo "$d/mnt/lost+found/ignored-repo"

printf '%s\n%s\nvps:/remote/app\n%s\n' \
  "$d/plain-dir" "$d/plain-dir" "$d/does-not-exist" > "$d/usage.tsv"

fail() {
  echo "FAIL: $1" >&2
  [ -f "$d/out" ] && cat "$d/out" >&2
  exit 1
}

# 1. auto mode discovers $HOME, all mounts, skips lost+found, deduplicates
# symlinked mounts, and adds existing local dirs from usage.tsv.
env -u REFLEX_ROOTS -u REFLEX_SCAN_DEPTH -u REFLEX_FOLDERS \
  HOME="$d/home" USER=alice \
  REFLEX_SCAN_SCRIPT="$real_scan" \
  REFLEX_MOUNT_BASES="$d/mnt:$d/run-media/alice" \
  REFLEX_USAGE="$d/usage.tsv" \
  "$subject" > "$d/out"

paths=$(cut -f1 "$d/out")
for want in \
  "$d/home/app-home" \
  "$d/mnt/ssd/work/app-ssd" \
  "$d/mnt/hdd2/projects/app-hdd2" \
  "$d/run-media/alice/usb/app-usb" \
  "$d/plain-dir"; do
  printf '%s\n' "$paths" | grep -qxF "$want" || fail "missing $want"
done
printf '%s\n' "$paths" | grep -qF "lost+found" && fail "scanned lost+found"
printf '%s\n' "$paths" | grep -qF "ssd-link" && fail "scanned duplicate symlinked mount"
printf '%s\n' "$paths" | grep -qF "does-not-exist" && fail "included missing usage path"
printf '%s\n' "$paths" | grep -qF "vps:" && fail "included remote usage path"

# 2. Explicit REFLEX_ROOTS is respected and does not add other mounts.
REFLEX_ROOTS="$d/mnt/hdd2" \
  HOME="$d/home" USER=alice \
  REFLEX_SCAN_SCRIPT="$real_scan" \
  REFLEX_MOUNT_BASES="$d/mnt:$d/run-media/alice" \
  REFLEX_USAGE="" \
  "$subject" > "$d/out"

paths=$(cut -f1 "$d/out")
printf '%s\n' "$paths" | grep -qxF "$d/mnt/hdd2/projects/app-hdd2" || fail "explicit root missed app-hdd2"
printf '%s\n' "$paths" | grep -qF "app-ssd" && fail "explicit root leaked app-ssd"
printf '%s\n' "$paths" | grep -qF "app-home" && fail "explicit root leaked app-home"

# 3. Default depth in auto mode is 5, while explicit REFLEX_SCAN_DEPTH wins.
cat > "$d/fake-scan.sh" <<'EOF'
#!/bin/sh
echo "roots=$REFLEX_ROOTS"
echo "depth=${REFLEX_SCAN_DEPTH:-unset}"
EOF
chmod +x "$d/fake-scan.sh"

env -u REFLEX_ROOTS -u REFLEX_SCAN_DEPTH \
  HOME="$d/home" USER=alice \
  REFLEX_SCAN_SCRIPT="$d/fake-scan.sh" \
  REFLEX_MOUNT_BASES="$d/mnt" \
  "$subject" > "$d/out"
grep -qx "depth=5" "$d/out" || fail "auto mode did not default depth to 5"

REFLEX_ROOTS=auto REFLEX_SCAN_DEPTH=7 \
  HOME="$d/home" USER=alice \
  REFLEX_SCAN_SCRIPT="$d/fake-scan.sh" \
  REFLEX_MOUNT_BASES="$d/mnt" \
  "$subject" > "$d/out"
grep -qx "depth=7" "$d/out" || fail "explicit depth overridden"

echo "ok: reflex-scan"
