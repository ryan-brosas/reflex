#!/bin/sh
# Install Reflex on Omarchy (and other systemd Linux): reflexd as a user
# service, its web UI and scripts, and an hourly index of the folders on
# your other hc machines. Run it again to update: it rebuilds, recopies and
# restarts, and keeps your token and settings.
#
#   linux/install.sh
#   REFLEX_ROOTS=/src:/work linux/install.sh   first install: search these folders
#
# Settings live in ~/.local/share/reflex/reflexd.env (private, yours to edit;
# `systemctl --user restart reflexd` after a change).
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
share=${XDG_DATA_HOME:-$HOME/.local/share}/reflex
bin=$HOME/.local/bin
units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
envfile=$share/reflexd.env

need() {
  command -v "$1" > /dev/null 2>&1 || {
    echo "install: needs $1 ($2)" >&2
    exit 1
  }
}
need bun "https://bun.sh"
need hc "herdr-core"
need jq "package jq"
need curl "package curl"
need systemctl "systemd"
[ "$(uname -m)" = x86_64 ] || {
  echo "install: only x86_64 Linux for now" >&2
  exit 1
}
[ "$share" = "$HOME/.local/share/reflex" ] || {
  echo "install: the units expect ~/.local/share/reflex; unset XDG_DATA_HOME" >&2
  exit 1
}

echo "Building reflexd"
(cd "$repo/daemon" && bun run --silent build:linux > /dev/null)
mkdir -p "$bin" "$share" "$units"
install -m 755 "$repo/build/reflexd-linux-x64" "$bin/reflexd.new"
mv "$bin/reflexd.new" "$bin/reflexd"

# The web UI and scripts, copied so a branch switch in the checkout cannot
# change the running app.
for d in web scripts bin; do rm -rf "${share:?}/$d.new"; done
cp -R "$repo/web" "$share/web.new"
mkdir -p "$share/scripts.new" "$share/bin.new"
install -m 755 "$repo/scripts/reflex-scan.sh" "$share/scripts.new/"
install -m 755 "$repo/linux/bin/reflex-machines.sh" "$share/bin.new/"
for d in web scripts bin; do
  rm -rf "${share:?}/$d"
  mv "$share/$d.new" "$share/$d"
done

# One private settings file with the token, made once and then kept.
if [ ! -f "$envfile" ]; then
  token=rx$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  (
    umask 077
    {
      echo "# Reflex settings: read by reflexd and the bar. Private: holds your token."
      echo "REFLEX_TOKEN=$token"
      echo "# Folders the Ask bar searches, colon-separated."
      echo "REFLEX_ROOTS=${REFLEX_ROOTS:-$HOME/VCS}"
      echo "# The agent new tasks start with: pi, claude, codex, opencode, ..."
      echo "# REFLEX_HARNESS=pi"
    } > "$envfile"
  )
  echo "Wrote $envfile"
fi
chmod 600 "$envfile"

for u in reflexd.service reflex-machines.service reflex-machines.timer; do
  install -m 644 "$repo/linux/systemd/$u" "$units/$u"
done
systemctl --user daemon-reload
systemctl --user enable --quiet reflexd.service reflex-machines.timer
systemctl --user restart reflexd.service reflex-machines.timer

port=$(sed -n 's/^REFLEX_PORT=//p' "$envfile" | tail -n 1)
port=${port:-47823}
i=0
until curl -fs -m 2 -o /dev/null "http://127.0.0.1:$port/api/health"; do
  i=$((i + 1))
  [ "$i" -lt 30 ] || {
    echo "install: reflexd did not answer; see: journalctl --user -u reflexd" >&2
    exit 1
  }
  sleep 0.5
done
systemctl --user start --no-block reflex-machines.service
echo "reflexd is running on 127.0.0.1:$port (web UI: http://127.0.0.1:$port)"

if ! command -v secret-tool > /dev/null 2>&1 ||
  ! secret-tool lookup service dev.reflex.jev > /dev/null 2>&1; then
  echo "To let the Ask bar route tasks, store your decision-model key once:"
  echo "  secret-tool store --label='Reflex decision key' service dev.reflex.jev"
fi
