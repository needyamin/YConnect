# Troubleshooting

## Install and uninstall

**SmartScreen warns when I run YConnect.exe**
The executable is not code-signed in 0.1.0. Click *More info → Run anyway*.
Verify the file against `SHA256SUMS.txt` if you downloaded the zip.

**The installer says "not elevated — rules were NOT added"**
Windows Firewall rules need an administrator prompt; the rest of the install
finished. Either:
- open YConnect → **Settings → Windows Firewall → Add rules**, or
- run from an administrator PowerShell:
  `powershell -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\Programs\YConnect\tools\firewall.ps1" add`
  (includes the 47802 Trusted LAN rule by default; add `-NoTrustedLan` to
  leave it out), or
- run `install.ps1` from an elevated prompt.

**Settings → Windows Firewall shows "missing" or "needs administrator"**
Same cause. The card lists each rule and the exact `netsh` lines. Click
**Add rules** from an elevated app, or run `tools\firewall.ps1 add`.

**The uninstaller reports firewall rules left behind**
netsh deletes need elevation. Run `uninstall.ps1` from an administrator
PowerShell; it verifies the install folder, Run entry, all four rules, the
shortcut and the data folder, and exits non-zero if anything is left.

**I want to keep my paired phones when reinstalling**
`uninstall.ps1 -KeepData` leaves `%LOCALAPPDATA%\YConnect` (identity,
database, inbox) in place. Reinstalling reuses it.

**Microsoft Store (MSIX) build: where is my data, and how do I add firewall rules?**
The Store package keeps everything in its virtualized data folder,
`%LOCALAPPDATA%\Packages\ANSNEWTECH.YConnect_7gnedkmjvvvj0\LocalCache\Local\YConnect`,
not in `%LOCALAPPDATA%\YConnect`. It does not request elevation, so
**Settings → Windows Firewall** reports `needs_admin` and lists the exact
`netsh` commands to run once from an administrator prompt. The **Start with
Windows** toggle cannot register a logon entry from inside the package — use
a Startup-folder shortcut to
`shell:AppsFolder\ANSNEWTECH.YConnect_7gnedkmjvvvj0!YConnect` instead. See
[store/README.md](store/README.md).

## Starting and autostart

**"Start with Windows" is greyed out ("Install first")**
Autostart registers the installed `YConnect.exe` in `HKCU\...\Run`. A dev
checkout or portable folder has no registered exe to point at; run
`install.ps1` first.

**Start with Windows is on but nothing starts at login**
Check the entry:
`reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Run" /v YConnect`
It should read `"C:\Users\<you>\AppData\Local\Programs\YConnect\YConnect.exe" --minimized`.
The app starts hidden in the Windows system tray (notification area) — click
the YConnect icon to open the window. If you moved the install folder, toggle
the setting off and on again.

**Closing the window did not quit YConnect**
By default the close button hides the window in the system tray and keeps the
node running. Click the tray icon to bring the window back, use **Quit
YConnect** in the tray menu (or **Settings → Quit YConnect**), or turn off
**Close button minimizes to the system tray**.

**The app was started with `--minimized` but I cannot find the window**
It is hidden in the system tray. Click the YConnect icon in the notification
area (Windows 11 may keep new icons under the ^ chevron).

**Starting YConnect again does nothing visible**
The running copy is brought to the front and the second launch exits. If the
window does not appear, click the tray icon or end `YConnect.exe` in Task
Manager and start it again.

**`start.bat` warns "YConnect did not start listening on port 47880 within 60 seconds"**
The node process exited before binding (a compile error in a modified source
file, or a port still held by another program). Check the YConnect window /
console for the error, then run `spidr check src` in the `yconnect` folder,
and make sure nothing else listens on 47800–47881 (`netstat -ano | findstr :47880`).
Run `start.bat` again.

**Quit YConnect in the tray menu closed the icon but the app was slow to exit**
The tray helper stops the node itself 10 seconds after a tray quit if the
window has not closed, and releases the single-instance lock.

## Certificates

**A "generate certificate" banner is shown**
First run generates `certs\server.p12` with `tools\make-cert.ps1`
automatically. If it failed, run it yourself:

```powershell
powershell -ExecutionPolicy Bypass -File tools\make-cert.ps1 -OutDir "$env:LOCALAPPDATA\YConnect\certs"
```

then restart YConnect. On non-Windows run the equivalent `openssl`/script
from the repo (Phase 2 tooling).

**TLS port 47800 / bulk 47801 is off**
No certificate (see above) or the port is already in use. Check with
`netstat -ano | findstr :47800`.

**I want a certificate browsers trust without installing anything on the phone**
Use a public domain that resolves to this PC and Let's Encrypt:

```powershell
powershell -ExecutionPolicy Bypass -File tools\https-cert.ps1 -Mode LetsEncrypt -Domain pc.example.com -Email you@example.com
```

This needs [win-acme](https://www.win-acme.com/) (`wacs.exe` on PATH, in
`%LOCALAPPDATA%\Programs\win-acme`, or passed with `-AcmeClient <path>`), the
domain pointing at this PC from the internet, and TCP port 80 reaching this PC
during validation. Already have a PFX from another CA? Import it with
`-Mode Pfx -PfxPath cert.pfx -PfxPassword <pass> -HostName pc.example.com`.
Both modes survive restarts: YConnect never replaces a public certificate with
the local CA, and it re-imports the PFX automatically when a renewal updates
the same file (check `<data>\certs\https.expires.txt` for the current expiry).
Let's Encrypt cannot issue certificates for private LAN IPs such as
`192.168.x.x` — use the default local CA there.

**The local CA certificate is close to expiring**
Nothing to do: the app renews the leaf automatically within 30 days of
`https.expires.txt` on the next start (`tools\https-cert.ps1` re-run). If you
rotated the CA itself, run the script once and restart.

## Phone cannot connect

**Another PC opens the pairing link, but "Pair with code" says it cannot connect to port 47802**
The page loaded over HTTP 47880, so the two machines are on the same network —
the WebSocket port 47802 is being blocked on the PC. Two causes, both fixed
by one action:
- **Windows network profile is Public.** YConnect's firewall rules are
  private-profile only, so Windows drops 47802/47880 on a Public network.
- **The firewall rules are missing** (portable copy, skipped installer
  component, or a reset firewall).

Open YConnect on the PC. The Overview page (and the **Pair a device** dialog)
shows a **Connection health** warning with the exact reason. Click
**Fix connection (admin)** and accept the single UAC prompt: the app runs
`tools\fix-network.ps1 -Elevate`, which switches the connected Public network
to Private and adds the four private-profile rules. The same card lives in
**Settings → Connection health** with a **Re-check** button. From an
administrator PowerShell the equivalent is:

```powershell
powershell -ExecutionPolicy Bypass -File tools\fix-network.ps1 -Elevate
```

The phone-side message now distinguishes the cases: "Trusted LAN mode is OFF"
(enable it in **Settings → Trusted LAN mode**) versus "port 47802 is blocked"
(firewall / Public network).

**The pairing page says "Timed out connecting to wss://<pc-ip>:47802"**
Port 47802 is the plain-WS port; on an `https://` page the control socket is
always the TLS gateway on port 47800. That message means the browser is
running an old cached copy of the page (the service worker from a previous
build). Reload the page once — the current build's worker is network-first and
reloads stale pages automatically; if you still see it, press
**Ctrl+F5** (or clear the site data for `https://<pc-ip>:47881`) and open the
pairing link again.

**A laptop browser says "Connected to ws://…:47802, but did not receive a pairing challenge" (phone works)**
The TCP/WebSocket handshake succeeded but the browser never delivered a single
frame. This is a browser-side stall seen with **Chrome and Firefox on Windows**
on plain `ws://` (Edge, the phone, and TLS `wss://` are unaffected) — YConnect's
server sends the challenge immediately. The page now retries once over the PC's
TLS gateway (`wss://<pc-ip>:47800`) automatically:
- If that succeeds, pairing continues over the encrypted socket.
- If the browser rejects the PC's certificate, the pairing page downloads
  `YConnect-Connect.cmd` automatically on Windows. Open that file once: it
  trusts the local CA for your Windows user and reopens the same link over
  `https://<pc-ip>:47881/`, where the page pairs over `wss://` with no
  warning. If the download did not start, click **Install certificate** in
  the yellow banner at the top of the page. Browsers may ask you to **Keep**
  `YConnect-Connect.cmd` and Windows SmartScreen may show **More info → Run
  anyway** — the file is a short text script that only downloads
  `yconnect-ca.cer` from this PC and trusts it for your user.
- On a phone or a PC where you prefer the manual path, install
  `http://<pc-ip>:47880/yconnect-ca.cer` once, then click **Open secure
  link** in the banner (`https://<pc-ip>:47881/`) — no warning.
- As a fallback you can use **Microsoft Edge**, or install the CA on the
  device (`http://<pc-ip>:47880/yconnect-ca.cer`) and reload the pairing link.

**The pairing page says "Could not open wss://<pc-ip>:47800"**
Port 47800 is the TLS control gateway; the page reached the PC (the HTTPS page
loaded) but the secure WebSocket handshake never completed. Two causes:

1. **Old build (fixed):** `tls_accept()` had no handshake timeout, so one idle
   TCP connection to 47800 — a browser preconnect/WebSocket backup socket that
   never starts TLS, or a socket left behind by an earlier aborted attempt —
   blocked the only accept loop and every real `wss://` handshake timed out.
   Current builds run a pool of 16 accept workers on 47800 (and on the HTTPS
   and bulk listeners), so a silent socket cannot stall other clients. Update
   to the current build and restart YConnect.
2. **The browser rejects the certificate for `wss://`:** for example a
   certificate exception that only covers the page port, or a browser with its
   own certificate store. The page now detects this and returns to the
   plain-HTTP pairing link, where the banner offers **Install certificate**
   (`YConnect-Connect.cmd` on Windows, or `yconnect-ca.cer` manually on other
   devices). Install it once and reopen the link.

Do **not** try to "accept" `https://<pc-ip>:47800` in the browser — a
WebSocket handshake shows no certificate warning page, so that does not help.
Check `<data>\logs\gateway.log`: each accepted secure socket now logs
`wss connection accepted on :47800`.

To tell "the request never arrived" apart from "the browser got no frames",
check `<data>\logs\gateway.log` on the PC: every accepted plain-WS connection
logs `plain-ws connection accepted on :47802`, and pairing attempts log
`pair.begin pending/denied/expired/approved`. If the log stays empty while the
other device tries, the request is not reaching the PC (firewall/profile/AP
isolation); if it shows `accepted` but no `pair.begin`, the browser stalled
before sending anything.

**`http://<pc-ip>:47880/` does not load**
- Same Wi-Fi/LAN? Guest networks and many routers isolate clients (AP
  isolation) — put both on the same subnet.
- Windows network profile must be **Private**. On a Public profile the
  private-only firewall rules do not apply:
  Settings → Network & Internet → Wi-Fi → your network → Private.
- Firewall rules missing — see above. Test locally first:
  `curl http://127.0.0.1:47880/api/ping` should return `{"ok":true,...}`.
- The PC's LAN address is shown in Settings → About this node.

**The QR scanner does not open the camera**
The phone UI is available over HTTPS (`https://<pc-ip>:47881/`) once the CA
is installed, but the in-app QR camera scanner is not implemented yet.
Type the 6-digit code shown on the PC instead.

**The link worked, then I ran `yconnect\start.bat` again and the page says "No pairing window is open" or times out**
`yconnect\start.bat` restarts YConnect from the workspace source so you always
run the latest code. It now stops every old YConnect listener on
47800/47801/47802/47880/47881, waits for those ports to be free, and polls
`http://127.0.0.1:47880/api/ping` until the node answers (it prints
**"YConnect is ready."**). The open 3-minute pairing window is also saved to
`data\pair_window.json` and restored on startup, so a link copied just before
the restart keeps working for the rest of its lifetime. A link only stops
working when its 3 minutes have passed, the window was cancelled, or five
wrong codes closed it — click **Pair a device** for a fresh link.

**Pairing says "Wrong pairing code"**
Five wrong codes close the window (rate limited). Click **Pair a device**
again for a fresh 3-minute window.

**Pairing says "This phone key is already paired"**
That phone is still paired (not revoked). Revoke it from the Devices page
first; a revoked phone can pair again normally.

**Trusted LAN switch fails with "port 47802 in use"**
Trusted LAN mode is on by default, so YConnect binds 47802 on startup. If
another process holds the port, the listener stays off and the switch
reports the conflict. Close that process and toggle the switch again; the
setting stays off when the port cannot be opened.

## Transfers

**An upload stops midway (Wi-Fi drop)**
Reconnect the phone and send again — the receiver resumes from the last
acknowledged chunk and never re-sends the prefix. Staging lives under
`<data>\staging`.

**Upload fails with "disk full" (HTTP 507)**
Free space on the drive that holds the destination root, then retry. Nothing
is committed on failure; cancel removes the staged partial files.

**A transfer shows "cancelled" after I revoked a phone**
Revoking a device cancels its unfinished transfers and removes their staging
immediately. That is intentional.

## Remote control, screen view, power

**Remote control says the input helper is missing**
Build it from source: `spid3r build src/adapters/input_agent.matrix -o bin/yconnect-input.exe --release`
(the release package ships `bin\yconnect-input.exe`).

**Screen view says the capture worker is missing**
Keep `tools\capture_worker.ps1` next to the app (it ships in the package).

**Screen view stops by itself**
It stops on the lock screen, when the pairing window opens, when the phone
disconnects, on revoke, on desktop **Stop**, and after 5 consecutive capture
failures. Start it again from the phone.

**No mouse cursor is visible in the screen view**
Current builds draw the live Windows cursor into every frame
(`tools\capture_worker.ps1`: `GetCursorInfo` + `DrawIconEx`, DPI-aware), so
both the PC mouse and remote-control moves are visible. If you still see no
pointer: make sure you are running this build (restart with `start.bat` after
updating), remember only the primary monitor is captured, and note that
Windows hides the cursor itself in some exclusive full-screen apps or while
the secure desktop (UAC / lock screen) is up. While controlling in Direct
mode the phone also shows its own ring marker that follows your finger
immediately; if that ring is missing, switch the phone to **Control** (it
needs an active remote session).

**No sound from the phone during screen view**
- Tap **Show screen** first — browsers only allow audio after a tap, and that
  tap unlocks Web Audio on the phone.
- Check the toolbar button: it should read **Sound on** (tap it to toggle).
  If it reads **No audio**, the PC reported `audio: false` — hover/long-press
  the button for the reason (`screen.status` → `audio_reason`).
- On the PC there must be a default playback device, and the sound must go
  through it (WASAPI loopback captures what the PC plays; apps using
  exclusive-mode audio bypass it, and microphone input is not captured).
- System audio capture is Windows-only in 0.1.0; on Linux the view is
  video-only. The consent prompt and the desktop banner mention when system
  audio is included.

**Power action did not run**
It waits 10 seconds with a Cancel button on the PC; active transfers require
an explicit confirmation first.

## Logs and diagnostics

- Audit trail: **Activity** in the app (or `audit` table in `yconnect.db`).
- Data folder: `%LOCALAPPDATA%\YConnect` (installed) or `.\data` (portable).
- Health check: `curl http://127.0.0.1:47880/api/ping`.
- Tests: `spid3r run tests/desktop_test.matrix`, `tests/package_test.matrix`,
  `tests/fault_test.matrix`, and the other suites in `tests/`.
