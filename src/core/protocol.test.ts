import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_WEB_BASE_URL,
  ROOM_ALPHABET,
  buildInviteUrl,
  canProcessBinaryChunk,
  canProcessControlMessage,
  canonicalHostPayload,
  canonicalizeWssUrl,
  chunkAadBytes,
  computeChunkSize,
  computeHostFingerprintB64u,
  decodeDirectSignal,
  encodeDirectSignal,
  generateOfferId,
  generatePeerId,
  generateRoomCode,
  isPrivateLanHttpUrl,
  isValidRoomCode,
  mergeTrackers,
  packBinaryChunk,
  parseInviteInput,
  resolveHostTieBreaker,
  sanitizeFileName,
  shouldReplaceDuplicatePeer,
  sortTrackersByStatusAndLatency,
  unpackBinaryChunk,
  validateFileOffer,
} from './protocol';
import {
  aesGcmDecrypt,
  aesGcmEncrypt,
  computePairwiseSasWords,
  computeSasWords,
  decryptControlMessage,
  deriveEcdhSharedX32,
  deriveInfoHashRaw,
  derivePairSessionKey,
  generateEcdhKeypair,
  generateIdentityKeypair,
  generateRoomKeyB64u,
  importAes256Key,
  sha256Hex,
  signPayloadBytes,
  verifyPayloadBytes,
} from './crypto';
import { Sha256, sha256Hex as syncSha256Hex } from './sha256';
import { describeDownloadActions, sanitizeDownloadName, shouldRecommendDiskStreaming } from './downloads';

test('room code matches XXXX-XXXX format and excludes ambiguous characters', () => {
  for (let i = 0; i < 20; i++) {
    const code = generateRoomCode();
    assert.equal(isValidRoomCode(code), true, `Expected valid code: ${code}`);
    assert.equal(code.length, 9);
    assert.equal(code[4], '-');
    for (const ch of code.replace('-', '')) {
      assert.equal(ROOM_ALPHABET.includes(ch), true);
      assert.equal('01IO'.includes(ch), false);
    }
  }
});

test('peer ID uses -NB0001- prefix and 20-byte length', () => {
  const peerId = generatePeerId();
  assert.equal(peerId.startsWith('-NB0001-'), true);
  assert.equal(peerId.length, 20);
  assert.match(peerId.slice(8), /^[A-Za-z0-9]{12}$/);
});

test('invite URL builder emits compact #hf= fingerprint and parses both &hf= and legacy &h=', () => {
  const key = generateRoomKeyB64u();
  const hostPub = 'BK4F2aznO7oCOlf_Bui903TYTFsmNPAHSicJ_gjmnsWBl_F_uhuVTtgwRUZuYxHFvoVAx12DsFVCfUm8ONfLQe4';
  const expectedFp = computeHostFingerprintB64u(hostPub);
  assert.equal(expectedFp.length, 22);

  const url = buildInviteUrl(DEFAULT_WEB_BASE_URL, 'abcd-efgh', key, hostPub);
  assert.equal(
    url,
    `https://lmehdi.netlify.app/?room=ABCD-EFGH#k=${encodeURIComponent(key)}&hf=${encodeURIComponent(expectedFp)}`,
  );

  const parsed = parseInviteInput(url);
  assert.deepEqual(parsed, {
    room: 'ABCD-EFGH',
    key,
    hasKey: true,
    hostPub: null,
    hasHostPub: false,
    hostFp: expectedFp,
    hasHostFp: true,
  });

  // Legacy &h= full public key links still parse cleanly and derive matching hostFp
  const legacyUrl = `https://lmehdi.netlify.app/?room=ABCD-EFGH#k=${encodeURIComponent(key)}&h=${encodeURIComponent(hostPub)}`;
  const legacyParsed = parseInviteInput(legacyUrl);
  assert.deepEqual(legacyParsed, {
    room: 'ABCD-EFGH',
    key,
    hasKey: true,
    hostPub,
    hasHostPub: true,
    hostFp: expectedFp,
    hasHostFp: true,
  });

  const bareParsed = parseInviteInput('xy23-45ab');
  assert.deepEqual(bareParsed, {
    room: 'XY23-45AB',
    key: null,
    hasKey: false,
    hostPub: null,
    hasHostPub: false,
    hostFp: null,
    hasHostFp: false,
  });

  assert.equal(isPrivateLanHttpUrl('http://192.168.43.1:45457/'), 'http://192.168.43.1:45457/');
  assert.equal(isPrivateLanHttpUrl('http://10.0.0.2:45457/?room=ABCD-2345'), 'http://10.0.0.2:45457/?room=ABCD-2345');
  assert.equal(isPrivateLanHttpUrl('https://evil.example.com/'), null);
});

test('AES-256-GCM encrypt/decrypt round-trip, AAD binding, and tamper rejection', async () => {
  const keyRaw = generateRoomKeyB64u();
  const key = await importAes256Key(keyRaw);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode('NATBeam direct transfer payload');

  const aad = chunkAadBytes('xfer-7', 4);
  const ct = await aesGcmEncrypt(key, iv, plaintext, aad);
  assert.equal(ct.byteLength, plaintext.byteLength + 16);

  const decrypted = await aesGcmDecrypt(key, iv, ct, aad);
  assert.deepEqual(decrypted, plaintext);

  await assert.rejects(() => aesGcmDecrypt(key, iv, ct, chunkAadBytes('xfer-7', 5)));
  await assert.rejects(() => aesGcmDecrypt(key, iv, ct, chunkAadBytes('xfer-8', 4)));

  const tampered = ct.slice();
  tampered[tampered.byteLength - 1] ^= 0x01;
  await assert.rejects(() => aesGcmDecrypt(key, iv, tampered, aad));

  const wrongKey = await importAes256Key(generateRoomKeyB64u());
  await assert.rejects(() => aesGcmDecrypt(wrongKey, iv, ct, aad));
});

test('ECDSA P-256 identity signatures and pairwise SAS words', async () => {
  const host = await generateIdentityKeypair();
  const guest = await generateIdentityKeypair();
  const attacker = await generateIdentityKeypair();
  const payload = canonicalHostPayload('host:approved', 'ABCD-2345', host.pubB64u, 'guest-1', 1, 1700000000000);
  const sig = await signPayloadBytes(host.privateKey, payload);
  assert.equal(await verifyPayloadBytes(host.pubB64u, payload, sig), true);
  assert.equal(await verifyPayloadBytes(attacker.pubB64u, payload, sig), false);
  const wrongTarget = canonicalHostPayload('host:approved', 'ABCD-2345', host.pubB64u, 'guest-2', 1, 1700000000000);
  assert.equal(await verifyPayloadBytes(host.pubB64u, wrongTarget, sig), false);

  const sasA = await computePairwiseSasWords('ABCD-2345', host.pubB64u, guest.pubB64u);
  const sasB = await computePairwiseSasWords('ABCD-2345', guest.pubB64u, host.pubB64u);
  const sasC = await computePairwiseSasWords('ABCD-2345', host.pubB64u, attacker.pubB64u);
  assert.deepEqual(sasA, sasB);
  assert.notDeepEqual(sasA, sasC);
});

test('encrypted control message envelope matches _wt format', async () => {
  const key = await importAes256Key(generateRoomKeyB64u());
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const msg = {
    kind: 'note' as const,
    id: 'n-1',
    senderName: 'Android Phone',
    text: 'hello peer',
    sentAt: 1700000000000,
  };
  const ct = await aesGcmEncrypt(key, iv, new TextEncoder().encode(JSON.stringify(msg)));
  const env = {
    _wt: {
      iv: Buffer.from(iv).toString('base64url'),
      ct: Buffer.from(ct).toString('base64url'),
    },
  };
  const decoded = await decryptControlMessage(key, env);
  assert.deepEqual(decoded, msg);
});

test('SHA-1 info_hash produces exact 20 bytes derived from room code', async () => {
  const h1 = await deriveInfoHashRaw('abcd-2345');
  const h2 = await deriveInfoHashRaw('ABCD-2345');
  const h3 = await deriveInfoHashRaw('WXYZ-6789');
  assert.equal(h1.byteLength, 20);
  assert.deepEqual(h1, h2);
  assert.notDeepEqual(h1, h3);
});

test('SAS verification words are deterministic for room + key pair', async () => {
  const key = generateRoomKeyB64u();
  const w1 = await computeSasWords('ABCD-2345', key);
  const w2 = await computeSasWords('abcd-2345', key);
  const w3 = await computeSasWords('ABCD-2345', generateRoomKeyB64u());
  assert.equal(w1.length, 4);
  assert.deepEqual(w1, w2);
  assert.notDeepEqual(w1.slice(0, 2), w3.slice(0, 2));
});

test('binary chunk frame pack/unpack preserves transfer ID, index, IV, and ciphertext', () => {
  const iv = new Uint8Array(12).fill(7);
  const ct = new Uint8Array(40).fill(9);
  const packet = packBinaryChunk('xfer-12345', 42, iv, ct);
  const unpacked = unpackBinaryChunk(packet);
  assert.equal(unpacked.id, 'xfer-12345');
  assert.equal(unpacked.idx, 42);
  assert.deepEqual(unpacked.iv, iv);
  assert.deepEqual(unpacked.ct, ct);
  assert.throws(() => unpackBinaryChunk(new Uint8Array(5)));
});

test('adaptive chunk size picks 192 KB on large SCTP and safe <= 64 KB fallback', () => {
  assert.equal(computeChunkSize(262144), 192 * 1024);
  assert.equal(computeChunkSize(65536), 64 * 1024 - 256);
  assert.equal(computeChunkSize(undefined), 64 * 1024 - 256);
});

test('NB1/NB2 direct handshake compression round-trips room, key, hostPub, and guestPub', () => {
  const sampleSdp = 'v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\ns=-\r\na=ice-ufrag:abcd\r\n'.repeat(4);
  const key = generateRoomKeyB64u();
  const offerZ = encodeDirectSignal('NB1', sampleSdp, { room: 'abcd-2345', key, hostPub: 'host-pub-1' });
  assert.equal(offerZ.startsWith('NB1:z:'), true);
  assert.deepEqual(decodeDirectSignal(offerZ), {
    kind: 'NB1',
    sdp: sampleSdp,
    room: 'ABCD-2345',
    key,
    hostPub: 'host-pub-1',
    guestPub: null,
  });

  const answerR = encodeDirectSignal('NB2', sampleSdp, { guestPub: 'guest-pub-1' }, true);
  assert.equal(answerR.startsWith('NB2:r:'), true);
  assert.deepEqual(decodeDirectSignal(answerR), {
    kind: 'NB2',
    sdp: sampleSdp,
    room: null,
    key: null,
    hostPub: null,
    guestPub: 'guest-pub-1',
  });

  assert.equal(decodeDirectSignal('INVALID:token'), null);
});

test('deterministic Host tie-breaker never promotes two guests to Host', () => {
  assert.equal(
    resolveHostTieBreaker(
      { isHost: true, createdAt: 100, instanceId: 'bbb' },
      { isHost: true, createdAt: 200, instanceId: 'aaa' },
    ),
    true,
  );
  assert.equal(
    resolveHostTieBreaker(
      { isHost: true, createdAt: 100, instanceId: 'aaa' },
      { isHost: true, createdAt: 100, instanceId: 'bbb' },
    ),
    true,
  );
  assert.equal(
    resolveHostTieBreaker(
      { isHost: true, createdAt: 100, instanceId: 'bbb' },
      { isHost: true, createdAt: 100, instanceId: 'aaa' },
    ),
    false,
  );
  assert.equal(
    resolveHostTieBreaker(
      { isHost: false, createdAt: 50, instanceId: 'aaa' },
      { isHost: false, createdAt: 200, instanceId: 'zzz' },
    ),
    false,
  );
});

test('strict admission gate blocks all content until verified AND approved', () => {
  for (const kind of ['note', 'file:offer', 'file:done', 'file:cancel', 'file:verified']) {
    assert.equal(canProcessControlMessage('pending', false, kind), false);
    assert.equal(canProcessControlMessage('pending', true, kind), false);
    assert.equal(canProcessControlMessage('approved', false, kind), false);
    assert.equal(canProcessControlMessage('approved', true, kind), true);
  }
  assert.equal(canProcessControlMessage('pending', false, 'hello'), true);
  assert.equal(canProcessControlMessage('pending', true, 'host:approved'), true);
  assert.equal(canProcessControlMessage('pending', true, 'host:kicked'), true);
  assert.equal(canProcessBinaryChunk('pending', true), false);
  assert.equal(canProcessBinaryChunk('approved', false), false);
  assert.equal(canProcessBinaryChunk('approved', true), true);
});

test('tracker URLs canonicalize wss:// only, deduplicate, cap at 5, and sort by latency', () => {
  assert.equal(canonicalizeWssUrl('ws://insecure.example.com'), null);
  assert.equal(canonicalizeWssUrl('https://not-a-ws.example.com'), null);
  assert.equal(
    canonicalizeWssUrl('wss://Tracker.Example.COM:443/announce/'),
    'wss://tracker.example.com/announce',
  );
  const merged = mergeTrackers(
    ['wss://custom.one/', 'wss://custom.one', 'ws://ignored.test'],
    ['wss://feed.one', 'wss://feed.two', 'wss://feed.three', 'wss://feed.four'],
  );
  assert.equal(merged.length, 5);
  assert.equal(merged[0], 'wss://custom.one');

  const sorted = sortTrackersByStatusAndLatency(
    ['wss://slow', 'wss://fast', 'wss://connecting'],
    new Map([
      ['wss://slow', 'connected'],
      ['wss://fast', 'connected'],
      ['wss://connecting', 'connecting'],
    ]),
    new Map([
      ['wss://slow', 420],
      ['wss://fast', 55],
      ['wss://connecting', 10],
    ]),
  );
  assert.deepEqual(sorted, ['wss://fast', 'wss://slow', 'wss://connecting']);
});

test('filename sanitization removes path separators and SHA-256 produces 64 hex chars', async () => {
  assert.equal(sanitizeFileName('../../evil:name?.pdf'), '.._.._evil_name_.pdf');
  const digest = await sha256Hex(new TextEncoder().encode('natbeam'));
  assert.equal(digest.length, 64);
  assert.match(digest, /^[0-9a-f]{64}$/);
});

test('generateOfferId emits 20 printable ASCII chars safe for cross-platform signaling', () => {
  const oid = generateOfferId();
  assert.equal(oid.length, 20);
  assert.match(oid, /^[A-Za-z0-9]{20}$/);
});

test('shouldReplaceDuplicatePeer picks the exact same winner from both PC and Phone perspectives', () => {
  const pcOffer = { approved: false, isDirect: false, initiatorId: 'pc-aaa', offerId: 'o1' };
  const phoneOffer = { approved: false, isDirect: false, initiatorId: 'ph-bbb', offerId: 'o2' };

  // Regardless of arrival order, pcOffer (smaller initiatorId) always wins on BOTH devices.
  assert.equal(shouldReplaceDuplicatePeer(phoneOffer, pcOffer), true);
  assert.equal(shouldReplaceDuplicatePeer(pcOffer, phoneOffer), false);

  // Already approved channel ALWAYS beats an unapproved duplicate (even direct LAN).
  const approvedWebRtc = { approved: true, isDirect: false, initiatorId: 'ph-bbb', offerId: 'o9' };
  const pendingDirect = { approved: false, isDirect: true, initiatorId: 'pc-aaa', offerId: 'o0' };
  assert.equal(shouldReplaceDuplicatePeer(approvedWebRtc, pendingDirect), false);
  assert.equal(shouldReplaceDuplicatePeer(pendingDirect, approvedWebRtc), true);

  // Direct LAN beats WebRTC when neither is approved yet.
  assert.equal(shouldReplaceDuplicatePeer(pcOffer, pendingDirect), true);
  assert.equal(shouldReplaceDuplicatePeer(pendingDirect, pcOffer), false);

  // Same initiator: smaller offerId wins deterministically.
  const pcOffer2 = { approved: false, isDirect: false, initiatorId: 'pc-aaa', offerId: 'o9' };
  assert.equal(shouldReplaceDuplicatePeer(pcOffer2, pcOffer), true);
  assert.equal(shouldReplaceDuplicatePeer(pcOffer, pcOffer2), false);

  // Exact tie keeps existing.
  assert.equal(shouldReplaceDuplicatePeer(pcOffer, pcOffer), false);
});

test('incremental pure-JS Sha256 matches WebCrypto digest across empty, single, and chunked inputs', async () => {
  const vectors = [
    new Uint8Array(0),
    new TextEncoder().encode('abc'),
    new TextEncoder().encode('natbeam-incremental-sha256-test-payload!'.repeat(300)),
  ];
  for (const data of vectors) {
    const subtleHex = await sha256Hex(data);
    assert.equal(syncSha256Hex(data), subtleHex);

    const inc = new Sha256();
    for (let i = 0; i < data.length; i += 37) {
      inc.update(data.subarray(i, Math.min(data.length, i + 37)));
    }
    assert.equal(inc.digestHex(), subtleHex);
  }
});

test('validateFileOffer enforces size/chunkSize/totalChunks consistency and bounds', () => {
  assert.equal(validateFileOffer(0, 65536, 0), true);
  assert.equal(validateFileOffer(65536, 65536, 1), true);
  assert.equal(validateFileOffer(65537, 65536, 2), true);
  assert.equal(validateFileOffer(-1, 65536, 0), false);
  assert.equal(validateFileOffer(100, 0, 1), false);
  assert.equal(validateFileOffer(100, 65536, 9999999), false);
  assert.equal(validateFileOffer(100, 65536, 2), false);
});

test('download lifecycle action descriptors avoid redundant buttons', () => {
  assert.deepEqual(
    describeDownloadActions({ direction: 'in', status: 'done', downloadState: 'pending', hasBlob: true, verified: true }),
    { primaryAction: 'save', showFreeRam: false, showDiscard: true, statusNote: 'Ready to save · SHA-256 verified' },
  );
  assert.deepEqual(
    describeDownloadActions({ direction: 'in', status: 'done', downloadState: 'downloaded', hasBlob: true, verified: true }),
    { primaryAction: 'save_again', showFreeRam: true, showDiscard: false, statusNote: 'Downloaded · SHA-256 verified' },
  );
  assert.deepEqual(
    describeDownloadActions({ direction: 'in', status: 'done', downloadState: 'released', hasBlob: false, verified: true }),
    { primaryAction: 'none', showFreeRam: false, showDiscard: false, statusNote: 'Downloaded · SHA-256 verified' },
  );
  assert.deepEqual(
    describeDownloadActions({ direction: 'in', status: 'done', downloadState: 'saved_to_disk', hasBlob: false, verified: true }),
    { primaryAction: 'none', showFreeRam: false, showDiscard: false, statusNote: 'Saved to disk · SHA-256 verified' },
  );
  assert.equal(sanitizeDownloadName('../evil/file:name?.bin'), '_evil_file_name_.bin');
  assert.equal(shouldRecommendDiskStreaming(512 * 1024 * 1024), true);
  assert.equal(shouldRecommendDiskStreaming(1024), false);
});

test('ECDH P-256 ephemeral agreement derives identical forward-secret session keys on both peers', async () => {
  const a = await generateEcdhKeypair();
  const b = await generateEcdhKeypair();
  const sharedA = await deriveEcdhSharedX32(a.privateKey, b.pubB64u);
  const sharedB = await deriveEcdhSharedX32(b.privateKey, a.pubB64u);
  assert.deepEqual(sharedA, sharedB);
  assert.equal(sharedA.byteLength, 32);

  const keyA = await derivePairSessionKey('abcd-2345', sharedA, a.pubB64u, b.pubB64u);
  const keyB = await derivePairSessionKey('ABCD-2345', sharedB, b.pubB64u, a.pubB64u);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const msg = new TextEncoder().encode('forward-secret chunk');
  const ct = await aesGcmEncrypt(keyA, iv, msg);
  const pt = await aesGcmDecrypt(keyB, iv, ct);
  assert.deepEqual(pt, msg);
});

