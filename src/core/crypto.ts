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
    true,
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
    true,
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
): Promise<ControlEnvelope> {
  const iv = getRandomBytes(12);
  const plain = TEXT_ENCODER.encode(JSON.stringify(message));
  const ct = await aesGcmEncrypt(key, iv, plain);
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
): Promise<ControlMessage> {
  if (!envelope?._wt?.iv || !envelope?._wt?.ct) {
    throw new Error('Invalid encrypted control envelope');
  }
  const iv = fromBase64Url(envelope._wt.iv);
  const ct = fromBase64Url(envelope._wt.ct);
  const plain = await aesGcmDecrypt(key, iv, ct);
  return JSON.parse(TEXT_DECODER.decode(plain)) as ControlMessage;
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
  const input = TEXT_ENCODER.encode(
    `natbeam-pair-key-v2|${roomCode.trim().toUpperCase()}|${toBase64Url(sharedX32)}|${lo}|${hi}`,
  );
  const keyBytes = new Uint8Array(await getSubtle().digest('SHA-256', input as BufferSource));
  return getSubtle().importKey(
    'raw',
    keyBytes as BufferSource,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

