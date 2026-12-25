# NATBeam for Android (Kotlin + Jetpack Compose + Material 3)

Fast, lightweight, zero-account, peer-to-peer file transfer app. Browser and Android source share the NATBeam v3 application-session protocol. Physical-device interoperability must be verified for each release.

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
| Android ↔ Android (same Wi-Fi / LAN) | LAN-first race (NSD + UDP HMAC beacon, 900 ms head start) + Direct TCP socket | Pairwise v3 AES-256-GCM inside the LAN frame |
| Offline / No Router (Android ↔ Android) | Host `LocalOnlyHotspot` + 1-scan `natbeam-hs://` QR + Direct TCP | Pairwise v3 AES-256-GCM |
| Offline / No Router (Android ↔ iPhone / PC) | Host `LocalOnlyHotspot` + embedded HTTP/WS server (`@noble` P-256 + HKDF + AES-GCM) + pairing QR | Pairwise v3 AES-256-GCM |
| Android ↔ PC / iPhone / Web app (online) | WebRTC DataChannel (`natbeam-wt`) + `wss://` trackers | DTLS plus pairwise v3 AES-256-GCM |
| Blocked trackers / Corporate Wi-Fi | Direct Handshake (`NB1:` / `NB2:` raw-deflate SDP) | DTLS plus pairwise v3 AES-256-GCM |
| Strict 5G ↔ 5G (dual symmetric CGNAT) | Optional custom TURN relay (or tip to switch to Wi-Fi/IPv6) | DTLS plus pairwise v3 AES-256-GCM |

## Security model (v3)
- Invitation capability is client-side and carried in the URL fragment; trackers do not receive the room secret.
- Each peer connection negotiates fresh P-256 ECDH material authenticated by P-256 identity signatures.
- HKDF-SHA256 derives independent directional control and data keys. AES-256-GCM packets use authenticated metadata, unique per-key nonces and bounded replay windows.
- A session is not ready until both peers confirm the same transcript. Host admission remains a separate approval decision.
- Android secret settings and the persisted host identity are encrypted under an Android Keystore-protected wrapping key. Failure to protect secrets does not fall back to plaintext persistence.
- Incoming Android files are staged in app-private storage, checked with incremental SHA-256 and exported to `Downloads/NATBeam/` through MediaStore only after verification succeeds.

## Release validation warning

The v3 protocol and current source changes have not received an independent cryptographic audit. Run the unit tests and Gradle builds, and test Android↔Android, Android↔browser hotspot, and Android↔browser WebRTC on physical devices before treating a build as a production release. See the repository root `SECURITY-REVIEW-NOTES.md` and `SECURITY-PROTOCOL-V3.md` for details.
