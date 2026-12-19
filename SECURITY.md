# Security

YConnect 0.1.0 — private LAN mesh for files, remote control, and power.
This document is the security model, the Phase 10 review checklist results,
and the known gaps.

## Reporting

Open an issue at https://github.com/needyamin/YConnect/issues (or contact the
maintainer privately for anything sensitive). Please include the version
(Settings → About this node) and whether Trusted LAN mode was on.

## Supported versions

| Version | Supported |
|---------|-----------|
| 0.1.0 | Yes |

## Threat model

YConnect assumes the PC and the phone share a LAN that the user trusts at
least as much as their Wi-Fi password. It defends against:

- other devices on the LAN that are not paired (no access without a paired
  device key; discovery beacons are signed; no default credentials);
- a paired device exceeding its scopes (every RPC checks the granted scopes);
- revoked devices (sessions, remote control, screen view, in-flight
  transfers, HTTP tokens all die immediately);
- path traversal and symlink escapes in file offers and downloads;
- a phone silently watching the screen or running power actions (consent
  prompt per screen session, 10-second cancelable countdown for power);
- accidental exposure on public networks (firewall rules are private-profile
  only; Trusted LAN's plain-WS port 47802 is private-profile only, is on by
  default for fresh installs, can be switched off in one toggle that cuts
  every plain-WS session immediately, and asks for confirmation before it is
  turned back on).

It does **not** defend against: someone with access to the PC's user account
or files, a compromised phone that was legitimately paired, or a network
attacker who can read plain HTTP traffic on port 47880 (the phone UI is plain
HTTP by design in 0.1.0 — see gaps).

## Review checklist (Phase 10, step 05)

### Secrets

| Item | Status | Notes |
|------|--------|-------|
| PC Ed25519 secret never leaves the PC | OK | Stored in `<data>\identity`, locked to the current user with `icacls` (best effort); `app.state` is asserted secret-free by `desktop_test`. |
| TLS private key protected | OK | `server.p12` + `pass.txt` created by `tools/make-cert.ps1`, ACL restricted to the current user. |
| Phone secrets not stored on the PC | OK | Only the phone public key is stored. |
| No secrets in logs or audit | OK | Audit rows carry actions and counters; screen frame content and remote input events are never logged. |
| Release artifacts checksummed | OK | `dist/SHA256SUMS.txt` (zip + exe). |

### Trusted LAN mode

| Item | Status | Notes |
|------|--------|-------|
| On by default (fresh install) | OK | Stored setting defaults to `on`; first boot binds 47802 and the installer's firewall step (`install.ps1`, `firewall.ps1 add`, NSIS firewall component) adds the private-profile :47802 rule unless `-NoTrustedLan` is passed. |
| Explicit confirmation with warning | OK | Turning it back on asks for confirmation and the Settings row shows the "unencrypted" chip. |
| Turning it off cuts sessions immediately | OK | Closes the listener and every plain-WS session; audited with the closed count. |
| Firewall rule only while on | OK | `YConnect Trusted LAN` (47802) is added/removed with the setting. |

### Authentication and sessions

| Item | Status | Notes |
|------|--------|-------|
| Challenge-response auth (Ed25519) | OK | No passwords; replay-protected by a per-connection nonce. |
| Revoked device refused at auth | OK | Gateway checks `revoked` on every handshake. |
| Idle expiry | OK | Control sessions 15 min (`SESSION_IDLE_MS`), remote control 10 min, pairing window 180 s, screen consent 60 s. |
| Scope check per RPC method | OK | `rpc.required_scope` table; unknown methods refused. |
| Rate limits | OK | Pairing: 5 wrong codes per window; remote input: 120 events/s per session. |
| Session cap per device | OK | Oldest session evicted. |

### Pairing

| Item | Status | Notes |
|------|--------|-------|
| Short-lived window | OK | 180 s, one device per window, token + 6-digit code, 256-bit token from the CSPRNG. |
| Token mismatch does not burn code attempts | OK | Only wrong codes count toward the 5-attempt limit. |
| Transcript signed by the PC | OK | Phone pins the PC key via the signed transcript. |
| Revoked phone can re-pair | OK | Same key reactivates its existing row (keeps the audit history) instead of hitting the UNIQUE constraint. |
| Duplicate live key | OK | Conflict — never a second pin. |

### Paths and files

| Item | Status | Notes |
|------|--------|-------|
| Path traversal / device names / control chars rejected | OK | `path_jail_test`, manifest validation. |
| Symlinks never followed | OK | Manifest walk skips them; downloads refuse symlinks. |
| Shared roots absolute, existing, real folders | OK | Validated on save. |
| Remote device cannot choose the destination root | OK | Receiver-side destination only. |
| Downloads only committed files, owner-checked | OK | `/api/download` requires a valid bearer token for the owning device. |

### HTTP API (port 47880)

| Item | Status | Notes |
|------|--------|-------|
| Static allowlist, no directory listing | OK | Only known PWA assets are served. |
| Bearer tokens per device, revocable | OK | In-memory, 30-day TTL, revoked with the device and dropped on restart. |
| Upload chunk digest + owner checks | OK | Reuses the Phase 4 engine (`chunk_hash_mismatch`, `disk_full` → HTTP 507). |
| Plain HTTP on the LAN | **Accepted risk** | By design in 0.1.0 so the phone page loads without a trusted certificate. Anything on the LAN can observe it; do not use on public Wi-Fi. |

### Power and remote control

| Item | Status | Notes |
|------|--------|-------|
| Power actions need the `power` scope | OK | |
| 10-second cancelable countdown | OK | `power.cancel` stops it without executing. |
| Active transfers require explicit confirmation | OK | `confirm_active`. |
| Remote control needs the `remote` scope | OK | Clipboard paste is write-only (never reads). |
| Helper death stops the session | OK | No auto-restart mid-gesture; restarts on demand. |

### Screen view

| Item | Status | Notes |
|------|--------|-------|
| `screen_view` never granted at pairing | OK | Per-device opt-in later. |
| Consent per control session | OK | Nothing is captured while pending; expiry denies. |
| Paused while the pairing window is open | OK | Never captures the pairing card. |
| Stops on lock, stop, disconnect, revoke, shutdown | OK | Worker killed, frame file deleted. |

### Network

| Item | Status | Notes |
|------|--------|-------|
| Firewall rules private profile only | OK | Every `netsh` argv asserted to contain `profile=private` and no `public`/`any` (`package_test`). |
| Discovery beacons signed and verified | OK | Tampered or foreign beacons rejected. |
| No off-LAN access | OK | No relay, no port forwarding, no cloud calls. |
| Wake-on-LAN | OK | Magic packets only, to known MACs on the LAN. |

## Known gaps in 0.1.0

1. **Phone UI still listens on plain HTTP.** :47880 stays available for
   compatibility, while the HTTPS twin on :47881 serves the same PWA/API with
   a certificate signed by the YConnect Local CA (`tools\https-cert.ps1`);
   the PC trusts that CA automatically and other devices install
   `yconnect-ca.cer` once. HTTPS pages use `wss://` for control.
2. **HTTP bearer tokens live 30 days** in memory (cleared on restart,
   revoked with the device). They are not hashed at rest because they never
   reach disk.
3. **Trusted LAN plain WS (47802)** is unencrypted by design and on by
   default for fresh installs (so phone and browser remote control work out
   of the box). It is protected only by the private-profile firewall rule,
   paired-device keys, signed and scoped RPCs, and can be turned off in
   Settings, which cuts every plain-WS session immediately.
4. **Firewall rules need administrator rights.** A non-elevated session
   cannot add them; the app surfaces `needs_admin` with the exact commands.
   Installing to `%LOCALAPPDATA%` does not need admin.
5. **No code signing.** Windows SmartScreen may warn on first run.
6. **Local-CA TLS certificate.** Without installing `yconnect-ca.cer` on a
   device, browsers show a warning for the HTTPS link (or reject `wss://`);
   use the CA download link once per device, or fall back to Trusted LAN mode.
7. **macOS remote control and screen view** are hidden (not implemented).
