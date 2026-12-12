#!/bin/sh
# Install Reflex on Omarchy (and other systemd Linux): reflexd as a user
# service, its web UI and scripts, the `reflex` command, an hourly index of the folders on your
# other hc machines, "Reflex" in the app launcher for the web UI, and on
# Omarchy the rail: your agents as beads in the bar, and SUPER+R for the Ask bar. Run it again to update: it rebuilds, recopies and
# restarts, and keeps your token and settings, and where the rail sits in your bar.
# It ends with reflex-doctor: one line per thing Reflex needs from this
# machine, and the fix for anything missing.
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
# jev-fabric is what reflexd spawns for every decision (daemon/src/jev.ts),
# so nothing routes without it.
need jev-fabric "curl -fsSL https://raw.githubusercontent.com/fabric-runtime/jev-fabric/main/install.sh | sh"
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
for d in web scripts bin integrations; do rm -rf "${share:?}/$d.new"; done
cp -R "$repo/web" "$share/web.new"
mkdir -p "$share/scripts.new" "$share/bin.new"
# The reflex skill goes beside the scripts, where `reflex skill install`
# looks for it ($share/integrations/skills/reflex/SKILL.md), and the pi
# extension with it, so the copy the doctor points at outlives the checkout.
mkdir -p "$share/integrations.new"
cp -R "$repo/integrations/skills" "$share/integrations.new/skills"
install -m 644 "$repo/integrations/pi/reflex-shells.ts" "$share/integrations.new/"
install -m 755 "$repo/scripts/reflex-scan.sh" "$repo/scripts/reflex.sh" \
  "$repo/scripts/reflex-feed.sh" "$repo/scripts/reflex-gate.sh" "$share/scripts.new/"
install -m 755 "$repo/linux/bin/reflex-machines.sh" "$repo/linux/bin/reflex-web" \
  "$repo/linux/bin/reflex-decision-key" "$repo/linux/bin/reflex" \
  "$repo/linux/bin/reflex-attach" "$repo/linux/bin/reflex-scan" \
  "$repo/linux/bin/reflex-doctor" "$share/bin.new/"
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

# The reflex skill, into every agent on this machine that has a folder
# (~/.claude/skills, ~/.codex/skills, ~/.pi/agent/skills, ~/.gemini/config/
# skills), as the Mac app does at launch: agents then know how to move
# themselves, ask home and build a template. Safe to rerun: it copies over
# the one installed last time.
"$share/bin/reflex" skill install > /dev/null 2>&1 ||
  echo "install: the reflex skill was not installed; run it yourself: $share/bin/reflex skill install"

# The pi extension that writes the shell status reflexd reads, so a pi
# background shell keeps its session working instead of done
# (SettingsView-4.2). The Mac app installs this at launch (Onboarding.swift);
# on Linux this does, and only where pi has a folder.
if [ -d "$HOME/.pi" ]; then
  mkdir -p "$HOME/.pi/agent/extensions"
  install -m 644 "$repo/integrations/pi/reflex-shells.ts" "$HOME/.pi/agent/extensions/"
  echo "pi extension: ~/.pi/agent/extensions/reflex-shells.ts (background shells stay working)"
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

port=$(sed -n "s/^REFLEX_PORT=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}\$/\1/p" "$envfile" | tail -n 1)
port=${port:-47823}
i=0
until curl -fs -m 2 -o /dev/null "http://127.0.0.1:$port/api/health"; do
  i=$((i + 1))
  [ "$i" -lt 30 ] || {
    # Who holds the port: a reflexd started by hand, or one whose cgroup
    # outlived the unit, makes every start of the unit exit 1 again, so say
    # who it is instead of restarting into the loop (Daemon-1.5).
    holder=
    if command -v ss > /dev/null 2>&1; then
      holder=$(ss -ltnp "sport = :$port" 2> /dev/null |
        sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' | head -n 1)
    fi
    if [ -n "$holder" ]; then
      echo "install: port $port is held by pid $holder; kill it, or: systemctl --user stop reflexd" >&2
    fi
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

  # SUPER+R opens the Ask bar: one line in your bindings.lua. The file itself
  # is asked on every run rather than a marker from the first, so a bind you
  # deleted comes back, and one you added is not bound twice
  # (AccessGuide-1.0). It is only added while SUPER+R is otherwise free.
  binds=${XDG_CONFIG_HOME:-$HOME/.config}/hypr/bindings.lua
  if [ -f "$binds" ]; then
    if grep -q 'reflex\.rail\.ask' "$binds"; then
      echo "Ask bar: SUPER+R"
    else
      # "taken", "free", or "" when Hyprland could not be asked (a TTY, SSH).
      superR=$(hyprctl binds -j 2> /dev/null | jq -r 'if any(.[]; .modmask == 64 and .key == "R") then "taken" else "free" end' 2> /dev/null)
      if [ "$superR" = taken ]; then
        echo "Ask bar: SUPER+R is taken; open it with: omarchy-shell reflex.rail ask"
      elif [ "$superR" != free ]; then
        echo "Ask bar: Hyprland did not answer, so SUPER+R was not bound. Run install.sh again inside Hyprland, or open it with: omarchy-shell reflex.rail ask"
      else
        printf '\n-- Reflex: SUPER+R opens the Ask bar.\no.bind("SUPER + R", "Reflex Ask", { ipc = "reflex.rail.ask" })\n' >> "$binds"
        hyprctl reload > /dev/null 2>&1 || true
        echo "Ask bar: SUPER+R"
      fi
    fi
  fi
fi

# What Reflex needs from this machine, checked live and in plain words: hc and
# herdr-core, your decision key (read from your keyring, never printed),
# reflexd and your token, the agents on PATH, the folders it found, the guard
# hooks, the skill and the rail. A failed check prints the one command that
# fixes it, and never fails the install: the lines are for you to read.
"$share/bin/reflex-doctor" || true

# The shortcut crib the Mac's tour ends on (Onboarding-3.9). The list is
# written here rather than read from linux/plugin/reflex.rail/i18n/en.json
# (that file holds the ask and peek strings only), and the same list is not
# in web/app.js renderSettingsTab yet, so the crib is visible at install time
# only.
cat <<'EOF'

Keys:
  SUPER+R        the Ask bar: ask in a sentence, or open a session
  up/down        pick the agent or folder when TypeSafe is unsure
  /pi            start a new agent: /pi, /claude, /codex
  SUPER+SPACE    the web app: inbox, feed, settings
EOF
