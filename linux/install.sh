#!/bin/sh
# Install Reflex on Omarchy (and other systemd Linux): reflexd as a user
# service, its web UI and scripts, the `reflex` command, an hourly index of the folders on your
# other hc machines, "Reflex" in the app launcher for the web UI, and on
# Omarchy the rail: your agents as beads in the bar, and SUPER+R for the Ask bar. Run it again to update: it rebuilds, recopies and
# restarts, and keeps your token and settings, and where the rail sits in your bar.
#
#   linux/install.sh
#   REFLEX_ROOTS=/src:/work linux/install.sh   first install: limit search to these folders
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

# The web UI, the scripts, their integrations and the helpers, copied so a
# branch switch in the checkout cannot change the running app. integrations/
# goes beside scripts/ because scripts/reflex-gate.sh writes its pi and
# opencode hooks by copying from `$here/../integrations`: without it `reflex
# gate install pi` answers false and writes nothing (scripts/build-app.sh does
# the same for the Mac app).
for d in web scripts bin integrations; do rm -rf "${share:?}/$d.new"; done
cp -R "$repo/web" "$share/web.new"
cp -R "$repo/integrations" "$share/integrations.new"
mkdir -p "$share/scripts.new" "$share/bin.new"
install -m 755 "$repo/scripts/reflex-scan.sh" "$repo/scripts/reflex.sh" \
  "$repo/scripts/reflex-feed.sh" "$repo/scripts/reflex-gate.sh" "$share/scripts.new/"
install -m 755 "$repo/linux/bin/reflex-machines.sh" "$repo/linux/bin/reflex-web" \
  "$repo/linux/bin/reflex-decision-key" "$repo/linux/bin/reflex" \
  "$repo/linux/bin/reflex-attach" "$repo/linux/bin/reflex-scan" \
  "$repo/linux/bin/reflex-gate-hooks" "$repo/linux/bin/reflex-gate-idle" \
  "$repo/linux/bin/reflex-gate-set" "$share/bin.new/"
for d in web scripts bin integrations; do
  rm -rf "${share:?}/$d"
  mv "$share/$d.new" "$share/$d"
done
# The reflex command (feed, post, profile, ...), unless you have another.
if [ ! -e "$bin/reflex" ] || [ -L "$bin/reflex" ]; then
  ln -sfn "$share/bin/reflex" "$bin/reflex"
else
  echo "install: left your own $bin/reflex; Reflex's is $share/bin/reflex"
fi

# One private settings file with the token, made once and then kept.
if [ ! -f "$envfile" ]; then
  token=rx$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  (
    umask 077
    {
      echo "# Reflex settings: read by reflexd and the bar. Private: holds your token."
      echo "REFLEX_TOKEN=$token"
      echo "# Folders the Ask bar searches, colon-separated. \"auto\" scans \$HOME and"
      echo "# mounted drives under /mnt, /media, and /run/media/\$USER."
      echo "REFLEX_ROOTS=${REFLEX_ROOTS:-auto}"
      echo "# The agent new tasks start with: pi, claude, codex, opencode, ..."
      echo "# REFLEX_HARNESS=pi"
      echo "# Where the Ask bar makes new project folders. Unset: the first folder"
      echo "# in REFLEX_ROOTS, or your home with auto."
      echo "# REFLEX_NEW_ROOT=/path/to/projects"
      echo "# The Permission Guard: off, harmless or intent. Peek installs its"
      echo "# per-harness hooks and shows the last verdict; the web UI's Settings"
      echo "# page (Linux only) has the same pickers. An edit here applies live:"
      echo "# the bar pushes these to reflexd as soon as this file changes, and"
      echo "# how long the screen has been idle every 15 s."
      echo "# REFLEX_GATE_MODE=off"
      echo "# REFLEX_GATE_AWAY=auto"
      echo "# REFLEX_GATE_AWAY_IDLE_SEC=600"
      echo "# REFLEX_GATE_UNDO_MS=0"
      echo "# REFLEX_GATE_SHADOW=0"
    } > "$envfile"
  )
  echo "Wrote $envfile"
fi
chmod 600 "$envfile"

# The Permission Guard: the hooks that let Reflex answer a harness's permission
# prompt instead of asking you, and the idle time its away rule reads. Nothing
# is installed unless you say so here, and then only for the harnesses this
# machine runs (the Mac's Onboarding asks the same, once). The rail's Peek
# offers the same command per harness afterwards.
gatemode=$(sed -n "s/^REFLEX_GATE_MODE=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}\$/\1/p" "$envfile" | tail -n 1)
if ! command -v python3 > /dev/null 2>&1; then
  echo "Permission Guard: needs python3; its hooks were not offered"
elif [ -t 0 ]; then
  printf 'Install the Permission Guard hooks for the agent harnesses here (claude, agy, pi, opencode, codex)? [y/N] '
  answer=
  read -r answer || answer=
  case $answer in
    y | Y | yes | YES) "$share/bin/reflex-gate-hooks" install > /dev/null || true ;;
    *) echo "Permission Guard: off; install its hooks with: $share/bin/reflex-gate-hooks install" ;;
  esac
else
  echo "Permission Guard: no terminal to ask; install its hooks with: $share/bin/reflex-gate-hooks install"
  echo "  (one harness: $share/bin/reflex gate install claude --json)"
fi
# A rerun says what is hooked and in which mode, without changing either.
echo "Permission Guard: mode ${gatemode:-off} (REFLEX_GATE_MODE; set it with $share/bin/reflex-gate-set mode harmless, or in $envfile)"
if command -v python3 > /dev/null 2>&1; then
  "$share/bin/reflex-gate-hooks" status | sed 's/^/  /' || true
fi

for u in reflexd.service reflex-machines.service reflex-machines.timer; do
  install -m 644 "$repo/linux/systemd/$u" "$units/$u"
done
systemctl --user daemon-reload
systemctl --user enable --quiet reflexd.service reflex-machines.timer
systemctl --user restart reflexd.service reflex-machines.timer

port=$(sed -n "s/^REFLEX_PORT=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}\$/\1/p" "$envfile" | tail -n 1)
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
echo "reflexd is running on 127.0.0.1:$port"

# The web UI (inbox, feed, settings) as an Omarchy web app. reflex-web signs
# the window in with a single-use grant, so the launcher holds no token.
if command -v omarchy-webapp-install > /dev/null 2>&1; then
  omarchy-webapp-install Reflex "http://127.0.0.1:$port/" "$repo/web/icon-512.png" "$share/bin/reflex-web" > /dev/null
  echo "Web UI: Reflex in the app launcher (SUPER+SPACE)"
else
  echo "Web UI: run $share/bin/reflex-web"
fi

# The rail: Reflex's plugin in the Omarchy bar (beads, Peek, a notification
# when an agent waits). Copied, not linked. It goes at the start of the
# bar's right section on the first install only; a rerun leaves it where you
# moved it, or off if you turned it off.
if command -v omarchy-shell > /dev/null 2>&1; then
  plugins=${XDG_CONFIG_HOME:-$HOME/.config}/omarchy/plugins
  first=1
  [ -e "$plugins/reflex.rail" ] && first=0
  "$repo/linux/bin/reflex-rail-sync" --no-wait > /dev/null
  if ! omarchy-shell shell ping > /dev/null 2>&1; then
    echo "Bar: copied; once the shell is up: omarchy plugin enable reflex.rail --section right --index 0"
  else
    if [ "$first" = 1 ]; then
      omarchy-shell shell rescanPlugins > /dev/null
      omarchy plugin enable reflex.rail --section right --index 0 > /dev/null
    fi
    if omarchy plugin list --json | jq -e 'any(.[]; .id == "reflex.rail" and .enabled)' > /dev/null; then
      "$repo/linux/bin/reflex-rail-sync" > /dev/null
      echo "Bar: your agents as beads, on the right of the bar"
    else
      echo "Bar: the rail is off; turn it on with: omarchy plugin enable reflex.rail --section right --index 0"
    fi
  fi

  # SUPER+R opens the Ask bar: one line in your bindings.lua, added once. A
  # rerun leaves it, puts nothing back if you deleted it, and adds nothing
  # while SUPER+R already does something.
  binds=${XDG_CONFIG_HOME:-$HOME/.config}/hypr/bindings.lua
  if [ -f "$binds" ] && [ ! -e "$share/ask-key" ]; then
    # "taken", "free", or "" when Hyprland could not be asked (a TTY, SSH).
    superR=$(hyprctl binds -j 2> /dev/null | jq -r 'if any(.[]; .modmask == 64 and .key == "R") then "taken" else "free" end' 2> /dev/null)
    if grep -q 'reflex\.rail\.ask' "$binds"; then
      : > "$share/ask-key"
    elif [ "$superR" = taken ]; then
      echo "Ask bar: SUPER+R is taken; open it with: omarchy-shell reflex.rail ask"
    elif [ "$superR" != free ]; then
      echo "Ask bar: Hyprland did not answer, so SUPER+R was not bound. Run install.sh again inside Hyprland, or open it with: omarchy-shell reflex.rail ask"
    else
      printf '\n-- Reflex: SUPER+R opens the Ask bar.\no.bind("SUPER + R", "Reflex Ask", { ipc = "reflex.rail.ask" })\n' >> "$binds"
      hyprctl reload > /dev/null 2>&1 || true
      : > "$share/ask-key"
      echo "Ask bar: SUPER+R"
    fi
  fi
fi

if ! command -v secret-tool > /dev/null 2>&1 ||
  ! secret-tool lookup service dev.reflex.jev > /dev/null 2>&1; then
  echo "To let the Ask bar route tasks, store your decision-model key once, in your own terminal:"
  echo "  $share/bin/reflex-decision-key"
fi
