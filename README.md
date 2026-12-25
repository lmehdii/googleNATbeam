# NATBeam

NATBeam is a peer-to-peer file transfer application with a React/TypeScript web client and a native Android application. It supports tracker-based WebRTC discovery, direct offer/answer pairing, Android LAN transport, and an Android-hosted offline hotspot client.

## Current source layout

- `src/` — React application, browser networking/transfer engine, cryptography, UI and Android-project generator.
- `android/` — native Kotlin/Jetpack Compose app and embedded offline assets.
- `src/android/files/` — source templates used by the Android project generator. Keep these synchronized with the checked-in Android project.
- `scripts/build-website.mjs` — production website asset generation.

## Security protocol v3

The current working tree uses a versioned pairwise session protocol: fresh P-256 ECDH per peer connection, identity-signed ephemeral keys, HKDF-SHA256 directional control/data keys, AES-256-GCM with counter-based nonces, bounded replay windows and transcript key confirmation. The protocol is used by the browser engine, Android transports and the embedded offline hotspot client.

Read [SECURITY-PROTOCOL-V3.md](SECURITY-PROTOCOL-V3.md) for the wire specification, [SECURITY-REVIEW-NOTES.md](SECURITY-REVIEW-NOTES.md) for validation status and outstanding tests, and [CHANGELOG-V3-SECURITY.md](CHANGELOG-V3-SECURITY.md) for the working-tree changes.

## Web development

Requires Node.js and the npm dependencies listed in `package.json`.

```bash
npm install
npm run dev
```

Validation/build commands:

```bash
npm run lint
npm test
npm run build
npm run build:website
```

Or run the sequence as `npm run validate`.

## Android

The native application lives under `android/`. It can be built locally with Android Studio/Gradle or by the repository's GitHub Actions workflow. Check `android/README.md` and `.github/workflows/android-build.yml` for build instructions.

## Important release status

This security upgrade has not received an independent cryptographic audit and must not be described as formally audited or production-certified. Full dependency-backed web builds, Android Gradle builds, and physical-device interoperability tests are still required before a production release. See `SECURITY-REVIEW-NOTES.md` for the exact checks performed in the preparation environment.
