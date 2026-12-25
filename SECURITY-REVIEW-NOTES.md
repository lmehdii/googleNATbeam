# Security review notes — current working tree

## Changes applied

- Added NATBeam session protocol v3 with fresh per-peer P-256 ECDH keys.
- Signed each endpoint's ephemeral ECDH key and nonce with its P-256 identity key.
- Replaced custom v2 pair-key hashing with HKDF-SHA256 for four directional/purpose-specific session keys.
- Derived a 72-bit SAS representation from the ECDH secret and session transcript.
- Added directional AES-GCM nonce generators and bounded replay windows for control and data packets.
- Added transcript-bound key confirmation; peers are not marked security-ready until both confirmations complete. Raw ECDH shared-secret byte arrays are cleared after session-key derivation.
- Removed browser room-key fallback after pairwise key establishment.
- Applied v3 pairwise encryption to browser controls and file chunks.
- Applied v3 pairwise encryption to Android WebRTC, direct LAN and hotspot session logic.
- Updated the embedded hotspot browser asset and Android project-generation templates.
- Removed the unauthenticated direct-LAN resume frame; resume control must use the encrypted control channel.
- Changed browser host identity storage to non-extractable CryptoKey persistence in IndexedDB, with one-time v2 migration and a visible temporary-identity warning if secure persistence is unavailable.
- Removed Android plaintext private-key persistence fallback; persisted secrets are wrapped using a non-exportable Android Keystore AES-GCM key. Android receive-side pre-offer buffering is capped at 8 MiB, chunk lengths are validated against the advertised file shape, and duplicate chunk indices are rejected before disk writes.
- Added cross-platform HKDF fixed-vector tests plus browser session, replay and data-integrity tests.
- Added `npm test` and `npm run validate` scripts.

## Android pairing regression fix in this package

- Invite/deep-link opens are always treated as guest actions; a room-code collision with the locally saved host room cannot silently switch the phone into host mode.
- Each guest join (including manual NB1 answer) generates a fresh P-256 signing identity, separate from the persisted host identity and checked against the pinned host key. The protocol-level same-identity rejection is retained.
- Incoming Android control frames are processed in transport order. A small bounded queue holds frames received before the local hello is sent, then drains hello before any pairwise-encrypted confirmation. Independent IO coroutines can no longer reorder hello and confirmation.
- WebRTC data-channel observer registration and open notification are idempotent; callback exceptions are contained at the native boundary and secure-handshake failures now close only the peer session and show an error.
- Android settings and host-identity persistence failures no longer intentionally crash ViewModel startup; secrets still fail closed and no plaintext secret fallback is added.
- Uncaught Kotlin/Java exceptions are recorded to app-private `natbeam-last-crash.txt` and Logcat. This does not capture native process kills or guarantee recovery from native WebRTC crashes.

## Known limitations / not certified

- This change has not received an independent cryptographic audit. It is a project protocol and should not be described as formally audited or production-certified.
- Full-project TypeScript type-check/build has not been completed in this environment because dependencies could not be installed; the repository-level `tsc` stops before source analysis because `vite/client` type definitions are absent. The focused core crypto/protocol modules did pass a strict targeted type-check.
- Android SDK/Gradle wrapper are not present in this build environment, so a complete Android Gradle build, instrumentation/unit test suite and APK build are not verified here. The actual `NatBeamModels.kt`, `NatBeamCrypto.kt` and `NatBeamProtocol.kt` sources compiled together with `kotlinc` against minimal `BuildConfig` and `JSONObject` stubs; this is only a syntax/type sanity check for those modules, not an Android app build.
- Physical browser↔browser, Android↔Android and Android-hotspot↔browser interoperability tests remain required.
- Browser offline hotspot receiving continues to use browser Blob staging because arbitrary private-IP HTTP does not expose a universal direct-to-Downloads API. It remains memory-proportional; no IndexedDB file staging was introduced. IndexedDB is used only to persist the small non-extractable browser identity CryptoKey.
- The Android Keystore implementation wraps persisted secret values, but the P-256 identity is still generated as an ordinary JCA keypair before its PKCS#8 bytes are wrapped. A future improvement is generating the long-term signing key directly inside Android Keystore and signing through a non-exportable key handle.
- First-use SAS comparison still requires users to compare the displayed words out of band to protect against an active initial-pairing MITM. Automatic trust/pinning alone does not provide that assurance.
- The current signed ephemeral-key binding and canonical session transcript bind the room, identity keys, ephemeral keys and nonces, but do not yet include explicit initiator/responder role labels or signed device-instance metadata. Add those fields in a subsequent protocol revision before treating role-confusion and device-instance binding as fully addressed.
- Nonce prefix uniqueness is probabilistic across sessions. Per-session independent keys make a random 32-bit prefix plus monotonic 63-bit sequence practical for this design; key establishment must always reset both key and counter state.

## Validation performed in this environment

- All 32 TypeScript/TSX source files passed TypeScript transpilation syntax parsing with TypeScript 5.8.3.
- After the Android pairing fix, all 32 TypeScript/TSX files were transpilation-parsed again with zero diagnostics; the Android project-generator templates for the changed app classes were rendered in memory and matched the checked-in Android source byte-for-byte.
- The modified Android Kotlin files were parsed by `kotlinc` with no syntax diagnostics. A full Kotlin/Android compile still cannot be claimed because this environment lacks Android SDK and project dependencies; unresolved Android/WebRTC symbols are expected in that standalone parse.
- The core TypeScript cryptography/protocol and engine modules passed a strict targeted `tsc --noEmit` check using a minimal ambient declaration for the unavailable `fflate` type package.
- The three NATBeam v3 browser crypto tests passed in an isolated Node 22 Web Crypto harness using the actual project SAS word list.
- The Android v3 HKDF test vector was executed from compiled Kotlin and matched the expected transcript hash and all four directional/purpose-specific key values.
- `NatBeamCrypto.kt` and `NatBeamProtocol.kt` compiled together with `kotlinc` against minimal Android/JSON stubs.
- The regenerated offline hotspot HTML was syntax-parsed successfully; both inline scripts parsed without errors.
- Full `tsc --noEmit` could not proceed because `node_modules` is absent (`vite/client` types not found).
- Full dependency installation is unavailable in this environment (npm registry/cache did not provide the dependencies). Therefore the repository-level `npm test`, full `npm run lint`, Vite production build and website generation were not run. The isolated v3 crypto tests and targeted core TypeScript check are not substitutes for those full commands.
- Android Gradle/APK build was not run because the environment does not include the Android SDK/Gradle wrapper.
