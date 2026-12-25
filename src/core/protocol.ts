import { deflateSync, inflateSync } from 'fflate';
import { sha256Bytes } from './sha256';
import type { ClientInfo, DeviceType, PeerAdmissionState, TurnConfig } from './types';

export const DEFAULT_WEB_BASE_URL = 'https://lmehdi.netlify.app/';
export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PEER_ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const DATA_CHANNEL_LABEL = 'natbeam-wt';
export const MAX_ACTIVE_TRACKERS = 5;
export const FEED_CACHE_TTL_MS = 6 * 3600 * 1000;
export const UI_PROGRESS_THROTTLE_MS = 120;
export const BUFFER_LOW_THRESHOLD_BYTES = 2 * 1024 * 1024;
export const BUFFER_HIGH_WATER_BYTES = 8 * 1024 * 1024;
export const ENCRYPT_PIPELINE_DEPTH = 4;
export const MAX_TRANSFER_CHUNK_SIZE = 1024 * 1024;
export const MAX_TRANSFER_TOTAL_CHUNKS = 4_000_000;
export const HOST_FINGERPRINT_BYTES = 16;

export const DEFAULT_TRACKERS: readonly string[] = [
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.webtorrent.dev',
  'wss://tracker.novage.com.ua',
];

export const TRACKERS_FEED_URL =
  'https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_all_ws.txt';

export const DEFAULT_STUN_SERVERS: readonly RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export const SAS_WORDS: readonly string[] = [
  'amber', 'anchor', 'arch', 'atlas', 'badge', 'beacon', 'birch', 'bridge',
  'canyon', 'cedar', 'cinder', 'cobalt', 'comet', 'compass', 'copper', 'coral',
  'crane', 'crest', 'drift', 'ember', 'falcon', 'fjord', 'flint', 'frost',
  'glacier', 'granite', 'harbor', 'hawk', 'horizon', 'ivory', 'juniper', 'keel',
  'lantern', 'larch', 'ledge', 'lichen', 'linden', 'maple', 'marble', 'meadow',
  'mesa', 'north', 'oak', 'ochre', 'orbit', 'osprey', 'pebble', 'pine',
  'plume', 'prism', 'quartz', 'raven', 'ridge', 'river', 'sable', 'sage',
  'signal', 'slate', 'sparrow', 'spire', 'spruce', 'stone', 'summit', 'timber',
];

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function generateUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const b = getRandomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(encoded: string): Uint8Array {
  const normalized = encoded.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '==='.slice((normalized.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function toLatin1BinaryString(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    s += String.fromCharCode(bytes[i]);
  }
  return s;
}

export function generateRoomCode(randomSource?: Uint8Array): string {
  const bytes = randomSource ?? getRandomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
    if (i === 3) out += '-';
  }
  return out;
}

export function normalizeRoomCode(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length === 8) {
    return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
  }
  return raw.trim().toUpperCase();
}

export function isValidRoomCode(code: string): boolean {
  const pattern = new RegExp(`^[${ROOM_ALPHABET}]{4}-[${ROOM_ALPHABET}]{4}$`);
  return pattern.test(code.trim().toUpperCase());
}

export function generatePeerId(randomSource?: Uint8Array): string {
  const bytes = randomSource ?? getRandomBytes(12);
  let out = '-NB0001-';
  for (let i = 0; i < 12; i++) {
    out += PEER_ID_CHARS[bytes[i] % PEER_ID_CHARS.length];
  }
  return out;
}

export function generateOfferId(randomSource?: Uint8Array): string {
  const bytes = randomSource ?? getRandomBytes(20);
  let out = '';
  for (let i = 0; i < 20; i++) {
    out += PEER_ID_CHARS[bytes[i] % PEER_ID_CHARS.length];
  }
  return out;
}

export function normalizeWebBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_WEB_BASE_URL;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(withProto);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return DEFAULT_WEB_BASE_URL;
    }
    const path = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
    return `${url.origin}${path}`;
  } catch {
    return DEFAULT_WEB_BASE_URL;
  }
}

/**
 * Shortens a 65-byte uncompressed P-256 public key (87 base64url chars) into a
 * 16-byte SHA-256 fingerprint (22 base64url chars) to keep QR codes compact and fast to scan.
 * If already a 22-char fingerprint, returns it unchanged.
 */
export function computeHostFingerprintB64u(pubOrFpB64u: string): string {
  const trimmed = pubOrFpB64u.trim();
  if (!trimmed) return '';
  try {
    const raw = fromBase64Url(trimmed);
    if (raw.byteLength === HOST_FINGERPRINT_BYTES) {
      return toBase64Url(raw);
    }
    const hash = sha256Bytes(raw);
    return toBase64Url(hash.subarray(0, HOST_FINGERPRINT_BYTES));
  } catch {
    return '';
  }
}

export function buildInviteUrl(
  baseUrl: string,
  roomCode: string,
  keyB64u: string,
  hostPubOrFpB64u?: string | null,
): string {
  const base = normalizeWebBaseUrl(baseUrl);
  const normalizedRoom = normalizeRoomCode(roomCode);
  const fp = hostPubOrFpB64u && hostPubOrFpB64u.trim()
    ? computeHostFingerprintB64u(hostPubOrFpB64u)
    : '';
  const hostPart = fp ? `&hf=${encodeURIComponent(fp)}` : '';
  return `${base}?room=${encodeURIComponent(normalizedRoom)}#k=${encodeURIComponent(keyB64u)}${hostPart}`;
}

export interface ParsedInvite {
  room: string;
  key: string | null;
  hasKey: boolean;
  hostPub: string | null;
  hasHostPub: boolean;
  hostFp: string | null;
  hasHostFp: boolean;
}

export function parseInviteInput(raw: string): ParsedInvite | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.includes('?room=') || trimmed.includes('#k=') || /^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed, DEFAULT_WEB_BASE_URL);
      const roomParam = url.searchParams.get('room');
      const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
      const keyParam = hashParams.get('k');
      const hostPubParam = hashParams.get('h');
      const hostFpParam = hashParams.get('hf');
      if (roomParam && roomParam.trim().length > 0) {
        const cleanKey = keyParam && keyParam.trim().length > 0 ? keyParam.trim() : null;
        const cleanHostPub = hostPubParam && hostPubParam.trim().length > 0 ? hostPubParam.trim() : null;
        const cleanHostFp = hostFpParam && hostFpParam.trim().length > 0
          ? hostFpParam.trim()
          : (cleanHostPub ? computeHostFingerprintB64u(cleanHostPub) : null);
        return {
          room: normalizeRoomCode(roomParam),
          key: cleanKey,
          hasKey: Boolean(cleanKey),
          hostPub: cleanHostPub,
          hasHostPub: Boolean(cleanHostPub),
          hostFp: cleanHostFp || null,
          hasHostFp: Boolean(cleanHostFp),
        };
      }
    } catch {
      return null;
    }
  }

  const normalized = normalizeRoomCode(trimmed);
  if (/^[A-Z0-9-]{4,16}$/.test(normalized)) {
    return {
      room: normalized,
      key: null,
      hasKey: false,
      hostPub: null,
      hasHostPub: false,
      hostFp: null,
      hasHostFp: false,
    };
  }
  return null;
}

export function validateFileOffer(
  size: number,
  chunkSize: number,
  totalChunks: number,
): boolean {
  if (!Number.isFinite(size) || size < 0) return false;
  if (!Number.isInteger(chunkSize) || chunkSize <= 0 || chunkSize > MAX_TRANSFER_CHUNK_SIZE) return false;
  if (!Number.isInteger(totalChunks) || totalChunks < 0 || totalChunks > MAX_TRANSFER_TOTAL_CHUNKS) return false;
  const expectedChunks = size === 0 ? 0 : Math.ceil(size / chunkSize);
  return totalChunks === expectedChunks;
}

export function isPrivateLanHttpUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const h = u.hostname;
    const isPrivate =
      /^192\.168\.\d{1,3}\.\d{1,3}$/.test(h) ||
      /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) ||
      /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(h) ||
      /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) ||
      h === 'localhost';
    return isPrivate ? u.toString() : null;
  } catch {
    return null;
  }
}

export function canonicalizeWssUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'wss:') return null;
    const port = u.port && u.port !== '443' ? `:${u.port}` : '';
    const path = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
    return `wss://${u.hostname.toLowerCase()}${port}${path}${u.search}`;
  } catch {
    return null;
  }
}

export function mergeTrackers(
  customTrackers: readonly string[],
  feedTrackers: readonly string[],
  defaults: readonly string[] = DEFAULT_TRACKERS,
  maxActive: number = MAX_ACTIVE_TRACKERS,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of [customTrackers, feedTrackers, defaults]) {
    for (const item of list) {
      const canon = canonicalizeWssUrl(item);
      if (!canon || seen.has(canon)) continue;
      seen.add(canon);
      out.push(canon);
      if (out.length >= maxActive) return out;
    }
  }
  return out;
}

export function sortTrackersByStatusAndLatency(
  urls: readonly string[],
  statusMap: ReadonlyMap<string, string>,
  latencyMap: ReadonlyMap<string, number | null>,
): string[] {
  const weight = (status: string): number => {
    if (status === 'connected') return 0;
    if (status === 'connecting') return 1;
    if (status === 'closed') return 2;
    return 3;
  };
  return [...urls].sort((a, b) => {
    const sa = statusMap.get(a) ?? 'ready';
    const sb = statusMap.get(b) ?? 'ready';
    if (weight(sa) !== weight(sb)) return weight(sa) - weight(sb);
    const la = latencyMap.get(a) ?? 99999;
    const lb = latencyMap.get(b) ?? 99999;
    return la - lb;
  });
}

export function buildRtcConfig(turn?: TurnConfig): RTCConfiguration {
  const iceServers: RTCIceServer[] = [...DEFAULT_STUN_SERVERS];
  if (turn?.enabled && turn.url.trim()) {
    const server: RTCIceServer = { urls: turn.url.trim() };
    if (turn.username.trim()) server.username = turn.username.trim();
    if (turn.credential) server.credential = turn.credential;
    iceServers.push(server);
  }
  return {
    iceServers,
    iceCandidatePoolSize: 4,
  };
}

export function computeChunkSize(maxMessageSize?: number | null): number {
  const ms = typeof maxMessageSize === 'number' && maxMessageSize > 0 ? maxMessageSize : 65536;
  // Adaptive per protocol spec: 192 KB when negotiated maxMessageSize >= 256 KB, safe 64 KB fallback.
  if (ms >= 256 * 1024) {
    return Math.min(192 * 1024, ms - 512);
  }
  return Math.max(8 * 1024, Math.min(64 * 1024 - 256, ms - 256));
}

export function packBinaryChunk(
  id: string,
  chunkIndex: number,
  iv: Uint8Array,
  ctWithTag: Uint8Array,
): Uint8Array {
  if (iv.byteLength !== 12) {
    throw new Error('IV must be exactly 12 bytes');
  }
  const idBytes = TEXT_ENCODER.encode(id);
  if (idBytes.byteLength === 0 || idBytes.byteLength > 255) {
    throw new Error('Transfer ID length must be between 1 and 255 bytes');
  }
  const out = new Uint8Array(1 + idBytes.byteLength + 4 + 12 + ctWithTag.byteLength);
  out[0] = idBytes.byteLength;
  out.set(idBytes, 1);
  new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(
    1 + idBytes.byteLength,
    chunkIndex >>> 0,
    false,
  );
  out.set(iv, 1 + idBytes.byteLength + 4);
  out.set(ctWithTag, 1 + idBytes.byteLength + 4 + 12);
  return out;
}

export interface UnpackedChunk {
  id: string;
  idx: number;
  iv: Uint8Array;
  ct: Uint8Array;
}

export function unpackBinaryChunk(packet: Uint8Array): UnpackedChunk {
  if (packet.byteLength < 1 + 1 + 4 + 12 + 16) {
    throw new Error('Binary chunk frame too short');
  }
  const idLen = packet[0];
  const headerLen = 1 + idLen + 4 + 12;
  if (idLen === 0 || packet.byteLength < headerLen + 16) {
    throw new Error('Malformed binary chunk header');
  }
  const dv = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  return {
    id: TEXT_DECODER.decode(packet.subarray(1, 1 + idLen)),
    idx: dv.getUint32(1 + idLen, false),
    iv: packet.subarray(1 + idLen + 4, 1 + idLen + 16),
    ct: packet.subarray(1 + idLen + 16),
  };
}

export function chunkAadBytes(id: string, chunkIndex: number): Uint8Array {
  return TEXT_ENCODER.encode(`natbeam-chunk-v2|${id}|${chunkIndex >>> 0}`);
}

export function canonicalHostPayload(
  kind: 'host:approved' | 'host:declined' | 'host:kicked',
  room: string,
  hostPub: string,
  targetInstanceId: string,
  seq: number,
  issuedAt: number,
): Uint8Array {
  return TEXT_ENCODER.encode(
    `natbeam-host-v2|${kind}|${normalizeRoomCode(room)}|${hostPub}|${targetInstanceId}|${seq}|${issuedAt}`,
  );
}

export function canonicalPairAckPayload(
  room: string,
  hostPub: string,
  hostEcdhPub: string,
  clientIdPub: string,
  clientEcdhPub: string,
  issuedAt: number,
): Uint8Array {
  return TEXT_ENCODER.encode(
    `natbeam-pair-v2|${normalizeRoomCode(room)}|${hostPub}|${hostEcdhPub}|${clientIdPub}|${clientEcdhPub}|${issuedAt}`,
  );
}

export function canonicalEcdhBindingPayload(
  room: string,
  idPub: string,
  ecdhPub: string,
): Uint8Array {
  return TEXT_ENCODER.encode(
    `natbeam-ecdh-v2|${normalizeRoomCode(room)}|${idPub}|${ecdhPub}`,
  );
}

/** Canonical v3 binding of one peer identity to a fresh per-connection ECDH key. */
export function canonicalPeerKeyBindingPayloadV3(
  room: string,
  identityPub: string,
  ecdhPub: string,
  nonceB64u: string,
): Uint8Array {
  if (!identityPub || !ecdhPub || !nonceB64u) throw new Error('Incomplete peer key binding');
  return TEXT_ENCODER.encode(
    `NATBeam-PeerKey-v3\n3\n${normalizeRoomCode(room)}\n${identityPub}\n${ecdhPub}\n${nonceB64u}`,
  );
}

/** AAD for session data; the sequence is also encoded in the final eight IV bytes. */
export function sessionDataAadBytes(transferId: string, chunkIndex: number, sequence: bigint): Uint8Array {
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 0xffffffff) {
    throw new Error('Invalid chunk index');
  }
  return TEXT_ENCODER.encode(`NATBeam-Data-v3|${transferId}|${chunkIndex}|${sequence.toString()}`);
}

export interface DirectSignalExtras {
  room?: string;
  key?: string;
  hostPub?: string;
  guestPub?: string;
}

export interface DecodedDirectSignal {
  kind: 'NB1' | 'NB2';
  sdp: string;
  room: string | null;
  key: string | null;
  hostPub: string | null;
  guestPub: string | null;
}

export function encodeDirectSignal(
  kind: 'NB1' | 'NB2',
  sdp: string,
  extrasOrForceRaw: DirectSignalExtras | boolean = false,
  forceRawArg = false,
): string {
  const extras = typeof extrasOrForceRaw === 'object' && extrasOrForceRaw !== null ? extrasOrForceRaw : {};
  const forceRaw = typeof extrasOrForceRaw === 'boolean' ? extrasOrForceRaw : forceRawArg;
  const obj: Record<string, string> = { s: sdp };
  if (kind === 'NB1') {
    if (extras.room) obj.r = normalizeRoomCode(extras.room);
    if (extras.key) obj.k = extras.key;
    if (extras.hostPub) obj.h = extras.hostPub;
  } else if (extras.guestPub) {
    obj.p = extras.guestPub;
  }
  const payload = TEXT_ENCODER.encode(JSON.stringify(obj));
  if (forceRaw) {
    return `${kind}:r:${toBase64Url(payload)}`;
  }
  try {
    const compressed = deflateSync(payload, { level: 9 });
    return `${kind}:z:${toBase64Url(compressed)}`;
  } catch {
    return `${kind}:r:${toBase64Url(payload)}`;
  }
}

export function decodeDirectSignal(token: string): DecodedDirectSignal | null {
  const match = token.trim().match(/^(NB1|NB2):(z|r):([A-Za-z0-9_-]+)$/);
  if (!match) return null;
  const kind = match[1] as 'NB1' | 'NB2';
  const mode = match[2];
  const rawBytes = fromBase64Url(match[3]);
  const jsonBytes = mode === 'z' ? inflateSync(rawBytes) : rawBytes;
  const parsed = JSON.parse(TEXT_DECODER.decode(jsonBytes)) as {
    s?: unknown;
    r?: unknown;
    k?: unknown;
    h?: unknown;
    p?: unknown;
  };
  if (typeof parsed.s !== 'string' || !parsed.s.trim()) return null;
  return {
    kind,
    sdp: parsed.s,
    room: typeof parsed.r === 'string' && parsed.r.trim() ? normalizeRoomCode(parsed.r) : null,
    key: typeof parsed.k === 'string' && parsed.k.trim() ? parsed.k.trim() : null,
    hostPub: typeof parsed.h === 'string' && parsed.h.trim() ? parsed.h.trim() : null,
    guestPub: typeof parsed.p === 'string' && parsed.p.trim() ? parsed.p.trim() : null,
  };
}

export async function encodeDirectSignalAsync(
  kind: 'NB1' | 'NB2',
  sdp: string,
  extras: DirectSignalExtras = {},
): Promise<string> {
  const obj: Record<string, string> = { s: sdp };
  if (kind === 'NB1') {
    if (extras.room) obj.r = normalizeRoomCode(extras.room);
    if (extras.key) obj.k = extras.key;
    if (extras.hostPub) obj.h = extras.hostPub;
  } else if (extras.guestPub) {
    obj.p = extras.guestPub;
  }
  const payload = TEXT_ENCODER.encode(JSON.stringify(obj));
  if (typeof CompressionStream === 'function') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      void writer.write(payload);
      void writer.close();
      const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());
      return `${kind}:z:${toBase64Url(compressed)}`;
    } catch {
      // fall through to raw token
    }
  }
  return `${kind}:r:${toBase64Url(payload)}`;
}

export async function decodeDirectSignalAsync(token: string): Promise<DecodedDirectSignal | null> {
  const match = token.trim().match(/^(NB1|NB2):(z|r):([A-Za-z0-9_-]+)$/);
  if (!match) return null;
  const kind = match[1] as 'NB1' | 'NB2';
  const mode = match[2];
  let jsonBytes = fromBase64Url(match[3]);
  if (mode === 'z') {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('Browser cannot decompress NB1/NB2 token');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    void writer.write(jsonBytes as BufferSource);
    void writer.close();
    jsonBytes = new Uint8Array(await new Response(ds.readable).arrayBuffer());
  }
  const parsed = JSON.parse(TEXT_DECODER.decode(jsonBytes)) as {
    s?: unknown;
    r?: unknown;
    k?: unknown;
    h?: unknown;
    p?: unknown;
  };
  if (typeof parsed.s !== 'string' || !parsed.s.trim()) return null;
  return {
    kind,
    sdp: parsed.s,
    room: typeof parsed.r === 'string' && parsed.r.trim() ? normalizeRoomCode(parsed.r) : null,
    key: typeof parsed.k === 'string' && parsed.k.trim() ? parsed.k.trim() : null,
    hostPub: typeof parsed.h === 'string' && parsed.h.trim() ? parsed.h.trim() : null,
    guestPub: typeof parsed.p === 'string' && parsed.p.trim() ? parsed.p.trim() : null,
  };
}

export function resolveHostTieBreaker(
  self: { isHost: boolean; createdAt: number; instanceId: string },
  remote: { isHost: boolean; createdAt: number; instanceId: string },
): boolean {
  if (self.isHost && remote.isHost) {
    if (self.createdAt !== remote.createdAt) {
      return self.createdAt < remote.createdAt;
    }
    return self.instanceId < remote.instanceId;
  }
  // Two guests must NEVER promote one of themselves to Host.
  if (!self.isHost && !remote.isHost) {
    return false;
  }
  return self.isHost;
}

export interface DuplicatePeerCandidate {
  approved: boolean;
  isDirect: boolean;
  initiatorId: string;
  offerId: string;
}

/**
 * Pure deterministic duplicate-channel tie-breaker shared byte-for-byte with Android.
 * Returns true when `incoming` should replace `existing` (keep incoming, close existing):
 *   1. approved always beats pending
 *   2. direct LAN / Hotspot always beats WebRTC
 *   3. lexicographically smaller initiatorId (UTF-16) wins
 *   4. lexicographically smaller offerId (UTF-16) wins
 */
export function shouldReplaceDuplicatePeer(
  existing: DuplicatePeerCandidate,
  incoming: DuplicatePeerCandidate,
): boolean {
  if (incoming.approved !== existing.approved) {
    return incoming.approved;
  }
  if (incoming.isDirect !== existing.isDirect) {
    return incoming.isDirect;
  }
  if (incoming.initiatorId !== existing.initiatorId) {
    return incoming.initiatorId < existing.initiatorId;
  }
  if (incoming.offerId !== existing.offerId) {
    return incoming.offerId < existing.offerId;
  }
  return false;
}

export function isHostControlKind(kind: string): boolean {
  return kind === 'host:approved' || kind === 'host:declined' || kind === 'host:kicked';
}

const PRE_ADMISSION_KINDS = new Set([
  'hello',
  'session:confirm',
  'host:approved',
  'host:declined',
  'host:kicked',
  'ping',
  'pong',
  'bye',
]);

export function canProcessControlMessage(
  admission: PeerAdmissionState,
  verified: boolean,
  kind: string,
): boolean {
  if (PRE_ADMISSION_KINDS.has(kind)) return true;
  return verified && admission === 'approved';
}

export function canProcessBinaryChunk(admission: PeerAdmissionState, verified: boolean): boolean {
  return verified && admission === 'approved';
}

export function sanitizeFileName(name: string): string {
  const cleaned = String(name || 'file.bin')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .slice(0, 180);
  return cleaned || 'file.bin';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${idx === 0 ? value.toFixed(0) : value.toFixed(value >= 100 ? 0 : 1)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatEta(remainingBytes: number, bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0 || remainingBytes <= 0) return '—';
  const seconds = Math.ceil(remainingBytes / bytesPerSec);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function pathLabel(candidateType: string, transport: 'webrtc' | 'lan' = 'webrtc'): string {
  if (transport === 'lan') return 'Local Wi-Fi (Direct TCP)';
  const normalized = candidateType.toLowerCase();
  if (normalized === 'host') return 'Local Wi-Fi (LAN)';
  if (normalized === 'srflx') return 'Direct NAT (STUN)';
  if (normalized === 'prflx') return 'Peer-reflexive NAT';
  if (normalized === 'relay') return 'Relay (TURN)';
  return 'Direct P2P';
}

export function detectClient(userAgent?: string): ClientInfo {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const lo = ua.toLowerCase();
  const deviceType: DeviceType = /ipad|tablet|playbook|silk/.test(lo)
    ? 'tablet'
    : /mobi|android|iphone|ipod/.test(lo)
      ? 'mobile'
      : 'desktop';
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /iPhone|iPad|iPod/i.test(ua)
      ? 'iOS'
      : /Android/i.test(ua)
        ? 'Android'
        : /Mac OS X/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Unknown OS';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Firefox\//i.test(ua)
      ? 'Firefox'
      : /Chrome\//i.test(ua)
        ? 'Chrome'
        : /Safari\//i.test(ua)
          ? 'Safari'
          : 'Browser';
  return { deviceType, os, browser };
}

export function defaultDeviceName(client: ClientInfo): string {
  if (client.os === 'Android') return 'Android Phone';
  if (client.os === 'iOS') return 'iPhone / iPad';
  if (client.os === 'Unknown OS') return 'NATBeam Device';
  return `${client.os} ${client.deviceType === 'desktop' ? 'PC' : 'Device'}`;
}

export function isTurnUrlValid(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return /^turns?:[^/\s]+(:\d+)?(\?.*)?$/i.test(trimmed);
}
