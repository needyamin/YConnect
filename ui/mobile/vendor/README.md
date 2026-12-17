# Vendored crypto for the phone PWA (Phase 6, step 03)

On a plain-HTTP LAN origin (`http://192.168.x.x:47880`) the browser treats the
page as **not a secure context**, so `crypto.subtle` does not exist. The phone
therefore ships two small, audited pure-JS libraries:

| File | Project | Version | License | Source |
| --- | --- | --- | --- | --- |
| `nacl-fast.min.js` | TweetNaCl.js (Dmitry Chestnykh) | 1.0.3 | Public domain | `https://unpkg.com/tweetnacl@1.0.3/nacl-fast.min.js` |
| `sha256.min.js` | js-sha256 (Chen, Yi-Cyuan) | 0.11.1 | MIT | `https://unpkg.com/js-sha256@0.11.1/build/sha256.min.js` |

Both are loaded as classic scripts in `index.html`:

* `nacl` — `nacl.sign.keyPair.fromSeed(seed)`, `nacl.sign.detached(msg, sk)`,
  `nacl.sign.detached.verify(msg, sig, pk)`. Note: `nacl.util` is **not**
  included in this build, so `app.js` carries its own base64/hex helpers.
* `sha256` — `sha256(bytesOrString)` returns a lowercase hex digest. Used for
  the `X-Chunk-Sha256` header, the per-file root (`sha256(hexDigests.join(""))`),
  and nothing else.

`crypto.getRandomValues` **is** available on insecure origins and is the only
Web Crypto call the PWA makes (32-byte seed, transfer ids, base64 of the seed).

## Where the phone key lives

The phone's Ed25519 seed is stored base64-encoded in `localStorage` under
`yc.seed`; the paired PC (`pcPub`, `deviceId`, `http_token`, scopes) lives in
`yc.pc`. **This is a v0.1 PWA key: it lives in browser storage and is only as
safe as the phone itself.** The native Spid3r shell will move the key into the
OS keystore; clearing site data or "Forget PC" removes it here.

Served by `src/node/pwa_api.matrix` through an allowlist — no directory
listing and no other files from `ui/mobile` are reachable.
