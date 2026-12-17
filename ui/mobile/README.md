# YConnect phone PWA (Phase 6)

Served by the PC node on **http://&lt;pc-lan-ip&gt;:47880**. Open that URL in
Chrome (Android) or Safari (iOS); on the PC, open *Pair phone* and scan the QR
with the **system camera** (or type the PC address + 6-digit code on the Pair
screen).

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
* Remote control is an honest placeholder (Phase 8 / Phase 9); wake-from-off
  is disabled until a wake relay exists (Phase 7).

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
inside the 60-second window. The QR path carries the one-time token; the
manual path uses the 6-digit code, which is rate-limited (5 attempts) and
burns a try on every wrong code. After Allow, the PC signs
`yconnect-pair-v1|token|pc_pub|phone_pub|code`; the phone verifies it with the
PC public key (pinned from the QR when present) and only then stores the
device id, scopes and HTTP bearer token.

The seed is only as safe as the phone: it is a v0.1 PWA key in browser
storage, not an OS keystore key.
