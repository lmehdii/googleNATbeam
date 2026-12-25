import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DIR_I2R,
  DIR_R2I,
  PROTOCOL_V3_FRAME_MAGIC,
  REPLAY_WINDOW_SIZE,
  ReplayWindow,
  SAS_WORDS_256,
  SeqCounter,
  buildCtrlAad,
  buildDataAad,
  buildDirectionalIv,
  buildHandshakeTranscript,
  buildSignaturePayload,
  canProcessV3Control,
  compareRoleOrder,
  computeKeyConfirmMac,
  computeSessionIdV3,
  computeTranscriptHash,
  deriveSasV3,
  deriveSessionKeySchedule,
  encodeCanonicalBytes,
  hkdfExpand,
  hkdfExtract,
  hkdfSha256,
  hmacSha256,
  packBinaryChunkV3,
  unpackBinaryChunkV3,
  validateUncompressedP256Point,
} from './protocolV3';

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

test('SAS_WORDS_256 has exactly 256 unique lowercase ASCII words', () => {
  assert.equal(SAS_WORDS_256.length, 256);
  assert.equal(new Set(SAS_WORDS_256).size, 256);
  for (const w of SAS_WORDS_256) {
    assert.match(w, /^[a-z]{3,8}$/);
  }
});

test('RFC 4231 Test Case 2 HMAC-SHA256 matches official expected digest', () => {
  const key = new TextEncoder().encode('Jefe');
  const data = new TextEncoder().encode('what do ya want for nothing?');
  assert.equal(
    bytesToHex(hmacSha256(key, data)),
    '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
  );
});

test('RFC 5869 Test Case 1 HKDF-SHA256 matches official PRK and OKM vectors', () => {
  const ikm = hexToBytes('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b');
  const salt = hexToBytes('000102030405060708090a0b0c');
  const info = hexToBytes('f0f1f2f3f4f5f6f7f8f9');
  const prk = hkdfExtract(salt, ikm);
  assert.equal(
    bytesToHex(prk),
    '077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5',
  );
  const okm = hkdfExpand(prk, info, 42);
  assert.equal(
    bytesToHex(okm),
    '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
  );
  assert.deepEqual(hkdfSha256(ikm, salt, info, 42), okm);
});

test('RFC 5869 Test Case 3 HKDF-SHA256 with empty salt and info matches official vector', () => {
  const ikm = hexToBytes('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b');
  const prk = hkdfExtract(new Uint8Array(0), ikm);
  assert.equal(
    bytesToHex(prk),
    '19ef24a32c717b167f33a91d6f648bdf96596776afdb6377ac434c1c293ccb04',
  );
  const okm = hkdfExpand(prk, new Uint8Array(0), 42);
  assert.equal(
    bytesToHex(okm),
    '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8',
  );
});

test('NIST SP 800-38D AES-256-GCM Test Case 16 (with AAD) matches expected ciphertext and tag', async () => {
  const keyBytes = hexToBytes('feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308');
  const iv = hexToBytes('cafebabefacedbaddecaf888');
  const pt = hexToBytes(
    'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72' +
    '1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39',
  );
  const aad = hexToBytes('feedfacedeadbeeffeedfacedeadbeefabaddad2');
  const expectedCt =
    '522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa' +
    '8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662';
  const expectedTag = '76fc6ece0f4e1768cddf8853bb2d551b';

  const key = await crypto.subtle.importKey('raw', keyBytes as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const ctWithTag = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource, tagLength: 128 },
      key,
      pt as BufferSource,
    ),
  );
  assert.equal(bytesToHex(ctWithTag), expectedCt + expectedTag);
});

test('Canonical transcript binds every field, role, nonce, transport, and roomKey flag', () => {
  const pub = (fill: number) => {
    const p = new Uint8Array(65);
    p[0] = 0x04;
    p.fill(fill, 1);
    return p;
  };
  const nonceA = new Uint8Array(32).fill(0x11);
  const nonceB = new Uint8Array(32).fill(0x22);
  const sid = computeSessionIdV3('ABCD-2345', nonceA, nonceB);
  assert.equal(sid.byteLength, 16);

  const base = {
    roomCode: 'ABCD-2345',
    sessionId: sid,
    transport: 'webrtc' as const,
    initiatorInstanceId: 'inst-a',
    responderInstanceId: 'inst-b',
    initiatorIdPub: pub(0x01),
    responderIdPub: pub(0x02),
    initiatorEcdhPub: pub(0x03),
    responderEcdhPub: pub(0x04),
    initiatorNonce: nonceA,
    responderNonce: nonceB,
    initiatorIsHost: false,
    responderIsHost: true,
    hasRoomKey: true,
  };

  const baseHash = computeTranscriptHash(base);
  assert.equal(baseHash.byteLength, 32);
  assert.notEqual(bytesToHex(computeTranscriptHash({ ...base, transport: 'lan' })), bytesToHex(baseHash));
  assert.notEqual(bytesToHex(computeTranscriptHash({ ...base, hasRoomKey: false })), bytesToHex(baseHash));
  assert.notEqual(bytesToHex(computeTranscriptHash({ ...base, initiatorIsHost: true })), bytesToHex(baseHash));
  assert.notEqual(bytesToHex(computeTranscriptHash({ ...base, roomCode: 'WXYZ-6789' })), bytesToHex(baseHash));
  assert.notEqual(bytesToHex(computeTranscriptHash({ ...base, initiatorEcdhPub: pub(0x09) })), bytesToHex(baseHash));
  assert.notEqual(
    bytesToHex(buildSignaturePayload('initiator', baseHash)),
    bytesToHex(buildSignaturePayload('responder', baseHash)),
  );
  assert.ok(buildHandshakeTranscript(base).byteLength > 200);
  assert.equal(compareRoleOrder('alpha', 'beta'), 'initiator');
  assert.equal(compareRoleOrder('beta', 'alpha'), 'responder');
  assert.equal(validateUncompressedP256Point(new Uint8Array(65)), false);
  assert.equal(validateUncompressedP256Point(pub(0x05)), true);
});

test('HKDF key schedule produces distinct directional/purpose keys and deterministic SAS + confirmation MACs', () => {
  const shared = new Uint8Array(32).fill(0xaa);
  const roomKey = new Uint8Array(32).fill(0xbb);
  const tHash = new Uint8Array(32).fill(0xcc);

  const schedWithRk = deriveSessionKeySchedule(shared, tHash, roomKey);
  const schedNoRk = deriveSessionKeySchedule(shared, tHash, null);

  const keyHexes = [
    bytesToHex(schedWithRk.i2rCtrlKey),
    bytesToHex(schedWithRk.r2iCtrlKey),
    bytesToHex(schedWithRk.i2rDataKey),
    bytesToHex(schedWithRk.r2iDataKey),
    bytesToHex(schedWithRk.confirmInitKey),
    bytesToHex(schedWithRk.confirmRespKey),
    bytesToHex(schedWithRk.sasSecret),
  ];
  assert.equal(new Set(keyHexes).size, keyHexes.length);
  assert.notEqual(bytesToHex(schedWithRk.i2rCtrlKey), bytesToHex(schedNoRk.i2rCtrlKey));

  const macI = computeKeyConfirmMac('initiator', schedWithRk.confirmInitKey, tHash);
  const macR = computeKeyConfirmMac('responder', schedWithRk.confirmRespKey, tHash);
  assert.notEqual(bytesToHex(macI), bytesToHex(macR));

  const sas1 = deriveSasV3(schedWithRk.sasSecret, tHash);
  const sas2 = deriveSasV3(schedWithRk.sasSecret, tHash);
  const sasOther = deriveSasV3(schedNoRk.sasSecret, tHash);
  assert.deepEqual(sas1, sas2);
  assert.equal(sas1.words.length, 6);
  assert.match(sas1.code, /^\d{4}$/);
  assert.notEqual(sas1.display, sasOther.display);
});

test('Directional IV, AAD, binary v3 chunk framing, SeqCounter, and ReplayWindow enforce strict safety', () => {
  const salt = hexToBytes('01020304');
  assert.equal(bytesToHex(buildDirectionalIv(salt, 0)), '010203040000000000000000');
  assert.equal(bytesToHex(buildDirectionalIv(salt, 258)), '010203040000000000000102');

  const sid = new Uint8Array(16).fill(0x55);
  assert.notEqual(
    bytesToHex(buildCtrlAad(sid, DIR_I2R, 1)),
    bytesToHex(buildCtrlAad(sid, DIR_R2I, 1)),
  );
  assert.notEqual(
    bytesToHex(buildDataAad(sid, DIR_I2R, 1, 'tx-1', 0)),
    bytesToHex(buildDataAad(sid, DIR_I2R, 1, 'tx-1', 1)),
  );

  const fakeCt = new Uint8Array(40).fill(0x7e);
  const frame = packBinaryChunkV3('transfer-abc', 7, 42n, fakeCt);
  assert.equal(frame[0], PROTOCOL_V3_FRAME_MAGIC);
  const unpacked = unpackBinaryChunkV3(frame);
  assert.equal(unpacked.id, 'transfer-abc');
  assert.equal(unpacked.idx, 7);
  assert.equal(unpacked.seq, 42n);
  assert.deepEqual(unpacked.ct, fakeCt);

  const sc = new SeqCounter();
  assert.equal(sc.allocate(), 0);
  assert.equal(sc.allocate(), 1);

  const rw = new ReplayWindow(REPLAY_WINDOW_SIZE);
  assert.equal(rw.canAccept(5), true);
  // Simulating failed GCM auth: do NOT call markAccepted -> window must not advance.
  assert.equal(rw.canAccept(0), true);
  assert.equal(rw.markAccepted(10), true);
  assert.equal(rw.canAccept(10), false); // duplicate
  assert.equal(rw.markAccepted(3), true);   // out-of-order inside window
  assert.equal(rw.canAccept(3), false);  // duplicate out-of-order
  assert.equal(rw.markAccepted(300), true);
  assert.equal(rw.canAccept(10), false); // evicted (delta = 290 >= 256)
  assert.equal(rw.canAccept(45), true);  // delta = 255 < 256
  assert.equal(rw.canAccept(44), false); // delta = 256 >= 256

  assert.equal(canProcessV3Control('hs_init_sent', 'file:offer'), false);
  assert.equal(canProcessV3Control('hs_init_sent', 'hs:resp'), true);
  assert.equal(canProcessV3Control('awaiting_approval', 'file:offer'), false);
  assert.equal(canProcessV3Control('awaiting_approval', 'host:approved'), true);
  assert.equal(canProcessV3Control('ready', 'file:offer'), true);

  assert.ok(encodeCanonicalBytes('a', 'b').byteLength === 4 + 1 + 4 + 1);
});

test('End-to-end WebCrypto Protocol v3: mutual ECDSA+ECDH+HKDF+MAC+SAS, directional isolation, replay & tamper rejection', async () => {
  const {
    createV3SessionContext,
    decryptChunkV3,
    decryptControlV3,
    deriveEcdhSharedX32,
    destroyV3SessionContext,
    encryptChunkV3,
    encryptControlV3,
    generateEcdhKeypair,
    generateIdentityKeypair,
    signPayloadBytes,
    verifyPayloadBytes,
  } = await import('./crypto');
  const { fromBase64Url, toBase64Url } = await import('./protocol');

  const initId = await generateIdentityKeypair();
  const respId = await generateIdentityKeypair();
  const initEcdh = await generateEcdhKeypair();
  const respEcdh = await generateEcdhKeypair();
  const nI = crypto.getRandomValues(new Uint8Array(32));
  const nR = crypto.getRandomValues(new Uint8Array(32));
  const roomKey = crypto.getRandomValues(new Uint8Array(32));
  const sid = computeSessionIdV3('ABCD-2345', nI, nR);

  const tHash = computeTranscriptHash({
    roomCode: 'ABCD-2345',
    sessionId: sid,
    transport: 'webrtc',
    initiatorInstanceId: 'inst-a',
    responderInstanceId: 'inst-b',
    initiatorIdPub: fromBase64Url(initId.pubB64u),
    responderIdPub: fromBase64Url(respId.pubB64u),
    initiatorEcdhPub: fromBase64Url(initEcdh.pubB64u),
    responderEcdhPub: fromBase64Url(respEcdh.pubB64u),
    initiatorNonce: nI,
    responderNonce: nR,
    initiatorIsHost: false,
    responderIsHost: true,
    hasRoomKey: true,
  });

  const respSig = await signPayloadBytes(respId.privateKey, buildSignaturePayload('responder', tHash));
  const initSig = await signPayloadBytes(initId.privateKey, buildSignaturePayload('initiator', tHash));
  assert.equal(await verifyPayloadBytes(respId.pubB64u, buildSignaturePayload('responder', tHash), respSig), true);
  assert.equal(await verifyPayloadBytes(initId.pubB64u, buildSignaturePayload('initiator', tHash), initSig), true);
  assert.equal(await verifyPayloadBytes(initId.pubB64u, buildSignaturePayload('responder', tHash), initSig), false);

  const sharedI = await deriveEcdhSharedX32(initEcdh.privateKey, respEcdh.pubB64u);
  const sharedR = await deriveEcdhSharedX32(respEcdh.privateKey, initEcdh.pubB64u);
  assert.equal(toBase64Url(sharedI), toBase64Url(sharedR));

  const schedI = deriveSessionKeySchedule(sharedI, tHash, roomKey);
  const schedR = deriveSessionKeySchedule(sharedR, tHash, roomKey);
  assert.equal(
    deriveSasV3(schedI.sasSecret, tHash).display,
    deriveSasV3(schedR.sasSecret, tHash).display,
  );

  const ctxI = await createV3SessionContext('initiator', sid, schedI);
  const ctxR = await createV3SessionContext('responder', sid, schedR);

  // Control round-trip + replay rejection
  const env = await encryptControlV3(ctxI, { kind: 'ping', ts: 12345 });
  const msg = await decryptControlV3(ctxR, env);
  assert.deepEqual(msg, { kind: 'ping', ts: 12345 });
  await assert.rejects(() => decryptControlV3(ctxR, env), /Replayed|out-of-window/);

  // Direction confusion rejected (initiator cannot decrypt its own i2r message)
  await assert.rejects(() => decryptControlV3(ctxI, env));

  // Binary chunk round-trip + replay + tamper rejection
  const plain = crypto.getRandomValues(new Uint8Array(1024));
  const frame = await encryptChunkV3(ctxR, 'tx-99', 0, plain);
  const dec = await decryptChunkV3(ctxI, frame);
  assert.equal(dec.id, 'tx-99');
  assert.equal(dec.idx, 0);
  assert.deepEqual(dec.plain, plain);
  await assert.rejects(() => decryptChunkV3(ctxI, frame), /Replayed|out-of-window/);

  const tampered = frame.slice();
  tampered[tampered.length - 1] ^= 0xff;
  await assert.rejects(() => decryptChunkV3(ctxI, tampered));

  destroyV3SessionContext(ctxI);
  destroyV3SessionContext(ctxR);
});
