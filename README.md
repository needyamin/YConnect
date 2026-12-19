# YConnect

Private LAN mesh for files, remote control, and power — a Windows desktop app
and a phone web app that talk to each other directly on your local network.
No cloud account, no relay server, no traffic leaving the LAN.

- **PC side:** `YConnect.exe` (Spid3r 1.7.2 desktop app, runtime bundled)
- **Phone side:** the PWA served by the PC at `http://<pc-ip>:47880/`
  (add to home screen; Android Chrome / Edge recommended)

![YConnect desktop dashboard — network overview](docs/screenshots/dashboard-overview.png)

> Screenshots are the real UI captured with demo data (a PC named Studio-PC
> paired with a Pixel 9).

▶ **Watch the 100-second overview (English narration):**
[docs/media/yconnect-overview.mp4](docs/media/yconnect-overview.mp4) — how the
PC, the phone web app, pairing, files, remote control, screen view, power and
the installer fit together, built from the real screenshots in this folder.

🖥 **One-page product tour (HTML):** [docs/documents.html](docs/documents.html)
— features, an architecture diagram, the video with clickable chapters, a
seven-page dashboard tour, install options, security model and test numbers in
a single self-contained page. Open it in any browser straight from the repo;
it loads the screenshots and video from `docs/`. (It carries the release
checksums, so it lives in the repository and on the release page, not inside
the portable zip.)

## How it works (60-second tour)

```
Phone browser  ──HTTP 47880──►  PC: PWA files, upload/download API
      │
      └────WebSocket 47802────►  PC: control channel (plain WS, only when
                                 Trusted LAN is ON)
PC dashboard (WebView2 window)
      ├─ TLS 47800 / WSS  ──►  native shell / PC↔PC control
      ├─ TLS 47801        ──►  bulk file chunks
      └─ UDP 47810        ──►  signed discovery beacons
```

1. **Start the PC app** — `start.bat` in the workspace root (built exe or
   installed copy), or `yconnect\start.bat` to run the live source tree
   (`spidr gui src\main.matrix`), or `YConnect.exe` from
   the portable folder, or the Start Menu shortcut after `install.ps1`.
   The launchers stop any old YConnect still holding the YConnect ports and
   wait until the node is listening (`YConnect is ready.`).
   First run creates a TLS certificate and an Ed25519 identity in the data
   folder; the dashboard window opens.
2. **Pair a device** — click **Pair a device** on the PC. A 3-minute window
   shows a QR code, a copyable pairing link and a 6-digit code. The window is
   saved in `data\pair_window.json`, so a still-valid link keeps working if
   the app is restarted inside its 3-minute lifetime. On the phone
   scan the QR with the system camera app, or open the link in any browser on
   the same network (another PC, tablet or phone — the link opens
   `http://<pc-ip>:47880/#pair=…` directly); or open `http://<pc-ip>:47880/`
   and type the code. Then tick the scopes on the PC and press **Allow this
   device**.
3. **Send files** — phone: **Files → Send to PC** picks files and uploads
   them to the PC inbox with resume. Phone: **Files → On the PC** downloads
   files the phone sent (or that are shared). On the PC: **Transfers → Send
   files**, or drop files/folders on the dashboard window.
4. **Remote control** — phone: **Remote → Start remote control** gives you a
   trackpad, keys and clipboard paste; the PC shows a coral banner with Stop.
5. **Screen view** — optional and off by default: the PC must grant the
   `screen_view` scope per device and confirm every session. Frames include
   the live mouse cursor (PC mouse and remote-control moves), and the PC's
   system audio (what it plays) streams alongside; the phone toolbar has a
   **Sound on / Sound off** toggle. In Direct control the phone also shows an
   instant cursor ring that follows your finger or mouse.
6. **Power** — phone: **Power** (or the home quick buttons) locks, sleeps,
   restarts or shuts down the PC after a 10-second cancelable countdown.
   Wake-on-LAN works through another online YConnect PC on the network.
7. **Settings** — device name, shared folders, Trusted LAN, start minimized,
   Start with Windows, close-button behaviour, firewall rules and **Quit
   YConnect**.

## Screenshots

### Pairing a phone

| PC — Pair a device | Phone — waiting for approval |
|---|---|
| ![Pair a device dialog with QR code and 6-digit code](docs/screenshots/dashboard-pairing.png) | ![Phone pair screen waiting for approval](docs/screenshots/phone-pairing.png) |

The QR link and the 6-digit code are single-use and expire after 3 minutes.
The device shows up on the PC as a pending request — the **Pair a device**
dialog pops back up (or a banner appears) the moment a device asks to pair —
and nothing is trusted until you press **Allow this device**. Closing the
dialog keeps the window open; **Cancel window** closes it.

### Phone web app

| Home | Files — send to PC | Files — on the PC |
|---|---|---|
| ![Phone home](docs/screenshots/phone-home.png) | ![Phone files send](docs/screenshots/phone-files-send.png) | ![Phone files on the PC](docs/screenshots/phone-files-pc.png) |

| Remote | Screen view (consent-gated) | Power |
|---|---|---|
| ![Phone remote](docs/screenshots/phone-remote.png) | ![Phone screen view live](docs/screenshots/phone-screen-view.png) | ![Phone power](docs/screenshots/phone-power.png) |

| Add / manage a PC (pair by code) |
|---|
| ![Phone pair screen](docs/screenshots/phone-pair.png) |

### Desktop dashboard

| Devices | Transfers |
|---|---|
| ![Devices](docs/screenshots/dashboard-devices.png) | ![Transfers](docs/screenshots/dashboard-transfers.png) |

| Remote & screen view | Power & wake | Activity |
|---|---|---|
| ![Remote](docs/screenshots/dashboard-remote.png) | ![Power](docs/screenshots/dashboard-power.png) | ![Activity](docs/screenshots/dashboard-activity.png) |

| Settings — startup, firewall, quit |
|---|
| ![Settings](docs/screenshots/dashboard-settings.png) |

## Install

The [v0.1.0 GitHub release](https://github.com/needyamin/YConnect/releases/tag/v0.1.0)
carries four Windows x64 files (checksums in `SHA256SUMS.txt`):

| File | What it is |
|------|------------|
| `YConnect-0.1.0-setup-win-x64.exe` | NSIS installer — per-user, no admin (recommended) |
| `YConnect-0.1.0-portable-win-x64.zip` | Portable folder + `install.ps1` / `uninstall.ps1` scripts |
| `YConnect-0.1.0-win-x64\YConnect.exe` | Single executable (inside the portable zip) |
| `YConnect-0.1.0-x64.msix` | Microsoft Store package — full-trust, unsigned (the Store signs it) |

The MSIX is built by `tools\build.ps1` and by CI, and attached to the release
by `.github/workflows/windows-release.yml` (see
[Microsoft Store (MSIX)](#microsoft-store-msix)).

Every Windows artifact identifies the publisher as **ANSNEW TECH.**: the NSIS
installer's version info (`CompanyName`) and its **Apps & Features → Publisher**
entry, the `CompanyName` / `LegalCopyright` of `YConnect.exe` (stamped by
`tools\set-exe-info.ps1` during the build), the Store manifest
(`PublisherDisplayName`) and the in-app **Settings → About this node →
Publisher** row.

### Option A — NSIS installer (recommended)

1. Download `YConnect-0.1.0-setup-win-x64.exe` and verify it against
   `SHA256SUMS.txt` (`certutil -hashfile <file> SHA256`).
2. Run it. The welcome page explains the layout, then you can tick the
   optional components:
   - **Desktop shortcut**
   - **Start YConnect when I sign in (minimized)** — writes the per-user
     `HKCU\…\Run\YConnect` value
   - **Add Windows Firewall rules now** — one UAC prompt; without it the app
     still works and offers to add the rules in **Settings → Windows Firewall**
3. **Install.** Files go to `%LOCALAPPDATA%\Programs\YConnect`, data stays in
   `%LOCALAPPDATA%\YConnect`, the Start Menu gets **YConnect** and
   **Uninstall YConnect**, and Windows **Settings → Apps** lists YConnect with
   its icon. **No administrator rights are needed.**

Silent install: `YConnect-0.1.0-setup-win-x64.exe /S` (add `/D=C:\path` last to
pick the folder; silent mode installs the required files only and skips the
optional components).

### Option B — scripted install from the portable zip

1. Download `YConnect-0.1.0-portable-win-x64.zip`, verify it, extract it.
2. Run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1
   ```

   Same layout as the NSIS installer (marker, Start Menu shortcut, data in
   `%LOCALAPPDATA%\YConnect`). Optional switches: `-Autostart` (start with
   Windows, minimized), `-NoTrustedLan` (leave out the 47802 firewall rule
   — Trusted LAN is on by default, so the rule is added unless you skip it),
   `-NoFirewall`, `-NoStartMenu`, `-Dir <path>`.

### Option C — portable

Run `YConnect.exe` straight from the extracted folder (or double-click
`start.bat` in the workspace root, which finds the built exe or the installed
copy and starts it). Data lives in `.\data` next to the exe (handy for a USB
stick or a quick test). Nothing is registered except the firewall rules you
add from Settings.

### Microsoft Store (MSIX)

YConnect is being listed on the Microsoft Store (listing **in draft**,
Store ID `9PFJSCDWZKQS`). The package identity reserved in Partner Center is:

| Field | Value |
|-------|-------|
| Package/Identity/Name | `ANSNEWTECH.YConnect` |
| Package/Identity/Publisher | `CN=087A9974-75CB-44FC-B893-8D3999E5E5E5` |
| Package/Properties/PublisherDisplayName | `ANSNEW TECH.` |
| Package Family Name (PFN) | `ANSNEWTECH.YConnect_7gnedkmjvvvj0` |
| Package SID | `S-1-15-2-1182293509-836463576-4222349552-950717737-3726623739-2142785578-782886131` |
| Store ID | `9PFJSCDWZKQS` |
| Store deep link / Web Store URL | available after the product is live |

`tools\build.ps1` builds `dist\YConnect-0.1.0-x64.msix` with the Windows SDK
`makeappx.exe` (`tools\msix.ps1`) from `store\AppxManifest.xml.in` and the
Store tiles in `store\Assets\` (generated from `ui\desktop\icon.png` by
`tools\msix\make_assets.py`). The package is left unsigned — Microsoft Store
signs Store packages during certification. The GitHub Actions workflow
`.github/workflows/windows-release.yml` builds and tests on every push,
uploads the MSIX as the `yconnect-windows-x64` artifact, and attaches the
MSIX (with the setup, portable zip and `SHA256SUMS.txt`) when a GitHub release
is published.

The Store build keeps data in the package's virtualized
`%LOCALAPPDATA%\Packages\ANSNEWTECH.YConnect_7gnedkmjvvvj0\LocalCache\Local\YConnect`
folder and does not request elevation (firewall rules are added from an
administrator prompt with the `netsh` commands Settings shows). Full details,
submission notes, the Store privacy policy URL and sideload signing:
[store/README.md](store/README.md). The privacy policy itself is
[docs/privacy_policy.html](docs/privacy_policy.html) (published at
https://needyamin.github.io/YConnect/docs/privacy_policy.html).

### First launch

- The TLS certificate is generated on first run with `tools\make-cert.ps1`
  (current user only, no admin) into `<data>\certs\`.
- The dashboard opens. If you started with `--minimized` or enabled
  **Start with Windows**, the window opens hidden in the Windows system tray.
- The window, taskbar button and the exe itself carry the YConnect icon
  (`ui/desktop/icon.ico`, embedded at build time with `spid3r build --icon`
  and set on the window with `gui_icon`).
- **System tray (Windows):** a YConnect icon sits in the notification area
  (`tools/tray.ps1`, started by the app next to its window). Minimizing the
  window — or closing it, while **Close button minimizes to the system tray**
  is on (the default) — hides it from the taskbar while the node keeps
  serving phones, discovery and transfers. Click the tray icon or pick
  **Open YConnect** to bring the window back; **Quit YConnect** in the tray
  menu exits for real. Starting YConnect again while it is already running
  just restores the running window and exits — one node per data folder.
- Use **Settings → Quit YConnect** or the tray menu's **Quit YConnect** to
  exit for real. If the app does not close within 10 seconds of a tray quit,
  the tray helper stops the node itself.

### HTTPS certificates (automatic)

On first launch (and whenever the LAN IP changes or the certificate is within
30 days of expiring) YConnect runs `tools\https-cert.ps1` automatically:

- **Local CA (default, zero setup):** creates a private "YConnect Local CA",
  signs a server certificate for `localhost`, the PC name and every LAN IPv4
  address, trusts the CA for the current Windows user (no prompt), and serves
  the phone UI at `https://<pc-ip>:47881/` plus `wss://<pc-ip>:47800`.
  Other Windows PCs get the certificate from the pairing link itself (the page
  downloads `YConnect-Connect.cmd`, which trusts the CA for that user and
  reopens the link over HTTPS); phones can install
  `http://<pc-ip>:47880/yconnect-ca.cer` once.
- **Let's Encrypt (public domain):** if you own a domain that resolves to this
  PC and TCP port 80 reaches it, run once:

  ```powershell
  powershell -ExecutionPolicy Bypass -File tools\https-cert.ps1 -Mode LetsEncrypt -Domain pc.example.com -Email you@example.com
  ```

  This drives [win-acme](https://www.win-acme.com/) (`wacs.exe`, installed
  separately or passed with `-AcmeClient <path>`) to obtain the certificate
  and keep its renewal task; YConnect imports the renewed PFX on the next
  start. Browsers on every device trust it with no CA install.
- **Any public CA PFX:** `tools\https-cert.ps1 -Mode Pfx -PfxPath cert.pfx
  -PfxPassword <pass> -HostName pc.example.com` imports a certificate you
  obtained elsewhere. YConnect remembers the source file, re-imports it when a
  renewal replaces it, and never overwrites a public certificate with the
  local CA.

The pair dialog hands out a single `http://` pairing link (or QR) that opens
on every device with no setup. The page finishes the secure setup by itself:

- **Windows PC that does not trust the certificate yet:** the page
  automatically downloads `YConnect-Connect.cmd`. Opening it once installs the
  local CA for that Windows user (`certutil`, no admin prompt) and reopens the
  same pairing link over `https://<pc-ip>:47881/`, where the page connects the
  control socket over `wss://<pc-ip>:47800` automatically. This is the path
  that makes the WebSocket work in browsers that stall plain `ws://`.
- **Device that already trusts the certificate:** the page probes the HTTPS
  twin and jumps straight to it, so pairing continues over `wss://` with no
  clicks.
- **Phones and tablets:** plain `ws://` works there and pairing continues over
  Trusted LAN; the banner still offers the manual certificate install
  (`yconnect-ca.cer`) and **Open secure link** to switch to HTTPS.

The TLS listeners (`wss://` 47800, HTTPS UI 47881, bulk 47801) each run a pool
of accept workers, so an idle browser preconnect socket cannot stall other
clients. If a browser loads the HTTPS page but rejects the certificate for
`wss://`, the page returns to the plain-HTTP pairing link and offers the
certificate installer instead of failing with "Could not open wss://…".

The desktop **Connection health** card reports the HTTPS listener. Without a
public domain, the local CA is the recommended method: Let's Encrypt cannot
issue certificates for private LAN IP addresses.

### Uninstall

**From the NSIS installer:** **Settings → Apps → YConnect → Uninstall** (or
`"%LOCALAPPDATA%\Programs\YConnect\Uninstall.exe"`). It stops a running copy,
offers to remove the four firewall rules (one UAC prompt) and asks whether to
keep `%LOCALAPPDATA%\YConnect`. Silent: `Uninstall.exe /S` — keeps data and
firewall rules.

**From the portable zip:** 

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\YConnect\uninstall.ps1"
```

Removes the running processes, the HKCU Run entry, the four firewall rules,
the Start Menu shortcut, the install folder and `%LOCALAPPDATA%\YConnect`.
Add `-KeepData` to keep devices and transfers. Firewall rules need an
elevated prompt to be deleted; the script verifies each item and exits
non-zero if anything is left behind.

### macOS and Linux

There is no native installer for macOS or Linux in 0.1.0 — those platforms run
from source through Spid3r (see **OS support**). If you want packages, the
recommended formats are:

- **Linux — AppImage** (primary) and **.deb** (optional): one file, no root,
  no repository, and no Flatpak/Snap sandbox (a sandbox would block the LAN
  sockets and discovery beacons YConnect needs). `tools/package_linux.sh`
  assembles the AppDir and runs `appimagetool` / `dpkg-deb` when they are on
  the host.
- **macOS — .dmg containing YConnect.app** (drag to Applications). A `.pkg`
  would only add an installer wizard for files that are just copied.
  `tools/package_macos.sh` builds the bundle, `AppIcon.icns`, ad-hoc signs it
  and creates the disk image; set `CODESIGN_IDENTITY` to a Developer ID and
  notarize for distribution without Gatekeeper warnings.

Both scripts were written on Windows and are syntax-checked only — they have
not been executed on a Linux or macOS host yet.

## Pairing a phone (details)

1. On the PC click **Pair a device**. A 3-minute window opens with a QR code
   and a 6-digit code.
2. On the other device (same Wi-Fi/LAN) open the **one pairing link** (or scan
   the QR) — always `http://<pc-ip>:47880/#pair=…`, so it opens on any device
   with no certificate setup. On a Windows PC the page downloads
   `YConnect-Connect.cmd` automatically: run it once and it installs the
   certificate and reopens the link over HTTPS, then pairing continues over
   `wss://` with no further steps. A device that already trusts the
   certificate jumps straight to HTTPS. Phones pair over Trusted LAN, or
   install `yconnect-ca.cer` from the banner to switch to HTTPS. There is no
   second link to copy.
3. The phone appears on the PC; choose scopes (Files / Remote control /
   Power) and click **Allow**. Screen view is never granted at pairing; it
   can be enabled per device later and asks the PC user on every session.
4. If YConnect restarts while the window is open — for example when you run
   `yconnect\start.bat` again to pick up source changes — the window is
   restored from `<data>\pair_window.json` for the rest of its 3 minutes, so
   the link you already copied keeps working. `start.bat` first stops any
   older YConnect still holding the ports and prints `YConnect is ready.`
   once the node answers. After the 3 minutes (or after Cancel / five wrong
   codes) click **Pair a device** for a fresh link.

## Screen view: cursor and system audio

- **Live cursor in every frame.** GDI screen capture (`CopyFromScreen`) never
  includes the mouse pointer, so `tools\capture_worker.ps1` paints the real
  Windows cursor onto each frame with `GetCursorInfo` + `DrawIconEx` before
  scaling. The worker is also DPI-aware, so the pointer lands on the right
  pixel on 125% / 150% scaled displays. This covers both the PC user's own
  mouse and moves sent by remote control (Direct or Trackpad), so the phone
  always sees where the pointer is.
- **Instant cursor marker while controlling.** 4 fps frames lag behind your
  hand, so in Direct control the phone draws a ring that follows the finger
  or mouse immediately, stays at the last position, and pulses on click/tap.
- **System audio (Windows, WASAPI loopback).** While a screen session is live
  the node starts `tools\audio_worker.ps1`, which captures what the PC is
  playing on its default output device — no external tools, no virtual audio
  cable. It writes 100 ms 16-bit stereo PCM chunks; the node forwards them to
  the phone as binary WebSocket messages prefixed with the 4-byte `YCAU`
  magic (video frames stay raw JPEG), and the phone plays them through Web
  Audio with a small jitter buffer. The phone toolbar has a **Sound on /
  Sound off** toggle; the desktop consent prompt and the viewing banner say
  when system audio is included. If the PC has no output device or capture
  fails, screen view continues video-only and `screen.status` /
  `screen.start` report `audio: false` with `audio_reason`.
- **Limits (what is not mirrored):** only the primary monitor is captured;
  DRM-protected windows (some streaming players) and exclusive-mode
  full-screen apps render black; microphone input is not captured (speaker
  loopback only); Linux captures video only (no audio worker).

## Ports

| Port | Proto | Purpose | Firewall rule |
|------|-------|---------|---------------|
| 47800 | TCP | Control channel (TLS/WSS) | YConnect Control (private) |
| 47801 | TCP | Bulk file transfer (TLS) | YConnect Control (private) |
| 47880 | TCP | Phone UI + HTTP upload/download API | YConnect UI (private) |
| 47881 | TCP | Phone UI over HTTPS (browser-trusted local CA) | YConnect UI (private) |
| 47810 | UDP | Signed discovery beacons | YConnect Discovery (private) |
| 47802 | TCP | Plain-WS control — **on by default; only while Trusted LAN is on** | YConnect Trusted LAN (private) |

Outbound: UDP 9/7 for Wake-on-LAN magic packets. No other ports.

## Trusted LAN warning

**Trusted LAN mode is on by default.** A fresh install opens plain,
unencrypted WebSocket port 47802 so phones and browsers on the LAN that
cannot validate the self-signed TLS certificate can still control the PC.
Anyone on the same network can read and inject that traffic, so turn it off
in **Settings → Trusted LAN mode** when you are on a network you do not
trust. Turning it off closes the port, cuts every plain-WS session
immediately and removes the 47802 firewall rule; turning it back on asks for
confirmation. The installer's firewall step and `tools\firewall.ps1 add`
include the :47802 rule by default (`-NoTrustedLan` skips it).

## Where things live

| What | Installed | Portable / dev |
|------|-----------|----------------|
| App files | `%LOCALAPPDATA%\Programs\YConnect` | extracted folder / repo |
| Data | `%LOCALAPPDATA%\YConnect` | `.\data` |
| Certs | `<data>\certs` (server.p12, server.cer, pass.txt; https.p12, https.pass.txt, yconnect-ca.cer from `tools\https-cert.ps1`) | same |
| Identity | `<data>\identity` (Ed25519 key pair) | same |
| Inbox | `<data>\inbox` | same |
| Database | `<data>\yconnect.db` (devices, transfers, audit) | same |
| Pairing window | `<data>\pair_window.json` (open 3-minute window, restored on restart, removed on allow/cancel/expiry) | same |
| Autostart | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\YConnect` | — |
| Firewall | 4 rules named `YConnect *`, private profile only | — |
| MSIX (Store) build | data in `%LOCALAPPDATA%\Packages\ANSNEWTECH.YConnect_7gnedkmjvvvj0\LocalCache\Local\YConnect`, app in `C:\Program Files\WindowsApps\ANSNEWTECH.YConnect_…` | — |

`YCONNECT_HOME` overrides the data folder; `YCONNECT_APP_DIR` overrides the
app folder (used by tests).

## OS support (v0.1.0)

| Platform | Desktop app | Installer | Phone PWA | Remote control | Screen view |
|----------|-------------|-----------|-----------|----------------|-------------|
| Windows 10/11 x64 | Yes (bundled exe) | `install.ps1` | Yes (HTTP :47880) | Yes (`bin/yconnect-input.exe`) | Yes (`tools/capture_worker.ps1`) |
| Linux | Source only (`spid3r run`) | No | Yes | Yes (xdotool) | Yes (ffmpeg x11grab) |
| macOS | Source only (`spid3r run`) | No | Yes | Hidden (not implemented) | Hidden (not implemented) |

The release artifacts are Windows x64 only.

## Known limitations (v0.1.0)

- The phone UI is served over both HTTP (:47880) and HTTPS (:47881). The
  HTTPS twin uses a local CA (`tools\https-cert.ps1`, trusted automatically
  on this PC); the pairing link installs it on another Windows PC in one click
  (`YConnect-Connect.cmd`), while phones install `yconnect-ca.cer` once. The
  in-app QR scanner is not implemented, so enter the 6-digit code on the phone.
- No access from outside the LAN: no relay, no port forwarding, no cloud.
- The Windows executable is not code-signed, so SmartScreen may warn on
  first run ("More info → Run anyway").
- Firewall rules need an elevated prompt; the app reports this and shows
  the exact `netsh` commands when it cannot add them.
- Screen view on macOS and remote control on macOS are hidden in 0.1.0.
- Screen view captures the primary monitor only and, on Windows, streams
  system audio (speaker loopback) — not microphone input; Linux screen view
  is video-only.
- Only Windows x64 release builds are produced.

## Build from source

```powershell
# requires Spid3r 1.7.2 or newer on PATH (or %LOCALAPPDATA%\Programs\Spid3r\spid3r.exe)
spid3r check src
spid3r run tests/desktop_test.matrix
powershell -ExecutionPolicy Bypass -File tools\build.ps1
```

`tools\build.ps1` type-checks, runs the test suites, compiles bytecode, builds
the single-file `YConnect.exe` (runtime bundled, UI payload embedded, app icon
from `ui\desktop\icon.ico`), stages the files the node reads from disk (`ui/`,
`tools/`, `bin/`), copies the docs and screenshots, zips the portable folder,
writes `dist\SHA256SUMS.txt` and — when `makensis.exe` (NSIS 3) is installed —
compiles `tools\installer.nsi` into `dist\YConnect-<ver>-setup-win-x64.exe`
(skip with `-NoInstaller`). The installer's welcome/header bitmaps are
regenerated from the icon by `tools\nsis\make_branding.py`. It then packs the
Microsoft Store package `dist\YConnect-<ver>-x64.msix` with `tools\msix.ps1`
(needs the Windows SDK `makeappx.exe`; skip with `-NoMsix`; sign a local test
copy with `-PfxPath`/`-PfxPassword`).

CI: `.github/workflows/windows-release.yml` runs the same build on
`windows-latest` for every push to `main`, pull request and manual run
(installing the Spid3r toolchain from its GitHub release, copying
`sqlite3.dll` next to `spid3r.exe` — the Spid3r installer does not ship it —
and building `bin\yconnect-input.exe` from `src/adapters/input_agent.matrix`
first), uploads `yconnect-windows-x64` (MSIX, setup, zip, `SHA256SUMS.txt`),
and attaches those files to a GitHub release when it is published.

Dev run without building: `spid3r gui src/main.matrix --html ui/desktop/index.html`
(or add `--dry-run` for the sandboxed preview context, which needs no disk,
env or network).

More: [docs/documents.html](docs/documents.html) (product page) ·
[SECURITY.md](SECURITY.md) · [TROUBLESHOOTING.md](TROUBLESHOOTING.md) ·
[Privacy policy](docs/privacy_policy.html) · [CHANGELOG.md](CHANGELOG.md)
