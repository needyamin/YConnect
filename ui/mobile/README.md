# YConnect phone PWA (Phase 6)

Served by the PC node on **http://&lt;pc-lan-ip&gt;:47880**. Open that URL in
Chrome (Android) or Safari (iOS), or in any desktop browser on the same
network. On the PC, open *Pair a device* and either scan the QR with the
**system camera** or press **Copy link** and paste the link into the browser
(it carries the one-time token in the `#pair=…` fragment). Without the link,
type the PC address + 6-digit code on the Pair screen.

## What runs where

| Layer | Transport | Notes |
| --- | --- | --- |
| Static UI | HTTP `:47880` | `index.html`, `style.css`, `app.js`, vendor crypto, icons, manifest |
| Control RPC | plain `ws://<pc>:47802` | Only while **Trusted LAN mode** is on; every RPC is Ed25519-signed |
| Uploads | HTTP `POST /api/upload/<tid>/<idx>` | 4 MiB raw chunks, `Authorization: Bearer`, `X-Chunk-Sha256` |
| Commits | HTTP `POST /api/upload/<tid>/complete` | `{idx, root}` → same `bulk.finish_file` as the TLS path |
| Downloads | HTTP `GET /api/download/<tid>/<idx>?token=` | Normal browser download; supports `Range` |

## Browser limits this page accepts (step 01)

On `http://192.168.x.x` the page is **not a secure context**: no
`crypto.subtle`, no `getUserMedia`, no service worker, no install prompt. The
PWA therefore uses vendored TweetNaCl + js-sha256, the system camera for QR,
and shows the **“Trusted LAN · unencrypted”** badge in the header whenever the
control socket is `ws://`. Nothing here pretends the link is encrypted.

* Service worker registration is skipped on plain-HTTP LAN origins; `sw.js`
  only activates on `https://` or `localhost`.
* No in-app camera: the QR is scanned by the phone's camera app, which opens
  this page with `#pair=…&code=…&host=…&port=…&pub=…`. The fragment is cleared
  with `history.replaceState` after it is read.
* Remote control (Phase 8) needs the `remote` scope and a live control
  session; screen view (Phase 9) is optional and needs `screen_view` granted
  explicitly on the PC. Wake-from-off is disabled until a wake relay exists
  (Phase 7).

## Screen view (Phase 9, optional)

The Remote tab has a **Show PC screen** card. It stays off until you tap it
and the PC user taps **Allow** in the prompt on the PC (consent is remembered
for that control session only; a desktop Stop, lock-screen stop, revoke or
disconnect makes the next tap ask again). `screen_view` is never granted at
pairing — turn it on per device in **YConnect → Devices → Manage**.

Frames arrive as binary WebSocket messages (`binaryType = "blob"`), rendered
through a revoked-every-frame `blob:` URL; control messages stay text JSON.
The card shows live fps, resolution, frame count, last-frame age and a
**Stop viewing** button. If no frame arrives for 5 s it shows **Stream
stalled** and stops capture on the PC. Default mode is **View only**;
**Control** requires an active remote session and keeps the PC banner visible.

## HTTPS / native-shell path (step 06)

True PWA installability (service worker, install prompt) and an in-app camera
need a secure context. This v1 PWA is served over plain HTTP on the LAN, so
it deliberately does without both — QR is scanned by the phone's camera app
and the vendored crypto replaces `crypto.subtle`. Two legitimate paths when
that polish is wanted, neither required for v1:

* **(a) Native phone shell** built with Spid3r Studio: `tls_connect` with a
  pinned PC CA plus the OS keystore for the phone key, native camera for QR,
  native media view for frames.
* **(b) HTTPS PWA (implemented)**: the same static files are also served from
  the PC on `https://<pc>:47881` using the local CA (`tools/https-cert.ps1`),
  so `https://` makes the page a secure context and `sw.js` registers. The
  single `http://` pairing link upgrades itself: the page probes the HTTPS
  twin and jumps to it when the certificate is already trusted, or (on a
  Windows PC) automatically downloads `YConnect-Connect.cmd`, which installs
  the CA for the current user and reopens the link over HTTPS, where the page
  pairs over `wss://`.

The native shell (a) is not built; the HTTPS path (b) ships. On plain
`http://<pc>:47880` (phones, or before the certificate is installed) expect
no install prompt and no in-app camera.

## Files

* `index.html` — app shell + SVG icon sprite.
* `style.css` — mobile-first, 360–430 px, safe-area aware.
* `app.js` — identity, WS client (challenge → `pair.begin` / `auth.response`),
  reconnect with capped backoff (1 s → 10 s), upload queue (pause / resume /
  cancel / retry, resume after reload via `transfer.offer resume_of`),
  downloads list, power sheet driven by `power.tick` / `power.done`.
* `manifest.webmanifest`, `sw.js`, `icons/icon-192.png`, `icons/icon-512.png`.
* `vendor/` — TweetNaCl 1.0.3 + js-sha256 0.11.1 (see `vendor/README.md`).

## Pairing security in one paragraph

The phone generates an Ed25519 keypair locally (`crypto.getRandomValues` seed,
stored in `localStorage`). Pairing always needs the PC user to tap **Allow**
inside the 3-minute window. The QR path carries the one-time token; the
manual path uses the 6-digit code, which is rate-limited (5 attempts) and
burns a try on every wrong code. After Allow, the PC signs
`yconnect-pair-v1|token|pc_pub|phone_pub|code`; the phone verifies it with the
PC public key (pinned from the QR when present) and only then stores the
device id, scopes and HTTP bearer token.

The seed is only as safe as the phone: it is a v0.1 PWA key in browser
storage, not an OS keystore key.
