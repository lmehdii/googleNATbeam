import {
  SAS_WORDS,
  fromBase64Url,
  getRandomBytes,
  toBase64Url,
  toLatin1BinaryString,
} from './protocol';
import type { ControlEnvelope, ControlMessage } from './types';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();


const MAX_GCM_SEQUENCE = 0x7fffffffffffffffn;

/** Creates unique 96-bit GCM nonces: a per-key random 32-bit prefix + a 64-bit counter. */
export class GcmNonceSequence {
  private readonly prefix = getRandomBytes(4);
  private nextSequence = 0n;

  next(): { iv: Uint8Array; sequence: bigint } {
    if (this.nextSequence >= MAX_GCM_SEQUENCE) {
      throw new Error('AES-GCM nonce sequence exhausted; establish a new session.');
    }
    const sequence = this.nextSequence++;
    const iv = new Uint8Array(12);
    iv.set(this.prefix, 0);
    new DataView(iv.buffer).setBigUint64(4, sequence, false);
    return { iv, sequence };
  }
}

/** Bounded replay window for authenticated ordered or mildly reordered session packets. */
export class GcmReplayWindow {
  private prefixB64u: string | null = null;
  private highest = -1n;
  private bitmap = 0n;
  private readonly windowSize: bigint;
  private readonly mask: bigint;

  constructor(windowSize = 128) {
    if (!Number.isInteger(windowSize) || windowSize < 1 || windowSize > 1024) {
      throw new Error('Replay window must be between 1 and 1024 packets.');
    }
    this.windowSize = BigInt(windowSize);
    this.mask = (1n << this.windowSize) - 1n;
  }

  /** Must be called only after the packet's GCM authentication tag has been verified. */
  commit(iv: Uint8Array): boolean {
    if (iv.byteLength !== 12) return false;
    const prefix = toBase64Url(iv.subarray(0, 4));
    const sequence = new DataView(iv.buffer, iv.byteOffset, iv.byteLength).getBigUint64(4, false);
    if (sequence > MAX_GCM_SEQUENCE) return false;
    if (this.prefixB64u !== null && this.prefixB64u !== prefix) return false;
    if (this.prefixB64u === null) this.prefixB64u = prefix;

    if (this.highest < 0n) {
      this.highest = sequence;
      this.bitmap = 1n;
      return true;
    }
    if (sequence > this.highest) {
      const shift = sequence - this.highest;
      this.bitmap = shift >= this.windowSize ? 1n : ((this.bitmap << shift) | 1n) & this.mask;
      this.highest = sequence;
      return true;
    }
    const age = this.highest - sequence;
    if (age >= this.windowSize) return false;
    const bit = 1n << age;
    if ((this.bitmap & bit) !== 0n) return false;
    this.bitmap |= bit;
    return true;
  }
}

function controlSequenceAad(sequence: bigint): Uint8Array {
  return TEXT_ENCODER.encode(`NATBeam-Control-v3|${sequence.toString()}`);
}

function readSequence(iv: Uint8Array): bigint {
  if (iv.byteLength !== 12) throw new Error('Session IV must be exactly 12 bytes');
  return new DataView(iv.buffer, iv.byteOffset, iv.byteLength).getBigUint64(4, false);
}

export interface PairSessionKeysV3 {
  sendControlKey: CryptoKey;
  receiveControlKey: CryptoKey;
  sendDataKey: CryptoKey;
  receiveDataKey: CryptoKey;
  sendControlNonces: GcmNonceSequence;
  receiveControlReplay: GcmReplayWindow;
  sendDataNonces: GcmNonceSequence;
  receiveDataReplay: GcmReplayWindow;
  transcriptHashB64u: string;
  sasWords: string[];
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((total, part) => total + part.byteLength, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/**
 * NATBeam v3 session KDF. Produces independent directional control/data keys
 * from a fresh per-peer ECDH secret and a transcript-bound HKDF context.
 */
export async function derivePairSessionKeysV3(
  roomCode: string,
  sharedSecret: Uint8Array,
  localIdentityPub: string,
  remoteIdentityPub: string,
  localEcdhPub: string,
  remoteEcdhPub: string,
  localNonceB64u: string,
  remoteNonceB64u: string,
): Promise<PairSessionKeysV3> {
  if (sharedSecret.byteLength !== 32) throw new Error('P-256 ECDH secret must be 32 bytes.');
  if (localIdentityPub === remoteIdentityPub) throw new Error('A peer cannot establish a session with the same identity key.');
  const localIsLow = localIdentityPub < remoteIdentityPub;
  const lowIdentity = localIsLow ? localIdentityPub : remoteIdentityPub;
  const highIdentity = localIsLow ? remoteIdentityPub : localIdentityPub;
  const lowEcdh = localIsLow ? localEcdhPub : remoteEcdhPub;
  const highEcdh = localIsLow ? remoteEcdhPub : localEcdhPub;
  const lowNonce = localIsLow ? localNonceB64u : remoteNonceB64u;
  const highNonce = localIsLow ? remoteNonceB64u : localNonceB64u;
  const context = TEXT_ENCODER.encode(
    `NATBeam-Session-Transcript-v3\n3\n${roomCode.trim().toUpperCase()}\n${lowIdentity}\n${highIdentity}\n${lowEcdh}\n${highEcdh}\n${lowNonce}\n${highNonce}`,
  );
  const transcriptHash = new Uint8Array(await getSubtle().digest('SHA-256', context as BufferSource));
  const salt = new Uint8Array(await getSubtle().digest(
    'SHA-256',
    TEXT_ENCODER.encode('NATBeam-HKDF-Salt-v3').buffer as ArrayBuffer,
  ));
  const ikm = await getSubtle().importKey('raw', sharedSecret as BufferSource, 'HKDF', false, ['deriveBits']);
  const contextLabel = toBase64Url(transcriptHash);
  const derive = async (label: string): Promise<CryptoKey> => {
    const info = TEXT_ENCODER.encode(`NATBeam/v3/${label}|${contextLabel}`);
    const raw = await getSubtle().deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: info as BufferSource },
      ikm,
      256,
    );
    return getSubtle().importKey('raw', raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  };

  const [lowToHighControl, highToLowControl, lowToHighData, highToLowData] = await Promise.all([
    derive('low-to-high-control'),
    derive('high-to-low-control'),
    derive('low-to-high-data'),
    derive('high-to-low-data'),
  ]);
  const sasInput = concatBytes(
    TEXT_ENCODER.encode('NATBeam-SAS-v3|'),
    sharedSecret,
    transcriptHash,
  );
  const sasDigest = new Uint8Array(await getSubtle().digest('SHA-256', sasInput as BufferSource));
  const sasWords = Array.from({ length: 6 }, (_, index) => {
    const value = ((sasDigest[index * 2] << 8) | sasDigest[index * 2 + 1]) & 0x0fff;
    const first = SAS_WORDS[(value >>> 6) & 0x3f];
    const second = SAS_WORDS[value & 0x3f];
    return `${first}-${second}`;
  });

  return {
    sendControlKey: localIsLow ? lowToHighControl : highToLowControl,
    receiveControlKey: localIsLow ? highToLowControl : lowToHighControl,
    sendDataKey: localIsLow ? lowToHighData : highToLowData,
    receiveDataKey: localIsLow ? highToLowData : lowToHighData,
    sendControlNonces: new GcmNonceSequence(),
    receiveControlReplay: new GcmReplayWindow(),
    sendDataNonces: new GcmNonceSequence(),
    receiveDataReplay: new GcmReplayWindow(256),
    transcriptHashB64u: toBase64Url(transcriptHash),
    sasWords,
  };
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto API (AES-256-GCM) requires a secure HTTPS or localhost context.');
  }
  return subtle;
}

export function generateRoomKeyB64u(): string {
  return toBase64Url(getRandomBytes(32));
}

export async function importAes256Key(keyB64u: string): Promise<CryptoKey> {
  const raw = fromBase64Url(keyB64u);
  if (raw.byteLength !== 32) {
    throw new Error('Room key must decode to exactly 32 bytes (256-bit AES-GCM).');
  }
  return getSubtle().importKey(
    'raw',
    raw as BufferSource,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function aesGcmEncrypt(
  key: CryptoKey,
  iv: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  const params: AesGcmParams = { name: 'AES-GCM', iv: iv as BufferSource, tagLength: 128 };
  if (aad && aad.byteLength > 0) {
    params.additionalData = aad as BufferSource;
  }
  const cipherBuffer = await getSubtle().encrypt(params, key, plaintext as BufferSource);
  return new Uint8Array(cipherBuffer);
}

export async function aesGcmDecrypt(
  key: CryptoKey,
  iv: Uint8Array,
  ctWithTag: Uint8Array,
  aad?: Uint8Array,
): Promise<Uint8Array> {
  const params: AesGcmParams = { name: 'AES-GCM', iv: iv as BufferSource, tagLength: 128 };
  if (aad && aad.byteLength > 0) {
    params.additionalData = aad as BufferSource;
  }
  const plainBuffer = await getSubtle().decrypt(params, key, ctWithTag as BufferSource);
  return new Uint8Array(plainBuffer);
}

export interface IdentityKeyPair {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  pubB64u: string;
}

export async function generateIdentityKeypair(): Promise<IdentityKeyPair> {
  const kp = await getSubtle().generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  );
  const rawPub = new Uint8Array(await getSubtle().exportKey('raw', kp.publicKey));
  if (rawPub.byteLength !== 65 || rawPub[0] !== 0x04) {
    throw new Error('Unexpected P-256 public key encoding');
  }
  return {
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    pubB64u: toBase64Url(rawPub),
  };
}

export async function exportIdentityPrivateJwk(privateKey: CryptoKey): Promise<JsonWebKey> {
  return getSubtle().exportKey('jwk', privateKey);
}

export async function importIdentityKeypairFromJwk(
  privJwk: JsonWebKey,
  pubB64u: string,
): Promise<IdentityKeyPair> {
  const privateKey = await getSubtle().importKey(
    'jwk',
    privJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const publicKey = await importEcdsaPublicKeyB64u(pubB64u);
  return { privateKey, publicKey, pubB64u };
}

export async function importEcdsaPublicKeyB64u(pubB64u: string): Promise<CryptoKey> {
  const raw = fromBase64Url(pubB64u);
  if (raw.byteLength !== 65 || raw[0] !== 0x04) {
    throw new Error('Invalid ECDSA P-256 public key (expected 65-byte uncompressed SEC1 point)');
  }
  return getSubtle().importKey(
    'raw',
    raw as BufferSource,
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['verify'],
  );
}

export async function signPayloadBytes(
  privateKey: CryptoKey,
  data: Uint8Array,
): Promise<string> {
  const sig = new Uint8Array(
    await getSubtle().sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      data as BufferSource,
    ),
  );
  if (sig.byteLength !== 64) {
    throw new Error('Unexpected ECDSA P-256 signature length');
  }
  return toBase64Url(sig);
}

export async function verifyPayloadBytes(
  pubB64u: string,
  data: Uint8Array,
  sigB64u: string,
): Promise<boolean> {
  try {
    const pubKey = await importEcdsaPublicKeyB64u(pubB64u);
    const sig = fromBase64Url(sigB64u);
    if (sig.byteLength !== 64) return false;
    return await getSubtle().verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pubKey,
      sig as BufferSource,
      data as BufferSource,
    );
  } catch {
    return false;
  }
}

export async function encryptControlMessage(
  key: CryptoKey,
  message: ControlMessage,
  nonceSequence?: GcmNonceSequence,
): Promise<ControlEnvelope> {
  const nonce = nonceSequence?.next();
  const iv = nonce?.iv ?? getRandomBytes(12);
  const aad = nonce ? controlSequenceAad(nonce.sequence) : undefined;
  const plain = TEXT_ENCODER.encode(JSON.stringify(message));
  const ct = await aesGcmEncrypt(key, iv, plain, aad);
  return {
    _wt: {
      iv: toBase64Url(iv),
      ct: toBase64Url(ct),
    },
  };
}

export async function decryptControlMessage(
  key: CryptoKey,
  envelope: ControlEnvelope,
  replayWindow?: GcmReplayWindow,
): Promise<ControlMessage> {
  if (!envelope?._wt?.iv || !envelope?._wt?.ct) {
    throw new Error('Invalid encrypted control envelope');
  }
  const iv = fromBase64Url(envelope._wt.iv);
  const ct = fromBase64Url(envelope._wt.ct);
  const aad = replayWindow ? controlSequenceAad(readSequence(iv)) : undefined;
  const plain = await aesGcmDecrypt(key, iv, ct, aad);
  if (replayWindow && !replayWindow.commit(iv)) {
    throw new Error('Replayed or invalid session control packet');
  }
  return JSON.parse(TEXT_DECODER.decode(plain)) as ControlMessage;
}

export async function encryptSessionDataChunk(
  key: CryptoKey,
  nonceSequence: GcmNonceSequence,
  transferId: string,
  chunkIndex: number,
  plaintext: Uint8Array,
): Promise<{ iv: Uint8Array; ciphertext: Uint8Array; sequence: bigint }> {
  const nonce = nonceSequence.next();
  const aad = TEXT_ENCODER.encode(
    `NATBeam-Data-v3|${transferId}|${chunkIndex}|${nonce.sequence.toString()}`,
  );
  const ciphertext = await aesGcmEncrypt(key, nonce.iv, plaintext, aad);
  return { iv: nonce.iv, ciphertext, sequence: nonce.sequence };
}

export async function decryptSessionDataChunk(
  key: CryptoKey,
  replayWindow: GcmReplayWindow,
  transferId: string,
  chunkIndex: number,
  iv: Uint8Array,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  const sequence = readSequence(iv);
  const aad = TEXT_ENCODER.encode(
    `NATBeam-Data-v3|${transferId}|${chunkIndex}|${sequence.toString()}`,
  );
  const plaintext = await aesGcmDecrypt(key, iv, ciphertext, aad);
  if (!replayWindow.commit(iv)) throw new Error('Replayed or invalid session data packet');
  return plaintext;
}

export async function deriveInfoHashRaw(roomCode: string): Promise<Uint8Array> {
  const input = TEXT_ENCODER.encode(`natbeam-wt-discovery-v1:${roomCode.trim().toUpperCase()}`);
  const digest = await getSubtle().digest('SHA-1', input as BufferSource);
  return new Uint8Array(digest).slice(0, 20);
}

export async function deriveInfoHashBinary(roomCode: string): Promise<string> {
  return toLatin1BinaryString(await deriveInfoHashRaw(roomCode));
}

export async function sha256Hex(data: Uint8Array | ArrayBuffer): Promise<string> {
  const buf = data instanceof Uint8Array ? (data as BufferSource) : data;
  const digest = await getSubtle().digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function computePairwiseSasWords(
  roomCode: string,
  localPubB64u: string,
  remotePubB64u: string,
): Promise<[string, string, string, string]> {
  const [a, b] = [localPubB64u, remotePubB64u].sort();
  const input = TEXT_ENCODER.encode(
    `NATBeam-SAS-v2|${roomCode.trim().toUpperCase()}|${a}|${b}`,
  );
  const digest = new Uint8Array(await getSubtle().digest('SHA-256', input as BufferSource));
  return [
    SAS_WORDS[digest[0] % SAS_WORDS.length],
    SAS_WORDS[digest[1] % SAS_WORDS.length],
    SAS_WORDS[digest[2] % SAS_WORDS.length],
    SAS_WORDS[digest[3] % SAS_WORDS.length],
  ];
}

export async function computeSasWords(
  roomCode: string,
  keyB64u: string,
): Promise<[string, string, string, string]> {
  const input = TEXT_ENCODER.encode(`NATBeam-SAS-v1:${roomCode.trim().toUpperCase()}:${keyB64u}`);
  const digest = new Uint8Array(await getSubtle().digest('SHA-256', input as BufferSource));
  return [
    SAS_WORDS[digest[0] % SAS_WORDS.length],
    SAS_WORDS[digest[1] % SAS_WORDS.length],
    SAS_WORDS[digest[2] % SAS_WORDS.length],
    SAS_WORDS[digest[3] % SAS_WORDS.length],
  ];
}

export interface EcdhKeyPair {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  pubB64u: string;
}

export async function generateEcdhKeypair(): Promise<EcdhKeyPair> {
  const kp = await getSubtle().generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const rawPub = new Uint8Array(await getSubtle().exportKey('raw', kp.publicKey));
  if (rawPub.byteLength !== 65 || rawPub[0] !== 0x04) {
    throw new Error('Unexpected ECDH P-256 public key encoding');
  }
  return {
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    pubB64u: toBase64Url(rawPub),
  };
}

export async function deriveEcdhSharedX32(
  privateKey: CryptoKey,
  remoteEcdhPubB64u: string,
): Promise<Uint8Array> {
  const raw = fromBase64Url(remoteEcdhPubB64u);
  if (raw.byteLength !== 65 || raw[0] !== 0x04) {
    throw new Error('Invalid ECDH P-256 public key');
  }
  const remotePub = await getSubtle().importKey(
    'raw',
    raw as BufferSource,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const bits = await getSubtle().deriveBits(
    { name: 'ECDH', public: remotePub },
    privateKey,
    256,
  );
  return new Uint8Array(bits);
}

/**
 * Derives a forward-secret per-pair AES-256-GCM session key using the exact same
 * domain separation as Android's NatBeamCrypto.derivePairSessionKey and offline_index.html.
 */
export async function derivePairSessionKey(
  roomCode: string,
  sharedX32: Uint8Array,
  pubA: string,
  pubB: string,
): Promise<CryptoKey> {
  const [lo, hi] = [pubA, pubB].sort();
  const saltInput = TEXT_ENCODER.encode(`NATBeam-legacy-room-salt-v2|${roomCode.trim().toUpperCase()}|${lo}|${hi}`);
  const salt = await getSubtle().digest('SHA-256', saltInput as BufferSource);
  const ikm = await getSubtle().importKey('raw', sharedX32 as BufferSource, 'HKDF', false, ['deriveBits']);
  const info = TEXT_ENCODER.encode('NATBeam/legacy-pair-session-key-v2');
  const keyBytes = await getSubtle().deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info: info as BufferSource },
    ikm,
    256,
  );
  return getSubtle().importKey(
    'raw', keyBytes, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

