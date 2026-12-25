import {
  SAS_WORDS,
  fromBase64Url,
  getRandomBytes,
  toBase64Url,
  toLatin1BinaryString,
} from './protocol';
import {
  DIR_I2R,
  DIR_R2I,
  ReplayWindow,
  SeqCounter,
  buildCtrlAad,
  buildDataAad,
  buildDirectionalIv,
  clearBytes,
  packBinaryChunkV3,
  unpackBinaryChunkV3,
  type DirectionCode,
  type HandshakeRole,
  type SessionKeyScheduleRaw,
} from './protocolV3';
import type { ControlEnvelope, ControlMessage, V3ControlEnvelope } from './types';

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
    false,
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

export interface V3SessionContext {
  role: HandshakeRole;
  sessionId: Uint8Array;
  sendDir: DirectionCode;
  recvDir: DirectionCode;
  sendCtrlKey: CryptoKey;
  recvCtrlKey: CryptoKey;
  sendDataKey: CryptoKey;
  recvDataKey: CryptoKey;
  sendCtrlSalt: Uint8Array;
  recvCtrlSalt: Uint8Array;
  sendDataSalt: Uint8Array;
  recvDataSalt: Uint8Array;
  sendCtrlSeq: SeqCounter;
  sendDataSeq: SeqCounter;
  recvCtrlReplay: ReplayWindow;
  recvDataReplay: ReplayWindow;
}

async function importRawAesNonExtractable(raw: Uint8Array, usage: KeyUsage[]): Promise<CryptoKey> {
  return getSubtle().importKey(
    'raw',
    raw as BufferSource,
    { name: 'AES-GCM', length: 256 },
    false,
    usage,
  );
}

/**
 * Instantiates a Protocol v3 directional session context with independent non-extractable
 * Web Crypto keys, salts, monotonic send counters, and 256-slot receive replay windows.
 * Zeroes raw HKDF key buffers immediately after import.
 */
export async function createV3SessionContext(
  role: HandshakeRole,
  sessionId: Uint8Array,
  raw: SessionKeyScheduleRaw,
): Promise<V3SessionContext> {
  const isInit = role === 'initiator';
  const sendCtrlRaw = isInit ? raw.i2rCtrlKey : raw.r2iCtrlKey;
  const recvCtrlRaw = isInit ? raw.r2iCtrlKey : raw.i2rCtrlKey;
  const sendDataRaw = isInit ? raw.i2rDataKey : raw.r2iDataKey;
  const recvDataRaw = isInit ? raw.r2iDataKey : raw.i2rDataKey;

  const [sendCtrlKey, recvCtrlKey, sendDataKey, recvDataKey] = await Promise.all([
    importRawAesNonExtractable(sendCtrlRaw, ['encrypt']),
    importRawAesNonExtractable(recvCtrlRaw, ['decrypt']),
    importRawAesNonExtractable(sendDataRaw, ['encrypt']),
    importRawAesNonExtractable(recvDataRaw, ['decrypt']),
  ]);

  const sendCtrlSalt = (isInit ? raw.i2rCtrlIvSalt : raw.r2iCtrlIvSalt).slice();
  const recvCtrlSalt = (isInit ? raw.r2iCtrlIvSalt : raw.i2rCtrlIvSalt).slice();
  const sendDataSalt = (isInit ? raw.i2rDataIvSalt : raw.r2iDataIvSalt).slice();
  const recvDataSalt = (isInit ? raw.r2iDataIvSalt : raw.i2rDataIvSalt).slice();

  clearBytes(raw.i2rCtrlKey);
  clearBytes(raw.r2iCtrlKey);
  clearBytes(raw.i2rDataKey);
  clearBytes(raw.r2iDataKey);

  return {
    role,
    sessionId: sessionId.slice(),
    sendDir: isInit ? DIR_I2R : DIR_R2I,
    recvDir: isInit ? DIR_R2I : DIR_I2R,
    sendCtrlKey,
    recvCtrlKey,
    sendDataKey,
    recvDataKey,
    sendCtrlSalt,
    recvCtrlSalt,
    sendDataSalt,
    recvDataSalt,
    sendCtrlSeq: new SeqCounter(),
    sendDataSeq: new SeqCounter(),
    recvCtrlReplay: new ReplayWindow(),
    recvDataReplay: new ReplayWindow(),
  };
}

export function destroyV3SessionContext(ctx: V3SessionContext): void {
  clearBytes(ctx.sessionId);
  clearBytes(ctx.sendCtrlSalt);
  clearBytes(ctx.recvCtrlSalt);
  clearBytes(ctx.sendDataSalt);
  clearBytes(ctx.recvDataSalt);
  ctx.recvCtrlReplay.reset();
  ctx.recvDataReplay.reset();
}

export async function encryptControlV3(
  ctx: V3SessionContext,
  message: ControlMessage,
): Promise<V3ControlEnvelope> {
  const seq = ctx.sendCtrlSeq.allocate();
  const iv = buildDirectionalIv(ctx.sendCtrlSalt, seq);
  const aad = buildCtrlAad(ctx.sessionId, ctx.sendDir, seq);
  const plain = TEXT_ENCODER.encode(JSON.stringify(message));
  const ct = await aesGcmEncrypt(ctx.sendCtrlKey, iv, plain, aad);
  return {
    _nb3: {
      s: seq,
      ct: toBase64Url(ct),
    },
  };
}

export async function decryptControlV3(
  ctx: V3SessionContext,
  envelope: V3ControlEnvelope,
): Promise<ControlMessage> {
  const seq = envelope?._nb3?.s;
  const ctB64 = envelope?._nb3?.ct;
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 0 || typeof ctB64 !== 'string') {
    throw new Error('Invalid v3 control envelope');
  }
  if (!ctx.recvCtrlReplay.canAccept(seq)) {
    throw new Error('Replayed or out-of-window v3 control message');
  }
  const iv = buildDirectionalIv(ctx.recvCtrlSalt, seq);
  const aad = buildCtrlAad(ctx.sessionId, ctx.recvDir, seq);
  const plain = await aesGcmDecrypt(ctx.recvCtrlKey, iv, fromBase64Url(ctB64), aad);
  // Advance replay window ONLY after AES-GCM tag verification passes.
  if (!ctx.recvCtrlReplay.markAccepted(seq)) {
    throw new Error('Duplicate v3 control sequence');
  }
  return JSON.parse(TEXT_DECODER.decode(plain)) as ControlMessage;
}

export async function encryptChunkV3(
  ctx: V3SessionContext,
  transferId: string,
  chunkIndex: number,
  plain: Uint8Array,
): Promise<Uint8Array> {
  const seq = ctx.sendDataSeq.allocate();
  const iv = buildDirectionalIv(ctx.sendDataSalt, seq);
  const aad = buildDataAad(ctx.sessionId, ctx.sendDir, seq, transferId, chunkIndex);
  const ct = await aesGcmEncrypt(ctx.sendDataKey, iv, plain, aad);
  return packBinaryChunkV3(transferId, chunkIndex, seq, ct);
}

export async function decryptChunkV3(
  ctx: V3SessionContext,
  packet: Uint8Array,
): Promise<{ id: string; idx: number; plain: Uint8Array }> {
  const unpacked = unpackBinaryChunkV3(packet);
  if (!ctx.recvDataReplay.canAccept(unpacked.seq)) {
    throw new Error('Replayed or out-of-window v3 chunk');
  }
  const iv = buildDirectionalIv(ctx.recvDataSalt, unpacked.seq);
  const aad = buildDataAad(ctx.sessionId, ctx.recvDir, unpacked.seq, unpacked.id, unpacked.idx);
  const plain = await aesGcmDecrypt(ctx.recvDataKey, iv, unpacked.ct, aad);
  if (!ctx.recvDataReplay.markAccepted(unpacked.seq)) {
    throw new Error('Duplicate v3 chunk sequence');
  }
  return { id: unpacked.id, idx: unpacked.idx, plain };
}


