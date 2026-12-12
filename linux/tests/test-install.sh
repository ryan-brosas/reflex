#!/bin/sh
# Test linux/install.sh's install list: every helper in linux/bin is copied to
# ~/.local/share/reflex/bin, and every bare command the web Settings prints is
# linked into ~/.local/bin, so no Settings row can tell you to run something an
# installed machine does not have. Hermetic: reads install.sh, runs nothing.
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

echo "ok: install"
