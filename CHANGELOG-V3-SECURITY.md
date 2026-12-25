# NATBeam security upgrade — working tree change log

## Security protocol

- Introduced a common v3 peer-session protocol using freshly generated P-256 ECDH material for each peer connection.
- Added signed ephemeral-key bindings, transcript-bound HKDF-SHA256, independent directional control/data keys, transcript confirmation and replay protection.
- Removed silent browser room-key decryption fallback after pairwise key establishment.
- Applied the v3 protocol to Android WebRTC, direct LAN and the offline hotspot client.
- Added six two-part SAS words (72 displayed bits) derived from the authenticated shared secret and transcript.
- Removed the unauthenticated LAN resume frame path.

## Storage and transfer integrity

- Browser host identity keys are generated non-extractable and stored as CryptoKey objects in IndexedDB. Existing v2 JWK records are migrated once when possible.
- Android persisted secrets are AES-GCM wrapped with an Android Keystore-protected key; no plaintext secret write fallback remains.
- Browser file hashing and transfer code retain incremental processing; receiver write/verification ordering and disk-write failure handling were tightened. Browser and Android now cap pre-offer early-chunk buffering by aggregate bytes, transfer IDs and per-transfer chunk counts; they check expected chunk lengths and ignore duplicate chunk indices before disk writes.
- Per-peer source hashing no longer depends on the availability of a selected recipient.

## UI and compatibility

- Retained the current latest-version React UI and Android Compose layout, including room/invite, QR, tracker, direct handshake, peer management, shared clipboard, transfer controls, diagnostics and Android project generation.
- Added explicit v3 security readiness gating to peer visibility, connected counts, admission and transfer paths in browser and Android UIs.
- Existing legacy protocol fixtures remain as isolated tests/utilities; they are not accepted as a silent downgrade for the v3 session path.

## Build/test caveat

See `SECURITY-REVIEW-NOTES.md` for exact validation performed and items that remain to be tested on real devices.

## Android pairing/crash recovery

- Made the Android guest role explicit for invite joins so a scanned host invite cannot inherit the local saved-host role.
- Added a separate freshly generated guest signing identity for standard invite joins and manual NB1 answers; the pinned host identity remains separate. The same-identity rejection remains enabled.
- Serialized incoming v3 control envelopes in transport-delivery order and added a bounded pre-hello queue, so an arriving confirmation cannot overtake hello or be decrypted with the wrong key.
- Made WebRTC data-channel observer registration/open delivery idempotent and guarded native callback boundaries.
- Converted secure-handshake callback failures into visible pairing errors and controlled session teardown rather than uncaught callback-thread exceptions.
- Added an app-private last-crash report (`natbeam-last-crash.txt`) and Logcat entry for uncaught Kotlin/Java exceptions.
