import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptControlMessage,
  decryptSessionDataChunk,
  deriveEcdhSharedX32,
  derivePairSessionKeysV3,
  encryptControlMessage,
  encryptSessionDataChunk,
  generateEcdhKeypair,
  generateIdentityKeypair,
  GcmReplayWindow,
} from './crypto';
import { fromBase64Url } from './protocol';
import type { ControlMessage } from './types';

const ROOM = 'ABCD-2345';

test('v3 HKDF produces matching directional keys and identical SAS on both peers', async () => {
  const aId = await generateIdentityKeypair();
  const bId = await generateIdentityKeypair();
  const aEcdh = await generateEcdhKeypair();
  const bEcdh = await generateEcdhKeypair();
  const aNonce = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const bNonce = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
  const aShared = await deriveEcdhSharedX32(aEcdh.privateKey, bEcdh.pubB64u);
  const bShared = await deriveEcdhSharedX32(bEcdh.privateKey, aEcdh.pubB64u);
  assert.deepEqual(aShared, bShared);

  const a = await derivePairSessionKeysV3(ROOM, aShared, aId.pubB64u, bId.pubB64u,
    aEcdh.pubB64u, bEcdh.pubB64u, aNonce, bNonce);
  const b = await derivePairSessionKeysV3(ROOM, bShared, bId.pubB64u, aId.pubB64u,
    bEcdh.pubB64u, aEcdh.pubB64u, bNonce, aNonce);

  assert.equal(a.transcriptHashB64u, b.transcriptHashB64u);
  assert.deepEqual(a.sasWords, b.sasWords);

  const message: ControlMessage = { kind: 'note', id: 'n1', senderName: 'A', text: 'hello', sentAt: 1 };
  const envelope = await encryptControlMessage(a.sendControlKey, message, a.sendControlNonces);
  const decoded = await decryptControlMessage(b.receiveControlKey, envelope, b.receiveControlReplay);
  assert.deepEqual(decoded, message);
  await assert.rejects(() => decryptControlMessage(b.receiveControlKey, envelope, b.receiveControlReplay));

  const payload = new TextEncoder().encode('NATBeam v3 authenticated file data');
  const chunk = await encryptSessionDataChunk(a.sendDataKey, a.sendDataNonces, 'transfer-1', 0, payload);
  const opened = await decryptSessionDataChunk(b.receiveDataKey, b.receiveDataReplay,
    'transfer-1', 0, chunk.iv, chunk.ciphertext);
  assert.deepEqual(opened, payload);
  await assert.rejects(() => decryptSessionDataChunk(b.receiveDataKey, b.receiveDataReplay,
    'transfer-1', 0, chunk.iv, chunk.ciphertext));
  await assert.rejects(() => decryptSessionDataChunk(b.receiveDataKey, new GcmReplayWindow(256),
    'transfer-1', 1, chunk.iv, chunk.ciphertext));
});

test('v3 session transcript is bound to room and ephemeral keys', async () => {
  const aId = await generateIdentityKeypair();
  const bId = await generateIdentityKeypair();
  const aEcdh = await generateEcdhKeypair();
  const bEcdh = await generateEcdhKeypair();
  const shared = await deriveEcdhSharedX32(aEcdh.privateKey, bEcdh.pubB64u);
  const a = await derivePairSessionKeysV3(ROOM, shared, aId.pubB64u, bId.pubB64u,
    aEcdh.pubB64u, bEcdh.pubB64u, 'nonce-a', 'nonce-b');
  const wrongRoom = await derivePairSessionKeysV3('DIFF-ROOM', shared, aId.pubB64u, bId.pubB64u,
    aEcdh.pubB64u, bEcdh.pubB64u, 'nonce-a', 'nonce-b');
  assert.notEqual(a.transcriptHashB64u, wrongRoom.transcriptHashB64u);
  const envelope = await encryptControlMessage(a.sendControlKey,
    { kind: 'ping', ts: 123 }, a.sendControlNonces);
  await assert.rejects(() => decryptControlMessage(wrongRoom.receiveControlKey, envelope,
    wrongRoom.receiveControlReplay));
});


test('v3 HKDF matches the cross-platform fixed protocol vector', async () => {
  const shared = Uint8Array.from({ length: 32 }, (_, i) => i);
  const keys = await derivePairSessionKeysV3(ROOM, shared, 'A-Identity', 'B-Identity',
    'A-ECDH', 'B-ECDH', 'AAA', 'BBB');
  const expectedKey = await crypto.subtle.importKey('raw', fromBase64Url('OQ2lCFya6O86Wqyx6N5Vy02sLUfWvrH-BYKar-xR1Xk'),
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const iv = new Uint8Array(12);
  const aad = new TextEncoder().encode('NATBeam-Control-v3|0');
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    keys.sendControlKey, new TextEncoder().encode('vector')));
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, expectedKey, ciphertext);
  assert.equal(new TextDecoder().decode(plaintext), 'vector');
  assert.equal(keys.transcriptHashB64u, 'yNcnPNfjlEEfTnoFLNHh4YaWfN09Y2J6nbaXh_cdZUA');
});


test('v3 refuses to pair endpoints that present the same identity key', async () => {
  const ecdh = await generateEcdhKeypair();
  await assert.rejects(() => derivePairSessionKeysV3(
    ROOM, new Uint8Array(32), 'same-identity', 'same-identity',
    ecdh.pubB64u, ecdh.pubB64u, 'nonce-a', 'nonce-b',
  ), /same identity key/i);
});
