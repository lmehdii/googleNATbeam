import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aesGcmDecrypt,
  computePairwiseSasWords,
  decryptControlMessage,
  encryptControlMessage,
  importAes256Key,
  verifyPayloadBytes,
} from './crypto';
import {
  canProcessControlMessage,
  canonicalHostPayload,
  chunkAadBytes,
  computeChunkSize,
  fromBase64Url,
  unpackBinaryChunk,
} from './protocol';
import type { ControlEnvelope, ControlMessage } from './types';

// Exact deterministic fixtures shared with app/src/test/java/com/natbeam/app/NatBeamInteropTest.kt
const TEST_KEY_B64U = 'DRQbIikwNz5FTFNaYWhvdn2Ei5KZoKeutbzDytHY3-Y';
const HOST_PUB_B64U = 'BK4F2aznO7oCOlf_Bui903TYTFsmNPAHSicJ_gjmnsWBl_F_uhuVTtgwRUZuYxHFvoVAx12DsFVCfUm8ONfLQe4';
const GUEST_PUB_B64U = 'BAiqogWGPboSNdk1AkrtkXSqg8o7i0QWpn6ccH9g3oaWZmJTp_JevFQjtf5T7eVpf40rPSwzHt1co_ea4gLKKTY';

const HELLO_ENV =
  '{"_wt":{"iv":"AQQHCg0QExYZHB8i","ct":"WqF41_4hdMva_4VCQ-NxUv4T4kb9HBsmHxxskNRVVGeNLYL0r3oj9o_1RVYH5B9Oe-BsfAh3S91Crzbb6uhN-ruTwTZKZV5_ETBJkxYt60rI6Z86DrELMcZGF1Frbdmcf8mNxYns06zHjT0juI8lJP4lH2ITvglOc_J6Vyu5SQ4c-xAPVwunjT2igd7meKwRkIYC7c07JH1IHd3riZSxDlnlwkGrtf6cSs2BjZ2hUoA4vXJxlAGFSPfvSWvWaAALhLyK22kVdfObDT0ENPPRI_ylxydSZ6qLR58tUMybIRQ3lcHtH_IaEq5C9MPbmPQaR9ae9aLy2OR5TG6z78IwbMa_mUzfAb6ND2PVk7pSVHQ"}}';

const APPROVED_ENV =
  '{"_wt":{"iv":"Cw4RFBcaHSAjJiks","ct":"vbFS8P_Ot2_58P9khbhDAhkaEaT_I9r7OsdaU6Erir0D1B6VuZcID9Yfe1wUGS9vKLZY8Wm5ualGeRhNVZvbFvv6uRmrk_kM_m53ANZEpL_btfZ5GKOmxr5a14BFfGo7d7EK_t4ehIvJdS14GvkGx4gBZ7ona22pGkl3MEan8paDLPNsvw6PIL-XVWC0cIgFU1V7GRC159NBXT-DV9OOggD5SD8U4o-1kdulvKDF5mQ5ie_1PvDmhwUt9a0iUQhm-6nA7hJjzH3NUQrnxTrD_ojFhuRhEdu5n8eHJoz8FA2D-6m6jn-LK60WL5BI0f8WXWtT5NP7rr4G3iHLEy3nUXdWENuZjs13geWp-e1Ln22aOhtgicyr4K9Q1eBAsL6Dph1Kb2T8lXT51rKvW9DFDuEOFxeTV1CRrJ8d4hc4xysC1CPM5SuIKVtShdD74-X6MDADi8ejbWpq1N6Ko4G-fELi8Gw3DwWeePV9wy7s4GcsYfvM2nuUsMYp4txN0KTP2VCUzG3JGm8CF8NDvNmjChs"}}';

const NOTE_ENV =
  '{"_wt":{"iv":"FRgbHiEkJyotMDM2","ct":"QdbHXQT7aR9iiRGUbSHQectcMALzoHl85t-_zJJjW-grGz0qRbknkIiS0e6oEc54i9DAtdpLi42t7fM3JL5Qm2p_gEWMDvil2Yw0RvPSFA7tSA0Kgggvs2lh1oTbFUHSepW8_Tr9ajXFF1IDKqCd3QCMNzLnHFHYCx_0NzNuU5Qm"}}';

const OFFER_ENV =
  '{"_wt":{"iv":"HyIlKCsuMTQ3Oj1A","ct":"ZC1bgx__bQq_Jrk2os9ZnT7KRdGXfo0Iu2mLMG2aY0RxvqzwrHTYcaJov3QatDc57fmos_28EnzGJsuOq8OgnBEDQta7vvUwSTw82qFJPzasKytdlEECCNIbpbXVdOc32lawBi0O8F4MImneNorr6vwBXl8bHuyWSWXBckGcDVj_m4N161FIX8C_u-GsYtiTxBD5VpI8ozgO3MROdrChy02V4rEHh67UbzUgxrgLuhxyVdJAAsOoO9LnS6pjLtwwkYX4mlIvKA"}}';

const DONE_ENV =
  '{"_wt":{"iv":"KSwvMjU4Oz5BREdK","ct":"275d1tXDeui_PXTplTsST5mpMMId71wjuIJBVtaVlwS91HHgmvTyAEpdsG4biAIOjUGqEXshKw60lXtm03i4_gry1bpsaRhokeDuXHpuONgC73dMbHFtbUTI0hU4hi3sfxdX__8h802r7rCxBlPfcE-1hYV8C4WAo5LqSon5LcG96TFXeAA"}}';

const VERIFIED_ENV =
  '{"_wt":{"iv":"MzY5PD9CRUhLTlFU","ct":"r0M4m2v4ftgECmCs_Jleq2QYlK25FXzeAigdewSAoo4YdI1f6Di9rSwOgIlkqJzhQ_5EBUDDVktQ-N-9ajn3cWKxzd19i2q8hhNOMYagfQfLfZPds4m2FAPLbujJeQ"}}';

const CHUNK_PACKET_B64U =
  'DnhmZXItaW50ZXJvcC0xAAAAAlpbXF1eX2BhYmNkZV1ieCGZ-oyRFgLLX-jTQeRNpgN8H6C3LicGky8NCod0n6oKfEgPjin_GbSLizGaIyXw-QHH62FRoEh2vPcYPQ';

const CHUNK_PLAIN_TEXT = 'NATBeam cross-platform binary chunk 0123456789!';

test('browser decrypts shared deterministic WebCrypto _wt control envelopes and verifies ECDSA host approval', async () => {
  const key = await importAes256Key(TEST_KEY_B64U);

  const hello = await decryptControlMessage(key, JSON.parse(HELLO_ENV) as ControlEnvelope);
  assert.equal(hello.kind, 'hello');
  if (hello.kind === 'hello') {
    assert.equal(hello.pub, HOST_PUB_B64U);
  }
  assert.equal(canProcessControlMessage('pending', false, hello.kind), true);

  const approved = await decryptControlMessage(key, JSON.parse(APPROVED_ENV) as ControlEnvelope);
  assert.equal(approved.kind, 'host:approved');
  assert.equal(canProcessControlMessage('pending', false, approved.kind), true);
  if (approved.kind === 'host:approved') {
    assert.ok(approved.name.length > 0);
    assert.ok(approved.os.length > 0);
    const payload = canonicalHostPayload(
      'host:approved',
      approved.room,
      approved.hostPub,
      approved.targetInstanceId,
      approved.seq,
      approved.issuedAt,
    );
    assert.equal(await verifyPayloadBytes(HOST_PUB_B64U, payload, approved.sig), true);
    const forgedPayload = canonicalHostPayload(
      'host:approved',
      approved.room,
      approved.hostPub,
      'wrong-target',
      approved.seq,
      approved.issuedAt,
    );
    assert.equal(await verifyPayloadBytes(HOST_PUB_B64U, forgedPayload, approved.sig), false);
  }

  const note = await decryptControlMessage(key, JSON.parse(NOTE_ENV) as ControlEnvelope);
  assert.equal(note.kind, 'note');
  assert.equal(canProcessControlMessage('pending', false, note.kind), false);
  assert.equal(canProcessControlMessage('approved', true, note.kind), true);
  if (note.kind === 'note') {
    assert.ok(note.senderName.length > 0);
    assert.equal(typeof note.sentAt, 'number');
  }

  const offer = await decryptControlMessage(key, JSON.parse(OFFER_ENV) as ControlEnvelope);
  assert.equal(offer.kind, 'file:offer');
  if (offer.kind === 'file:offer') {
    assert.equal(offer.chunkSize, 65280);
    assert.equal(offer.totalChunks, 3);
    assert.equal(offer.size, 150000);
    assert.equal(Math.ceil(offer.size / (offer.chunkSize ?? 65280)), offer.totalChunks);
  }

  const done = await decryptControlMessage(key, JSON.parse(DONE_ENV) as ControlEnvelope);
  assert.equal(done.kind, 'file:done');
  if (done.kind === 'file:done') {
    assert.ok(done.sha256.length === 64);
  }

  const verified = await decryptControlMessage(key, JSON.parse(VERIFIED_ENV) as ControlEnvelope);
  assert.equal(verified.kind, 'file:verified');
  if (verified.kind === 'file:verified') {
    assert.equal(verified.verified, true);
    assert.equal(verified.mode, 'sha256');
  }

  const sas = await computePairwiseSasWords('ABCD-2345', HOST_PUB_B64U, GUEST_PUB_B64U);
  assert.deepEqual(sas, ['ridge', 'quartz', 'sable', 'meadow']);
});

test('browser unpacks and decrypts shared deterministic AAD-bound binary chunk packet', async () => {
  const key = await importAes256Key(TEST_KEY_B64U);
  const packet = fromBase64Url(CHUNK_PACKET_B64U);
  const unpacked = unpackBinaryChunk(packet);
  assert.equal(unpacked.id, 'xfer-interop-1');
  assert.equal(unpacked.idx, 2);
  assert.equal(unpacked.iv.byteLength, 12);
  const plainBytes = await aesGcmDecrypt(
    key,
    unpacked.iv,
    unpacked.ct,
    chunkAadBytes(unpacked.id, unpacked.idx),
  );
  assert.equal(new TextDecoder().decode(plainBytes), CHUNK_PLAIN_TEXT);

  await assert.rejects(() =>
    aesGcmDecrypt(key, unpacked.iv, unpacked.ct, chunkAadBytes(unpacked.id, 99)),
  );
});

test('chunk sizing and Android-shaped v2 control messages round-trip cleanly', async () => {
  assert.equal(computeChunkSize(null), 65280);
  assert.equal(computeChunkSize(262144), 196608);
  assert.equal(Math.ceil(0 / computeChunkSize(null)), 0);

  const key = await importAes256Key(TEST_KEY_B64U);
  const messages: ControlMessage[] = [
    {
      kind: 'hello',
      name: 'Android Phone',
      deviceType: 'mobile',
      os: 'Android',
      browser: 'NATBeam Android',
      isHost: false,
      createdAt: 1700000000000,
      instanceId: 'inst-android-1',
      pub: GUEST_PUB_B64U,
    },
    {
      kind: 'host:approved',
      name: 'Desktop Host',
      deviceType: 'desktop',
      os: 'Windows',
      browser: 'Chrome',
      room: 'ABCD-2345',
      hostPub: HOST_PUB_B64U,
      targetInstanceId: 'inst-android-1',
      seq: 1,
      issuedAt: 1700000000500,
      sig: 'sig-placeholder',
    },
    {
      kind: 'note',
      id: 'note-1',
      senderName: 'Android Phone',
      text: 'hello from android',
      sentAt: 1700000001000,
    },
    {
      kind: 'file:offer',
      id: 'xfer-1',
      name: 'photo.jpg',
      size: 150000,
      mime: 'image/jpeg',
      sha256: '',
      totalChunks: 3,
      chunkSize: 65280,
      senderName: 'Android Phone',
    },
    {
      kind: 'file:done',
      id: 'xfer-1',
      sha256: 'a'.repeat(64),
    },
    {
      kind: 'file:verified',
      id: 'xfer-1',
      verified: true,
      mode: 'sha256',
    },
    {
      kind: 'file:cancel',
      id: 'xfer-1',
    },
    {
      kind: 'ping',
      ts: 1700000002000,
    },
    {
      kind: 'pong',
      ts: 1700000002000,
    },
    {
      kind: 'bye',
    },
  ];

  for (const msg of messages) {
    const env = await encryptControlMessage(key, msg);
    const decoded = await decryptControlMessage(key, env);
    assert.deepEqual(decoded, msg);
  }
});
