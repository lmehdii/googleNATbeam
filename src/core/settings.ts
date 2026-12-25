import {
  DEFAULT_WEB_BASE_URL,
  FEED_CACHE_TTL_MS,
  canonicalizeWssUrl,
  defaultDeviceName,
  detectClient,
  normalizeWebBaseUrl,
} from './protocol';
import type { AppSettings } from './types';

const SETTINGS_KEY = 'natbeam_settings_v1';
const FEED_KEY = 'natbeam_tracker_feed_v1';
const HOST_ROOM_KEY = 'natbeam_host_room';
const HOST_IDENTITY_KEY = 'natbeam_host_identity_v3';
const LEGACY_HOST_IDENTITY_KEY = 'natbeam_host_identity_v2';
const IDENTITY_DB_NAME = 'natbeam-identity-v3';
const IDENTITY_STORE = 'identities';
let identityMutationChain: Promise<void> = Promise.resolve();

export interface PersistedHostIdentity {
  room: string;
  privateKey: CryptoKey;
  pubB64u: string;
  seq: number;
}

export interface CachedTrackerFeed {
  urls: string[];
  updatedAt: number;
}

export function loadSettings(): AppSettings {
  const client = detectClient();
  const defaults: AppSettings = {
    webBaseUrl: DEFAULT_WEB_BASE_URL,
    deviceName: defaultDeviceName(client),
    customTrackers: [],
    turn: {
      enabled: false,
      url: '',
      username: '',
      credential: '',
    },
    autoAccept: false,
    downloadMode: 'auto',
  };

  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AppSettings> & { autoSaveFiles?: boolean };
    const customTrackers = Array.isArray(parsed.customTrackers)
      ? parsed.customTrackers.map((u) => canonicalizeWssUrl(String(u))).filter((u): u is string => Boolean(u))
      : [];
    const downloadMode = parsed.downloadMode === 'ask' || parsed.downloadMode === 'auto'
      ? parsed.downloadMode
      : parsed.autoSaveFiles === false
        ? 'ask'
        : 'auto';
    return {
      webBaseUrl: normalizeWebBaseUrl(parsed.webBaseUrl ?? DEFAULT_WEB_BASE_URL),
      deviceName:
        typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
          ? parsed.deviceName.trim().slice(0, 40)
          : defaults.deviceName,
      customTrackers,
      turn: {
        enabled: Boolean(parsed.turn?.enabled),
        url: typeof parsed.turn?.url === 'string' ? parsed.turn.url.trim() : '',
        username: typeof parsed.turn?.username === 'string' ? parsed.turn.username.trim() : '',
        credential: typeof parsed.turn?.credential === 'string' ? parsed.turn.credential : '',
      },
      autoAccept: Boolean(parsed.autoAccept),
      downloadMode,
    };
  } catch {
    return defaults;
  }
}

export function saveSettings(settings: AppSettings): AppSettings {
  const sanitized: AppSettings = {
    webBaseUrl: normalizeWebBaseUrl(settings.webBaseUrl),
    deviceName: settings.deviceName.trim().slice(0, 40) || defaultDeviceName(detectClient()),
    customTrackers: settings.customTrackers
      .map((u) => canonicalizeWssUrl(u))
      .filter((u): u is string => Boolean(u)),
    turn: {
      enabled: Boolean(settings.turn.enabled),
      url: settings.turn.url.trim(),
      username: settings.turn.username.trim(),
      credential: settings.turn.credential,
    },
    autoAccept: Boolean(settings.autoAccept),
    downloadMode: settings.downloadMode === 'ask' ? 'ask' : 'auto',
  };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota errors
  }
  return sanitized;
}

export function loadCachedFeed(): CachedTrackerFeed {
  try {
    const raw = localStorage.getItem(FEED_KEY);
    if (!raw) return { urls: [], updatedAt: 0 };
    const parsed = JSON.parse(raw) as { urls?: unknown; ts?: unknown };
    if (!Array.isArray(parsed.urls)) return { urls: [], updatedAt: 0 };
    const urls = parsed.urls
      .map((u) => canonicalizeWssUrl(String(u)))
      .filter((u): u is string => Boolean(u));
    return {
      urls,
      updatedAt: Number(parsed.ts || 0),
    };
  } catch {
    return { urls: [], updatedAt: 0 };
  }
}

export function saveCachedFeed(urls: string[], updatedAt: number): void {
  try {
    localStorage.setItem(FEED_KEY, JSON.stringify({ urls, ts: updatedAt }));
  } catch {
    // Ignore storage quota errors
  }
}

export function isFeedCacheFresh(updatedAt: number, now: number = Date.now()): boolean {
  return updatedAt > 0 && now - updatedAt < FEED_CACHE_TTL_MS;
}

export function loadPersistedHostRoom(): string {
  try {
    return sessionStorage.getItem(HOST_ROOM_KEY) ?? '';
  } catch {
    return '';
  }
}

export function persistHostRoom(roomCode: string | null): void {
  try {
    if (roomCode) {
      sessionStorage.setItem(HOST_ROOM_KEY, roomCode.trim().toUpperCase());
    } else {
      sessionStorage.removeItem(HOST_ROOM_KEY);
    }
  } catch {
    // Ignore sessionStorage errors
  }
}

function openIdentityDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('Secure browser identity storage is unavailable.'));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDENTITY_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDENTITY_STORE)) db.createObjectStore(IDENTITY_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open identity storage.'));
    request.onblocked = () => reject(new Error('Identity storage upgrade is blocked by another tab.'));
  });
}

async function readIdentityRecord(): Promise<PersistedHostIdentity | null> {
  const db = await openIdentityDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDENTITY_STORE, 'readonly');
      const request = tx.objectStore(IDENTITY_STORE).get('host');
      request.onsuccess = () => {
        const value = request.result as Partial<PersistedHostIdentity> | undefined;
        if (!value || typeof value.room !== 'string' || !value.privateKey ||
            typeof value.pubB64u !== 'string' || !value.pubB64u.trim()) return resolve(null);
        const key = value.privateKey as CryptoKey;
        if (key.type !== 'private' || key.algorithm?.name !== 'ECDSA' ||
            (key.algorithm as EcKeyAlgorithm).namedCurve !== 'P-256' || !key.usages.includes('sign')) {
          return reject(new Error('Stored browser identity key has an invalid type or usage.'));
        }
        resolve({ room: value.room.trim().toUpperCase(), privateKey: key, pubB64u: value.pubB64u.trim(),
          seq: typeof value.seq === 'number' && Number.isFinite(value.seq) ? value.seq : 0 });
      };
      request.onerror = () => reject(request.error ?? new Error('Could not read browser identity.'));
      tx.onabort = () => reject(tx.error ?? new Error('Identity read transaction aborted.'));
    });
  } finally { db.close(); }
}

export async function loadPersistedHostIdentity(): Promise<PersistedHostIdentity | null> {
  const stored = await readIdentityRecord();
  if (stored) return stored;

  // One-time migration from v2: import the legacy JWK as a non-extractable CryptoKey,
  // persist the CryptoKey structured-clone in IndexedDB, then erase the JS-readable copy.
  const { importIdentityKeypairFromJwk } = await import('./crypto');
  let legacy: { room: string; privJwk: JsonWebKey; pubB64u: string; seq: number } | null = null;
  try {
    const raw = sessionStorage.getItem(LEGACY_HOST_IDENTITY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<{ room: string; privJwk: JsonWebKey; pubB64u: string; seq: number }>;
      if (typeof parsed.room === 'string' && parsed.privJwk && typeof parsed.pubB64u === 'string') {
        legacy = { room: parsed.room.trim().toUpperCase(), privJwk: parsed.privJwk, pubB64u: parsed.pubB64u,
          seq: typeof parsed.seq === 'number' && Number.isFinite(parsed.seq) ? parsed.seq : 0 };
      }
    }
  } catch { /* malformed legacy record is ignored */ }
  if (!legacy) return null;
  const pair = await importIdentityKeypairFromJwk(legacy.privJwk, legacy.pubB64u);
  const migrated = { room: legacy.room, privateKey: pair.privateKey, pubB64u: pair.pubB64u, seq: legacy.seq };
  await persistHostIdentity(migrated);
  try { sessionStorage.removeItem(LEGACY_HOST_IDENTITY_KEY); } catch { /* harmless after durable migration */ }
  return migrated;
}

export function persistHostIdentity(identity: PersistedHostIdentity | null): Promise<void> {
  const operation = identityMutationChain.then(async () => {
    const db = await openIdentityDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDENTITY_STORE, 'readwrite');
        const store = tx.objectStore(IDENTITY_STORE);
        if (identity) store.put(identity, 'host');
        else store.delete('host');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Could not persist browser identity.'));
        tx.onabort = () => reject(tx.error ?? new Error('Identity storage transaction aborted.'));
      });
      try { sessionStorage.removeItem(LEGACY_HOST_IDENTITY_KEY); } catch { /* ignore */ }
    } finally { db.close(); }
  });
  identityMutationChain = operation.catch(() => undefined);
  return operation;
}

export function clearTrackerCache(): void {
  try {
    localStorage.removeItem(FEED_KEY);
  } catch {
    // Ignore storage errors
  }
}
