# Changelog

## 0.1.0 — 2026-12-18

First release. YConnect is a private LAN mesh for files, remote control, and
power between a Windows PC and a phone on the same network.

### Features

- **Superadmin devices skip every permission prompt**: Devices → Scopes & key
  gains a per-device **Superadmin** option. A Superadmin device holds every
  scope and is not prompted for anything — RPCs pass the scope guard, screen
  view starts capture immediately (audited as `allowed (superadmin)`), and
  power actions run at once without the active-transfer confirmation or the
  10-second countdown (still audited and reported through `power.done`). The
  flag is stored per device (`devices.superadmin`), carried on the session and
  reported by `auth.response` / `system.info` / `device.list`; toggling it
  closes live sessions so the change applies on the next connect. Ordinary
  devices keep every consent prompt and countdown.
- **Footer credit**: the desktop sidebar and the mobile PWA sidebar now show
  "Made & maintained by ANSNEW TECH" linking to https://inside.ansnew.com;
  the desktop link opens in the default browser through the new `app.open_url`
  bridge invoke (http/https only, fixed argv).
- **Screen view shows the mouse cursor — and system audio**: the screen view
  used to be a silent, cursor-less JPEG stream. `tools\capture_worker.ps1`
  now paints the live Windows cursor into every frame (`GetCursorInfo` +
  `DrawIconEx`, before scaling) and runs DPI-aware so the pointer sits on the
  right pixel at 125% / 150% scaling; this covers both the PC user's own mouse
  and moves sent by remote control (Direct or Trackpad). In Direct control the
  phone also draws an instant cursor ring that follows the finger or mouse,
  stays at the last position and pulses on click/tap (4 fps frames alone lag
  behind your hand). A new `tools\audio_worker.ps1` captures what the PC is
  playing with WASAPI loopback (no external tools or virtual cable), writing
  100 ms s16le stereo PCM chunks; the node forwards them as binary WebSocket
  messages prefixed with the `YCAU` magic (video stays raw JPEG) and the phone
  plays them through Web Audio with a jitter buffer. The phone toolbar gains a
  **Sound on / Sound off** toggle, `screen.start` / `screen.status` report
  `audio`, `audio_rate`, `audio_channels` and `audio_reason`, and a missing
  output device only turns audio off — screen view keeps working video-only.
  The desktop consent prompt and viewing banner now mention the cursor and
  system audio. Verified with the live smoke (13 frames + 35 YCAU chunks in
  3.6 s against the real capture/audio workers), a 440 Hz loopback capture
  test, and a headless-Chromium phone run (18/18: sound toggle, audio stats,
  cursor ring following the pointer, move_abs sent).

- **`start.bat` (source launcher) no longer leaves pairing links dead**:
  `yconnect\start.bat` now stops any previous YConnect process still holding
  ports 47800/47801/47802/47880/47881 (source run, portable exe or installed
  copy), waits until those ports are free, launches the workspace source and
  polls `http://127.0.0.1:47880/` until the node is listening — printing
  **"YConnect is ready."** (or a clear warning after 60 s). Previously an old
  copy kept the ports, the new instance failed to bind silently, and every
  pairing link timed out even though the window had opened. The launcher also
  uses `ping.exe` instead of `timeout.exe` for its waits, so it works when
  started from a script or a terminal with redirected input.
- **An open pairing window survives an app restart**: the 3-minute window
  (token, 6-digit code, expiry) is saved to `data\pair_window.json` whenever
  it is opened, allowed or cancelled, and restored on the next start for as
  long as it is still valid. `app.state` reports `pairing_open`,
  `pairing_code` and `pairing_url`, and the desktop window adopts the
  restored window. Restarting YConnect with `start.bat` (or relaunching the
  exe) therefore keeps the link you already copied working. The listeners also
  retry their binds for a few seconds at startup while a previous instance
  finishes exiting.
- **"Could not open wss://<pc-ip>:47800" fixed — idle TCP sockets no longer
  stall the TLS listeners**: `tls_accept()` blocks inside the TLS handshake
  with no handshake timeout, so a single idle/half-open TCP connection to port
  47800 (a browser preconnect or WebSocket backup socket that never starts
  TLS, or a socket left behind by an aborted attempt) froze the only accept
  loop and every real `wss://` handshake timed out — the pairing page then
  showed "Could not open wss://<pc-ip>:47800" even though YConnect was running
  and the certificate was trusted. The wss gateway (47800), the HTTPS PWA host
  (47881) and the bulk TLS listener (47801) now each run a small pool of
  accept workers (16/16/8): a silent socket occupies one worker while the
  rest keep accepting and completing handshakes. Verified with idle raw TCP
  sockets held open on 47800/47881: TLS handshakes and full `wss://` pairing
  complete in milliseconds.
- **HTTPS pairing failures recover instead of dead-ending**: when a browser
  loads `https://<pc-ip>:47881/` but rejects the certificate for the
  `wss://` socket (for example a one-off certificate exception that only
  covers the page port, or a browser with its own certificate store), the
  page now returns to the plain-HTTP pairing link with the same fragment plus
  `nf=1`, stays there, and offers the `YConnect-Connect.cmd` installer (or the
  manual CA install on non-Windows devices) instead of showing the old
  "open https://…:47800 and accept it" hint. The failure hint text now
  explains the real cause and how to fix it.

- **PWA service worker is network-first (fixes stale `app.js` after an
  update)**: the worker cached `index.html`/`app.js` cache-first under a fixed
  `yconnect-pwa-v1` name, so browsers that had visited the HTTPS page kept
  running the previous build's JavaScript even after YConnect was upgraded.
  With the new HTTPS port handling, that stale script dialled
  `wss://<pc-ip>:47802` (the plain ws port) and reported "Timed out connecting
  to wss://…:47802". The worker now uses cache `yconnect-pwa-v2`, fetches
  everything from the PC first (cache only as an offline fallback), never
  caches `/api/`, `/yconnect-ca.cer`, `/yconnect-connect.cmd` or `/sw.js`, and
  on activate deletes old caches and reloads open pages once so the new build
  takes over immediately.

- **One link installs the certificate and connects over HTTPS/WSS
  automatically**: the single pairing link is still plain
  `http://<pc-ip>:47880/#pair=…`, but the page now finishes the secure setup
  on its own. When the PC serves the CA-signed HTTPS twin, the page probes it:
  a device that already trusts the certificate jumps straight to
  `https://<pc-ip>:47881/` (keeping the pairing fragment) and pairs over
  `wss://<pc-ip>:47800` with no clicks; a Windows PC that does not trust it
  yet automatically downloads `YConnect-Connect.cmd` (new
  `/yconnect-connect.cmd?h=<fragment>` route), which installs the local CA for
  the current user and reopens the same link over HTTPS. The banner explains
  the installer and offers **Download again** / **Open secure link**, and the
  failure hint points at the installer. Also fixes HTTPS pairing links that
  carried the plain `ws` port (the page now waits for `/api/ping` and always
  dials the TLS gateway port on `https://` pages). Verified end-to-end with
  `tools/connect_e2e_node.matrix` (auto-upgrade + wss pairing, installer
  download, banner and hints).

- **One pairing link, no second certificate link**: the Pair a device dialog
  now shows a single pairing link (and the QR encodes the same address),
  always `http://<pc-ip>:47880/#pair=…`, so it opens on any phone or PC with
  no certificate warning or setup. The phone page itself offers the optional
  HTTPS upgrade ("Install certificate" + "Open secure link" in its banner).
  The separate CA download input and Copy CA link button were removed from the
  dialog; `pair.open` keeps returning `https_url` for the page upgrade but no
  longer swaps the main link to `https://`.

- **HTTPS certificate lifecycle: automatic renewal, Let's Encrypt option and
  persistent public certificates**: `tools\https-cert.ps1` now writes
  `https.mode.txt` / `https.expires.txt` markers. On startup YConnect renews
  the local-CA leaf automatically when it is within 30 days of expiring (and
  when the LAN IP changes), and a rotated CA never reuses a leaf signed by the
  previous CA key. Public certificates are first-class: `-Mode Pfx` imports a
  certificate from any CA (for example Let's Encrypt) and remembers the source
  file (`https.source.txt` + `https.source.pass.txt`), `-Mode Refresh`
  re-imports it when a renewal replaces it, and the app never overwrites a
  public certificate with the local CA. New `-Mode LetsEncrypt -Domain
  <name> -Email <address>` obtains and renews a Let's Encrypt certificate
  automatically through win-acme (`wacs.exe`, or `-AcmeClient <path>`), stores
  the PFX under `data\certs\acme\` and imports it; win-acme keeps its renewal
  task and YConnect picks the renewed PFX up on the next start. Also fixes the
  Pfx summary printing `https:///` instead of the host name and updates the
  stale 60-second pairing-window wording and a broken README link.

- **Trusted HTTPS for the phone UI and control socket**: the phone PWA/API is
  now also served over HTTPS on port 47881 (`src/node/pwa_api.matrix`) using a
  certificate signed by a private "YConnect Local CA". `tools\https-cert.ps1`
  creates/reuses the CA and a leaf certificate covering every LAN IP, the host
  name and localhost, exports a leaf-only `https.p12` (fixing the TLS listener
  presenting the CA certificate instead of the leaf), trusts the CA for the
  current Windows user silently (no browser warning), and can import a public
  CA PFX instead. Startup bootstraps the certificate automatically (and again
  when the LAN IP changes), and the TLS gateway (:47800) and bulk listener
  (:47801) share the same identity with a self-signed fallback. `pair.open`
  now emits `https_url`, `http_url`, `ca_url`; the pairing link and QR stay on
  `http://` so one link works on every device with no setup, and the PWA
  offers the secure-link + CA-install banner to upgrade to HTTPS (`wss://` on
  https pages); connection health reports the HTTPS listener. The UI firewall
  rule now covers 47880-47881 and stale port ranges are flagged for repair.
  `https-cert.ps1` ships in the portable, installer and MSIX builds.

- **Microsoft Store MSIX package**: `tools\build.ps1` now also produces
  `dist\YConnect-0.1.0-x64.msix` through `tools\msix.ps1` (Windows SDK
  `makeappx.exe`), built from `store\AppxManifest.xml.in` and the Store tiles
  in `store\Assets\` (generated from `ui\desktop\icon.png` by
  `tools\msix\make_assets.py`). The manifest identity matches the Partner
  Center product reserved for YConnect — `ANSNEWTECH.YConnect`, publisher
  `CN=087A9974-75CB-44FC-B893-8D3999E5E5E5`, display name `ANSNEW TECH.`,
  PFN `ANSNEWTECH.YConnect_7gnedkmjvvvj0`, Store ID `9PFJSCDWZKQS` — declares
  `runFullTrust` and ships an install marker so data goes to the package's
  virtualized `%LOCALAPPDATA%\Packages\ANSNEWTECH.YConnect_7gnedkmjvvvj0\LocalCache\Local\YConnect`.
  The package is unsigned (Microsoft Store signs Store packages during
  certification); `-PfxPath`/`-PfxPassword` signs it with `signtool` for
  local sideload testing. New `.github/workflows/windows-release.yml` builds
  and tests on every push, uploads `yconnect-windows-x64` (MSIX, setup,
  portable zip, `SHA256SUMS.txt`) and attaches those files to a published
  GitHub release. `store\README.md` records the Partner Center identity,
  submission notes and MSIX limitations; `tools\build.ps1 -NoMsix` skips the
  package.

- **Privacy policy**: `docs/privacy_policy.html` documents what YConnect keeps
  on your own devices (settings, pairings, certificates, identity, history and
  the inbox in `yconnect.db` / `certs\` / `identity\` / `inbox\`, plus the MSIX
  LocalCache path), what the phone web app stores in browser localStorage, the
  LAN-only ports (47800/47801 TLS, 47880 HTTP, 47810 discovery, 47802 Trusted
  LAN), screen view and file handling, the website's GitHub Pages and Google
  Fonts requests, the Microsoft Store package, retention/deletion, children's
  privacy, rights, changes and contact. Published at
  https://needyamin.github.io/YConnect/docs/privacy_policy.html and linked from
  the site footer, README and `store/README.md` (Partner Center privacy policy
  URL); `package_test` asserts the key claims.

- **Publisher is ANSNEW TECH. everywhere**: the NSIS installer now writes
  `CompanyName` = `ANSNEW TECH.` in its version info and `Publisher` =
  `ANSNEW TECH.` in the Apps & Features entry (previously `YConnect`), and
  `YConnect.exe` gets `CompanyName` / `LegalCopyright` stamped by the new
  `tools\set-exe-info.ps1` step in `tools\build.ps1` (spid3r's version
  resource has no company field; the script rebuilds the `VS_VERSIONINFO`
  strings and re-appends the runtime/bytecode overlay so the single-file exe
  keeps working). Settings → About this node now shows a **Publisher** row,
  and the macOS `Info.plist` copyright and Linux `.deb` Maintainer carry
  ANSNEW TECH. too — matching the Store manifest `PublisherDisplayName`.

- **Trusted LAN mode is on by default**: a fresh install (or any data folder
  where the setting was never toggled) starts the plain-WebSocket listener on
  47802, so phone and desktop-browser remote control work out of the box.
  The installer's firewall step adds the private-profile `YConnect Trusted
  LAN` rule by default (`tools\firewall.ps1 add`, `install.ps1` and the NSIS
  firewall component include :47802; pass `-NoTrustedLan` to skip it).
  Turning the switch off in Settings still closes the port, cuts every
  plain-WS session immediately and removes the rule; turning it back on asks
  for confirmation. Installs that explicitly stored `trusted_lan=off` keep it
  off.

- **Pair from any browser on the LAN**: the Pair a device modal now shows the
  one-time pairing link next to the QR code with a **Copy link** button (and
  select-on-focus input). Paste it into Chrome, Edge, Safari or Firefox on
  another PC, tablet or phone on the same network — the phone PWA is a plain
  web page at `http://<pc-ip>:47880/`, so the same link pairs and controls the
  PC from a desktop browser (remote control still needs the `remote` scope
  and **Trusted LAN** mode on). The modal also shows the base address to
  type with the 6-digit code, and the Allow button is now **Allow this
  device**.

- **Windows system tray**: a YConnect icon now lives in the notification area
  (`tools/tray.ps1`, a hidden PowerShell/WinForms helper started next to the
  window and kept in sync through tiny flag files in the data folder — no
  socket, no port). Minimizing the window, or closing it while
  **Close button minimizes to the system tray** is on, hides it from the
  taskbar while the node keeps serving phones, discovery and transfers.
  Clicking the icon or **Open YConnect** restores the window; **Quit YConnect**
  runs the normal `app.quit` path (the node pushes a `tray.quit` event, the UI
  invokes `app.quit` on the window thread) and the helper stops the node after
  10 seconds if the app cannot answer.
- **Single instance per data folder**: a second launch (e.g. the desktop
  shortcut while the first copy sits in the tray) asks the running node to
  show its window and exits with code 0 before touching ports, the store or
  the GUI; a stale lock from a dead process is taken over.
- Settings wording follows the platform: **Close button minimizes to the
  system tray** on Windows, taskbar elsewhere.

### Highlights

- **Files**: send and receive folders/files over TLS bulk transfer (47801)
  with pause/resume, chunk digests, root hashes, atomic commit, conflict
  policies (keep both / overwrite / skip) and resume after Wi-Fi drops.
- **Phone PWA** served by the PC on `http://<pc-ip>:47880/` — pairing by QR
  or 6-digit code, upload/download with resume, device management.
- **Remote control** (trackpad, keyboard, clipboard paste, media keys) with
  60 Hz move coalescing, 120 events/s rate limit and 10-minute idle stop.
- **Power**: lock, sleep, restart, shut down with a 10-second cancelable
  countdown and active-transfer confirmation; Wake-on-LAN for known PCs.
- **Screen view**: consent-gated JPEG streaming with a desktop banner,
  paused while the pairing window is open, stops on lock/disconnect/revoke.
- **Desktop dashboard**: devices, transfers, remote, power, activity,
  settings; minimize to taskbar; Start with Windows (per-user, off by
  default); Quit button.
- **Install / uninstall**: **NSIS setup** (`YConnect-0.1.0-setup-win-x64.exe`,
  per-user, no admin, optional desktop shortcut / autostart / firewall rules,
  Apps & Features entry, uninstaller with keep-data prompt and silent `/S`),
  per-user script installer (`install.ps1`), portable folder, single-file
  `YConnect.exe` with the Spid3r runtime bundled, first-run certificate
  bootstrap, private-profile firewall rules (add/remove from Settings or
  `tools\firewall.ps1`), clean uninstall with verification and `-KeepData`.
- **App icon**: `ui/desktop/icon.ico` (16–256 px, from the brand mark in
  `icon.svg`) is embedded in `YConnect.exe` and the installer, and set on the
  dashboard window with `gui_icon`.
- **Docs**: README (with screenshots and a how-it-works tour), SECURITY
  (review checklist), TROUBLESHOOTING, a 100-second narrated overview video
  and a one-page HTML product tour (`docs/documents.html`).

### Packaging

- `tools\build.ps1` also builds the NSIS installer (`tools\installer.nsi`,
  helpers in `tools\nsis\`) when `makensis.exe` is on the machine, and adds it
  to `SHA256SUMS.txt`.
- GitHub release `v0.1.0` carries the setup exe, the portable zip, the
  Microsoft Store MSIX (`YConnect-0.1.0-x64.msix`) and `SHA256SUMS.txt`;
  `.github/workflows/windows-release.yml` rebuilds and attaches them on every
  published release.
- `tools/package_linux.sh` (AppImage + .deb) and `tools/package_macos.sh`
  (.app + .dmg) are provided for Linux/macOS hosts; syntax-checked only, not
  executed on those platforms yet.

### Fixes

- **Pairing from another PC on the same LAN now works on Public networks and
  portable copies**: the app probes the Windows network profile, the four
  firewall rules and the listeners (`src/gui/network.matrix`), reports the
  exact cause in the desktop UI (Overview callout, **Pair a device** dialog,
  **Settings → Connection health**) and offers **Fix connection (admin)** —
  one UAC prompt that runs `tools\fix-network.ps1 -Elevate` (Public profile →
  Private, adds the private-profile rules). The firewall sync on startup now
  runs for portable copies too, not only installed ones. `detect_lan_ip` now
  prefers the default-route adapter when the hostname lookup only returns
  virtual/APIPA adapters. The phone UI uses the page's own host for the
  pairing socket, follows `/api/ping`'s `ws_port`, and its failure hint says
  whether Trusted LAN is off or port 47802 is blocked.
- **Browsers that stall on plain `ws://` still pair**: Chrome and Firefox on
  Windows can finish the WebSocket handshake on port 47802 and then never
  deliver a frame (Edge, phones and TLS are unaffected). The phone page now
  waits 2.5 s for `hello.challenge`, then retries once over the PC's TLS
  gateway (`wss://<pc-ip>:47800`, advertised by `/api/ping` as `wss_port` /
  `wss_up`) and keeps the session on `wss://` once paired. If the self-signed
  certificate is rejected it explains the one-time `https://<pc-ip>:47800`
  accept step and suggests Edge. The gateway also writes
  `<data>\logs\gateway.log` (accepted connections, `pair.begin`
  pending/denied/expired/approved) so "never reached 47802" and "reached but
  refused" can be told apart.
- **Pairing approval prompt is never missed**: the desktop dashboard now
  handles `pair.pending` whatever the current dialog is — it pops the
  **Pair a device** dialog back up with the "Allow <device>?" prompt, shows a
  clickable lime banner when another dialog is open, and adopts an open window
  / pending request from `app.state` (so a reloaded UI still shows the prompt).
  Closing the dialog no longer cancels the pairing window (only **Cancel
  window** does), so a link that was just copied keeps working.
- **Pairing window extended from 60 seconds to 3 minutes** so copying the link
  to another PC, opening it there and approving on the PC fits comfortably;
  `pair.pending` now carries the window's `expires_at` for an accurate
  countdown.
- **Phone pairing status is honest**: the phone shows "Connecting to <PC>…"
  until `pair.begin` is actually sent, then "Waiting for approval…" (window
  copy says 3 minutes), and its RPC timeout outlasts the longer window.
- Desktop **Activity** log now shows human-readable action names
  ("Transfer offered", "Device paired", …) instead of `[object Object]` on
  every row — `actionLabel` returned its lookup table instead of indexing it.

### Security changes in this release

- Revoking a device now also cancels its unfinished transfers, removes their
  staging and makes `receive_chunk` refuse further bytes.
- A revoked phone can pair again with the same key (its row is reactivated,
  keeping the audit history) instead of being blocked by the unique key.
- Firewall rules are asserted to be private-profile only in tests; the
  Trusted LAN rule (47802) follows the setting.
- `autostart` falls back to PowerShell when `reg.exe` cannot be started.

### Testing

- 16 automated suites, 217 cases: `desktop_test`, `package_test`,
  `package_live_test`, `fault_test`, `transfer_plan_test`, `pairing_test`,
  `pwa_api_test`, `remote_guard_test`, `screen_guard_test`, and more.
- Live clean-room run on Windows: install → first-run cert → serve PWA →
  uninstall while running → verified no leftovers.
- NSIS installer walked silently on Windows: `/S` install to a temp folder
  (files, marker, Start Menu shortcuts, uninstall registry entry, estimated
  size), launch and `/api/ping`, upgrade over a running copy, silent
  uninstall with no leftovers; the embedded exe icon and the live window icon
  (WM_GETICON) were read back and match `ui/desktop/icon.ico`.
- Desktop dashboard verified in Chromium (181 checks) and the phone PWA e2e
  harness (170 checks).

### Known limitations

- Phone UI is plain HTTP on the LAN (no HTTPS PWA/service worker yet).
- No access from outside the LAN; no relay or port forwarding.
- Windows x64 release artifacts only; Linux/macOS run from source.
- macOS remote control and screen view are hidden.
- Executable and NSIS installer are not code-signed; SmartScreen may warn on
  first run. Firewall rules need an elevated prompt.
- The "24 h idle expiry" soak was not run as a literal 24-hour wall-clock
  test; idle expiry is covered at the configured TTLs (15 min control
  session, 10 min remote, 180 s pairing window and screen consent).
