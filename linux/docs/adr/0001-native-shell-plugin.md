# 0001 Native Omarchy shell plugin, not a ported app

On Linux, Reflex's everyday surfaces (bar beads, Ask bar, peek cards) are an Omarchy shell plugin that only displays reflexd state and sends actions; reflexd stays the single owner of state, and feed, inbox, and settings use the existing web UI as an Omarchy web app for v1.

We did not port the 33.5k-line SwiftUI app to Qt Quick (about three times the work for v1), did not wrap the web UI in Tauri or Electron (Chrome app mode already covers it), and did not extend `carlotran4.herdr` (it speaks the legacy herdr socket, not herdr-core).
