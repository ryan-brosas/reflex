#!/bin/sh
# Test linux/bin/reflex-pick-folder (commandBar-2.2-portal): portal OpenFile
# with title, accept_label "Start here", directory/modal/current_folder,
# cancel exits 1 without zenity, missing portal falls back to zenity, missing
# both exits 3, and paths with spaces survive as one argv word.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-pick-folder
install_sh=$PWD/linux/install.sh

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

mkdir -p "$d/tools" "$d/zen" "$d/none" "$d/badpy" "$d/with space/start"
for t in sh sed grep awk tr mktemp rm mkdir ln chmod cat printf sleep; do
  p=$(command -v "$t" 2>/dev/null || true)
  [ -n "$p" ] && ln -sf "$p" "$d/tools/$t"
done

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

# Fake zenity: rejects unknown options like real zenity and logs one arg/line.
cat > "$d/zen/zenity" <<'EOF'
#!/bin/sh
set -eu
if [ -n "${ZENITY_LOG:-}" ]; then
  printf 'ARGS:%d\n' "$#" > "$ZENITY_LOG"
  for a in "$@"; do printf '%s\n' "$a" >> "$ZENITY_LOG"; done
fi
has_fs=0 has_dir=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --file-selection) has_fs=1; shift ;;
    --directory) has_dir=1; shift ;;
    --title|--ok-label|--filename)
      [ "$#" -ge 2 ] || exit 255
      shift 2
      ;;
    *) exit 255 ;;
  esac
done
[ "$has_fs" = 1 ] && [ "$has_dir" = 1 ] || exit 255
[ "${ZENITY_RC:-0}" -eq 0 ] || exit "$ZENITY_RC"
printf '%s\n' "${ZENITY_OUT:-}"
EOF
chmod +x "$d/zen/zenity"

run_bare() { PATH=$1:$d/tools "$subject" "$2" "$3" "${4-}"; }

# 1. Fewer than 2 args exits 2.
rc=0
PATH=$d/tools "$subject" "Title" 2>/dev/null || rc=$?
[ "$rc" = 2 ] || fail "bad argc exited $rc, wanted 2"

# 2. Missing python3 falls straight back to zenity with exact flags and space path as one word.
rm -f "$d/zen.log"
out=$(ZENITY_LOG="$d/zen.log" ZENITY_OUT="$d/with space/picked" \
  run_bare "$d/zen" "Start this request in a folder" "Start here" "$d/with space/start")
[ "$out" = "$d/with space/picked" ] || fail "zenity fallback gave '$out'"
grep -qxF "ARGS:8" "$d/zen.log" || fail "zenity received split words: $(cat "$d/zen.log")"
grep -qxF -- "--file-selection" "$d/zen.log" || fail "missing --file-selection"
grep -qxF -- "--directory" "$d/zen.log" || fail "missing --directory"
grep -qxF -- "--title" "$d/zen.log" || fail "missing --title"
grep -qxF -- "Start this request in a folder" "$d/zen.log" || fail "missing title value"
grep -qxF -- "--ok-label" "$d/zen.log" || fail "missing --ok-label"
grep -qxF -- "Start here" "$d/zen.log" || fail "missing Start here label"
grep -qxF -- "--filename" "$d/zen.log" || fail "missing --filename"
grep -qxF -- "$d/with space/start/" "$d/zen.log" || fail "missing --filename value"

# 3. Zenity cancelled on fallback (1 or 5) -> exits 1; zenity failure (255) -> exits 3.
for zrc in 1 5; do
  rc=0
  out=$(ZENITY_RC="$zrc" ZENITY_OUT="" run_bare "$d/zen" "Title" "Start here" "") || rc=$?
  [ "$rc" = 1 ] || fail "zenity cancel ($zrc) exited $rc, wanted 1"
  [ -z "$out" ] || fail "zenity cancel ($zrc) printed '$out'"
done
rc=0
out=$(ZENITY_RC=255 ZENITY_OUT="" run_bare "$d/zen" "Title" "Start here" "") || rc=$?
[ "$rc" = 3 ] || fail "zenity failure (255) exited $rc, wanted 3"
[ -z "$out" ] || fail "zenity failure printed '$out'"

# 4. Neither python3 nor zenity -> exits 3 with nothing printed.
rc=0
out=$(run_bare "$d/none" "Title" "Start here" "") || rc=$?
[ "$rc" = 3 ] || fail "no picker exited $rc, wanted 3"
[ -z "$out" ] || fail "no picker printed '$out'"

# 5. Broken or unavailable-portal python3 (1, 2, 3, 4) falls straight back to zenity (or exits 3 without zenity).
cat > "$d/badpy/python3" <<'EOF'
#!/bin/sh
exit "${BADPY_RC:-1}"
EOF
chmod +x "$d/badpy/python3"
for badrc in 1 2 3 4; do
  rm -f "$d/zen.log"
  out=$(BADPY_RC="$badrc" ZENITY_LOG="$d/zen.log" ZENITY_OUT="$d/with space/picked" \
    run_bare "$d/badpy:$d/zen" "Title" "Start here" "")
  [ "$out" = "$d/with space/picked" ] || fail "broken python3 ($badrc) did not fall back to zenity: '$out'"
  [ -e "$d/zen.log" ] || fail "zenity did not run for python3 exit $badrc"
  rc=0
  out=$(BADPY_RC="$badrc" run_bare "$d/badpy" "Title" "Start here" "") || rc=$?
  [ "$rc" = 3 ] || fail "broken python3 ($badrc) without zenity exited $rc, wanted 3"
  [ -z "$out" ] || fail "broken python3 ($badrc) without zenity printed '$out'"
done

# 6. Portal cancel sentinel (python3 exits 10) -> exits 1 with nothing printed and never runs zenity.
rm -f "$d/zen.log"
rc=0
out=$(BADPY_RC=10 ZENITY_LOG="$d/zen.log" run_bare "$d/badpy:$d/zen" "Title" "Start here" "") || rc=$?
[ "$rc" = 1 ] || fail "portal cancel sentinel exited $rc, wanted 1"
[ -z "$out" ] || fail "portal cancel sentinel printed '$out'"
[ ! -e "$d/zen.log" ] || fail "zenity ran after portal cancel sentinel"

# 7. Single-connection Gio portal path over a real private service-free D-Bus
# session (when dbus-run-session and PyGObject are present).
if command -v dbus-run-session >/dev/null 2>&1 && python3 -c "from gi.repository import Gio, GLib" 2>/dev/null; then
  cat > "$d/dbus.conf" <<'EOF'
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-BUS Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:tmpdir=/tmp</listen>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow receive_sender="*"/>
    <allow own="*"/>
    <allow user="*"/>
  </policy>
</busconfig>
EOF
  cat > "$d/mock_portal.py" <<'PY'
import sys
from gi.repository import Gio, GLib

mode = sys.argv[1]
want_uri = sys.argv[2]
log_path = sys.argv[3]
ready_path = sys.argv[4]
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
loop = GLib.MainLoop()

xml = """<node><interface name='org.freedesktop.portal.FileChooser'>
  <method name='OpenFile'>
    <arg type='s' name='parent_window' direction='in'/>
    <arg type='s' name='title' direction='in'/>
    <arg type='a{sv}' name='options' direction='in'/>
    <arg type='o' name='handle' direction='out'/>
  </method>
</interface></node>"""
node = Gio.DBusNodeInfo.new_for_xml(xml)

def on_call(conn, sender, _obj, _iface, method, params, inv):
    if method != "OpenFile":
        return
    _pw, title, opts = params.unpack()
    tok = opts.get("handle_token", "t")
    cf = bytes(opts.get("current_folder", []))
    with open(log_path, "w") as f:
        f.write(
            f"title={title}\naccept={opts.get('accept_label','')}\ndir={opts.get('directory')}\n"
            f"modal={opts.get('modal')}\ntok={tok}\ncf={cf!r}\n"
        )
    s_part = sender.lstrip(":").replace(".", "_")
    req = f"/org/freedesktop/portal/desktop/request/{s_part}/{tok}"
    inv.return_value(GLib.Variant("(o)", (req,)))
    def emit():
        code = 1 if mode == "cancel" else 0
        res = {"uris": GLib.Variant("as", [want_uri])} if code == 0 else {}
        conn.emit_signal(sender, req, "org.freedesktop.portal.Request", "Response",
                         GLib.Variant("(ua{sv})", (code, res)))
        GLib.timeout_add(50, lambda: loop.quit() or False)
        return False
    GLib.idle_add(emit)

bus.register_object("/org/freedesktop/portal/desktop", node.interfaces[0], on_call, None, None)
bus.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "RequestName",
              GLib.Variant("(su)", ("org.freedesktop.portal.Desktop", 0)),
              GLib.VariantType("(u)"), Gio.DBusCallFlags.NONE, 2000, None)
open(ready_path, "w").close()
GLib.timeout_add_seconds(5, lambda: loop.quit() or False)
loop.run()
PY
  cat > "$d/dbus_check.sh" <<'EOF'
#!/bin/sh
set -eu
d=$1 subject=$2 mode=${3:-ok}
rm -f "$d/ready" "$d/py.log" "$d/zen.log"
python3 "$d/mock_portal.py" "$mode" "file://$d/with%20space/chosen" "$d/py.log" "$d/ready" &
mpid=$!
i=0
while [ ! -e "$d/ready" ] && [ "$i" -lt 40 ]; do
  sleep 0.05
  i=$((i + 1))
done
[ -e "$d/ready" ] || exit 1
rc=0
out=$(PATH=$d/zen:$(dirname "$(command -v python3)"):$d/tools ZENITY_LOG="$d/zen.log" "$subject" "Start this request in a folder" "Start here" "$d/with space/start") || rc=$?
wait "$mpid" || true
if [ "$mode" = "cancel" ]; then
  [ "$rc" -eq 1 ] || exit 1
  [ -z "$out" ] || exit 1
  [ ! -e "$d/zen.log" ] || exit 1
  exit 0
fi
[ "$rc" -eq 0 ] || exit 1
[ "$out" = "$d/with space/chosen" ] || exit 1
[ ! -e "$d/zen.log" ] || exit 1
grep -qxF "title=Start this request in a folder" "$d/py.log" || exit 1
grep -qxF "accept=Start here" "$d/py.log" || exit 1
grep -qxF "dir=True" "$d/py.log" || exit 1
grep -qxF "modal=True" "$d/py.log" || exit 1
grep -qF "tok=reflex_" "$d/py.log" || exit 1
grep -qF "with space/start\\x00" "$d/py.log" || exit 1
EOF
  chmod +x "$d/dbus_check.sh"
  dbus-run-session --config-file="$d/dbus.conf" -- sh "$d/dbus_check.sh" "$d" "$subject" ok || fail "single-connection Gio portal failed"
  dbus-run-session --config-file="$d/dbus.conf" -- sh "$d/dbus_check.sh" "$d" "$subject" cancel || fail "single-connection Gio portal cancel failed"

  rm -f "$d/zen.log"
  out=$(dbus-run-session --config-file="$d/dbus.conf" -- env PATH="$d/zen:$(dirname "$(command -v python3)"):$d/tools" \
    ZENITY_LOG="$d/zen.log" ZENITY_OUT="$d/with space/picked" "$subject" "Title" "Start here" "$d/with space/start")
  [ "$out" = "$d/with space/picked" ] || fail "Gio no-portal zenity fallback gave '$out'"
  grep -qxF "ARGS:8" "$d/zen.log" || fail "Gio no-portal zenity received split words: $(cat "$d/zen.log")"
  grep -qxF -- "--ok-label" "$d/zen.log" || fail "Gio no-portal zenity missing --ok-label"
  grep -qxF -- "Start here" "$d/zen.log" || fail "Gio no-portal zenity missing Start here"

  rc=0
  out=$(dbus-run-session --config-file="$d/dbus.conf" -- env PATH="$(dirname "$(command -v python3)"):$d/tools" \
    "$subject" "Title" "Start here" "$d/with space/start") || rc=$?
  [ "$rc" -eq 3 ] || fail "Gio no-portal without zenity exited $rc, wanted 3"
  [ -z "$out" ] || fail "Gio no-portal without zenity printed '$out'"
fi

# 8. install.sh ships reflex-pick-folder.
grep -qF '/linux/bin/reflex-pick-folder' "$install_sh" || fail "install.sh does not install reflex-pick-folder"

echo "PASS: test-pick-folder"
