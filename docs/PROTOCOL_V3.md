# NATBeam Protocol v3 (`P256-HKDF-SHA256-AES256GCM`)

## 1. Purpose & Scope
Protocol v3 replaces mixed v2 session-key paths with one versioned, mutually authenticated, forward-secret protocol across:
1. Browser ↔ Browser (WebRTC DataChannel)
2. Android ↔ Android (WebRTC DataChannel)
3. Android ↔ Android (Direct LAN TCP)
4. Android Hotspot ↔ Browser (Embedded offline WebSocket client)
5. Direct offer/answer connections (NB1/NB2 signaling)

Shared reference implementations:
- **TypeScript / Browser:** `src/core/protocolV3.ts` + `src/core/crypto.ts`
- **Kotlin / Android:** `NatBeamProtocolV3.kt` + `NatBeamCrypto.kt`
- **Offline Hotspot JS:** `offline_index.html` (using `@noble/curves`, `@noble/hashes`, `@noble/ciphers` when `crypto.subtle` is unavailable on plain private-IP HTTP)
- **Cross-platform golden vectors:** `src/core/protocolV3Vectors.json`

## 2. Cryptographic Primitives
- **Identity signatures:** ECDSA P-256 with SHA-256 (65-byte uncompressed SEC1 public key `0x04 || X || Y`, 64-byte IEEE P1363 raw `r || s` signature).
- **Ephemeral key agreement:** ECDH P-256 (fresh keypair generated per individual peer handshake and discarded after deriving session keys).
- **Key derivation:** HKDF-SHA256 (RFC 5869 extract + expand).
- **Key confirmation:** HMAC-SHA256 (RFC 2104).
- **AEAD:** AES-256-GCM (NIST SP 800-38D, 128-bit tag, deterministic 12-byte nonce).
- **Integrity:** Incremental FIPS 180-4 SHA-256 over the full file payload.

## 3. Canonical Binary Serialization
Every structured binary input uses unambiguous length-prefixed encoding:
```
canon(f_1, ..., f_n) = uint32_be(len(f_1)) || f_1 || ... || uint32_be(len(f_n)) || f_n
```
Strings are UTF-8 encoded before length-prefixing. Integer flags use `uint8`, chunk indices use `uint32_be`, and sequence counters use `uint64_be`.

## 4. Roles, Session ID & Transcript
- **Hotspot WebSocket:** browser client is `initiator`, Android host is `responder`.
- **WebRTC / Direct LAN:** peer with lexicographically smaller `instanceId` is `initiator`; the other is `responder`.
- Each side generates a fresh 32-byte random nonce (`initiatorNonce`, `responderNonce`).
- **Session ID (16 bytes):**
  ```
  sessionId = SHA-256(canon("NATBeam-v3-sid", normalizeRoom(room), initiatorNonce, responderNonce))[0..15]
  ```
- **Canonical Handshake Transcript:**
  ```
  T = canon(
    "NATBeam-v3-transcript",
    u8(3),
    "P256-HKDF-SHA256-AES256GCM",
    normalizeRoom(room),
    sessionId,              // 16 B
    transport,              // "webrtc" | "lan" | "hotspot"
    initiatorInstanceId,
    responderInstanceId,
    initiatorIdPub,         // 65 B uncompressed SEC1
    responderIdPub,         // 65 B uncompressed SEC1
    initiatorEcdhPub,       // 65 B uncompressed SEC1
    responderEcdhPub,       // 65 B uncompressed SEC1
    initiatorNonce,         // 32 B
    responderNonce,         // 32 B
    u8(initiatorIsHost),    // 0 | 1
    u8(responderIsHost),    // 0 | 1
    caps                    // "v3|rk=1" (room key bound) | "v3|rk=0" (IP-only hotspot)
  )
  transcriptHash = SHA-256(T)  // 32 B
  ```

## 5. Mutual Handshake Flow
1. `hs:init` (initiator → responder): `{ v: 3, suite, room, instanceId, idPub, ecdhPub, nonce, isHost, hasRoomKey, deviceMeta }`
2. `hs:resp` (responder → initiator): `{ v: 3, suite, room, instanceId, idPub, ecdhPub, nonce, isHost, hasRoomKey, sig, mac, deviceMeta }`
   - Responder signs `canon("NATBeam-v3-sig-resp", transcriptHash)`.
   - Responder computes `mac = HMAC-SHA256(confirmRespKey, canon("NATBeam-v3-confirm-resp", transcriptHash))`.
3. `hs:confirm` (initiator → responder): `{ v: 3, sig, mac }`
   - Initiator verifies responder's `sig` AND `mac` before sending `hs:confirm`.
   - Initiator signs `canon("NATBeam-v3-sig-init", transcriptHash)`.
   - Initiator computes `mac = HMAC-SHA256(confirmInitKey, canon("NATBeam-v3-confirm-init", transcriptHash))`.
4. Responder verifies initiator's `sig` AND `mac`.
5. Both sides transition to `hs_confirmed` → `awaiting_approval` (or `ready` once signed `host:approved` is verified on the encrypted v3 control channel).

**Strict downgrade rule:** Once v3 begins, **no fallback to the shared room key** is ever attempted on decryption failure. Unrecognized versions receive `hs:error` and are cleanly disconnected.

## 6. HKDF-SHA256 Key Schedule
- **IKM:** `ecdhSharedX32 || roomKey32` when `hasRoomKey = true`; `ecdhSharedX32` when `hasRoomKey = false` (IP-only hotspot pairing, always flagged `isIpOnlyPaired = true` so `autoAccept` never skips host approval).
- **Salt:** `transcriptHash` (32 bytes).
- **PRK:** `HKDF-Extract(transcriptHash, IKM)`.
- **Domain-separated outputs:**
  | Label | Length | Purpose |
  |---|---|---|
  | `nb3\|i2r\|ctrl\|key` | 32 B | Initiator → Responder control AES-256-GCM key |
  | `nb3\|r2i\|ctrl\|key` | 32 B | Responder → Initiator control AES-256-GCM key |
  | `nb3\|i2r\|data\|key` | 32 B | Initiator → Responder file chunk AES-256-GCM key |
  | `nb3\|r2i\|data\|key` | 32 B | Responder → Initiator file chunk AES-256-GCM key |
  | `nb3\|i2r\|ctrl\|iv` | 4 B | Salt prefix for i2r control nonces |
  | `nb3\|r2i\|ctrl\|iv` | 4 B | Salt prefix for r2i control nonces |
  | `nb3\|i2r\|data\|iv` | 4 B | Salt prefix for i2r data nonces |
  | `nb3\|r2i\|data\|iv` | 4 B | Salt prefix for r2i data nonces |
  | `nb3\|confirm\|init` | 32 B | Initiator key confirmation HMAC key |
  | `nb3\|confirm\|resp` | 32 B | Responder key confirmation HMAC key |
  | `nb3\|sas` | 32 B | Authenticated Short Authentication String secret |

## 7. Nonces, Framing, AAD & Replay Protection
- **Nonce (12 bytes):** `ivSalt[0..3] || uint64_be(seq)`.
  Each directional key maintains its own `SeqCounter` starting at `0`, allocated strictly before encryption and capped at `2^32 - 1` messages per direction (requiring reconnect/rekey before reaching the cap).
- **Control Envelope v3:** `{ "_nb3": { "s": <seq>, "ct": "<base64url ct+tag>" } }`
  - AAD = `canon("nb3-ctrl", u8(3), sessionId, u8(dirCode), u64be(seq))` (`dirCode = 1` for i2r, `2` for r2i).
- **Binary Chunk Frame v3:** `[0x03][idLen][transferId][chunkIdx u32be][seq u64be][ct+tag]`
  - AAD = `canon("nb3-data", u8(3), sessionId, u8(dirCode), u64be(seq), transferId, u32be(chunkIdx))`.
- **Replay Window:** 256-slot sliding window (`ReplayWindow`), checked **before** decrypting and updated **only after** AES-GCM tag verification passes.

## 8. Short Authentication String (SAS v3)
```
sasDigest = SHA-256(canon("NATBeam-v3-sas", sasSecret, transcriptHash))
words     = SAS_WORDS_256[sasDigest[0..5]]        // 6 words (48 bits)
code      = ((sasDigest[6] << 8) | sasDigest[7]) % 10000  // 4 digits (~13.3 bits)
```
Total representation: **~61.3 bits**, derived strictly from the authenticated handshake secret and full transcript (never public keys alone). Using 256 curated words adds only ~1.6 KB raw to the standalone website and Android offline client.

## 9. Threat Model Summary
| Threat | Mitigation in Protocol v3 |
|---|---|
| Malicious or compromised tracker | Trackers only carry SHA-1 room discovery hash & SDP; room key stays in URL `#k=` fragment; mutual ECDSA+ECDH+HKDF+SAS authenticates peers directly. |
| Passive Wi-Fi / LAN observer | All control messages and file payloads use per-peer directional AES-256-GCM keys with fresh ephemeral P-256 ECDH (forward secrecy). |
| Leaked invite link (`#k=` compromised) | Cannot impersonate pinned host identity (`#hf=` + ECDSA signature); cannot decrypt prior sessions (fresh ephemeral ECDH); still gated by host approval. |
| MITM replacing invite or identity | First-use SAS v3 (~61.3 bits from `sasSecret` + `transcriptHash`) + host fingerprint pinning detect substitution. |
| Room-key downgrade attack | No fallback to room key once v3 begins; `hasRoomKey` flag is signed inside the transcript and rejected if downgraded. |
| Replayed handshake / control / chunk | Fresh 32-byte nonces per handshake; per-direction 256-slot `ReplayWindow` updated only post-GCM-auth; `sessionId` bound in AAD. |
| Modified ciphertext / swapped chunk | AES-256-GCM tag over `transferId`, `chunkIndex`, `seq`, `dirCode`, `sessionId` + whole-file incremental SHA-256. |
| Unauthorized host approval spoofing | Host ignores incoming `host:*` messages; guests verify ECDSA signature over `canonicalHostPayload` bound to pinned host pubkey and monotonic `seq`. |
| Plaintext key persistence | Browser keeps ephemeral identity key in memory (no JWK in `sessionStorage`); Android removes `natbeam_fallback_prefs` plaintext fallback and wraps keys with Android Keystore. |
