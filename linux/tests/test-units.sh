#!/bin/sh
# The systemd units: reflexd.service's ExecStartPre starts herdr-core
# without reflexd's token, so no agent terminal the core starts gets it, for
# the session reflexd watches (HC_SESSION), and its start switch (startCore)
# can turn that off. Also: the PATH the unit gives reflexd holds the places hc,
# agent CLIs and jev-fabric are installed, as the Mac's daemon gets your login
# PATH, and reflex-core.service + .timer keep the core up after that (the
# Mac's CoreServer). Also reflex-keys.service, the Linux side of the Mac's
# LaunchAgent (Boat.installKeys, Boat.swift:240). Runs the unit's own command
# line with a fake hc that records what it saw.
set -eu
cd "$(dirname "$0")/../.."
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
fail() {
  echo "FAIL: $1" >&2
  exit 1
}

mkdir "$d/bin"
cat > "$d/bin/hc" << EOF
#!/bin/sh
printf 'hc %s\n' "\$*" >> "$d/log"
env | grep '^REFLEX_TOKEN=\|^HC_SESSION=\|^HC_SOCKET=' | sed 's/^/hc saw /' >> "$d/log"
exit 0
EOF
chmod +x "$d/bin/hc"

pre=$(sed -n 's/^ExecStartPre=-\{0,1\}//p' linux/systemd/reflexd.service)
[ -n "$pre" ] || fail "reflexd.service has no ExecStartPre"
case $pre in
  "/bin/sh -c '"*"'") body=${pre#/bin/sh -c \'} body=${body%\'} ;;
  *) fail "ExecStartPre is not /bin/sh -c '...': $pre" ;;
esac

# The session the unit names, so `hc server start` starts the one reflexd
# reads, and reflexd.env can name another (it overrides this).
session=$(sed -n 's/^Environment=HC_SESSION=//p' linux/systemd/reflexd.service)
[ -n "$session" ] || fail "reflexd.service sets no HC_SESSION: the core it starts need not be the one reflexd watches"

# As systemd runs it: the env file's token and the unit's session in the
# environment.
HC_SESSION=$session REFLEX_TOKEN=tok123 PATH="$d/bin:$PATH" /bin/sh -c "$body"
grep -q '^hc server start$' "$d/log" || fail "ExecStartPre did not run hc server start"
grep -qx "hc saw HC_SESSION=$session" "$d/log" || fail "hc server start did not get HC_SESSION=$session"
! grep -q 'hc saw REFLEX_TOKEN' "$d/log" || fail "hc server start got REFLEX_TOKEN: the core would hand it to every agent"

# The start switch (the Mac's startCore, HerdrServer.swift:10): 0 stops the
# cold start, and reflex-core.timer with it, for when you run the core
# yourself. Unset keeps it on, so an older reflexd.env still starts a core.
: > "$d/log"
HC_SESSION=$session REFLEX_TOKEN=tok123 REFLEX_START_CORE=0 PATH="$d/bin:$PATH" /bin/sh -c "$body"
! grep -q 'hc server start' "$d/log" || fail "ExecStartPre started herdr-core with REFLEX_START_CORE=0"

# herdr-core supervision, the Mac's CoreServer.ensure (HerdrCore.swift:213):
# reflex-core.timer checks the core every 20 s and reflex-core.service runs
# reflex-core-up, so a core that dies while reflexd runs comes back.
grep -qx 'ExecStart=%h/.local/share/reflex/bin/reflex-core-up' linux/systemd/reflex-core.service ||
  fail "reflex-core.service does not run reflex-core-up"
grep -qx 'EnvironmentFile=-%h/.local/share/reflex/reflexd.env' linux/systemd/reflex-core.service ||
  fail "reflex-core.service cannot read REFLEX_START_CORE from reflexd.env"
grep -qx 'OnUnitActiveSec=20s' linux/systemd/reflex-core.timer || fail "reflex-core.timer is not every 20 s"
grep -qx 'WantedBy=timers.target' linux/systemd/reflex-core.timer || fail "reflex-core.timer is not wanted by timers.target"

# The PATH the units run with: the places the tools land, since a user unit
# starts with systemd's own PATH and does not read your shell profile. The
# session indexer is checked too: it runs `claude agents --json --all`, and a
# claude installed in any of these places must be found, or no session ever
# gets state running, background or elsewhere.
for unit in linux/systemd/reflexd.service linux/systemd/reflex-sessions.service; do
  upath=$(sed -n 's/^Environment=PATH=//p' "$unit")
  [ -n "$upath" ] || fail "$unit sets no PATH"
  for dir in \
    %h/.local/bin %h/.bun/bin %h/.cargo/bin %h/.npm-global/bin %h/.ascii/bin \
    /home/linuxbrew/.linuxbrew/bin /usr/local/bin /usr/bin /bin; do
    case ":$upath:" in
      *":$dir:"*) ;;
      *) fail "$unit PATH lacks $dir: a tool installed there is invisible to the service" ;;
    esac
  done
done

# reflex-keys, the login holder: `reflex-keys watch` runs as its own service,
# as the Mac's LaunchAgent does (Boat.installKeys, Boat.swift:240), and
# install.sh enables and restarts it with the other units. A build of it that
# was skipped leaves no binary, so install.sh skips those two calls too.
k=linux/systemd/reflex-keys.service
[ -f "$k" ] || fail "no $k: install.sh would install a unit that does not exist"
grep -qx 'Type=simple' "$k" || fail "$k is not a simple service"
grep -qx 'ExecStart=%h/.local/bin/reflex-keys watch --quiet' "$k" ||
  fail "$k does not run reflex-keys watch --quiet, the command the Mac's LaunchAgent runs"
grep -qx 'Restart=always' "$k" || fail "$k does not restart a watch that stops"
grep -qx 'RestartSec=5s' "$k" || fail "$k is not 5 s before a restart"
grep -qx 'After=graphical-session.target' "$k" ||
  fail "$k can start before the session, when the Secret Service that holds logins is not up"
grep -qx 'WantedBy=default.target' "$k" || fail "$k is not wanted at login"
keys_path=$(sed -n 's/^Environment=PATH=//p' "$k")
for dir in %h/.local/bin %h/.bun/bin /usr/local/bin /usr/bin /bin; do
  case ":$keys_path:" in
    *":$dir:"*) ;;
    *) fail "$k PATH lacks $dir: watch could not find the agent CLIs" ;;
  esac
done
unit_list=$(sed -n '/^for u in /,/; do$/p' linux/install.sh)
case "$unit_list" in
  *reflex-keys.service*) ;;
  *) fail "install.sh never copies reflex-keys.service into the units folder" ;;
esac
grep -q 'systemctl --user enable --quiet reflex-keys.service' linux/install.sh ||
  fail "install.sh never enables reflex-keys.service"
grep -q 'systemctl --user restart reflex-keys.service' linux/install.sh ||
  fail "install.sh never restarts reflex-keys.service"

# reflex-link.service: serves $REFLEX_DATA/link.sock for typing into herdr-core
# terminals and answering whether an Omarchy window holds one open.
ls_unit=linux/systemd/reflex-link.service
[ -f "$ls_unit" ] || fail "no $ls_unit"
grep -qx 'Type=simple' "$ls_unit" || fail "$ls_unit is not a simple service"
grep -qx 'ExecStart=%h/.local/share/reflex/bin/reflex-link' "$ls_unit" ||
  fail "$ls_unit does not run %h/.local/share/reflex/bin/reflex-link"
grep -qx 'Restart=always' "$ls_unit" || fail "$ls_unit does not restart on failure"
grep -qx 'WantedBy=default.target' "$ls_unit" || fail "$ls_unit is not wanted at login"
grep -qx 'Environment=REFLEX_DATA=%h/.local/share/reflex' "$ls_unit" ||
  fail "$ls_unit does not set REFLEX_DATA"
! grep -q 'REFLEX_TOKEN' "$ls_unit" || fail "$ls_unit must not contain REFLEX_TOKEN"
link_path=$(sed -n 's/^Environment=PATH=//p' "$ls_unit")
for dir in %h/.local/bin /usr/local/bin /usr/bin /bin; do
  case ":$link_path:" in
    *":$dir:"*) ;;
    *) fail "$ls_unit PATH lacks $dir" ;;
  esac
done
case "$unit_list" in
  *reflex-link.service*) ;;
  *) fail "install.sh never copies reflex-link.service into the units folder" ;;
esac
grep -q 'reflex-link\.service' linux/install.sh || fail "install.sh never references reflex-link.service"

# Plan usage for the Profiles accounts: reflex-keys asks each harness's usage
# endpoint, this oneshot saves the answer where web Settings reads it, and the
# timer re-reads a few minutes later. A box without reflex-keys skips cleanly.
pu=linux/systemd/reflex-profile-usage.service
pt=linux/systemd/reflex-profile-usage.timer
[ -f "$pu" ] || fail "no $pu"
[ -f "$pt" ] || fail "no $pt"
grep -qx 'Type=oneshot' "$pu" || fail "$pu is not a oneshot"
grep -qx 'ExecStart=%h/.local/share/reflex/bin/reflex-profiles usage' "$pu" ||
  fail "$pu does not run reflex profiles usage"
# Only [Unit] is read for Condition*: the same line under [Service] is ignored
# with an "Unknown key" warning and the oneshot runs anyway.
sed -n '/^\[Unit\]$/,/^\[/p' "$pu" | grep -qx 'ConditionPathExists=%h/.local/bin/reflex-keys' ||
  fail "$pu does not skip a machine without reflex-keys in [Unit]"
grep -q '^TimeoutStartSec=' "$pu" || fail "$pu has no TimeoutStartSec"
grep -qx 'OnUnitActiveSec=3min' "$pt" || fail "$pt is not every 3 min"
grep -qx 'WantedBy=timers.target' "$pt" || fail "$pt is not wanted by timers.target"
case "$unit_list" in
  *reflex-profile-usage.service*) ;;
  *) fail "install.sh never copies reflex-profile-usage.service into the units folder" ;;
esac
case "$unit_list" in
  *reflex-profile-usage.timer*) ;;
  *) fail "install.sh never copies reflex-profile-usage.timer into the units folder" ;;
esac

if command -v systemd-analyze > /dev/null 2>&1; then
  u=$d/unit
  mkdir -p "$u/run"
  set --
  for uf in linux/systemd/*.service linux/systemd/*.timer linux/systemd/*.path; do
    [ -e "$uf" ] || continue
    set -- "$@" "$uf"
  done
  for uf in "$@"; do
    sed -n 's/^Exec[A-Za-z]*=[-@!+]*\(%h\/\.local\/[^[:space:]]*\).*/\1/p' "$uf"
  done | sort -u | while IFS= read -r exec_path; do
    rel=${exec_path#%h/}
    mkdir -p "$u/$(dirname "$rel")"
    printf '#!/bin/sh\n' > "$u/$rel"
    chmod +x "$u/$rel"
  done
  env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$u/run" HOME="$u" \
    systemd-analyze --user verify "$@" > /dev/null
fi

# reflex-bg-watch.{service,timer}: watches Claude's background sessions every 30 s.
bg_s=linux/systemd/reflex-bg-watch.service
bg_t=linux/systemd/reflex-bg-watch.timer
[ -f "$bg_s" ] || fail "no $bg_s"
[ -f "$bg_t" ] || fail "no $bg_t"
grep -qx 'Type=oneshot' "$bg_s" || fail "$bg_s is not oneshot"
grep -qx 'ExecStart=%h/.local/share/reflex/bin/reflex-bg-watch' "$bg_s" || fail "$bg_s does not run reflex-bg-watch"
grep -q '^ExecCondition=.*claude' "$bg_s" || fail "$bg_s does not guard on claude"
grep -q '^TimeoutStartSec=' "$bg_s" || fail "$bg_s has no TimeoutStartSec"
grep -qx 'OnStartupSec=30s' "$bg_t" || fail "$bg_t OnStartupSec is not 30s"
grep -qx 'OnUnitInactiveSec=30s' "$bg_t" || fail "$bg_t OnUnitInactiveSec is not 30s"
grep -qx 'AccuracySec=1s' "$bg_t" || fail "$bg_t AccuracySec is not 1s"
grep -qx 'WantedBy=timers.target' "$bg_t" || fail "$bg_t is not wanted by timers.target"
for dir in %h/.local/bin %h/.bun/bin %h/.cargo/bin %h/.npm-global/bin /usr/local/bin /usr/bin /bin; do
  case ":$(sed -n 's/^Environment=PATH=//p' "$bg_s"):" in
    *":$dir:"*) ;;
    *) fail "$bg_s PATH lacks $dir" ;;
  esac
done
case "$unit_list" in
  *reflex-bg-watch.service*reflex-bg-watch.timer* | *reflex-bg-watch.timer*reflex-bg-watch.service*) ;;
  *) fail "install.sh missing reflex-bg-watch.{service,timer}" ;;
esac

# reflex-bus.service: answers remote bus requests when the shell is down.
bus_s=linux/systemd/reflex-bus.service
[ -f "$bus_s" ] || fail "no $bus_s"
grep -qx 'Type=simple' "$bus_s" || fail "$bus_s is not simple"
grep -qx 'ExecStart=%h/.local/share/reflex/bin/reflex-bus' "$bus_s" || fail "$bus_s does not run reflex-bus"
grep -qx 'Restart=always' "$bus_s" || fail "$bus_s does not set Restart=always"
grep -q '^RestartSec=' "$bus_s" || fail "$bus_s has no RestartSec"
grep -qx 'WantedBy=default.target' "$bus_s" || fail "$bus_s is not wanted by default.target"
for dir in %h/.local/bin %h/.bun/bin %h/.cargo/bin /usr/local/bin /usr/bin /bin; do
  case ":$(sed -n 's/^Environment=PATH=//p' "$bus_s"):" in
    *":$dir:"*) ;;
    *) fail "$bus_s PATH lacks $dir" ;;
  esac
done
case "$unit_list" in
  *reflex-bus.service*) ;;
  *) fail "install.sh missing reflex-bus.service" ;;
esac

# reflex-mesh.{service,timer}: syncs herdr-core mesh machines every 60 s.
mesh_s=linux/systemd/reflex-mesh.service
mesh_t=linux/systemd/reflex-mesh.timer
[ -f "$mesh_s" ] || fail "no $mesh_s"
[ -f "$mesh_t" ] || fail "no $mesh_t"
grep -qx 'Type=oneshot' "$mesh_s" || fail "$mesh_s is not oneshot"
grep -qx 'ExecStart=%h/.local/share/reflex/bin/reflex mesh sync' "$mesh_s" || fail "$mesh_s does not run reflex mesh sync"
grep -qx 'Environment=REFLEX_DATA=%h/.local/share/reflex' "$mesh_s" || fail "$mesh_s does not set REFLEX_DATA"
grep -qx 'OnStartupSec=2min' "$mesh_t" || fail "$mesh_t OnStartupSec is not 2min"
grep -qx 'OnUnitActiveSec=60s' "$mesh_t" || fail "$mesh_t OnUnitActiveSec is not 60s"
grep -qx 'WantedBy=timers.target' "$mesh_t" || fail "$mesh_t is not wanted by timers.target"
case "$unit_list" in
  *reflex-mesh.service*reflex-mesh.timer* | *reflex-mesh.timer*reflex-mesh.service*) ;;
  *) fail "install.sh missing reflex-mesh.{service,timer}" ;;
esac

# reflex-updates.timer: hourly CLI update check.
upd_t=linux/systemd/reflex-updates.timer
[ -f "$upd_t" ] || fail "no $upd_t"
grep -qx 'OnStartupSec=15min' "$upd_t" || fail "$upd_t OnStartupSec is not 15min"
grep -qx 'OnUnitActiveSec=1h' "$upd_t" || fail "$upd_t OnUnitActiveSec is not 1h"
grep -qx 'RandomizedDelaySec=5m' "$upd_t" || fail "$upd_t RandomizedDelaySec is not 5m"
grep -qx 'WantedBy=timers.target' "$upd_t" || fail "$upd_t is not wanted by timers.target"
case "$unit_list" in
  *reflex-updates.timer*) ;;
  *) fail "install.sh missing reflex-updates.timer" ;;
esac

# Dynamic invariants across every systemd unit (including future additions like reflex-cam.service).
for uf in linux/systemd/*.service linux/systemd/*.timer linux/systemd/*.path; do
  [ -e "$uf" ] || continue
  grep -qx '\[Unit\]' "$uf" || fail "$uf missing [Unit]"
  ! grep -q '^Environment=REFLEX_TOKEN=' "$uf" || fail "$uf must never embed REFLEX_TOKEN"
  case $uf in
    *.service)
      grep -qx '\[Service\]' "$uf" || fail "$uf missing [Service]"
      grep -q '^ExecStart=' "$uf" || fail "$uf missing ExecStart="
      ;;
    *.timer)
      grep -qx '\[Timer\]' "$uf" || fail "$uf missing [Timer]"
      grep -qx '\[Install\]' "$uf" || fail "$uf missing [Install]"
      grep -qx 'WantedBy=timers\.target' "$uf" || fail "$uf missing WantedBy=timers.target"
      ;;
    *.path)
      grep -qx '\[Path\]' "$uf" || fail "$uf missing [Path]"
      grep -qx '\[Install\]' "$uf" || fail "$uf missing [Install]"
      ;;
  esac
done

# The daily update check is its own unit, with its own PATH: a hc or jev-fabric
# it cannot find gets no row and no notice, while the same tool is fine for
# reflexd. Both lines list the same places (dropping one silently loses rows).
update_path=$(sed -n 's/^Environment=PATH=//p' linux/systemd/reflex-updates.service)
[ -n "$update_path" ] || fail "reflex-updates.service sets no PATH"

# And the socket reflexd watches: the core it starts is served there, not where
# hc would have looked by itself (HerdrCore.socketPath: HC_SOCKET first), so a
# core started here is the one reflexd reads.
: > "$d/log"
REFLEX_CORE_SOCKET=/run/user/1/herdr-core/work.sock HC_SESSION=$session PATH="$d/bin:$PATH" /bin/sh -c "$body"
grep -qx 'hc saw HC_SOCKET=/run/user/1/herdr-core/work.sock' "$d/log" ||
  fail "hc server start did not get reflexd's socket:
$(cat "$d/log")"

# The PATH reflexd runs with: the places the tools land, since a user unit
# starts with systemd's own PATH and does not read your shell profile.
path=$(sed -n 's/^Environment=PATH=//p' linux/systemd/reflexd.service)
[ -n "$path" ] || fail "reflexd.service sets no PATH"
for dir in \
  %h/.local/bin %h/.bun/bin %h/.cargo/bin %h/.npm-global/bin %h/.ascii/bin \
  %h/.linuxbrew/bin /home/linuxbrew/.linuxbrew/bin /usr/local/bin /usr/bin /bin \
  /usr/sbin /sbin; do
  case ":$update_path:" in
    *":$dir:"*) ;;
    *) fail "reflex-updates.service PATH lacks $dir: a tool installed there gets no update row" ;;
  esac
done

# The Permission Guard's mode and undo delay are reflexd's own defaults (off,
# Instant). The unit pins neither, so a change made in the web Settings page
# (POST /api/gate/config, the Mac's syncGateConfig) or written to reflexd.env is
# what a restart comes back to.
! grep -q '^Environment=REFLEX_GATE_MODE=' linux/systemd/reflexd.service ||
  fail "reflexd.service pins REFLEX_GATE_MODE: every start would override Settings"
! grep -q '^Environment=REFLEX_UNDO_MS=' linux/systemd/reflexd.service ||
  fail "reflexd.service pins REFLEX_UNDO_MS: the TUI undo delay could not be chosen"
! grep -q '^Environment=REFLEX_GATE_UNDO_MS=' linux/systemd/reflexd.service ||
  fail "reflexd.service pins REFLEX_GATE_UNDO_MS: the TUI undo delay could not be chosen"

echo "ok: units"
