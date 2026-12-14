#!/bin/sh
# Install Reflex on Omarchy (and other systemd Linux): reflexd as a user
# service, its web UI and scripts, the `reflex` command, an index of the folders
# on your other hc machines every 15 minutes, one ssh tunnel to each herdr
# machine so its agents show here, the sessions you can resume (every half
# minute), a note when a Claude background session stops, the answers other
# machines' `reflex home` asks get (reflex-bus.service) and their 60 s mesh
# sync, the reflex skill and pi's extension, "Reflex" in the app launcher for
# the web UI, and on
# Omarchy the rail: your agents as beads in the bar, and SUPER+R for the Ask bar. Run it again to update: it rebuilds, recopies and
# restarts, and keeps your token and settings, and where the rail sits in your bar.
# It ends with reflex-doctor: one line per thing Reflex needs from this
# machine, and the fix for anything missing.
#
#   linux/install.sh
#   linux/install.sh --tools                   also install or update hc and jev-fabric,
#                                              and herdr, instabox and boat where installed
#   REFLEX_ROOTS=/src:/work linux/install.sh   limit search to these folders (works on reruns too)
#
# Settings live in ~/.local/share/reflex/reflexd.env (private, yours to edit;
# `systemctl --user restart reflexd` after a change).
set -eu

# Links in the bar's terminal: ctrl+click opens the URL under the pointer, as a
# command-click does in the Mac's agent window (AgentPopout.swift:920, :1132).
# The window is what xdg-terminal-exec opens, which on Omarchy is Alacritty.
# Alacritty 0.13+ uses TOML and supports both OSC 8 hyperlinks (hyperlinks = true)
# and regex-matched plain URLs via [[hints.enabled]] with command = "xdg-open"
# and mouse = { enabled = true, mods = "Control" }. An older Alacritty or a
# config that already defines hints is left untouched so Alacritty never rejects
# the file. The block goes into alacritty.toml, told apart by its marker line so
# a rerun writes nothing twice and one you deleted comes back.
configure_alacritty_hints() {
  alac=${XDG_CONFIG_HOME:-$HOME/.config}/alacritty/alacritty.toml
  marker='# Reflex: ctrl+click opens the link under the pointer'
  if [ -f "$alac" ]; then
    if grep -qF "$marker" "$alac"; then
      echo "Links: ctrl+click opens one in the bar's terminal"
    elif grep -Eq '^[[:space:]]*(\[\[?[[:space:]]*hints([[:space:]]*\.[^]]*)?[[:space:]]*\]\]?|hints[[:space:]]*[.=])' "$alac"; then
      echo "Links: your alacritty.toml sets [hints] itself; add a [[hints.enabled]] entry with command = \"xdg-open\", hyperlinks = true, and mouse = { enabled = true, mods = \"Control\" } if ctrl+click does not open links"
    else
      ver=
      if command -v alacritty > /dev/null 2>&1; then
        ver=$(alacritty --version 2> /dev/null | sed -n 's/^alacritty \([0-9][0-9]*\)\.\([0-9][0-9]*\).*/\1.\2/p' | head -n 1) || ver=
      fi
      case $ver in '' | .* | *. | *[!0-9.]*) ver=0.0 ;; esac
      major=${ver%%.*}
      minor=${ver#*.}
      minor=${minor%%.*}
      # 0.13 and later uses TOML [[hints.enabled]]; 1.0 would too.
      if { [ "$major" -gt 0 ] || { [ "$major" -eq 0 ] && [ "$minor" -ge 13 ]; }; }; then
        {
          printf '\n'
          printf '%s\n' "$marker" \
            '# Matches OSC 8 hyperlinks and plain printed URLs (https, http, mailto).' \
            '[[hints.enabled]]' \
            'command = "xdg-open"' \
            'hyperlinks = true' \
            'post_processing = true' \
            'persist = false' \
            'binding = { key = "O", mods = "Control|Shift" }' \
            'mouse = { enabled = true, mods = "Control" }' \
            'regex = "(?:https?://|mailto:)[^\\s\"<>]+"'
        } >> "$alac"
        echo "Links: ctrl+click opens one in the bar's terminal (added a hints block to $alac)"
      else
        echo "Links: the bar's terminal is Alacritty, and ctrl+click needs Alacritty 0.13 (this machine has ${ver}), so a link opens in the web app's terminal"
      fi
    fi
  fi
}

configure_foot_hints() {
  foot_ini=${XDG_CONFIG_HOME:-$HOME/.config}/foot/foot.ini
  marker='# Reflex: underline OSC-8 hyperlinks and open links with xdg-open'
  if [ -f "$foot_ini" ]; then
    if grep -qF "$marker" "$foot_ini"; then
      echo "Links: foot opens hyperlinks with xdg-open"
    elif grep -Eq '^[[:space:]]*\[[[:space:]]*url[[:space:]]*\]' "$foot_ini"; then
      echo "Links: your foot.ini sets [url] itself; set launch = xdg-open \${url} and osc8-underline = always if links do not open"
    else
      {
        printf '\n'
        printf '%s\n' "$marker" \
          '[url]' \
          "launch = xdg-open \${url}" \
          'osc8-underline = always'
      } >> "$foot_ini"
      echo "Links: foot opens hyperlinks with xdg-open (added a [url] block to $foot_ini)"
    fi
  fi
}

configure_kitty_hints() {
  kitty_conf=${XDG_CONFIG_HOME:-$HOME/.config}/kitty/kitty.conf
  marker='# Reflex: ctrl+click opens the link under the pointer'
  if [ -f "$kitty_conf" ]; then
    if grep -qF "$marker" "$kitty_conf"; then
      echo "Links: ctrl+click opens one in kitty"
    elif grep -Eq '^[[:space:]]*mouse_map[[:space:]]+ctrl\+left[[:space:]]' "$kitty_conf"; then
      echo "Links: your kitty.conf maps ctrl+left itself; add mouse_map ctrl+left click ungrabbed mouse_handle_click link if ctrl+click does not open links"
    else
      {
        printf '\n'
        printf '%s\n' "$marker" \
          'mouse_map ctrl+left click ungrabbed mouse_handle_click link'
      } >> "$kitty_conf"
      echo "Links: ctrl+click opens one in kitty (added a mouse_map to $kitty_conf)"
    fi
  fi
}

if [ "${1:-}" = "--configure-alacritty-hints" ]; then
  configure_alacritty_hints
  exit 0
fi

if [ "${1:-}" = "--configure-foot-hints" ]; then
  configure_foot_hints
  exit 0
fi

if [ "${1:-}" = "--configure-kitty-hints" ]; then
  configure_kitty_hints
  exit 0
fi

repo=$(cd "$(dirname "$0")/.." && pwd)
share=${XDG_DATA_HOME:-$HOME/.local/share}/reflex
bin=$HOME/.local/bin
units=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
envfile=$share/reflexd.env
# The vendor CLIs Reflex runs on: each tool's own installer and updater, with a
# deadline and a version re-read (linux/bin/reflex-tools).
rtools=$repo/linux/bin/reflex-tools

tools=0
for arg in "$@"; do
  case $arg in
    --tools | --update) tools=1 ;;
    -h | --help)
      echo "usage: linux/install.sh [--tools]"
      echo "  --tools   also install or update hc (herdr-core) and jev-fabric,"
      echo "            and herdr, instabox and boat where they are installed"
      exit 0 ;;
    *)
      echo "install: unknown option: $arg (try --tools)" >&2
      exit 2 ;;
  esac
done

# A missing prerequisite says which one, how to install it, and (for the tools
# Reflex itself installs) that install.sh can do it, so the line can be copied
# and run (Onboarding.swift:1683).
need() {
  command -v "$1" > /dev/null 2>&1 && return 0
  echo "install: needs $1 ($2)" >&2
  case $1 in hc) tool=core ;; jev-fabric) tool=jev ;; *) tool=$1 ;; esac
  how=$("$rtools" command "$tool" 2> /dev/null || true)
  if [ -n "$how" ]; then
    echo "  install it with: $how" >&2
    echo "  or run: linux/install.sh --tools" >&2
  else
    echo "  install it with: $2" >&2
  fi
  exit 1
}

need bun "https://bun.sh"
need curl "package curl"
need jq "package jq"
need systemctl "systemd"
# qrencode draws the phone QR. The link prints without it, so this is a note,
# not a need; reflex-pair also draws the QR when it is installed later.
qr=0
if command -v qrencode > /dev/null 2>&1; then
  qr=1
else
  echo "install: no qrencode (package qrencode): the phone link prints without a QR"
fi
[ "$(uname -m)" = x86_64 ] || {
  echo "install: only x86_64 Linux for now" >&2
  exit 1
}
[ "$share" = "$HOME/.local/share/reflex" ] || {
  echo "install: the units expect ~/.local/share/reflex; unset XDG_DATA_HOME" >&2
  exit 1
}

# Setup installs what Reflex runs on with each tool's own installer, and
# updates what is already there, instead of stopping because hc is missing
# (Onboarding.swift:1684, :1686). herdr, instabox and boat are only touched
# where their CLI is already installed: on Linux they are optional.
if [ "$tools" = 1 ]; then
  "$rtools" ensure || echo "install: one tool did not install or update; the line above says why" >&2
fi

# hc is what runs your agents: offer its installer before giving up.
if ! command -v hc > /dev/null 2>&1; then
  echo "install: needs hc (herdr-core) - nothing runs your agents without it" >&2
  echo "  install it with: $("$rtools" command core)" >&2
  if [ -t 0 ]; then
    printf 'Install herdr-core now? [Y/n] '
    read -r answer || answer=
    case ${answer:-y} in
      [nN]*)
        echo "  skipped; run this when you have it: linux/install.sh --tools" >&2
        exit 1 ;;
      *) "$rtools" ensure core || {
        echo "install: herdr-core did not install; the line above says why" >&2
        exit 1
      } ;;
    esac
  else
    echo "  or run: linux/install.sh --tools" >&2
    exit 1
  fi
fi

# jev-fabric is what reflexd spawns for every decision (daemon/src/jev.ts), so
# nothing routes without it. Checked after --tools, which can install it.
need jev-fabric "nothing routes without it"

echo "Building reflexd"
build_err=$(mktemp)
if (cd "$repo/daemon" && bun run --silent build:linux > /dev/null) 2> "$build_err"; then
  rm -f "$build_err"
else
  status=$?
  # One reason from bun itself, as CLIUpdates.extractFailureMessage keeps the
  # tool's own last line rather than a fixed sentence.
  echo "install: reflexd did not build: $(sh "$repo/linux/bin/reflex-updates" --failure "$status" "$build_err")" >&2
  rm -f "$build_err"
  exit 1
fi
mkdir -p "$bin" "$share" "$units"
install -m 755 "$repo/build/reflexd-linux-x64" "$bin/reflexd.new"
mv "$bin/reflexd.new" "$bin/reflexd"

# reflex-keys, the login holder (keys/, the Mac's Boat.installKeys): its watch
# service keeps this machine's agent logins fresh and shares them with your
# other machines. Built here for Linux only (a Mac's is the app's own) and put
# in $share/bin below, after the copy of share/bin. A build that fails warns
# and skips it, the way the Mac leaves a build without the binary alone,
# instead of failing the rest of the install.
keys_built=0
keys_err=$(mktemp)
mkdir -p "$repo/build"
rm -f "$repo/build/reflex-keys-linux-x64"
if (cd "$repo/keys" && bun build --compile --target=bun-linux-x64 src/cli.ts --outfile "$repo/build/reflex-keys-linux-x64" > /dev/null) 2> "$keys_err" &&
  [ -f "$repo/build/reflex-keys-linux-x64" ]; then
  keys_built=1
else
  keys_why=$(tail -n 1 "$keys_err" 2> /dev/null || true)
  echo "install: reflex-keys did not build${keys_why:+: $keys_why}" >&2
  echo "  skipped it: logins still arrive from the machines that hold them" >&2
fi
rm -f "$keys_err"

echo "Building reflex-link"
link_err=$(mktemp)
mkdir -p "$repo/build"
rm -f "$repo/build/reflex-link-linux-x64"
if (cd "$repo" && bun build --compile --target=bun-linux-x64 linux/link/reflex-link.ts --outfile "$repo/build/reflex-link-linux-x64" > /dev/null) 2> "$link_err" &&
  [ -f "$repo/build/reflex-link-linux-x64" ]; then
  rm -f "$link_err"
else
  status=$?
  echo "install: reflex-link did not build: $(sh "$repo/linux/bin/reflex-updates" --failure "$status" "$link_err")" >&2
  rm -f "$link_err"
  exit 1
fi

# The Ask bar's unsent draft lives here (Service.qml's draftPath): state, not
# the runtime dir, so it is still there after a logout or a reboot, as the
# Mac's Draft file is. Private: it holds what you typed.
state=${XDG_STATE_HOME:-$HOME/.local/state}/reflex
if mkdir -p "$state" 2> /dev/null; then
  chmod 700 "$state" 2> /dev/null || true
fi

# The web UI, the scripts, their integrations and the helpers, copied so a
# branch switch in the checkout cannot change the running app. integrations/
# goes beside scripts/ because scripts/reflex-gate.sh writes its pi and
# opencode hooks by copying from `$here/../integrations`: without it `reflex
# gate install pi` answers false and writes nothing (scripts/build-app.sh does
# the same for the Mac app).
for d in web scripts bin integrations skills plugin; do rm -rf "${share:?}/$d.new"; done
cp -R "$repo/web" "$share/web.new"
cp -R "$repo/integrations" "$share/integrations.new"
mkdir -p "$share/plugin.new"
cp -R "$repo/linux/plugin/reflex.rail" "$share/plugin.new/reflex.rail"
rm -rf "$share/plugin.new/reflex.rail/tests"
# The web UI is shared with the Mac app (scripts/build-app.sh ships it), so the
# Linux-only rows show only where this marker sits beside the page: the row
# that names reflex-pair, Tailscale, and the build this install came from, which
# About shows as the Mac's `Version V (B · C)` line. The Mac app's copy of web/
# has none. reflex-updates --stamp reads VERSION and the git log of $repo; when
# it cannot, the marker still says which OS it is.
sh "$repo/linux/bin/reflex-updates" --stamp "$repo" > "$share/web.new/linux-hub.json" ||
  printf '%s\n' '{"os":"linux"}' > "$share/web.new/linux-hub.json"
mkdir -p "$share/scripts.new" "$share/bin.new" "$share/skills.new/reflex"
# The reflex skill goes beside the scripts, where `reflex skill install`
# looks for it ($share/integrations/skills/reflex/SKILL.md), and pi's
# extension with it, so that command and reflex-integrations use the copies
# here and not a checkout you might switch.
mkdir -p "$share/integrations.new"
cp -R "$repo/integrations/skills" "$share/integrations.new/skills"
install -m 644 "$repo/integrations/pi/reflex-shells.ts" "$share/integrations.new/"
install -m 755 "$repo/scripts/reflex-scan.sh" "$repo/scripts/reflex.sh" \
  "$repo/scripts/reflex-feed.sh" "$repo/scripts/reflex-gate.sh" "$repo/scripts/reflex-remote.sh" "$share/scripts.new/"
install -m 755 "$repo/linux/bin/reflex-machines.sh" "$repo/linux/bin/reflex-machine-add" \
  "$repo/linux/bin/reflex-machines-tunnel" "$repo/linux/bin/reflex-machines-ui" "$repo/linux/bin/reflex-web" \
  "$repo/linux/bin/reflex-decision-key" "$repo/linux/bin/reflex" \
  "$repo/linux/bin/reflex-attach" "$repo/linux/bin/reflex-scan" \
  "$repo/linux/bin/reflex-open-in" \
  "$repo/linux/bin/reflex-awake" "$repo/linux/bin/reflex-question" \
  "$repo/linux/bin/reflex-bg-watch" "$repo/linux/bin/reflex-claude-bg" \
  "$repo/linux/bin/reflex-core-up" "$repo/linux/bin/reflex-core-socket" \
  "$repo/linux/bin/reflexd-watch" "$repo/linux/bin/reflex-stall" \
  "$repo/linux/bin/reflexd-crash-notify" "$repo/linux/bin/reflex-updates" \
  "$repo/linux/bin/reflex-doctor" \
  "$repo/linux/bin/reflex-index" \
  "$repo/linux/bin/reflex-pair" \
  "$repo/linux/bin/reflex-route" \
  "$repo/linux/bin/reflex-profiles" "$repo/linux/bin/reflex-settings" \
  "$repo/linux/bin/reflex-roots" \
  "$repo/linux/bin/reflex-gate-hooks" "$repo/linux/bin/reflex-gate-idle" \
  "$repo/linux/bin/reflex-gate-set" \
  "$repo/linux/bin/reflex-image" \
  "$repo/linux/bin/reflex-paste-image" \
  "$repo/linux/bin/reflex-add-folder" \
  "$repo/linux/bin/reflex-pick-folder" \
  "$repo/linux/bin/reflex-integrations" \
  "$repo/linux/bin/reflex-remote" \
  "$repo/linux/bin/reflex-tailscale" \
  "$repo/linux/bin/reflex-bus" "$repo/linux/bin/reflex-tools" "$repo/linux/bin/reflex-move" "$repo/linux/bin/reflex-actions" "$repo/linux/bin/reflex-rail-sync" "$repo/linux/bin/reflex-themes" "$repo/linux/bin/reflex-theme-hook" \
  "$repo/linux/bin/reflex-daemon" "$repo/linux/bin/reflex-cam" "$share/bin.new/"
printf '%s\n' "$repo" > "$share/repo-path"
# The skill a moved session follows (`reflex skill install` looks for it next
# to scripts/reflex.sh): without it a session Reflex moves here arrives with no
# `reflex home`, and the install only fails in a line nobody sees.
install -m 644 "$repo/integrations/skills/reflex/SKILL.md" "$share/skills.new/reflex/SKILL.md"
# Stage reflex-keys into bin.new before swapping so a failed rebuild on a rerun
# keeps an already-installed $share/bin/reflex-keys intact.
if [ "$keys_built" = 1 ]; then
  install -m 755 "$repo/build/reflex-keys-linux-x64" "$share/bin.new/reflex-keys"
elif [ -x "$share/bin/reflex-keys" ]; then
  cp -p "$share/bin/reflex-keys" "$share/bin.new/reflex-keys"
fi
install -m 755 "$repo/build/reflex-link-linux-x64" "$share/bin.new/reflex-link"
for d in web scripts bin integrations skills plugin; do
  rm -rf "${share:?}/$d"
  mv "$share/$d.new" "$share/$d"
done
# reflex-keys, where reflex-profiles' keys_bin looks ($share/bin) and where its
# service runs it from (~/.local/bin, the path keys/src/net.ts hands a box).
# The link is only made on a machine that has none, or has ours: one you put
# there yourself stays.
if [ "$keys_built" = 1 ]; then
  if [ ! -e "$bin/reflex-keys" ] || [ -L "$bin/reflex-keys" ]; then
    ln -sfn "$share/bin/reflex-keys" "$bin/reflex-keys"
  else
    echo "install: left your own $bin/reflex-keys; Reflex's is $share/bin/reflex-keys"
  fi
fi
# The rail's keep-awake helper writes $share/awake.json and reflex-remote
# writes $share/remote.json, but reflexd serves only $share/web (no daemon
# change, ADR 0002): the links are how the web Settings can say "Awake - 1
# agent is working", and show the Remote Access switch and its commands. They
# live outside web/, so a reinstall that recopies web/ keeps them.
ln -sfn ../awake.json "$share/web/awake.json"
# The rows reflex-updates writes, served beside the web UI so Settings can
# show which tool is behind (reflexd's REFLEX_WEB, which the unit fixes at
# ~/.local/share/reflex/web). No Mac has that file, so the section stays away
# there, and nothing Linux-only goes into the shared web/ directory.
ln -sfn "$HOME/.local/share/reflex/updates.tsv" "$HOME/.local/share/reflex/web/updates.tsv"
ln -sfn ../remote.json "$share/web/remote.json"
# Same for the tailnet: reflex-tailscale writes $share/tailscale.json, which
# web Settings reads as a plain file.
ln -sfn ../tailscale.json "$share/web/tailscale.json"
# The Machines card's rows (machines.json), the Setup summary (setup.json: account
# name, roots, installed harnesses, default harness, decision provider) and the
# Accounts cards' plan usage (profile-usage.json) are private to this desktop.
# reflex-machines-ui, reflex-roots and reflex-profiles write them into $share and
# the page reads them through reflexd's token-authenticated GET /api/data/<name>
# (ADR 0004). They are not linked into web/, which reflexd serves to anyone; web/
# is rebuilt from the checkout above on every install, so the links an earlier
# install made are gone with the old one.
# The reflex command (feed, post, profile, ...), unless you have another.
if [ ! -e "$bin/reflex" ] || [ -L "$bin/reflex" ]; then
  ln -sfn "$share/bin/reflex" "$bin/reflex"
else
  echo "install: left your own $bin/reflex; Reflex's is $share/bin/reflex"
fi
# The machine helper under its own name too: `reflex machine add` is what the
# Ask bar and install.sh print, and a reflex that isn't ours (below) may not
# reach it, so the name it stands for works as well.
if [ ! -e "$bin/reflex-machine-add" ] || [ -L "$bin/reflex-machine-add" ]; then
  ln -sfn "$share/bin/reflex-machine-add" "$bin/reflex-machine-add"
fi

# So web Settings, the docs and your own fingers can say reflex-pair.
if [ ! -e "$bin/reflex-pair" ] || [ -L "$bin/reflex-pair" ]; then
  ln -sfn "$share/bin/reflex-pair" "$bin/reflex-pair"
else
  echo "install: left your own $bin/reflex-pair; Reflex's is $share/bin/reflex-pair"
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

# "reflex-remote on|off|pair|sign-out" is what the web Settings prints, so the
# bare command has to be on PATH, not only in $share/bin.
ln -sfn "$share/bin/reflex-remote" "$bin/reflex-remote"

# So the web Settings row and your own fingers can say reflex-tailscale.
if [ ! -e "$bin/reflex-tailscale" ] || [ -L "$bin/reflex-tailscale" ]; then
  ln -sfn "$share/bin/reflex-tailscale" "$bin/reflex-tailscale"
else
  echo "install: left your own $bin/reflex-tailscale; Reflex's is $share/bin/reflex-tailscale"
fi

# So web Settings' Roots and default-harness commands work under their bare name.
if [ ! -e "$bin/reflex-roots" ] || [ -L "$bin/reflex-roots" ]; then
  ln -sfn "$share/bin/reflex-roots" "$bin/reflex-roots"
else
  echo "install: left your own $bin/reflex-roots; Reflex's is $share/bin/reflex-roots"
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
      echo "REFLEX_ROOTS=auto"
      echo "# Remote Access: 127.0.0.1 is this machine only; 0.0.0.0 lets your"
      echo "# phone and other browsers reach Reflex on your network or tailnet."
      echo "# reflex-remote on|off writes it and restarts reflexd for you."
      echo "# REFLEX_BIND=127.0.0.1"
      echo "# The agent new tasks start with: claude, pi, codex, opencode, ..."
      echo "# REFLEX_HARNESS=claude"
      echo "# Start herdr-core when it is not running: 1 (default), or 0 to run it"
      echo "# yourself. 0 stops reflex-core.timer and reflexd's start alike."
      echo "# REFLEX_START_CORE=1"
      echo "# Where the Ask bar makes new project folders. Unset: the first folder"
      echo "# in REFLEX_ROOTS, or your home with auto."
      echo "# REFLEX_NEW_ROOT=/path/to/projects"
      echo "# Keep this machine awake while agents work (reflex-awake): off, agents,"
      echo "# or always - agents holds while one works and for a minute after."
      echo "# The battery floor lets go at or below that charge (0 = never), and"
      echo "# REFLEX_AWAKE_DISPLAY=1 blocks logind's idle too, not only sleep."
      echo "# REFLEX_AWAKE_MODE=agents"
      echo "# REFLEX_AWAKE_BATTERY=20"
      echo "# REFLEX_AWAKE_DISPLAY=0"
      echo "# Where reflexd listens. reflex-pair --lan opens this for your phone"
      echo "# (plain http, so only on networks you trust) and --off closes it again."
      echo "# 127.0.0.1: this machine only. 0.0.0.0: your Wi-Fi and tailnet."
      echo "# REFLEX_BIND=127.0.0.1"
      echo "# Routing (Settings › Routing, $share/bin/reflex-route): the decision model,"
      echo "# one keyring entry per model, and TypeSafe's opt-in 262k window."
      echo "# DECISION_PROVIDER=typesafe"
      echo "# typesafe, openrouter, vercel and subq are also named in JEV_PROVIDER, and"
      echo "# the 262k window reads DECISION_CREDENTIAL_COMMAND."
      echo "# JEV_PROVIDER=typesafe"
      echo "# REFLEX_JEV_LONG_CONTEXT=1"
      echo "# A JSON argv that prints the key, instead of the keyring; it wins."
      echo "# DECISION_CREDENTIAL_COMMAND='[\"op\",\"read\",\"op://Vault/Jev/credential\"]'"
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
  if [ -n "${REFLEX_ROOTS:-}" ]; then
    if ! REFLEX_DATA="$share" "$share/bin/reflex-roots" set --no-restart "$REFLEX_ROOTS" > /dev/null; then
      rm -f "$envfile"
      exit 1
    fi
  fi
  echo "Wrote $envfile"
else
  # A rerun with REFLEX_ROOTS explicitly set rewrites only that line at
  # mode 0600, keeping your token and every other setting.
  if [ -n "${REFLEX_ROOTS:-}" ]; then
    REFLEX_DATA="$share" "$share/bin/reflex-roots" set --no-restart "$REFLEX_ROOTS" > /dev/null
    echo "Updated REFLEX_ROOTS in $envfile"
  fi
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

# herdr-core's session and socket, worked out the way the core works them out
# (reflex-core-socket: HC_SOCKET, its config.toml, the runtime dir,
# /run/user/<uid>, the state dir), and written into reflexd.env so reflexd and
# the bar's terminals address one core. Rewritten on every install, from the
# session you set: a moved config.toml, a new runtime dir or another session
# would otherwise leave reflexd on a socket nothing serves (HerdrCore.prime,
# HerdrCore.swift:29,50).
coreSession=$(sed -n "s/^HC_SESSION=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}\$/\1/p" "$envfile" | tail -n 1)
coreSession=${coreSession:-${HC_SESSION:-default}}
# A session is herdr-core's own file name, and install.sh does not fail on a
# line you edited into something else: the core's default is used instead.
case $coreSession in *[!A-Za-z0-9._-]* | '') coreSession=default ;; esac
HC_SESSION="$coreSession" "$share/bin/reflex-core-socket" --env > "$envfile.core"
tmp=$envfile.new
{
  grep -v -e '^HC_SESSION=' -e '^REFLEX_CORE_SOCKET=' -e '^# herdr-core:' "$envfile" || true
  echo "# herdr-core: its session and socket, as reflex-core-socket works them out"
  echo "# herdr-core: (HC_SOCKET, its config.toml, the runtime dir, the state dir)."
  echo "# herdr-core: rewritten on every install: set HC_SESSION, not these."
  cat "$envfile.core"
} > "$tmp"
rm -f "$envfile.core"
chmod 600 "$tmp"
mv "$tmp" "$envfile"

for u in reflexd.service reflex-machines.service reflex-machines.timer \
  reflex-machines-tunnel.service \
  reflex-machines-ui.service reflex-machines-ui.timer \
  reflex-profile-usage.service \
  reflex-core.service reflex-core.timer reflexd-watch.service reflexd-watch.timer \
  reflexd-crash-notify.service reflex-stall.service reflex-stall.timer \
  reflex-updates.service reflex-updates.timer \
  reflex-sessions.service reflex-sessions.timer \
  reflex-bg-watch.service reflex-bg-watch.timer \
  reflex-actions.path reflex-actions.service \
  reflex-settings-apply.path reflex-settings-apply.service \
  reflex-bus.service reflex-link.service reflex-keys.service reflex-mesh.service reflex-mesh.timer \
  reflex-cam.service; do
  install -m 644 "$repo/linux/systemd/$u" "$units/$u"
done
systemctl --user disable --now reflex-profile-usage.timer > /dev/null 2>&1 || true
rm -f "$units/reflex-profile-usage.timer"
systemctl --user daemon-reload
systemctl --user enable --quiet reflexd.service reflex-machines.timer \
  reflex-machines-tunnel.service reflex-core.timer reflexd-watch.timer \
  reflex-machines-ui.timer \
  reflex-updates.timer reflex-sessions.timer reflex-bg-watch.timer \
  reflex-stall.timer reflex-actions.path reflex-settings-apply.path reflex-bus.service reflex-link.service reflex-mesh.timer
systemctl --user restart reflexd.service reflex-machines.timer \
  reflex-machines-tunnel.service reflex-machines-ui.timer reflex-core.timer reflexd-watch.timer \
  reflex-updates.timer reflex-sessions.timer reflex-bg-watch.timer \
  reflex-stall.timer reflex-actions.path reflex-settings-apply.path reflex-bus.service reflex-link.service reflex-mesh.timer
# reflex-keys' service starts the binary this install just linked, so a build
# that was skipped above (no binary) also skips its enable and start.
if [ "$keys_built" = 1 ]; then
  systemctl --user enable --quiet reflex-keys.service
  systemctl --user restart reflex-keys.service
fi

port=$(sed -n "s/^REFLEX_PORT=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}\$/\1/p" "$envfile" | tail -n 1)
port=${port:-47823}
# reflexd answering is the install working; when it does not, say the last
# attempt's own reason, then what to do about it (Onboarding.swift:1683,
# CLIUpdates.extractFailureMessage).
healthlog=$(mktemp)
trap 'rm -f "$healthlog"' EXIT INT TERM HUP
i=0
while :; do
  status=0
  curl -fsS -m 2 -o /dev/null "http://127.0.0.1:$port/api/health" 2> "$healthlog" && break
  status=$?
  i=$((i + 1))
  [ "$i" -lt 30 ] || {
    # Another reflexd, one systemd does not own, holding the port is why every
    # start fails; name it with its pid instead of looping, as the Mac's
    # Daemon.clearStale finds a leftover from an earlier crash.
    # Who holds the port: a reflexd started by hand, or one whose cgroup
    # outlived the unit, makes every start of the unit exit 1 again, so say
    # who it is instead of restarting into the loop (Daemon-1.5).
    holder=
    if command -v ss > /dev/null 2>&1; then
      holder=$(ss -ltnp "sport = :$port" 2> /dev/null |
        awk -v p=":$port" 'NF >= 4 && substr($4, length($4) - length(p) + 1) == p' |
        sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' | head -n 1)
    fi
    # reflexd's own last line, as the Mac's row shows the tool's reason and not
    # a fixed sentence; journalctl stays the place with the rest.
    why="nothing in its log yet"
    if command -v journalctl > /dev/null 2>&1; then
      log=$(mktemp)
      journalctl --user -u reflexd -n 30 --no-pager -o cat > "$log" 2> /dev/null || :
      why=$("$share/bin/reflex-updates" --reason "$log")
      rm -f "$log"
      why=${why:-nothing in its log yet}
    fi
    if [ -n "$holder" ]; then
      echo "install: port $port is held by pid $holder; kill it, or: systemctl --user stop reflexd" >&2
      echo "install: reflexd did not answer; see: journalctl --user -u reflexd" >&2
    else
      echo "install: reflexd did not answer on 127.0.0.1:$port: $why" >&2
      echo "  last health check: $("$rtools" say-failure "$status" "$healthlog")" >&2
      echo "  restart it with: systemctl --user restart reflexd" >&2
      echo "  see: journalctl --user -u reflexd" >&2
    fi
    exit 1
  }
  sleep 0.5
done
rm -f "$healthlog"
systemctl --user start --no-block reflex-machines.service
systemctl --user start --no-block reflex-updates.service
# The sessions you can resume, once now so the Resume list is not empty on a
# fresh install; the timer then keeps it up to date.
systemctl --user start --no-block reflex-sessions.service
echo "reflexd is running on 127.0.0.1:$port"
# The web Settings shows Remote Access from remote.json, which the helper
# writes. One run here, once the token and port are in place, so a fresh
# install says "this machine only" and how to turn the phone on, instead of
# saying nothing about it until you happen to run the command.
"$bin/reflex-remote" status > /dev/null || true

# The Machines card's rows, from the same run: one call writes machines.json
# beside the web UI, so a fresh install lists the machines hc has, not just
# what /api/config knows until the timer first fires.
"$share/bin/reflex-machines-ui" > /dev/null 2>&1 || true

# Setup summary for web Settings (account name, roots, harnesses on PATH,
# default harness, decision provider; no secrets).
REFLEX_DATA="$share" "$share/bin/reflex-roots" --refresh > /dev/null 2>&1 || true

# herdr-core, where your agents' terminals live: started at login, and checked
# every 20 s after that, so a core that dies comes back on its own.
echo "herdr-core: kept running (REFLEX_START_CORE=0 in reflexd.env turns that off)"

# The version of each tool that updates itself (herdr-core, herdr, jev-fabric),
# as the Mac's setup screen reads them. reflex-updates.timer asks the vendors
# for newer ones once a day and says so in a notification; nothing updates
# Omarchy itself.
echo "Installed CLIs (newer releases are checked daily):"
"$share/bin/reflex-updates" --versions || :

echo "Add another machine for agents: reflex machine add <host>"

# Settings › Profiles in the web UI reads $share/web/profiles.json, which only
# this desktop's reflex-profiles writes (and which is the page's only sign that
# this is a Linux box: a Mac shows no Profiles section at all). Written once
# here, so the section has its empty state from the first time it is opened.
REFLEX_DATA=$share REFLEX_WEB=$share/web "$share/bin/reflex-profiles" > /dev/null 2>&1 ||
  echo "Profiles: not written yet; run: $share/bin/reflex-profiles" >&2

# Settings › Terminal reads $share/web/themes.json for what is in
# $share/themes. Written once here, so the picker lists those themes from the
# first time the pane opens; the pane rescans each time it is opened.
REFLEX_DATA=$share REFLEX_WEB=$share/web "$share/bin/reflex-themes" > /dev/null 2>&1 ||
  echo "Themes: not written yet; run: $share/bin/reflex-themes" >&2
if command -v omarchy > /dev/null 2>&1; then
  omarchy hook install theme-set "$share/bin/reflex-theme-hook" > /dev/null 2>&1 || true
fi

# The tailnet, read and never configured here: a Serve port exposes reflexd on
# your tailnet, so turning it on is your command (reflex-tailscale --on).
echo "Phone and another browser:"
# Say why instead of printing a link no phone can open (Pairing-1.3): --check
# prints the sentence and exits 1 when the address reflex-tailscale would hand
# out cannot reach reflexd, which on this unit's loopback bind means neither the
# tailnet name, this Wi-Fi, nor a Serve port the person has not turned on.
"$share/bin/reflex-tailscale" --check || true
"$share/bin/reflex-tailscale" --status || true
echo "  HTTPS over Tailscale: $share/bin/reflex-tailscale --on (--off removes only Reflex's port)"

# The web UI (inbox, feed, settings) as an Omarchy web app. reflex-web signs
# the window in with a single-use grant, so the launcher holds no token.
if command -v omarchy-webapp-install > /dev/null 2>&1; then
  omarchy-webapp-install Reflex "http://127.0.0.1:$port/" "$repo/web/icon-512.png" "$share/bin/reflex-web" > /dev/null
  echo "Web UI: Reflex in the app launcher (SUPER+SPACE)"
else
  echo "Web UI: run $share/bin/reflex-web"
fi

if [ "$qr" = 1 ]; then
  echo "Phone: $share/bin/reflex-pair (a QR and a one-time link; Tailscale HTTPS, or plain http on this Wi-Fi with --lan)"
else
  echo "Phone: $share/bin/reflex-pair (a one-time link, no QR: install qrencode for one; Tailscale HTTPS, or plain http on this Wi-Fi with --lan)"
fi

# ask-bar-functions-start
# The Ask bar's chord. The Mac registers its hotkey in-process, so it works
# whatever another app owns (Hotkey-1.1); on Hyprland the chord is one line
# in your bindings.lua, so this asks the file on every run rather than a
# marker from the first: a bind you deleted comes back (Hotkey-1.2) and one
# you added is not bound twice (AccessGuide-1.0). SUPER+R first, and
# SUPER+ALT+R -- the free second chord in linux/docs/design/MAP.md -- while
# SUPER+R is someone else's. There is no Accessibility permission on Linux,
# so the wording is the bind state, never a trust prompt. What it did lands
# in $share/ask-key, one line, which the rail's Ask tooltip and web Settings
# read to name the chord that is really bound (SettingsView-1.4).

# The o.bind line for a chord written the way bindings.lua writes it
# ("SUPER + ALT + R").
askBind() {
  printf 'o.bind("%s", "Reflex Ask", { ipc = "reflex.rail.ask" })' "$1"
}
# The chord a bind line binds, back in the rail's words: o.bind("SUPER + R",
# ...) and o.rebind("SUPER + R", ...) are SUPER+R. "" when the line names no
# chord this reads.
askOf() {
  sed -n 's/.*o\.rebind("\([^"]*\)".*/\1/p; t; s/.*o\.bind("\([^"]*\)".*/\1/p' | head -n 1 | tr -d ' '
}
# Whether Hyprland already owns a chord: free, taken, or "" when it never
# answered (a TTY, SSH, a shell that is not up). The modmask bit is
# Hyprland's: SUPER 64, ALT 8, so SUPER+ALT is 72. Ignore Reflex's own
# still-loaded bind (bindings.lua does not autoreload on edit, so a rerun
# before hyprctl reload still sees it live) and non-root submaps.
askFree() {
  # shellcheck disable=SC2016
  hyprctl binds -j 2> /dev/null |
    jq -r --argjson m "$1" --arg k "$2" \
      'if any(.[]; .modmask == $m and .key == $k and (.submap // "") == "" and .description != "Reflex Ask") then "taken" else "free" end' 2> /dev/null
}
bindAskBar() {
  binds=${XDG_CONFIG_HOME:-$HOME/.config}/hypr/bindings.lua
  askkey=$share/ask-key
  askHeld=$(cat "$askkey" 2> /dev/null || true)

  if [ ! -f "$binds" ]; then
    printf '%s\n' missing > "$askkey"
    echo "Ask bar: no $binds yet, so no chord was bound. Create it and add: $(askBind 'SUPER + R'), or open it with: omarchy-shell reflex.rail ask"
  elif grep -q 'reflex\.rail\.ask' "$binds"; then
    # The line is there, so the chord it names is the one that works, even
    # after Hyprland or Omarchy rewrote the rest of the file.
    askChordNow=$(grep 'reflex\.rail\.ask' "$binds" | askOf)
    case "$askChordNow" in
      SUPER+*|ALT+*|CTRL+*|SHIFT+*) ;;
      *)
        askChordNow=unread
        ;;
    esac
    printf '%s\n' "$askChordNow" > "$askkey"
    if [ "$askChordNow" = unread ]; then
      echo "Ask bar: your bindings.lua has the Reflex Ask line, but its chord could not be read; it is whatever that line says"
    else
      echo "Ask bar: $askChordNow"
    fi
  else
    askChordNow=""
    case "$(askFree 64 R)" in
      free) askChordNow=SUPER+R ;;
      taken)
        case "$(askFree 72 R)" in
          free) askChordNow=SUPER+ALT+R ;;
          taken)
            printf '%s\n' taken > "$askkey"
            echo "Ask bar: no key. SUPER+R and SUPER+ALT+R are both taken. Click the Ask glyph, or see Settings › Rail."
            ;;
          *)
            printf '%s\n' unasked > "$askkey"
            echo "Ask bar: no key. Hyprland didn’t answer. Install again from inside Omarchy."
            ;;
        esac
        ;;
      *)
        printf '%s\n' unasked > "$askkey"
        echo "Ask bar: no key. Hyprland didn’t answer. Install again from inside Omarchy."
        ;;
    esac
    if [ -n "$askChordNow" ]; then
      askSpaced=$(printf '%s' "$askChordNow" | sed 's/+/ + /g')
      printf '\n-- Reflex: %s opens the Ask bar.\n%s\n' "$askChordNow" "$(askBind "$askSpaced")" >> "$binds"
      hyprctl reload > /dev/null 2>&1 || true
      printf '%s\n' "$askChordNow" > "$askkey"
      askWhy=""
      case "$askChordNow" in
        SUPER+ALT+R) askWhy=" (SUPER+R was already another shortcut)" ;;
        *)
          case "$askHeld" in
            SUPER+*|ALT+*|CTRL+*|SHIFT+*) askWhy=" (its line was gone from your key bindings, so it’s back)" ;;
          esac
          ;;
      esac
      echo "Ask bar: $askChordNow$askWhy"
    fi
  fi
}
findBind() {
  printf 'o.bind("%s", "Reflex Find", { ipc = "reflex.rail.find" })' "$1"
}
findFree() {
  command -v hyprctl > /dev/null 2>&1 || { printf '%s\n' unknown; return 0; }
  command -v jq > /dev/null 2>&1 || { printf '%s\n' unknown; return 0; }
  bindsJson=$(hyprctl binds -j 2> /dev/null) || { printf '%s\n' unknown; return 0; }
  [ -n "$bindsJson" ] || { printf '%s\n' unknown; return 0; }
  findRes=$(printf '%s\n' "$bindsJson" | jq -r \
    'if type != "array" then "unknown"
     elif any(.[]; .modmask == 65 and ((.key // "") | ascii_upcase) == "R" and (.submap // "") == "" and (.description // "") != "Reflex Find") then "taken"
     else "free" end' 2> /dev/null) || findRes=unknown
  printf '%s\n' "${findRes:-unknown}"
}
findChordInFile() {
  sed 's/--.*//' "$1" | tr '[:lower:]' '[:upper:]' |
    grep -Eq 'BIND[A-Z_]*[[:space:]]*\([[:space:]]*"[[:space:]]*(SUPER[[:space:]]*\+[[:space:]]*SHIFT|SHIFT[[:space:]]*\+[[:space:]]*SUPER)[[:space:]]*\+[[:space:]]*R[[:space:]]*"'
}
bindFind() {
  binds=${XDG_CONFIG_HOME:-$HOME/.config}/hypr/bindings.lua
  findkey=$share/find-key

  if [ ! -f "$binds" ]; then
    printf '%s\n' missing > "$findkey"
    echo "Find: no $binds yet, so no chord was bound. Create it and add: $(findBind 'SUPER + SHIFT + R'), or run: omarchy-shell reflex.rail find"
  elif grep -q 'reflex\.rail\.find' "$binds"; then
    findChordNow=$(grep 'reflex\.rail\.find' "$binds" | askOf)
    case "$findChordNow" in
      SUPER+*|ALT+*|CTRL+*|SHIFT+*) ;;
      *) findChordNow=unread ;;
    esac
    printf '%s\n' "$findChordNow" > "$findkey"
    if [ "$findChordNow" = unread ]; then
      echo "Find: your bindings.lua has the Reflex Find line, but its chord could not be read; it is whatever that line says"
    else
      echo "Find: $findChordNow"
    fi
  else
    findState=$(findFree)
    if [ "$findState" = free ] && findChordInFile "$binds"; then
      findState=taken
    fi
    case "$findState" in
      free)
        printf '\n-- Reflex: SUPER+SHIFT+R starts Find on the rail.\n%s\n' "$(findBind 'SUPER + SHIFT + R')" >> "$binds"
        hyprctl reload > /dev/null 2>&1 || true
        printf '%s\n' "SUPER+SHIFT+R" > "$findkey"
        echo "Find: SUPER+SHIFT+R"
        ;;
      taken)
        printf '%s\n' taken > "$findkey"
        echo "Find: SUPER+SHIFT+R is already bound, so no chord was bound. Add a free chord to $binds, or run: omarchy-shell reflex.rail find"
        ;;
      *)
        printf '%s\n' unasked > "$findkey"
        echo "Find: Hyprland did not answer about SUPER+SHIFT+R, so nothing was bound. Run install.sh again inside Hyprland, add $(findBind 'SUPER + SHIFT + R') to $binds, or run: omarchy-shell reflex.rail find"
        ;;
    esac
  fi
}
printKeysCrib() {
  # The shortcut crib the Mac's tour ends on (Onboarding-3.9). The chord really
  # bound, as the Ask-bar block above recorded it, so the crib never names a key
  # that does nothing; SUPER+R only when $share/ask-key does not exist (no
  # omarchy-shell, so no Hyprland to bind in).
  if [ ! -f "$share/ask-key" ]; then
    askCribLine=$(printf '  %-14s %s' "SUPER+R" "the Ask bar: ask in a sentence, or open a session")
  else
    askCrib=$(sed -n '1p' "$share/ask-key" 2> /dev/null || :)
    case "$askCrib" in
      SUPER+*|ALT+*|CTRL+*|SHIFT+*)
        askCribLine=$(printf '  %-14s %s' "$askCrib" "the Ask bar: ask in a sentence, or open a session")
        ;;
      *)
        askCribLine="  omarchy-shell reflex.rail ask  the Ask bar: ask in a sentence, or open a session"
        ;;
    esac
  fi
  pasteCribLine=""
  case "${pasteChordNow:-}" in
    SUPER+*|ALT+*|CTRL+*|SHIFT+*)
      pasteCribLine=$(printf '\n  %-14s %s' "$pasteChordNow" "paste a clipboard image into an agent terminal")
      ;;
  esac
  if [ ! -f "$share/find-key" ]; then
    findCribLine=$(printf '  %-14s %s' "SUPER+SHIFT+R" "Find on the rail: type to narrow beads, arrows move")
  else
    findCrib=$(sed -n '1p' "$share/find-key" 2> /dev/null || :)
    case "$findCrib" in
      SUPER+*|ALT+*|CTRL+*|SHIFT+*)
        findCribLine=$(printf '  %-14s %s' "$findCrib" "Find on the rail: type to narrow beads, arrows move")
        ;;
      *)
        findCribLine="  omarchy-shell reflex.rail find  Find on the rail: type to narrow beads, arrows move"
        ;;
    esac
  fi
  cat <<EOF

Keys:
$askCribLine
$findCribLine
  up/down        pick the agent or folder when TypeSafe is unsure
  /pi            start a new agent: /pi, /claude, /codex
  SUPER+SPACE    the web app: inbox, feed, settings$pasteCribLine
EOF
}
# ask-bar-functions-end

# paste-image-functions-start
# Terminal image paste chord: SUPER+CTRL+V when free, else SUPER+ALT+V
# (stock Omarchy binds SUPER+CTRL+V to the clipboard manager, leaving
# Omarchy's SUPER+V untouched). Never creates bindings.lua and never overwrites
# a bind the user already added.
pasteBind() {
  # shellcheck disable=SC2016 # $HOME expands when Hyprland runs the bind, not here
  printf 'o.bind("%s", "Reflex Paste Image", '\''"$HOME/.local/share/reflex/bin/reflex-paste-image"'\'')' "$1"
}
pasteOf() {
  sed -n 's/.*o\.rebind("\([^"]*\)".*/\1/p; t; s/.*o\.bind("\([^"]*\)".*/\1/p' | head -n 1 | tr -d ' '
}
# Hyprland modmask bits: SUPER 64, CTRL 4, ALT 8 (SUPER+CTRL=68, SUPER+ALT=72).
# Ignore Reflex's own still-loaded bind and non-root submaps.
pasteFree() {
  # shellcheck disable=SC2016
  hyprctl binds -j 2> /dev/null |
    jq -r --argjson m "$1" --arg k "$2" \
      'if any(.[]; .modmask == $m and ((.key // "") | ascii_upcase) == $k and (.submap // "") == "" and .description != "Reflex Paste Image") then "taken" else "free" end' 2> /dev/null
}
bindPasteImage() {
  pasteChordNow=""
  binds=${XDG_CONFIG_HOME:-$HOME/.config}/hypr/bindings.lua
  if [ ! -f "$binds" ]; then
    echo "Terminal image paste: no $binds yet, so no chord was bound. Create it and add: $(pasteBind 'SUPER + CTRL + V')"
  elif grep -q 'reflex-paste-image' "$binds"; then
    pasteChordNow=$(grep 'reflex-paste-image' "$binds" | pasteOf)
    if [ -n "$pasteChordNow" ]; then
      echo "Terminal image paste: $pasteChordNow"
    else
      echo "Terminal image paste: bound in $binds"
    fi
  else
    pasteChordNow=""
    case "$(pasteFree 68 V)" in
      free) pasteChordNow=SUPER+CTRL+V ;;
      taken)
        case "$(pasteFree 72 V)" in
          free) pasteChordNow=SUPER+ALT+V ;;
          taken)
            echo "Terminal image paste: SUPER+CTRL+V and SUPER+ALT+V are both taken, so no chord was bound"
            ;;
          *)
            echo "Terminal image paste: SUPER+CTRL+V is taken and Hyprland did not answer about SUPER+ALT+V, so nothing was bound"
            ;;
        esac
        ;;
      *)
        echo "Terminal image paste: Hyprland did not answer about SUPER+CTRL+V, so nothing was bound"
        ;;
    esac
    if [ -n "$pasteChordNow" ]; then
      pasteSpaced=$(printf '%s' "$pasteChordNow" | sed 's/+/ + /g')
      printf '\n-- Reflex: %s pastes a clipboard image into an agent terminal.\n%s\n' "$pasteChordNow" "$(pasteBind "$pasteSpaced")" >> "$binds"
      hyprctl reload > /dev/null 2>&1 || true
      echo "Terminal image paste: $pasteChordNow"
    fi
  fi
}
# paste-image-functions-end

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

  bindAskBar
  bindPasteImage
  bindFind
fi

# Links in the bar's terminal (Alacritty [[hints.enabled]], Foot [url], kitty
# mouse_map; Ghostty opens a link on ctrl+click by default).
configure_alacritty_hints
configure_foot_hints
configure_kitty_hints

# The chord install.sh bound (or took, unasked, missing) is served beside the
# web UI the way awake.json and remote.json are, so Settings can name it
# without a daemon change (ADR 0002). No Mac has that file, so its card stays
# away there.
ln -sfn ../ask-key "$share/web/ask-key"

# pi's extension, the reflex skill, and — only where a legacy `herdr` is on
# PATH — that herdr's per-agent hooks. herdr-core, which is what this installs,
# needs no hook: claude and pi report working, waiting and done themselves, so
# the rail draws a bead as the agent says it is. Never fails the install.
if ! "$share/bin/reflex-integrations"; then
  echo "install: $share/bin/reflex-integrations failed; run it again by hand" >&2
fi

# What Reflex needs from this machine, checked live and in plain words: hc and
# herdr-core, your decision key (read from your keyring, never printed),
# reflexd and your token, the agents on PATH, the folders it found, the guard
# hooks, the skill and the rail. A failed check prints the one command that
# fixes it, and never fails the install: the lines are for you to read.
"$share/bin/reflex-doctor" || true

printKeysCrib

if ! command -v secret-tool > /dev/null 2>&1 ||
  ! secret-tool lookup service dev.reflex.jev > /dev/null 2>&1; then
  echo "To let the Ask bar route tasks, store your decision-model key once, in your own terminal:"
  echo "  $share/bin/reflex-decision-key"
fi

# The CLIs your agents run on have their own updaters. Say how to reach them;
# none of this is omarchy-update, which only updates the desktop.
echo "Tools: reflex update (herdr-core, herdr, jev-fabric; instabox and boat where installed)"
echo "       $share/bin/reflex-tools status   what is installed, and which version"
