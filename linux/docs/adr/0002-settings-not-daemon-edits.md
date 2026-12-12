# 0002 Linux hands reflexd its settings; the daemon is not edited

On Linux, the systemd unit and install script give reflexd its hc socket, data folder, token, default agent and folder roots, the way the Mac app does in `app/Sources/Reflex/Daemon.swift`. reflexd's source stays the same as upstream, and all Linux work lives in `linux/`.

- Status: accepted (2026-12-11) — amended by [0004-allowlisted-daemon-endpoints.md](0004-allowlisted-daemon-endpoints.md)
- Considered Options: teaching reflexd Linux defaults itself (the XDG data folder, hc's socket lookup, a token file read at start). It was built, passed 113 tests and found live agents on a real start, then reverted to keep the daemon untouched.
- Revisit if: reflexd gets started by hand on Linux often, or upstream wants Linux defaults. The reverted patch is the starting point.
