# NATBeam Security Protocol v3 (implementation specification)

> Status: implemented in the current source tree, pending full dependency-backed builds and physical-device interoperability testing. This document describes the intended v3 wire behaviour; it is not a third-party security audit or a claim that every deployment has been independently certified.

## 1. Security goals and boundaries

NATBeam uses a room invitation capability for admission and discovery, but it establishes a separate authenticated session for every peer connection. Transport selection must not determine the application security level. WebRTC, direct LAN TCP and the Android hotspot WebSocket all carry the same inner v3 control/data protection.

The public tracker/DHT/signaling infrastructure must not receive room secrets, identity private keys, ECDH private keys, plaintext messages or file contents. A transport being connected is not proof of peer identity; identity authentication is not host admission; admission is not transfer completion.

## 2. Identity and per-connection key agreement

Each endpoint has a P-256 ECDSA identity keypair. Browser host private keys are generated as non-extractable Web Crypto keys and persisted as structured-clone CryptoKey records in IndexedDB. The legacy v2 JWK is imported as non-extractable once and erased after successful migration. Android secret records are wrapped using AES-256-GCM under a non-exportable Android Keystore wrapping key; failure to protect a secret is fail-closed.

Each connection generates a fresh P-256 ECDH keypair and a fresh 32-byte nonce. The endpoint signs this canonical UTF-8 binding:

```
NATBeam-PeerKey-v3\n3\n<UPPERCASE-ROOM>\n<IDENTITY-PUBLIC-KEY-B64U>\n<EPHEMERAL-ECDH-PUBLIC-KEY-B64U>\n<NONCE-B64U>
```

The peer verifies that signature against the advertised identity public key before using the ephemeral key. The pairwise shared secret is the 32-byte P-256 ECDH result.

The offline hotspot bootstrap first requires the browser to prove possession of its identity key over the fixed `NATBEAM-HOTSPOT` bootstrap context. The Android host then signs its fresh ephemeral key using the actual room code and returns the authenticated pairing response. The subsequent encrypted v3 `hello` authenticates the browser identity under the real room context.

## 3. Canonical session transcript and HKDF

Both parties order the two identity public-key strings lexicographically and reorder the corresponding ephemeral public keys and nonces in the same way. They construct this UTF-8 transcript:

```
NATBeam-Session-Transcript-v3\n3\n<UPPERCASE-ROOM>\n<LOW-IDENTITY>\n<HIGH-IDENTITY>\n<LOW-EPHEMERAL>\n<HIGH-EPHEMERAL>\n<LOW-NONCE>\n<HIGH-NONCE>
```

`transcriptHash = SHA-256(transcript)`.

HKDF is RFC 5869 with SHA-256:

- IKM: 32-byte ECDH shared secret.
- Salt: `SHA-256(UTF8("NATBeam-HKDF-Salt-v3"))`.
- Info: `UTF8("NATBeam/v3/" + LABEL + "|" + BASE64URL(transcriptHash))`.
- Output length: 32 bytes for each AES-256 key.

The labels are distinct:

- `low-to-high-control`
- `high-to-low-control`
- `low-to-high-data`
- `high-to-low-data`

No key is shared between directions, control and file data, or different peers. The six displayed SAS pairs are derived from `SHA-256(UTF8("NATBeam-SAS-v3|") || sharedSecret || transcriptHash)`; each pair encodes 12 bits, for 72 displayed bits total. Users must compare the words over an independent channel when protection against an active first-pairing man-in-the-middle is required.

## 4. AES-256-GCM packet protection

AES-256-GCM uses 96-bit nonces and 128-bit authentication tags. Each directional/purpose key has its own nonce generator and receive replay window.

The nonce is a 32-bit random prefix followed by a 64-bit big-endian monotonically increasing counter. The counter is restricted to the non-negative signed 63-bit range for identical browser/JVM interpretation. It must never wrap; a new key agreement is required before exhaustion. Nonce allocation occurs before transmission and is not rolled back on send failure.

AAD is UTF-8 and versioned:

- Control: `NATBeam-Control-v3|<SEQUENCE>`
- Data: `NATBeam-Data-v3|<TRANSFER-ID>|<CHUNK-INDEX>|<SEQUENCE>`

The receiver authenticates ciphertext before committing the sequence into a bounded replay window. Control uses a 128-packet window; data uses a 256-packet window to tolerate limited reordering. Duplicate, stale, malformed or wrong-prefix packets are rejected.

## 5. Confirmation, admission and downgrade rules

After deriving keys, both sides send an encrypted `session:confirm` containing the exact transcript hash. A session becomes security-ready only after both local send and remote verification complete.

Before pairwise keys exist, the room capability is used only for initial handshake `hello` and admission bootstrap messages. Once pairwise keys exist, every subsequent control and file packet must use the negotiated v3 key. Authentication failure must not trigger a retry under the room key. Unsupported peers are rejected with a clear compatibility error; no silent legacy downgrade is permitted.

Host approval remains a separate signed admission decision. Unknown devices remain pending until approved (unless a clearly defined pre-existing trust/auto-accept policy applies). File and clipboard operations require an authenticated, security-ready, approved session.

## 6. Transport mapping

- Browser WebRTC: v3 control envelopes over the ordered DataChannel; v3 data chunks on the binary channel.
- Android WebRTC: identical v3 control and data envelopes.
- Android direct LAN TCP: existing room-key GCM outer frame is retained only as an outer framing/integrity wrapper; all inner control and file content is encrypted with pairwise v3 keys. The unauthenticated legacy resume frame is removed; resume requests use v3 control messages.
- Android hotspot WebSocket: the embedded browser and Android host use the same transcript, HKDF labels, GCM AAD and replay model. The page remains offline-capable and uses the bundled Noble cryptography because ordinary private-IP HTTP is not a secure browser context for Web Crypto.

## 7. File integrity and memory

Per-chunk AEAD protects confidentiality and detects tampering/reordering across chunk metadata. The final incremental SHA-256 check verifies that the reconstructed file matches the sender's whole-file digest. These checks are complementary.

Normal direct-to-disk paths must use bounded queues and backpressure; do not buffer whole files in IndexedDB. Browser fallback paths that use Blob assembly can still consume memory proportional to file size and must not claim otherwise. A file is not complete until authenticated chunks, final SHA-256 verification and destination commit all succeed.

## 8. Limits and required validation

This is a project-specific protocol specification, not a replacement for a mature, independently reviewed secure channel protocol. It should receive an external cryptographic review before being relied upon for high-risk data.

The current source must pass the TypeScript test suite, Android unit tests, generated-project tests, and cross-platform fixed-vector tests. The current signed ephemeral binding and canonical session transcript do not yet include explicit initiator/responder role labels or signed device-instance metadata; these remain a protocol-hardening item for a subsequent version. It still requires physical browser/Android device testing for WebRTC, direct LAN, hotspot WebSocket, background lifecycle, transfer interruption and throughput. Never infer successful device interoperability from a source build alone.
