# NATBeam for Android (Kotlin + Jetpack Compose + Material 3)

Fast, lightweight, zero-account, end-to-end encrypted peer-to-peer file transfer app — **100% wire-compatible with [https://lmehdi.netlify.app/](https://lmehdi.netlify.app/)**.

## Build with GitHub Actions (Zero Local Setup)

1. Create a new GitHub repository and extract this ZIP at the repository root.
2. Commit and push to `main`.
3. Open the **Actions** tab → **Build NATBeam Android**.
4. When the run finishes (~1.5–2 min warm), open the run **Summary** for a **direct APK download link + scannable QR code** (no ZIP unzipping), or download the `NATBeam-debug-apk` artifact.

### Instant One-Tap Phone Updates (Obtainium)
Every push to `main` updates a rolling **`latest-debug`** pre-release with `NATBeam-debug.apk` (defaulting to `arm64-v8a` so it's ~3x smaller and faster; trigger **Run workflow** and choose `all` for a universal debug APK, or uncheck unit tests for a quicker debug build).

1. Install **Obtainium** on your Android phone.
2. Add your GitHub repo URL (`https://github.com/<user>/<repo>`).
3. Enable **Include prereleases** and tap **Add**.
4. After each push, tap **Update** on your phone to install the fresh APK directly.

### Optional: Signed Release APKs
Add these repository **Secrets** (**Settings → Secrets and variables → Actions**):
- `KEYSTORE_BASE64` — Base64-encoded release `.jks` / `.keystore`
- `KEYSTORE_PASSWORD`
- `KEY_ALIAS`
- `KEY_PASSWORD`

Push a tag like `v1.0.0` to publish a GitHub Release with attached APKs automatically.

## Architecture & Routing Matrix

| Scenario | Route Selected | Encryption |
|---|---|---|
| Android ↔ Android (same Wi-Fi / LAN) | LAN-first race (NSD + UDP HMAC beacon, 900 ms head start) + Direct TCP socket | AES-256-GCM (room key) |
| Offline / No Router (Android ↔ Android) | Host `LocalOnlyHotspot` + 1-scan `natbeam-hs://` QR + Direct TCP | AES-256-GCM (room key) |
| Offline / No Router (Android ↔ iPhone / PC) | Host `LocalOnlyHotspot` + embedded HTTP/WS server (`@noble` pure-JS E2E) + Dual QR | AES-256-GCM (room key) |
| Android ↔ PC / iPhone / Web app (online) | WebRTC DataChannel (`natbeam-wt`) + `wss://` trackers | DTLS + AES-256-GCM |
| Blocked trackers / Corporate Wi-Fi | Direct Handshake (`NB1:` / `NB2:` raw-deflate SDP) | DTLS + AES-256-GCM |
| Strict 5G ↔ 5G (dual symmetric CGNAT) | Optional custom TURN relay (or tip to switch to Wi-Fi/IPv6) | DTLS + AES-256-GCM |

## Security Guarantees
- **Key stays client-side**: 32-byte key lives strictly inside the URL `#k=` fragment; never displayed on screen and never sent to trackers.
- **Strict admission gate**: Every peer starts `pending`; identity, OS, endpoint, and latency remain hidden and all content/chunks are dropped until key verified **and** Host taps **Accept**.
- **Zero-pause streaming**: Sends chunks immediately via `ContentResolver` slicing while computing `SHA-256` in the background; writes incoming files to app-private `cacheDir/natbeam_tmp` and exports atomically to `Downloads/NATBeam/` via `MediaStore` only after hash verification passes.
