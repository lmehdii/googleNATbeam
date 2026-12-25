// NATBeam Protocol v3 — Versioned Cryptographic Core (pure TypeScript, zero external dependencies).
// Shared byte-for-byte specification with Android (NatBeamProtocolV3.kt) and offline_index.html.
//
// Standards used:
//   - ECDSA P-256 / SHA-256 identity signatures (IEEE P1363 raw 64-byte r||s)
//   - ECDH P-256 ephemeral per-handshake key agreement
//   - HKDF-SHA256 (RFC 5869) extract + expand with domain separation
//   - HMAC-SHA256 (RFC 2104) key confirmation
//   - AES-256-GCM (NIST SP 800-38D) with 4-byte HKDF salt + 8-byte monotonic counter nonces

import { Sha256, sha256Bytes } from './sha256';

export const PROTOCOL_V3_VERSION = 3;
export const PROTOCOL_V3_SUITE = 'P256-HKDF-SHA256-AES256GCM';
export const PROTOCOL_V3_FRAME_MAGIC = 0x03;
export const DIR_I2R = 1 as const;
export const DIR_R2I = 2 as const;
export type DirectionCode = typeof DIR_I2R | typeof DIR_R2I;

export const REPLAY_WINDOW_SIZE = 256;
export const MAX_DIRECTION_SEQ = 0xffff_ffff; // 2^32 - 1 messages per directional key before mandatory rekey/reconnect
export const SESSION_ID_BYTES = 16;
export const NONCE_BYTES = 32;
export const IV_SALT_BYTES = 4;
export const AES_KEY_BYTES = 32;
export const GCM_IV_BYTES = 12;
export const GCM_TAG_BYTES = 16;
export const P256_UNCOMPRESSED_PUB_BYTES = 65;

export type HandshakeRole = 'initiator' | 'responder';
export type TransportLabel = 'webrtc' | 'lan' | 'hotspot';

export type V3SessionState =
  | 'transport_connected'
  | 'hs_init_sent'
  | 'hs_resp_sent'
  | 'hs_confirmed'
  | 'awaiting_approval'
  | 'ready'
  | 'failed'
  | 'closed';

/**
 * 256 distinct, unambiguous English words (4-6 letters, lowercase ASCII).
 * Combined with a 4-digit decimal code, SAS V3 provides ~61.3 bits of representation
 * (48 bits from 6 words + ~13.3 bits from 4 digits) while adding only ~1.6 KB raw.
 */
export const SAS_WORDS_256: readonly string[] = [
  'acorn', 'adobe', 'agate', 'alder', 'amber', 'anchor', 'anvil', 'apple',
  'apron', 'arbor', 'arch', 'aspen', 'atlas', 'attic', 'badge', 'bamboo',
  'basil', 'basin', 'beach', 'beacon', 'beech', 'bell', 'berry', 'birch',
  'bison', 'blade', 'bloom', 'board', 'boat', 'bolt', 'book', 'booth',
  'bough', 'bowl', 'branch', 'brass', 'bread', 'brick', 'bridge', 'brook',
  'brush', 'buckle', 'bulb', 'buoy', 'cabin', 'cable', 'cactus', 'cairn',
  'camel', 'canal', 'candle', 'canoe', 'canyon', 'cape', 'card', 'carpet',
  'cart', 'carve', 'castle', 'cedar', 'cellar', 'chain', 'chalk', 'chart',
  'chest', 'chime', 'chip', 'cider', 'cinder', 'circle', 'clamp', 'clay',
  'cliff', 'cloak', 'clock', 'cloud', 'clover', 'coach', 'coast', 'cobalt',
  'coin', 'collar', 'comet', 'cone', 'copper', 'coral', 'cord', 'cork',
  'corner', 'cotton', 'cove', 'craft', 'crane', 'crate', 'creek', 'crest',
  'crown', 'crumb', 'cube', 'cup', 'curve', 'daisy', 'dawn', 'deck',
  'delta', 'denim', 'desk', 'dial', 'dock', 'dome', 'door', 'dove',
  'drift', 'drum', 'dune', 'dusk', 'eagle', 'earth', 'easel', 'echo',
  'edge', 'elm', 'ember', 'entry', 'fable', 'falcon', 'farm', 'fence',
  'fern', 'ferry', 'field', 'fig', 'finch', 'fjord', 'flag', 'flame',
  'flask', 'flax', 'flint', 'flock', 'floor', 'flour', 'flute', 'foam',
  'fog', 'ford', 'forest', 'forge', 'fork', 'fort', 'fox', 'frame',
  'frost', 'fruit', 'gable', 'garden', 'gate', 'gauge', 'gecko', 'gem',
  'giant', 'ginger', 'glade', 'glass', 'glen', 'globe', 'glove', 'gold',
  'goose', 'grain', 'grape', 'grass', 'gravel', 'grove', 'guide', 'gull',
  'harbor', 'harp', 'hatch', 'haven', 'hawk', 'hazel', 'hearth', 'heath',
  'hedge', 'helm', 'herb', 'heron', 'hill', 'hinge', 'hive', 'hollow',
  'honey', 'hood', 'hook', 'horn', 'horse', 'house', 'hull', 'index',
  'ink', 'inlet', 'iris', 'iron', 'island', 'ivory', 'jade', 'jar',
  'jay', 'jet', 'joint', 'keel', 'kelp', 'kernel', 'kettle', 'key',
  'kiln', 'kite', 'knot', 'label', 'lace', 'ladder', 'lake', 'lamp',
  'lance', 'lane', 'larch', 'lark', 'latch', 'lawn', 'leaf', 'ledge',
  'lemon', 'lens', 'level', 'lichen', 'light', 'lilac', 'lime', 'linen',
  'link', 'lion', 'lock', 'lodge', 'loft', 'log', 'loom', 'loop',
  'lotus', 'lute', 'lynx', 'maple', 'marble', 'marsh', 'mast', 'meadow',
];

const TE = new TextEncoder();
const TD = new TextDecoder();

export function u8(value: number): Uint8Array {
  return new Uint8Array([value & 0xff]);
}

export function u32be(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, false);
  return out;
}

export function u64be(value: bigint | number): Uint8Array {
  const n = typeof value === 'bigint' ? value : BigInt(value);
  if (n < 0n || n > 0xffff_ffff_ffff_ffffn) {
    throw new Error('Sequence counter out of uint64 range');
  }
  const out = new Uint8Array(8);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, Number((n >> 32n) & 0xffff_ffffn), false);
  dv.setUint32(4, Number(n & 0xffff_ffffn), false);
  return out;
}

export function readU64be(bytes: Uint8Array, offset: number): bigint {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const hi = BigInt(dv.getUint32(offset, false));
  const lo = BigInt(dv.getUint32(offset + 4, false));
  return (hi << 32n) | lo;
}

/**
 * Unambiguous length-prefixed canonical serialization:
 * each field is encoded as uint32_be(byteLength) || bytes.
 */
export function encodeCanonicalBytes(...fields: Array<Uint8Array | string>): Uint8Array {
  const parts = fields.map((f) => (typeof f === 'string' ? TE.encode(f) : f));
  let total = 0;
  for (const p of parts) {
    total += 4 + p.byteLength;
  }
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  let pos = 0;
  for (const p of parts) {
    dv.setUint32(pos, p.byteLength >>> 0, false);
    pos += 4;
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function normalizeRoomCodeV3(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length === 8) {
    return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
  }
  return raw.trim().toUpperCase();
}

export function compareRoleOrder(selfInstanceId: string, remoteInstanceId: string): HandshakeRole {
  if (selfInstanceId === remoteInstanceId) {
    throw new Error('Peer instance IDs must differ for role assignment');
  }
  return selfInstanceId < remoteInstanceId ? 'initiator' : 'responder';
}

export function validateUncompressedP256Point(raw: Uint8Array): boolean {
  if (raw.byteLength !== P256_UNCOMPRESSED_PUB_BYTES || raw[0] !== 0x04) {
    return false;
  }
  // Reject all-zero X or Y coordinates early before invoking crypto backend.
  let xOr = 0;
  let yOr = 0;
  for (let i = 1; i < 33; i++) xOr |= raw[i];
  for (let i = 33; i < 65; i++) yOr |= raw[i];
  return xOr !== 0 && yOr !== 0;
}

/**
 * RFC 2104 HMAC-SHA256 implemented over the pure-TS Sha256 class (zero deps).
 */
export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  const BLOCK = 64;
  const k = key.byteLength > BLOCK ? sha256Bytes(key) : key;
  const ipad = new Uint8Array(BLOCK);
  const opad = new Uint8Array(BLOCK);
  ipad.fill(0x36);
  opad.fill(0x5c);
  for (let i = 0; i < k.byteLength; i++) {
    ipad[i] ^= k[i];
    opad[i] ^= k[i];
  }
  const inner = new Sha256().update(ipad).update(message).digest();
  return new Sha256().update(opad).update(inner).digest();
}

/**
 * RFC 5869 §2.2 HKDF-Extract(salt, IKM) -> PRK (32 bytes).
 */
export function hkdfExtract(salt: Uint8Array | null, ikm: Uint8Array): Uint8Array {
  const effectiveSalt = salt && salt.byteLength > 0 ? salt : new Uint8Array(32);
  return hmacSha256(effectiveSalt, ikm);
}

/**
 * RFC 5869 §2.3 HKDF-Expand(PRK, info, L) -> OKM (L bytes).
 */
export function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  const HASH_LEN = 32;
  if (!Number.isInteger(length) || length <= 0 || length > 255 * HASH_LEN) {
    throw new Error('HKDF-Expand output length out of range');
  }
  const n = Math.ceil(length / HASH_LEN);
  const okm = new Uint8Array(n * HASH_LEN);
  let prev: Uint8Array = new Uint8Array(0);
  for (let i = 1; i <= n; i++) {
    const input = concatBytes(prev, info, u8(i));
    prev = hmacSha256(prk, input);
    okm.set(prev, (i - 1) * HASH_LEN);
  }
  return okm.subarray(0, length);
}

export function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array | null,
  info: Uint8Array,
  length: number,
): Uint8Array {
  return hkdfExpand(hkdfExtract(salt, ikm), info, length);
}

export function computeSessionIdV3(
  roomCode: string,
  initiatorNonce: Uint8Array,
  responderNonce: Uint8Array,
): Uint8Array {
  if (initiatorNonce.byteLength !== NONCE_BYTES || responderNonce.byteLength !== NONCE_BYTES) {
    throw new Error('Handshake nonces must be 32 bytes');
  }
  const input = encodeCanonicalBytes(
    'NATBeam-v3-sid',
    normalizeRoomCodeV3(roomCode),
    initiatorNonce,
    responderNonce,
  );
  return sha256Bytes(input).subarray(0, SESSION_ID_BYTES);
}

export interface HandshakeTranscriptInput {
  roomCode: string;
  sessionId: Uint8Array;
  transport: TransportLabel;
  initiatorInstanceId: string;
  responderInstanceId: string;
  initiatorIdPub: Uint8Array;
  responderIdPub: Uint8Array;
  initiatorEcdhPub: Uint8Array;
  responderEcdhPub: Uint8Array;
  initiatorNonce: Uint8Array;
  responderNonce: Uint8Array;
  initiatorIsHost: boolean;
  responderIsHost: boolean;
  hasRoomKey: boolean;
}

export function buildHandshakeTranscript(input: HandshakeTranscriptInput): Uint8Array {
  if (input.sessionId.byteLength !== SESSION_ID_BYTES) {
    throw new Error('sessionId must be 16 bytes');
  }
  if (input.initiatorNonce.byteLength !== NONCE_BYTES || input.responderNonce.byteLength !== NONCE_BYTES) {
    throw new Error('Handshake nonces must be 32 bytes');
  }
  if (
    !validateUncompressedP256Point(input.initiatorIdPub) ||
    !validateUncompressedP256Point(input.responderIdPub) ||
    !validateUncompressedP256Point(input.initiatorEcdhPub) ||
    !validateUncompressedP256Point(input.responderEcdhPub)
  ) {
    throw new Error('Invalid P-256 public key in transcript');
  }
  const caps = input.hasRoomKey ? 'v3|rk=1' : 'v3|rk=0';
  return encodeCanonicalBytes(
    'NATBeam-v3-transcript',
    u8(PROTOCOL_V3_VERSION),
    PROTOCOL_V3_SUITE,
    normalizeRoomCodeV3(input.roomCode),
    input.sessionId,
    input.transport,
    input.initiatorInstanceId,
    input.responderInstanceId,
    input.initiatorIdPub,
    input.responderIdPub,
    input.initiatorEcdhPub,
    input.responderEcdhPub,
    input.initiatorNonce,
    input.responderNonce,
    u8(input.initiatorIsHost ? 1 : 0),
    u8(input.responderIsHost ? 1 : 0),
    caps,
  );
}

export function computeTranscriptHash(input: HandshakeTranscriptInput): Uint8Array {
  return sha256Bytes(buildHandshakeTranscript(input));
}

export function buildSignaturePayload(
  role: HandshakeRole,
  transcriptHash: Uint8Array,
): Uint8Array {
  if (transcriptHash.byteLength !== 32) {
    throw new Error('transcriptHash must be 32 bytes');
  }
  const label = role === 'initiator' ? 'NATBeam-v3-sig-init' : 'NATBeam-v3-sig-resp';
  return encodeCanonicalBytes(label, transcriptHash);
}

export interface SessionKeyScheduleRaw {
  i2rCtrlKey: Uint8Array;
  r2iCtrlKey: Uint8Array;
  i2rDataKey: Uint8Array;
  r2iDataKey: Uint8Array;
  i2rCtrlIvSalt: Uint8Array;
  r2iCtrlIvSalt: Uint8Array;
  i2rDataIvSalt: Uint8Array;
  r2iDataIvSalt: Uint8Array;
  confirmInitKey: Uint8Array;
  confirmRespKey: Uint8Array;
  sasSecret: Uint8Array;
}

/**
 * Derives independent directional & purpose-separated keys via HKDF-SHA256.
 * When a room secret is bound (`roomKey32`), IKM = ecdhSharedX32 || roomKey32 so an attacker
 * needs both the fresh ephemeral secret AND the room admission credential.
 */
export function deriveSessionKeySchedule(
  ecdhSharedX32: Uint8Array,
  transcriptHash: Uint8Array,
  roomKey32?: Uint8Array | null,
): SessionKeyScheduleRaw {
  if (ecdhSharedX32.byteLength !== 32) {
    throw new Error('ECDH shared secret must be 32 bytes');
  }
  if (transcriptHash.byteLength !== 32) {
    throw new Error('transcriptHash must be 32 bytes');
  }
  let ikm: Uint8Array;
  if (roomKey32) {
    if (roomKey32.byteLength !== 32) {
      throw new Error('roomKey32 must be 32 bytes when provided');
    }
    ikm = concatBytes(ecdhSharedX32, roomKey32);
  } else {
    ikm = ecdhSharedX32;
  }

  const prk = hkdfExtract(transcriptHash, ikm);
  const expand = (label: string, len: number) => hkdfExpand(prk, TE.encode(label), len);

  return {
    i2rCtrlKey: expand('nb3|i2r|ctrl|key', AES_KEY_BYTES),
    r2iCtrlKey: expand('nb3|r2i|ctrl|key', AES_KEY_BYTES),
    i2rDataKey: expand('nb3|i2r|data|key', AES_KEY_BYTES),
    r2iDataKey: expand('nb3|r2i|data|key', AES_KEY_BYTES),
    i2rCtrlIvSalt: expand('nb3|i2r|ctrl|iv', IV_SALT_BYTES),
    r2iCtrlIvSalt: expand('nb3|r2i|ctrl|iv', IV_SALT_BYTES),
    i2rDataIvSalt: expand('nb3|i2r|data|iv', IV_SALT_BYTES),
    r2iDataIvSalt: expand('nb3|r2i|data|iv', IV_SALT_BYTES),
    confirmInitKey: expand('nb3|confirm|init', AES_KEY_BYTES),
    confirmRespKey: expand('nb3|confirm|resp', AES_KEY_BYTES),
    sasSecret: expand('nb3|sas', AES_KEY_BYTES),
  };
}

export function computeKeyConfirmMac(
  role: HandshakeRole,
  confirmKey: Uint8Array,
  transcriptHash: Uint8Array,
): Uint8Array {
  const label = role === 'initiator' ? 'NATBeam-v3-confirm-init' : 'NATBeam-v3-confirm-resp';
  return hmacSha256(confirmKey, encodeCanonicalBytes(label, transcriptHash));
}

export interface SasV3 {
  words: [string, string, string, string, string, string];
  code: string;
  display: string;
}

/**
 * Derives the Short Authentication String strictly from the authenticated HKDF sasSecret
 * and the canonical handshake transcript hash (never from public keys alone).
 * 6 words from SAS_WORDS_256 (48 bits) + 4-digit decimal code (~13.3 bits) = ~61.3 bits.
 */
export function deriveSasV3(sasSecret: Uint8Array, transcriptHash: Uint8Array): SasV3 {
  if (sasSecret.byteLength !== 32 || transcriptHash.byteLength !== 32) {
    throw new Error('SAS inputs must be 32 bytes each');
  }
  const digest = sha256Bytes(encodeCanonicalBytes('NATBeam-v3-sas', sasSecret, transcriptHash));
  const words: [string, string, string, string, string, string] = [
    SAS_WORDS_256[digest[0]],
    SAS_WORDS_256[digest[1]],
    SAS_WORDS_256[digest[2]],
    SAS_WORDS_256[digest[3]],
    SAS_WORDS_256[digest[4]],
    SAS_WORDS_256[digest[5]],
  ];
  const codeNum = ((digest[6] << 8) | digest[7]) % 10000;
  const code = String(codeNum).padStart(4, '0');
  return {
    words,
    code,
    display: `${words.join(' · ')}  [${code}]`,
  };
}

/**
 * Builds the deterministic 12-byte AES-GCM IV: ivSalt(4) || uint64_be(seq)(8).
 */
export function buildDirectionalIv(ivSalt: Uint8Array, seq: bigint | number): Uint8Array {
  if (ivSalt.byteLength !== IV_SALT_BYTES) {
    throw new Error('ivSalt must be 4 bytes');
  }
  const out = new Uint8Array(GCM_IV_BYTES);
  out.set(ivSalt, 0);
  out.set(u64be(seq), IV_SALT_BYTES);
  return out;
}

export function buildCtrlAad(
  sessionId: Uint8Array,
  dirCode: DirectionCode,
  seq: bigint | number,
): Uint8Array {
  if (sessionId.byteLength !== SESSION_ID_BYTES) {
    throw new Error('sessionId must be 16 bytes');
  }
  return encodeCanonicalBytes('nb3-ctrl', u8(PROTOCOL_V3_VERSION), sessionId, u8(dirCode), u64be(seq));
}

export function buildDataAad(
  sessionId: Uint8Array,
  dirCode: DirectionCode,
  seq: bigint | number,
  transferId: string,
  chunkIndex: number,
): Uint8Array {
  if (sessionId.byteLength !== SESSION_ID_BYTES) {
    throw new Error('sessionId must be 16 bytes');
  }
  return encodeCanonicalBytes(
    'nb3-data',
    u8(PROTOCOL_V3_VERSION),
    sessionId,
    u8(dirCode),
    u64be(seq),
    transferId,
    u32be(chunkIndex),
  );
}

/**
 * Binary chunk frame v3 layout:
 *   [0]      = 0x03 (PROTOCOL_V3_FRAME_MAGIC)
 *   [1]      = idLen (1..255)
 *   [2..]    = transferId UTF-8 bytes
 *   [+4]     = chunkIndex uint32_be
 *   [+8]     = seq uint64_be
 *   [+...]   = ctWithTag (GCM ciphertext + 16-byte tag)
 */
export function packBinaryChunkV3(
  id: string,
  chunkIndex: number,
  seq: bigint | number,
  ctWithTag: Uint8Array,
): Uint8Array {
  const idBytes = TE.encode(id);
  if (idBytes.byteLength === 0 || idBytes.byteLength > 255) {
    throw new Error('Transfer ID length must be 1..255 bytes');
  }
  const out = new Uint8Array(1 + 1 + idBytes.byteLength + 4 + 8 + ctWithTag.byteLength);
  out[0] = PROTOCOL_V3_FRAME_MAGIC;
  out[1] = idBytes.byteLength;
  out.set(idBytes, 2);
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  dv.setUint32(2 + idBytes.byteLength, chunkIndex >>> 0, false);
  out.set(u64be(seq), 2 + idBytes.byteLength + 4);
  out.set(ctWithTag, 2 + idBytes.byteLength + 12);
  return out;
}

export interface UnpackedChunkV3 {
  id: string;
  idx: number;
  seq: bigint;
  ct: Uint8Array;
}

export function unpackBinaryChunkV3(packet: Uint8Array): UnpackedChunkV3 {
  if (packet.byteLength < 1 + 1 + 1 + 4 + 8 + GCM_TAG_BYTES) {
    throw new Error('v3 binary chunk frame too short');
  }
  if (packet[0] !== PROTOCOL_V3_FRAME_MAGIC) {
    throw new Error('Unsupported binary chunk frame version');
  }
  const idLen = packet[1];
  const headerLen = 2 + idLen + 12;
  if (idLen === 0 || packet.byteLength < headerLen + GCM_TAG_BYTES) {
    throw new Error('Malformed v3 binary chunk header');
  }
  const dv = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  return {
    id: TD.decode(packet.subarray(2, 2 + idLen)),
    idx: dv.getUint32(2 + idLen, false),
    seq: readU64be(packet, 2 + idLen + 4),
    ct: packet.subarray(headerLen),
  };
}

/**
 * Bounded 256-slot sliding-window replay detector.
 * Call `canAccept(seq)` BEFORE decryption, and `markAccepted(seq)` ONLY AFTER AES-GCM tag verification.
 */
export class ReplayWindow {
  private readonly size: number;
  private maxSeq = -1n;
  private readonly seen: Uint32Array;

  constructor(size: number = REPLAY_WINDOW_SIZE) {
    if (!Number.isInteger(size) || size <= 0 || size % 32 !== 0) {
      throw new Error('ReplayWindow size must be a positive multiple of 32');
    }
    this.size = size;
    this.seen = new Uint32Array(size / 32);
  }

  canAccept(seq: bigint | number): boolean {
    const s = typeof seq === 'bigint' ? seq : BigInt(seq);
    if (s < 0n || s > BigInt(MAX_DIRECTION_SEQ)) return false;
    if (this.maxSeq < 0n) return true;
    if (s > this.maxSeq) return true;
    const delta = Number(this.maxSeq - s);
    if (delta >= this.size) return false;
    return !this.getBit(delta);
  }

  markAccepted(seq: bigint | number): boolean {
    const s = typeof seq === 'bigint' ? seq : BigInt(seq);
    if (!this.canAccept(s)) return false;
    if (this.maxSeq < 0n) {
      this.maxSeq = s;
      this.seen.fill(0);
      this.setBit(0);
      return true;
    }
    if (s > this.maxSeq) {
      const shift = Number(s - this.maxSeq);
      this.shiftLeft(shift);
      this.maxSeq = s;
      this.setBit(0);
      return true;
    }
    const delta = Number(this.maxSeq - s);
    this.setBit(delta);
    return true;
  }

  reset(): void {
    this.maxSeq = -1n;
    this.seen.fill(0);
  }

  private getBit(delta: number): boolean {
    const word = delta >>> 5;
    const bit = delta & 31;
    return ((this.seen[word] >>> bit) & 1) === 1;
  }

  private setBit(delta: number): void {
    const word = delta >>> 5;
    const bit = delta & 31;
    this.seen[word] |= 1 << bit;
  }

  private shiftLeft(shift: number): void {
    if (shift >= this.size) {
      this.seen.fill(0);
      return;
    }
    const wordShift = shift >>> 5;
    const bitShift = shift & 31;
    for (let i = this.seen.length - 1; i >= 0; i--) {
      const srcIdx = i - wordShift;
      if (srcIdx < 0) {
        this.seen[i] = 0;
        continue;
      }
      let val = this.seen[srcIdx] << bitShift;
      if (bitShift > 0 && srcIdx - 1 >= 0) {
        val |= this.seen[srcIdx - 1] >>> (32 - bitShift);
      }
      this.seen[i] = val >>> 0;
    }
  }
}

export const PRE_SESSION_V3_KINDS = new Set([
  'hs:init',
  'hs:resp',
  'hs:confirm',
  'hs:error',
  'bye',
]);

export const PRE_ADMISSION_V3_KINDS = new Set([
  'hs:init',
  'hs:resp',
  'hs:confirm',
  'hs:error',
  'host:approved',
  'host:declined',
  'host:kicked',
  'ping',
  'pong',
  'bye',
]);

export function canProcessV3Control(
  state: V3SessionState,
  kind: string,
): boolean {
  if (kind === 'hs:error' || kind === 'bye') return true;
  if (state === 'ready') return true;
  if (state === 'hs_confirmed' || state === 'awaiting_approval') {
    return PRE_ADMISSION_V3_KINDS.has(kind);
  }
  return PRE_SESSION_V3_KINDS.has(kind);
}

/**
 * Monotonic send sequence allocator. Never resets for a given key and throws on overflow
 * so a nonce can NEVER be reused even if encryption or sending subsequently fails.
 */
export class SeqCounter {
  private nextSeq = 0;

  allocate(): number {
    if (this.nextSeq > MAX_DIRECTION_SEQ) {
      throw new Error('Session sequence limit reached — reconnect to rotate keys.');
    }
    return this.nextSeq++;
  }

  get current(): number {
    return this.nextSeq;
  }
}

export function clearBytes(bytes: Uint8Array): void {
  bytes.fill(0);
}
