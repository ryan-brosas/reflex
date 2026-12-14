#!/bin/sh
# Test linux/bin/reflex-add-folder (package G-choose-folder, claim
# Settings-1.7): a folder outside the roots is remembered in folders.txt once,
# and one a root already covers is not; bad paths are refused; the file is
# replaced whole, not appended to in place.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-add-folder

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

mkdir -p "$d/home/projects/app/.git" "$d/home/projects/notes" "$d/home/other" "$d/outside/new" "$d/outside/with space" "$d/data"
printf '# settings\nREFLEX_ROOTS=%s\n' "$d/home/projects" > "$d/data/reflexd.env"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

run() { env -u REFLEX_ROOTS HOME="$d/home" REFLEX_DATA="$d/data" "$subject" "$@"; }

lines() { wc -l < "$d/data/folders.txt" | tr -d ' '; }

# 1. A root already covers this folder: nothing to remember, no file.
out=$(run "$d/home/projects/app")
[ -z "$out" ] || fail "covered folder printed '$out'"
[ ! -e "$d/data/folders.txt" ] || fail "covered folder was written"

# 1b. A plain folder under a root is not a repository, so the scan would not
# list it: it is remembered.
out=$(run "$d/home/projects/notes")
[ "$out" = "$d/home/projects/notes" ] || fail "plain folder under a root printed '$out'"
grep -qxF "$d/home/projects/notes" "$d/data/folders.txt" || fail "plain folder under a root not remembered"
rm -f "$d/data/folders.txt"

# 1c. A repository under a root that the scan never reaches (hidden or build
# folder, or deeper than REFLEX_SCAN_DEPTH) is remembered; a reachable one is not.
p=$d/home/projects
mkdir -p "$p/.hidden/r/.git" "$p/node_modules/r/.git" "$p/a/b/c/d/e/f/.git" "$p/a/b/c/d/e/.git"
for r in "$p/.hidden/r" "$p/node_modules/r" "$p/a/b/c/d/e/f"; do
  out=$(run "$r")
  [ "$out" = "$r" ] || fail "repo the scan never reaches was treated as covered: $r ('$out')"
  grep -qxF "$r" "$d/data/folders.txt" || fail "unreached repo not remembered: $r"
done
out=$(run "$p/a/b/c/d/e")
[ -z "$out" ] || fail "repo within depth printed '$out'"
out=$(env REFLEX_SCAN_DEPTH=8 HOME="$d/home" REFLEX_DATA="$d/data" REFLEX_ROOTS="$p" "$subject" "$p/a/b/c/d/e/f")
[ -z "$out" ] || fail "REFLEX_SCAN_DEPTH was not honoured: '$out'"
rm -f "$d/data/folders.txt"

# 2. Outside the roots: printed, and remembered once, with trailing slashes
# gone.
out=$(run "$d/outside/new/")
[ "$out" = "$d/outside/new" ] || fail "printed '$out', wanted '$d/outside/new'"
grep -qxF "$d/outside/new" "$d/data/folders.txt" || fail "new folder not in folders.txt"
[ "$(lines)" = 1 ] || fail "wanted one line, got $(lines)"

# 3. Chosen again: still one line, and nothing printed (no reindex needed).
out=$(run "$d/outside/new")
[ -z "$out" ] || fail "second run printed '$out', wanted nothing"
[ "$(lines)" = 1 ] || fail "duplicate appended: $(lines) lines"

# 4. A path with a space is one argument, and stays one line.
run "$d/outside/with space" > /dev/null
grep -qxF "$d/outside/with space" "$d/data/folders.txt" || fail "space path missing"
[ "$(lines)" = 2 ] || fail "space path added $(lines) lines, wanted 2"

# 5. REFLEX_ROOTS in the environment wins over reflexd.env, quoted or not.
out=$(env HOME="$d/home" REFLEX_DATA="$d/data" REFLEX_ROOTS="$d/outside" "$subject" "$d/outside/new")
[ -z "$out" ] || fail "environment root did not cover it: '$out'"
out=$(env HOME="$d/home" REFLEX_DATA="$d/data" REFLEX_ROOTS="'$d/outside'" "$subject" "$d/outside/new")
[ -z "$out" ] || fail "quoted environment root did not cover it: '$out'"

# 6. auto: $HOME is a root, so a folder in it is covered; one outside is not.
mkdir -p "$d/auto" "$d/home2/app/.git"
printf 'REFLEX_ROOTS=auto\n' > "$d/auto/reflexd.env"
out=$(env -u REFLEX_ROOTS HOME="$d/home2" REFLEX_DATA="$d/auto" "$subject" "$d/home2/app")
[ -z "$out" ] || fail "auto root did not cover home: '$out'"
out=$(env -u REFLEX_ROOTS HOME="$d/home2" REFLEX_DATA="$d/auto" "$subject" "$d/outside/new")
[ "$out" = "$d/outside/new" ] || fail "auto did not add outside: '$out'"
grep -qxF "$d/outside/new" "$d/auto/folders.txt" || fail "auto file missing the path"

# 7. A last line in reflexd.env wins, as Ask.envPaths reads it.
printf "REFLEX_ROOTS=%s/home\nREFLEX_ROOTS='%s/outside'\n" "$d" "$d" > "$d/data/reflexd.env"
out=$(run "$d/outside/new")
[ -z "$out" ] || fail "last env line not used: '$out'"
printf '# settings\nREFLEX_ROOTS=%s\n' "$d/home/projects" > "$d/data/reflexd.env"

# 8. Bad paths are refused, and nothing is written.
refuse() {
  status=0
  run "$@" > /dev/null 2>&1 || status=$?
  [ "$status" = 2 ] || fail "expected exit 2 for '$*', got $status"
  [ "$(lines)" = 2 ] || fail "'$*' changed folders.txt"
}
# An existing relative directory must be refused by the absolute-path guard,
# not by the directory-existence check.
(
  cd "$d/home"
  status=0
  err=$(run other 2>&1) || status=$?
  [ "$status" = 2 ] || fail "expected exit 2 for relative 'other', got $status"
  case $err in
    *"not an absolute path"*) ;;
    *) fail "relative 'other' gave unexpected error: $err" ;;
  esac
)
[ "$(lines)" = 2 ] || fail "relative 'other' changed folders.txt"
refuse "$d/does-not-exist"
refuse /
refuse //
refuse ""
if run "$d/outside/new" extra > /dev/null 2>&1; then
  fail "two arguments accepted"
fi

# 9. No REFLEX_DATA: the default is $HOME/.local/share/reflex.
env -u REFLEX_DATA -u REFLEX_ROOTS -u XDG_DATA_HOME HOME="$d/home2" USER="${USER:-me}" \
  "$subject" "$d/outside/with space" > /dev/null
home_file=$d/home2/.local/share/reflex/folders.txt
grep -qxF "$d/outside/with space" "$home_file" || fail "default data folder not used"

# 10. install.sh ships it, since the bar names the installed copy.
grep -q 'reflex-add-folder' linux/install.sh || fail "install.sh does not install reflex-add-folder"

echo "reflex-add-folder: all cases passed"
