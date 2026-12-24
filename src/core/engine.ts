import {
  BUFFER_HIGH_WATER_BYTES,
  BUFFER_LOW_THRESHOLD_BYTES,
  DATA_CHANNEL_LABEL,
  ENCRYPT_PIPELINE_DEPTH,
  TRACKERS_FEED_URL,
  UI_PROGRESS_THROTTLE_MS,
  buildRtcConfig,
  canProcessBinaryChunk,
  canProcessControlMessage,
  canonicalHostPayload,
  canonicalizeWssUrl,
  chunkAadBytes,
  computeChunkSize,
  decodeDirectSignalAsync,
  detectClient,
  encodeDirectSignalAsync,
  formatBytes,
  formatEta,
  formatSpeed,
  generateOfferId,
  generatePeerId,
  generateRoomCode,
  generateUuid,
  getRandomBytes,
  isHostControlKind,
  mergeTrackers,
  normalizeRoomCode,
  packBinaryChunk,
  resolveHostTieBreaker,
  sanitizeFileName,
  shouldReplaceDuplicatePeer,
  sortTrackersByStatusAndLatency,
  unpackBinaryChunk,
} from './protocol';
import {
  aesGcmDecrypt,
  aesGcmEncrypt,
  computePairwiseSasWords,
  decryptControlMessage,
  deriveInfoHashBinary,
  encryptControlMessage,
  exportIdentityPrivateJwk,
  generateIdentityKeypair,
  generateRoomKeyB64u,
  importAes256Key,
  importIdentityKeypairFromJwk,
  sha256Hex,
  signPayloadBytes,
  verifyPayloadBytes,
  type IdentityKeyPair,
} from './crypto';
import {
  isFeedCacheFresh,
  loadCachedFeed,
  loadPersistedHostIdentity,
  persistHostIdentity,
  persistHostRoom,
  saveCachedFeed,
} from './settings';
import type {
  AppSettings,
  BlockedReason,
  ControlEnvelope,
  ControlMessage,
  NoticeBanner,
  PeerInfo,
  SharedNote,
  SignedHostFields,
  TrackerEntry,
  TrackerStatus,
  TransferItem,
} from './types';

const HEARTBEAT_INTERVAL_MS = 8000;
const PEER_IDLE_TIMEOUT_MS = 22000;
const UNVERIFIED_TIMEOUT_MS = 12000;
const PENDING_OFFER_TTL_MS = 90000;
const TRACKER_RECONNECT_INTERVAL_MS = 20000;
const TRACKER_REANNOUNCE_INTERVAL_MS = 45000;

interface IncomingRecord {
  peerId: string;
  name: string;
  size: number;
  mime: string;
  sha256: string;
  hasDone: boolean;
  total: number;
  chunks: Array<Uint8Array | null>;
  got: number;
  bytes: number;
  startedAt: number;
  lastUiAt: number;
  cancelled: boolean;
  awaitingDone: boolean;
  finalizing: boolean;
}

interface ActiveSendRecord {
  id: string;
  cancelled: boolean;
  peerIds: Set<string>;
}

interface PeerConnectionRecord extends PeerInfo {
  instanceId: string;
  trackerPeerId: string;
  offerId: string;
  isInitiator: boolean;
  pc: RTCPeerConnection;
  dc: RTCDataChannel;
  connectedAt: number;
  lastPingSentAt: number;
  lastHostSeq: number;
}

export interface EngineSnapshot {
  room: string;
  keyRaw: string;
  hostPub: string;
  sasWords: string[];
  isHost: boolean;
  sessionClosed: boolean;
  blockedReason: BlockedReason;
  peers: PeerInfo[];
  transfers: TransferItem[];
  notes: SharedNote[];
  trackers: TrackerEntry[];
  feedUpdatedAt: number;
  notice: NoticeBanner | null;
  directSignalOut: string;
  directSignalStatus: string;
}

type Listener = (snapshot: EngineSnapshot) => void;

function waitIceComplete(pc: RTCPeerConnection, timeoutMs = 1500): Promise<void> {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') {
      resolve();
      return;
    }
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      pc.onicegatheringstatechange = null;
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
  });
}

function waitBufferLow(
  dc: RTCDataChannel,
  lowWater: number,
  sendState: ActiveSendRecord,
): Promise<void> {
  return new Promise((resolve) => {
    if (sendState.cancelled || dc.readyState !== 'open' || dc.bufferedAmount <= lowWater) {
      resolve();
      return;
    }
    const finish = () => {
      dc.removeEventListener('bufferedamountlow', onLow);
      dc.removeEventListener('close', onClose);
      resolve();
    };
    const onLow = () => {
      if (sendState.cancelled || dc.readyState !== 'open' || dc.bufferedAmount <= lowWater) {
        finish();
      }
    };
    const onClose = () => finish();
    dc.addEventListener('bufferedamountlow', onLow);
    dc.addEventListener('close', onClose);
  });
}

export class NatBeamEngine {
  private readonly listeners = new Set<Listener>();
  private readonly selfClient = detectClient();
  private readonly myPeerId = generatePeerId();
  private readonly myInstanceId = generateUuid();

  private settings: AppSettings;
  private room = '';
  private keyRaw = '';
  private aesKey: CryptoKey | null = null;
  private identity: IdentityKeyPair | null = null;
  private identityPrivJwk: JsonWebKey | null = null;
  private pinnedHostPub = '';
  private hostSeq = 0;
  private isHost = true;
  private sessionClosed = false;
  private roomCreatedAt = Date.now();
  private blockedReason: BlockedReason = '';
  private notice: NoticeBanner | null = null;
  private directSignalOut = '';
  private directSignalStatus = '';

  private swarmGen = 0;
  private dcSeq = 0;
  private currentInfoHash = '';
  private trackerSockets = new Map<string, WebSocket>();
  private trackerOpenedAt = new Map<string, number>();
  private pendingOffers = new Map<string, { pc: RTCPeerConnection; dc: RTCDataChannel; offerId: string; createdAt: number }>();
  private answeredOfferIds = new Map<string, number>();
  private peers = new Map<string, PeerConnectionRecord>();
  private trackerUrls: string[] = [];
  private trackerStatuses = new Map<string, TrackerStatus>();
  private trackerLatencies = new Map<string, number | null>();
  private feedUrls: string[] = [];
  private feedUpdatedAt = 0;

  private transfers = new Map<string, TransferItem>();
  private incoming = new Map<string, IncomingRecord>();
  private activeSends = new Map<string, ActiveSendRecord>();
  private blobUrls = new Map<string, string>();
  private notes: SharedNote[] = [];
  private manualPc: RTCPeerConnection | null = null;
  private wakeLock: WakeLockSentinel | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private trackerHealthTimer: ReturnType<typeof setInterval> | null = null;
  private lastAnnounceAt = 0;
  private lastWakeReconnectAt = 0;

  private readonly onVisibilityOrFocus = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (this.sessionClosed || !this.room || !this.aesKey) return;
    const now = Date.now();
    if (now - this.lastWakeReconnectAt < 2500) return;
    this.lastWakeReconnectAt = now;
    this.reconnectDeadTrackers(true);
  };

  private readonly onOnline = () => {
    if (this.sessionClosed || !this.room || !this.aesKey) return;
    this.reconnectDeadTrackers(true);
  };

  private readonly onPageHide = () => {
    this.sendByeToAll('tab_closed');
  };

  constructor(initialSettings: AppSettings) {
    this.settings = initialSettings;
    const cached = loadCachedFeed();
    this.feedUrls = cached.urls;
    this.feedUpdatedAt = cached.updatedAt;
    this.trackerUrls = mergeTrackers(this.settings.customTrackers, this.feedUrls);

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', this.onVisibilityOrFocus);
      window.addEventListener('online', this.onOnline);
      window.addEventListener('pagehide', this.onPageHide);
      window.addEventListener('beforeunload', this.onPageHide);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityOrFocus);
    }
    this.startTimers();
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSnapshot(): EngineSnapshot {
    const customSet = new Set(this.settings.customTrackers);
    const sorted = sortTrackersByStatusAndLatency(
      this.trackerUrls,
      this.trackerStatuses,
      this.trackerLatencies,
    );
    const trackers: TrackerEntry[] = sorted.map((url) => ({
      url,
      status: this.trackerStatuses.get(url) ?? 'ready',
      latencyMs: this.trackerLatencies.get(url) ?? null,
      isCustom: customSet.has(url),
    }));

    const peerList: PeerInfo[] = Array.from(this.peers.values()).map(
      ({ pc: _pc, dc: _dc, instanceId: _iid, connectedAt: _cat, lastPingSentAt: _lp, lastHostSeq: _lhs, ...info }) => info,
    );

    const primaryPeer = peerList.find((p) => p.verified && p.sasWords) ?? null;
    const transferList = Array.from(this.transfers.values()).sort(
      (a, b) => b.updatedAt - a.updatedAt,
    );

    return {
      room: this.room,
      keyRaw: this.keyRaw,
      hostPub: this.isHost ? (this.identity?.pubB64u ?? '') : this.pinnedHostPub,
      sasWords: primaryPeer?.sasWords ?? [],
      isHost: this.isHost,
      sessionClosed: this.sessionClosed,
      blockedReason: this.blockedReason,
      peers: peerList,
      transfers: transferList,
      notes: this.notes,
      trackers,
      feedUpdatedAt: this.feedUpdatedAt,
      notice: this.notice,
      directSignalOut: this.directSignalOut,
      directSignalStatus: this.directSignalStatus,
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  public updateSettings(next: AppSettings, reconnectTrackers = false): void {
    this.settings = next;
    this.trackerUrls = mergeTrackers(this.settings.customTrackers, this.feedUrls);
    this.emit();
    if (reconnectTrackers && !this.sessionClosed && this.room && this.keyRaw) {
      void this.startSwarm(this.room, this.keyRaw, this.isHost, this.pinnedHostPub || null);
    }
  }

  public clearCache(): void {
    for (const id of Array.from(this.blobUrls.keys())) {
      this.discardReceivedFile(id);
    }
    this.feedUrls = [];
    this.feedUpdatedAt = 0;
    this.trackerUrls = mergeTrackers(this.settings.customTrackers, []);
    this.emit();
  }

  public async startSwarm(
    roomCode: string,
    keyB64u?: string,
    asHost?: boolean,
    pinnedHostPub?: string | null,
  ): Promise<void> {
    this.stopConnections();
    this.cleanupEphemeralTransfers();
    this.sessionClosed = false;

    if (typeof asHost === 'boolean') {
      this.isHost = asHost;
      this.roomCreatedAt = Date.now();
    }

    this.blockedReason = '';
    this.notice = null;
    this.room = normalizeRoomCode(roomCode || generateRoomCode());
    this.keyRaw = keyB64u?.trim() || generateRoomKeyB64u();

    // Load or generate ECDSA P-256 identity keypair.
    try {
      const saved = this.isHost ? loadPersistedHostIdentity() : null;
      if (saved && saved.room === this.room) {
        this.identity = await importIdentityKeypairFromJwk(saved.privJwk, saved.pubB64u);
        this.identityPrivJwk = saved.privJwk;
        this.hostSeq = Math.max(this.hostSeq, saved.seq);
      } else {
        this.identity = await generateIdentityKeypair();
        this.identityPrivJwk = await exportIdentityPrivateJwk(this.identity.privateKey);
        if (this.isHost) {
          this.hostSeq = 0;
        }
      }
    } catch {
      this.identity = null;
      this.identityPrivJwk = null;
    }

    if (this.isHost) {
      this.pinnedHostPub = this.identity?.pubB64u ?? '';
      persistHostRoom(this.room);
      this.persistCurrentHostIdentity();
    } else {
      this.pinnedHostPub = pinnedHostPub?.trim() || '';
      persistHostRoom(null);
      persistHostIdentity(null);
    }

    this.updateAddressBar();
    this.trackerUrls = mergeTrackers(this.settings.customTrackers, this.feedUrls);
    this.emit();

    try {
      this.aesKey = await importAes256Key(this.keyRaw);
    } catch (err) {
      this.aesKey = null;
      this.notice = {
        id: generateUuid(),
        tone: 'error',
        title: 'Encryption unavailable',
        message: err instanceof Error ? err.message : 'Could not initialize AES-256-GCM key.',
      };
      this.emit();
      return;
    }

    this.emit();

    if (typeof WebSocket === 'undefined') {
      for (const url of this.trackerUrls) {
        this.trackerStatuses.set(url, 'unavailable');
      }
      this.notice = {
        id: generateUuid(),
        tone: 'warn',
        title: 'WebSocket unavailable',
        message: 'Use Direct Handshake below to connect without discovery trackers.',
      };
      this.emit();
      return;
    }

    let infoHash = '';
    try {
      infoHash = await deriveInfoHashBinary(this.room);
      this.currentInfoHash = infoHash;
    } catch {
      this.notice = {
        id: generateUuid(),
        tone: 'error',
        title: 'Discovery hash failed',
        message: 'Could not derive room SHA-1 discovery hash.',
      };
      this.emit();
      return;
    }

    const currentGen = ++this.swarmGen;
    this.lastAnnounceAt = Date.now();
    for (const url of this.trackerUrls) {
      this.openTracker(url, currentGen, infoHash);
    }

    void this.syncLiveTrackers(false).then((updated) => {
      if (!updated || currentGen !== this.swarmGen) return;
      for (const url of this.trackerUrls) {
        if (!this.trackerSockets.has(url)) {
          this.openTracker(url, currentGen, infoHash);
        }
      }
    });
  }

  private persistCurrentHostIdentity(): void {
    if (!this.isHost || !this.identity || !this.identityPrivJwk || !this.room) return;
    persistHostIdentity({
      room: this.room,
      privJwk: this.identityPrivJwk,
      pubB64u: this.identity.pubB64u,
      seq: this.hostSeq,
    });
  }

  private openTracker(url: string, currentGen: number, infoHash: string): void {
    if (currentGen !== this.swarmGen || this.sessionClosed) return;
    const existing = this.trackerSockets.get(url);
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.trackerStatuses.set(url, 'connecting');
    this.emit();

    const t0 = Date.now();
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.trackerStatuses.set(url, 'error');
      this.emit();
      return;
    }
    this.trackerSockets.set(url, ws);
    this.trackerOpenedAt.set(url, t0);

    const timer = setTimeout(() => {
      if (ws.readyState === WebSocket.CONNECTING) {
        this.trackerStatuses.set(url, 'timeout');
        this.emit();
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    }, 8000);

    ws.onopen = async () => {
      clearTimeout(timer);
      if (currentGen !== this.swarmGen) {
        ws.close();
        return;
      }
      this.trackerLatencies.set(url, Math.max(1, Date.now() - t0));
      this.trackerStatuses.set(url, 'connected');
      this.emit();
      await this.announceOnSocket(ws, infoHash);
    };

    ws.onerror = () => {
      clearTimeout(timer);
      if (currentGen !== this.swarmGen) return;
      this.trackerStatuses.set(url, 'error');
      this.emit();
    };

    ws.onclose = () => {
      clearTimeout(timer);
      if (this.trackerSockets.get(url) === ws) {
        this.trackerSockets.delete(url);
      }
      if (currentGen !== this.swarmGen) return;
      const current = this.trackerStatuses.get(url);
      if (current !== 'error' && current !== 'timeout') {
        this.trackerStatuses.set(url, 'closed');
      }
      this.emit();
    };

    ws.onmessage = async (event) => {
      if (currentGen !== this.swarmGen) return;
      let msg: {
        peer_id?: string;
        offer_id?: string;
        offer?: RTCSessionDescriptionInit;
        answer?: RTCSessionDescriptionInit;
      };
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!msg || msg.peer_id === this.myPeerId) return;
      try {
        if (msg.offer && msg.offer_id && msg.peer_id) {
          const alreadyApproved = Array.from(this.peers.values()).some(
            (p) =>
              p.trackerPeerId === msg.peer_id &&
              p.verified &&
              p.admission === 'approved' &&
              p.dc.readyState === 'open',
          );
          if (alreadyApproved || this.answeredOfferIds.has(msg.offer_id)) return;
          this.answeredOfferIds.set(msg.offer_id, Date.now());
          const sessionId = `rtc-ans-${msg.offer_id}-${++this.dcSeq}`;
          const pc = new RTCPeerConnection(buildRtcConfig(this.settings.turn));
          const meta = {
            isInitiator: false,
            offerId: msg.offer_id,
            trackerPeerId: msg.peer_id,
          };
          pc.ondatachannel = (ev) => this.bindDataChannel(sessionId, pc, ev.channel, meta);
          await pc.setRemoteDescription(msg.offer);
          await pc.setLocalDescription(await pc.createAnswer());
          await waitIceComplete(pc, 1500);
          if (ws.readyState === WebSocket.OPEN && pc.localDescription) {
            ws.send(
              JSON.stringify({
                action: 'announce',
                info_hash: infoHash,
                peer_id: this.myPeerId,
                to_peer_id: msg.peer_id,
                offer_id: msg.offer_id,
                numwant: 0,
                answer: { type: 'answer', sdp: pc.localDescription.sdp },
              }),
            );
          } else {
            try {
              pc.close();
            } catch {
              // ignore
            }
          }
        } else if (msg.answer && msg.offer_id && msg.peer_id) {
          const pending = this.pendingOffers.get(msg.offer_id);
          if (!pending) return;
          this.pendingOffers.delete(msg.offer_id);
          const alreadyApproved = Array.from(this.peers.values()).some(
            (p) =>
              p.trackerPeerId === msg.peer_id &&
              p.verified &&
              p.admission === 'approved' &&
              p.dc.readyState === 'open',
          );
          if (alreadyApproved) {
            try {
              pending.dc.close();
              pending.pc.close();
            } catch {
              // ignore
            }
            return;
          }
          const sessionId = `rtc-off-${pending.offerId}-${++this.dcSeq}`;
          this.bindDataChannel(sessionId, pending.pc, pending.dc, {
            isInitiator: true,
            offerId: pending.offerId,
            trackerPeerId: msg.peer_id,
          });
          await pending.pc.setRemoteDescription(msg.answer);
        }
      } catch {
        // Ignore malformed signaling packets
      }
    };
  }

  private async announceOnSocket(ws: WebSocket, infoHash: string): Promise<void> {
    if (typeof RTCPeerConnection === 'undefined' || ws.readyState !== WebSocket.OPEN) return;
    try {
      const rtcConfig = buildRtcConfig(this.settings.turn);
      const offers: Array<{ offer_id: string; offer: RTCSessionDescriptionInit }> = [];
      for (let i = 0; i < 2; i++) {
        const oid = generateOfferId();
        const pc = new RTCPeerConnection(rtcConfig);
        const dc = pc.createDataChannel(DATA_CHANNEL_LABEL, { ordered: true });
        this.pendingOffers.set(oid, { pc, dc, offerId: oid, createdAt: Date.now() });
        await pc.setLocalDescription(await pc.createOffer());
        await waitIceComplete(pc, 1500);
        if (pc.localDescription) {
          offers.push({
            offer_id: oid,
            offer: { type: 'offer', sdp: pc.localDescription.sdp },
          });
        }
      }
      if (ws.readyState === WebSocket.OPEN && offers.length > 0) {
        ws.send(
          JSON.stringify({
            action: 'announce',
            info_hash: infoHash,
            peer_id: this.myPeerId,
            numwant: 5,
            uploaded: 0,
            downloaded: 0,
            left: 1,
            offers,
          }),
        );
      }
    } catch {
      // Ignore individual offer failure
    }
  }

  private reconnectDeadTrackers(forceReannounce = false): void {
    if (this.sessionClosed || !this.currentInfoHash || typeof WebSocket === 'undefined') return;
    const now = Date.now();
    for (const url of this.trackerUrls) {
      const ws = this.trackerSockets.get(url);
      const openedAt = this.trackerOpenedAt.get(url) ?? 0;
      const stuckConnecting =
        ws && ws.readyState === WebSocket.CONNECTING && openedAt > 0 && now - openedAt > 12000;
      if (stuckConnecting && ws) {
        try {
          ws.onclose = null;
          ws.close();
        } catch {
          // ignore
        }
        this.trackerSockets.delete(url);
      }
      const currentWs = this.trackerSockets.get(url);
      if (
        !currentWs ||
        currentWs.readyState === WebSocket.CLOSED ||
        currentWs.readyState === WebSocket.CLOSING
      ) {
        this.openTracker(url, this.swarmGen, this.currentInfoHash);
      } else if (
        forceReannounce &&
        currentWs.readyState === WebSocket.OPEN &&
        now - this.lastAnnounceAt > TRACKER_REANNOUNCE_INTERVAL_MS / 2
      ) {
        void this.announceOnSocket(currentWs, this.currentInfoHash);
      }
    }
    if (forceReannounce || now - this.lastAnnounceAt >= TRACKER_REANNOUNCE_INTERVAL_MS) {
      this.lastAnnounceAt = now;
      if (!forceReannounce) {
        for (const ws of this.trackerSockets.values()) {
          if (ws.readyState === WebSocket.OPEN) {
            void this.announceOnSocket(ws, this.currentInfoHash);
          }
        }
      }
    }
  }

  private startTimers(): void {
    if (this.heartbeatTimer || this.trackerHealthTimer) return;
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const [oid, pending] of Array.from(this.pendingOffers.entries())) {
        if (now - pending.createdAt > PENDING_OFFER_TTL_MS) {
          this.pendingOffers.delete(oid);
          try {
            pending.dc.close();
            pending.pc.close();
          } catch {
            // ignore
          }
        }
      }
      for (const [oid, ts] of Array.from(this.answeredOfferIds.entries())) {
        if (now - ts > PENDING_OFFER_TTL_MS) {
          this.answeredOfferIds.delete(oid);
        }
      }
      for (const [id, peer] of Array.from(this.peers.entries())) {
        if (peer.dc.readyState !== 'open') {
          this.removePeer(id);
          continue;
        }
        if (!peer.verified && now - peer.connectedAt > UNVERIFIED_TIMEOUT_MS) {
          this.removePeer(id);
          continue;
        }
        if (now - peer.lastSeenAt > PEER_IDLE_TIMEOUT_MS) {
          this.removePeer(id);
          continue;
        }
        peer.lastPingSentAt = now;
        void this.sendControl(peer.dc, { kind: 'ping', ts: now });
      }
    }, HEARTBEAT_INTERVAL_MS);

    this.trackerHealthTimer = setInterval(() => {
      if (this.sessionClosed || !this.currentInfoHash) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      this.reconnectDeadTrackers(false);
    }, TRACKER_RECONNECT_INTERVAL_MS);
  }

  public async syncLiveTrackers(force: boolean): Promise<boolean> {
    if (!force && isFeedCacheFresh(this.feedUpdatedAt)) {
      return false;
    }
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(TRACKERS_FEED_URL, {
        signal: controller.signal,
        cache: 'no-store',
      });
      clearTimeout(timeout);
      if (!res.ok) return false;
      const text = await res.text();
      const urls = text
        .split(/\r?\n/)
        .map((line) => canonicalizeWssUrl(line))
        .filter((u): u is string => Boolean(u));
      if (urls.length === 0) return false;
      this.feedUrls = urls;
      this.feedUpdatedAt = Date.now();
      saveCachedFeed(urls, this.feedUpdatedAt);
      this.trackerUrls = mergeTrackers(this.settings.customTrackers, this.feedUrls);
      this.emit();
      return true;
    } catch {
      return false;
    }
  }

  public requestRejoin(): void {
    this.blockedReason = '';
    void this.startSwarm(this.room, this.keyRaw, false, this.pinnedHostPub || null);
  }

  public retryTrackers(): void {
    if (this.sessionClosed) return;
    this.lastAnnounceAt = 0;
    if (this.currentInfoHash && this.aesKey) {
      this.trackerUrls = mergeTrackers(this.settings.customTrackers, this.feedUrls);
      this.reconnectDeadTrackers(true);
      this.emit();
      return;
    }
    void this.startSwarm(this.room, this.keyRaw, this.isHost, this.pinnedHostPub || null);
  }

  public endSession(): void {
    this.sendByeToAll('session_ended');
    this.sessionClosed = true;
    this.stopConnections();
    this.cleanupEphemeralTransfers();
    this.transfers.clear();
    this.notes = [];
    this.aesKey = null;
    this.keyRaw = '';
    this.room = '';
    this.pinnedHostPub = '';
    this.identity = null;
    this.identityPrivJwk = null;
    this.directSignalOut = '';
    this.directSignalStatus = '';
    this.blockedReason = '';
    this.notice = null;
    this.currentInfoHash = '';
    persistHostRoom(null);
    persistHostIdentity(null);
    if (typeof location !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:')) {
      try {
        history.replaceState(null, '', location.pathname);
      } catch {
        // ignore
      }
    }
    this.emit();
  }

  public startNewSession(): void {
    const newRoom = generateRoomCode();
    const newKey = generateRoomKeyB64u();
    void this.startSwarm(newRoom, newKey, true, null);
  }

  public disconnectPeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    if (this.isHost) {
      this.kickPeer(peerId);
      return;
    }
    this.cancelTransfersForPeer(peerId);
    if (peer.dc.readyState === 'open') {
      void this.sendControl(peer.dc, { kind: 'bye', reason: 'disconnect' }).finally(() => {
        setTimeout(() => this.removePeer(peerId), 100);
      });
    } else {
      this.removePeer(peerId);
    }
  }

  private async buildSignedHostFields(
    kind: 'host:approved' | 'host:declined' | 'host:kicked',
    targetInstanceId: string,
  ): Promise<SignedHostFields | null> {
    if (!this.isHost || !this.identity) return null;
    this.hostSeq += 1;
    this.persistCurrentHostIdentity();
    const issuedAt = Date.now();
    const payload = canonicalHostPayload(
      kind,
      this.room,
      this.identity.pubB64u,
      targetInstanceId,
      this.hostSeq,
      issuedAt,
    );
    const sig = await signPayloadBytes(this.identity.privateKey, payload);
    return {
      room: this.room,
      hostPub: this.identity.pubB64u,
      targetInstanceId,
      seq: this.hostSeq,
      issuedAt,
      sig,
    };
  }

  public acceptPeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer || !this.isHost || !peer.verified || !peer.instanceId) return;
    peer.admission = 'approved';
    this.emit();
    void this.buildSignedHostFields('host:approved', peer.instanceId).then((fields) => {
      if (!fields) return;
      return this.sendControl(peer.dc, {
        kind: 'host:approved',
        name: this.settings.deviceName,
        deviceType: this.selfClient.deviceType,
        os: this.selfClient.os,
        browser: this.selfClient.browser,
        ...fields,
      });
    });
    void this.refreshPeerStats(peerId);
    setTimeout(() => void this.refreshPeerStats(peerId), 1000);
  }

  public declinePeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer || !this.isHost) return;
    const targetInstanceId = peer.instanceId;
    this.peers.delete(peerId);
    this.emit();
    if (peer.dc.readyState === 'open' && targetInstanceId) {
      void this.buildSignedHostFields('host:declined', targetInstanceId)
        .then((fields) => (fields ? this.sendControl(peer.dc, { kind: 'host:declined', ...fields }) : undefined))
        .finally(() => {
          setTimeout(() => {
            try {
              peer.dc.close();
              peer.pc.close();
            } catch {
              // ignore
            }
          }, 120);
        });
    } else {
      try {
        peer.pc.close();
      } catch {
        // ignore
      }
    }
  }

  public kickPeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer || !this.isHost) return;
    const targetInstanceId = peer.instanceId;
    this.cancelTransfersForPeer(peerId);
    this.peers.delete(peerId);
    this.emit();
    if (peer.dc.readyState === 'open' && targetInstanceId) {
      void this.buildSignedHostFields('host:kicked', targetInstanceId)
        .then((fields) => (fields ? this.sendControl(peer.dc, { kind: 'host:kicked', ...fields }) : undefined))
        .finally(() => {
          setTimeout(() => {
            try {
              peer.dc.close();
              peer.pc.close();
            } catch {
              // ignore
            }
          }, 120);
        });
    } else {
      try {
        peer.pc.close();
      } catch {
        // ignore
      }
    }
  }

  public async sendNote(rawText: string): Promise<boolean> {
    const text = rawText.trim();
    if (!text) return false;
    const approved = this.getApprovedPeers();
    if (approved.length === 0) return false;
    const msg: ControlMessage = {
      kind: 'note',
      id: generateUuid(),
      senderName: this.settings.deviceName,
      text,
      sentAt: Date.now(),
    };
    for (const peer of approved) {
      await this.sendControl(peer.dc, msg);
    }
    this.notes = [
      {
        id: msg.id,
        senderName: 'You',
        isSelf: true,
        text,
        sentAt: msg.sentAt,
      },
      ...this.notes,
    ];
    this.emit();
    return true;
  }

  public async sendFiles(files: FileList | File[]): Promise<void> {
    const list = Array.from(files);
    if (list.length === 0 || !this.aesKey) return;
    const approved = this.getApprovedPeers();
    if (approved.length === 0) return;

    await this.holdWakeLock();
    try {
      for (const file of list) {
        await this.sendSingleFile(file, approved);
      }
    } finally {
      this.dropWakeLock();
    }
  }

  private async sendSingleFile(file: File, approvedPeers: PeerConnectionRecord[]): Promise<void> {
    if (!this.aesKey) return;
    const id = generateUuid();
    const cleanName = sanitizeFileName(file.name);
    const targetIds = new Set(approvedPeers.map((p) => p.id));
    const sendState: ActiveSendRecord = { id, cancelled: false, peerIds: targetIds };
    this.activeSends.set(id, sendState);

    this.upsertTransfer({
      id,
      name: cleanName,
      size: file.size,
      mime: file.type || 'application/octet-stream',
      direction: 'send',
      transferred: 0,
      pct: 0,
      speedBps: 0,
      etaSec: null,
      status: 'starting',
      detail: `0 B / ${formatBytes(file.size)} · Starting`,
      canCancel: true,
      canSave: false,
      canDiscard: false,
      updatedAt: Date.now(),
    });

    try {
      let minMaxMsg: number | null = null;
      for (const pid of targetIds) {
        const peer = this.peers.get(pid);
        const ms = peer?.pc.sctp?.maxMessageSize;
        if (typeof ms === 'number' && ms > 0) {
          minMaxMsg = minMaxMsg === null ? ms : Math.min(minMaxMsg, ms);
        }
      }
      const chunkSize = computeChunkSize(minMaxMsg);
      const totalChunks = file.size === 0 ? 0 : Math.ceil(file.size / chunkSize);

      for (const pid of Array.from(sendState.peerIds)) {
        const peer = this.peers.get(pid);
        if (!peer || peer.admission !== 'approved' || peer.dc.readyState !== 'open') continue;
        try {
          peer.dc.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD_BYTES;
        } catch {
          // Browser may clamp threshold silently
        }
        await this.sendControl(peer.dc, {
          kind: 'file:offer',
          id,
          name: cleanName,
          size: file.size,
          mime: file.type || 'application/octet-stream',
          sha256: '',
          totalChunks,
          chunkSize,
          senderName: this.settings.deviceName,
        });
      }

      const shaPromise =
        file.size <= 256 * 1024 * 1024
          ? file.arrayBuffer().then((buf) => sha256Hex(buf)).catch(() => '')
          : Promise.resolve('');

      const startedAt = Date.now();
      let lastUiAt = 0;
      let sentAnyOverall = false;

      for (let base = 0; base < totalChunks; base += ENCRYPT_PIPELINE_DEPTH) {
        if (sendState.cancelled) break;
        const batchCount = Math.min(ENCRYPT_PIPELINE_DEPTH, totalChunks - base);
        const tasks: Array<Promise<{ end: number; packet: Uint8Array }>> = [];

        for (let k = 0; k < batchCount; k++) {
          const index = base + k;
          const start = index * chunkSize;
          const end = Math.min(file.size, start + chunkSize);
          const iv = getRandomBytes(12);
          const key = this.aesKey;
          const aad = chunkAadBytes(id, index);
          tasks.push(
            file
              .slice(start, end)
              .arrayBuffer()
              .then((ab) => aesGcmEncrypt(key, iv, new Uint8Array(ab), aad))
              .then((ct) => ({ end, packet: packBinaryChunk(id, index, iv, ct) })),
          );
        }

        const batch = await Promise.all(tasks);
        if (sendState.cancelled) break;

        let sentAny = false;
        let lastEnd = 0;
        for (const item of batch) {
          if (sendState.cancelled) break;
          lastEnd = item.end;
          for (const pid of Array.from(sendState.peerIds)) {
            const peer = this.peers.get(pid);
            if (!peer || peer.admission !== 'approved' || peer.dc.readyState !== 'open') continue;
            if (peer.dc.bufferedAmount > BUFFER_HIGH_WATER_BYTES) {
              await waitBufferLow(peer.dc, BUFFER_LOW_THRESHOLD_BYTES, sendState);
            }
            if (!sendState.cancelled && peer.dc.readyState === 'open') {
              peer.dc.send(item.packet as unknown as ArrayBufferView<ArrayBuffer>);
              sentAny = true;
              sentAnyOverall = true;
            }
          }
          if (!sentAny) break;
        }
        if (!sentAny) break;

        const now = Date.now();
        if (base + batchCount >= totalChunks || now - lastUiAt >= UI_PROGRESS_THROTTLE_MS) {
          lastUiAt = now;
          const elapsed = Math.max(0.05, (now - startedAt) / 1000);
          const speed = lastEnd / elapsed;
          const rem = Math.max(0, file.size - lastEnd);
          const pct = file.size > 0 ? Math.min(100, Math.round((lastEnd / file.size) * 100)) : 100;
          this.upsertTransfer({
            id,
            name: cleanName,
            size: file.size,
            mime: file.type || 'application/octet-stream',
            direction: 'send',
            transferred: lastEnd,
            pct,
            speedBps: speed,
            etaSec: speed > 0 ? Math.ceil(rem / speed) : null,
            status: 'active',
            detail: `${formatBytes(lastEnd)} / ${formatBytes(file.size)} · ${formatSpeed(speed)} · ETA ${formatEta(rem, speed)}`,
            canCancel: true,
            canSave: false,
            canDiscard: false,
            updatedAt: now,
          });
        }
      }

      if (!sendState.cancelled && this.activeSends.has(id)) {
        if (totalChunks > 0 && !sentAnyOverall) {
          this.activeSends.delete(id);
          this.updateTransferStatus(id, 'failed', `${formatBytes(file.size)} · Peer disconnected`, 0, false);
          return;
        }
        const sha = await shaPromise;
        if (sendState.cancelled) return;
        for (const pid of Array.from(sendState.peerIds)) {
          const peer = this.peers.get(pid);
          if (peer && peer.admission === 'approved' && peer.dc.readyState === 'open') {
            await this.sendControl(peer.dc, { kind: 'file:done', id, sha256: sha });
          }
        }
        if (!sendState.cancelled && this.activeSends.has(id)) {
          this.updateTransferStatus(id, 'verifying', `${formatBytes(file.size)} · Sent, verifying`, 100, true);
        }
      }
    } catch (err) {
      this.activeSends.delete(id);
      for (const pid of Array.from(sendState.peerIds)) {
        const peer = this.peers.get(pid);
        if (peer && peer.admission === 'approved' && peer.dc.readyState === 'open') {
          void this.sendControl(peer.dc, { kind: 'file:cancel', id });
        }
      }
      const message = err instanceof Error ? err.message : 'Transfer error';
      this.updateTransferStatus(id, 'failed', `${formatBytes(file.size)} · Failed: ${message}`, 0, false);
    }
  }

  public async cancelTransfer(id: string, fromRemote = false): Promise<void> {
    const sendState = this.activeSends.get(id);
    if (sendState) {
      sendState.cancelled = true;
      this.activeSends.delete(id);
      if (!fromRemote) {
        for (const pid of sendState.peerIds) {
          const peer = this.peers.get(pid);
          if (peer && peer.admission === 'approved' && peer.dc.readyState === 'open') {
            void this.sendControl(peer.dc, { kind: 'file:cancel', id });
          }
        }
      }
      const existing = this.transfers.get(id);
      const size = existing?.size ?? 0;
      this.updateTransferStatus(
        id,
        'cancelled',
        `${formatBytes(size)} · ${fromRemote ? 'Cancelled by peer' : 'Cancelled'}`,
        0,
        false,
      );
      return;
    }

    const rec = this.incoming.get(id);
    if (rec) {
      rec.cancelled = true;
      rec.chunks.length = 0;
      this.incoming.delete(id);
      this.revokeBlob(id);
      if (!fromRemote) {
        const peer = this.peers.get(rec.peerId);
        if (peer && peer.dc.readyState === 'open') {
          void this.sendControl(peer.dc, { kind: 'file:cancel', id });
        }
      }
      this.updateTransferStatus(
        id,
        'cancelled',
        `${formatBytes(rec.size)} · ${fromRemote ? 'Cancelled by sender' : 'Cancelled'}`,
        0,
        false,
      );
    }
  }

  public saveAndClearFile(id: string): void {
    const existing = this.transfers.get(id);
    const url = this.blobUrls.get(id);
    if (existing && url) {
      this.triggerDownload(url, existing.name);
      // Delay revoking briefly so the browser initiates the download cleanly.
      setTimeout(() => {
        this.revokeBlob(id);
        const cur = this.transfers.get(id);
        if (!cur) return;
        this.upsertTransfer({
          ...cur,
          status: 'saved',
          detail: `${formatBytes(cur.size)} · Saved & cleared from memory`,
          blobUrl: undefined,
          canCancel: false,
          canSave: false,
          canDiscard: false,
          updatedAt: Date.now(),
        });
      }, 600);
    }
  }

  public discardReceivedFile(id: string): void {
    this.revokeBlob(id);
    const existing = this.transfers.get(id);
    if (!existing) return;
    this.upsertTransfer({
      ...existing,
      status: 'discarded',
      detail: `${formatBytes(existing.size)} · Memory freed`,
      blobUrl: undefined,
      canCancel: false,
      canSave: false,
      canDiscard: false,
      updatedAt: Date.now(),
    });
  }

  public clearFinishedTransfers(): void {
    const activeStatuses = new Set(['starting', 'active', 'verifying']);
    for (const [id, item] of Array.from(this.transfers.entries())) {
      if (!activeStatuses.has(item.status)) {
        this.revokeBlob(id);
        this.transfers.delete(id);
      }
    }
    this.emit();
  }

  public async createDirectOffer(): Promise<void> {
    if (typeof RTCPeerConnection === 'undefined') {
      this.directSignalStatus = 'WebRTC unavailable in this browser';
      this.emit();
      return;
    }
    if (this.sessionClosed) {
      this.startNewSession();
    }
    if (this.manualPc) {
      try {
        this.manualPc.close();
      } catch {
        // ignore
      }
      this.manualPc = null;
    }
    this.directSignalStatus = 'Gathering candidates…';
    this.emit();
    try {
      this.isHost = true;
      if (!this.identity) {
        this.identity = await generateIdentityKeypair();
        this.identityPrivJwk = await exportIdentityPrivateJwk(this.identity.privateKey);
      }
      this.pinnedHostPub = this.identity.pubB64u;
      persistHostRoom(this.room);
      this.persistCurrentHostIdentity();

      const pc = new RTCPeerConnection(buildRtcConfig(this.settings.turn));
      this.manualPc = pc;
      const dc = pc.createDataChannel(DATA_CHANNEL_LABEL, { ordered: true });
      this.bindDataChannel(`manual-${generateUuid().slice(0, 8)}`, pc, dc, {
        isInitiator: true,
        offerId: 'manual',
        trackerPeerId: '',
      });
      await pc.setLocalDescription(await pc.createOffer());
      await waitIceComplete(pc, 1500);
      if (!pc.localDescription?.sdp) throw new Error('Empty SDP offer');
      this.directSignalOut = await encodeDirectSignalAsync('NB1', pc.localDescription.sdp, {
        room: this.room,
        key: this.keyRaw,
        hostPub: this.identity.pubB64u,
      });
      this.directSignalStatus = 'Send this Offer (NB1) to Device 2 — includes room & encrypted key';
    } catch {
      this.directSignalStatus = 'Could not create Offer';
    }
    this.emit();
  }

  public async applyDirectSignal(token: string): Promise<void> {
    try {
      const parsed = await decodeDirectSignalAsync(token);
      if (!parsed) {
        this.directSignalStatus = 'Invalid code — expected NB1: or NB2:';
        this.emit();
        return;
      }
      if (parsed.kind === 'NB1') {
        this.sessionClosed = false;
        this.isHost = false;
        persistHostRoom(null);
        persistHostIdentity(null);

        // Adopt room, encryption key, and pinned host identity directly from NB1 offer.
        if (parsed.room) this.room = parsed.room;
        if (parsed.key) {
          this.keyRaw = parsed.key;
          this.aesKey = await importAes256Key(parsed.key);
        }
        if (parsed.hostPub) {
          this.pinnedHostPub = parsed.hostPub;
        }
        if (!this.identity) {
          this.identity = await generateIdentityKeypair();
          this.identityPrivJwk = await exportIdentityPrivateJwk(this.identity.privateKey);
        }
        this.updateAddressBar();

        const pc = new RTCPeerConnection(buildRtcConfig(this.settings.turn));
        this.manualPc = pc;
        pc.ondatachannel = (ev) =>
          this.bindDataChannel(`manual-${generateUuid().slice(0, 8)}`, pc, ev.channel, {
            isInitiator: false,
            offerId: 'manual',
            trackerPeerId: '',
          });
        await pc.setRemoteDescription({ type: 'offer', sdp: parsed.sdp });
        await pc.setLocalDescription(await pc.createAnswer());
        await waitIceComplete(pc, 1500);
        if (!pc.localDescription?.sdp) throw new Error('Empty SDP answer');
        this.directSignalOut = await encodeDirectSignalAsync('NB2', pc.localDescription.sdp, {
          guestPub: this.identity?.pubB64u ?? undefined,
        });
        this.directSignalStatus = 'Send this Answer (NB2) back to Device 1';
      } else if (parsed.kind === 'NB2' && this.manualPc) {
        await this.manualPc.setRemoteDescription({ type: 'answer', sdp: parsed.sdp });
        this.directSignalStatus = 'Answer applied — connecting…';
      } else {
        this.directSignalStatus = 'Create an Offer first before applying an Answer';
      }
    } catch {
      this.directSignalStatus = 'Could not apply handshake code';
    }
    this.emit();
  }

  public dispose(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.trackerHealthTimer) {
      clearInterval(this.trackerHealthTimer);
      this.trackerHealthTimer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', this.onVisibilityOrFocus);
      window.removeEventListener('online', this.onOnline);
      window.removeEventListener('pagehide', this.onPageHide);
      window.removeEventListener('beforeunload', this.onPageHide);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityOrFocus);
    }
    this.sendByeToAll('dispose');
    this.stopConnections();
    this.cleanupEphemeralTransfers();
    this.dropWakeLock();
  }

  private getApprovedPeers(): PeerConnectionRecord[] {
    return Array.from(this.peers.values()).filter(
      (p) => p.verified && p.admission === 'approved' && p.dc.readyState === 'open',
    );
  }

  private sendByeToAll(reason: string): void {
    for (const peer of this.peers.values()) {
      if (peer.dc.readyState === 'open') {
        void this.sendControl(peer.dc, { kind: 'bye', reason });
      }
    }
  }

  private removePeer(remoteId: string): void {
    const peer = this.peers.get(remoteId);
    if (!peer) return;
    this.cancelTransfersForPeer(remoteId);
    this.peers.delete(remoteId);
    try {
      peer.dc.onclose = null;
      peer.dc.close();
      peer.pc.close();
    } catch {
      // ignore
    }
    this.emit();
  }

  private deduplicateByInstanceId(keepId: string, instanceId: string): void {
    if (!instanceId) return;
    const incoming = this.peers.get(keepId);
    if (!incoming) return;
    const incomingCandidate = {
      approved: incoming.admission === 'approved',
      isDirect: incoming.transport !== 'webrtc',
      initiatorId: incoming.isInitiator ? this.myInstanceId : incoming.instanceId,
      offerId: incoming.offerId,
    };
    for (const [otherId, other] of Array.from(this.peers.entries())) {
      if (otherId === keepId) continue;
      if (other.instanceId === instanceId) {
        const existingCandidate = {
          approved: other.admission === 'approved',
          isDirect: other.transport !== 'webrtc',
          initiatorId: other.isInitiator ? this.myInstanceId : other.instanceId,
          offerId: other.offerId,
        };
        if (shouldReplaceDuplicatePeer(existingCandidate, incomingCandidate)) {
          this.removePeer(otherId);
        } else {
          this.removePeer(keepId);
          return;
        }
      }
    }
  }

  private bindDataChannel(
    sessionId: string,
    pc: RTCPeerConnection,
    dc: RTCDataChannel,
    meta: { isInitiator: boolean; offerId: string; trackerPeerId: string } = {
      isInitiator: false,
      offerId: '',
      trackerPeerId: '',
    },
  ): void {
    dc.binaryType = 'arraybuffer';
    try {
      dc.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD_BYTES;
    } catch {
      // ignore
    }

    let iceRestarted = false;
    pc.oniceconnectionstatechange = () => {
      const cur = this.peers.get(sessionId);
      if (cur && cur.dc !== dc) return;
      const state = pc.iceConnectionState;
      if (state === 'closed' || state === 'failed') {
        this.removePeer(sessionId);
        return;
      }
      if (state === 'disconnected' && !iceRestarted && pc.restartIce) {
        iceRestarted = true;
        try {
          pc.restartIce();
        } catch {
          // ignore
        }
      }
      if (state === 'connected' || state === 'completed') {
        iceRestarted = false;
        void this.refreshPeerStats(sessionId);
      }
    };

    pc.onconnectionstatechange = () => {
      const cur = this.peers.get(sessionId);
      if (cur && cur.dc !== dc) return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.removePeer(sessionId);
      }
    };

    dc.onopen = async () => {
      if (this.sessionClosed || dc.readyState !== 'open') {
        try {
          dc.close();
          pc.close();
        } catch {
          // ignore
        }
        return;
      }
      const now = Date.now();
      this.peers.set(sessionId, {
        id: sessionId,
        instanceId: '',
        trackerPeerId: meta.trackerPeerId,
        offerId: meta.offerId,
        isInitiator: meta.isInitiator,
        pc,
        dc,
        name: 'Remote device',
        deviceType: 'desktop',
        os: '',
        browser: '',
        candidateType: 'direct',
        remoteIp: null,
        remotePort: null,
        protocol: null,
        rttMs: null,
        verified: false,
        admission: 'pending',
        remoteIsHost: false,
        transport: 'webrtc',
        pub: null,
        sasWords: null,
        connectedAt: now,
        lastSeenAt: now,
        lastPingSentAt: 0,
        lastHostSeq: 0,
      });
      this.emit();
      await this.sendControl(dc, {
        kind: 'hello',
        name: this.settings.deviceName,
        deviceType: this.selfClient.deviceType,
        os: this.selfClient.os,
        browser: this.selfClient.browser,
        isHost: this.isHost,
        createdAt: this.roomCreatedAt,
        instanceId: this.myInstanceId,
        pub: this.identity?.pubB64u ?? '',
      });
    };

    dc.onclose = () => {
      if (this.peers.get(sessionId)?.dc !== dc) return;
      this.removePeer(sessionId);
    };

    const earlyChunks = new Map<string, Uint8Array[]>();
    let pendingCtrl = 0;

    const processChunk = async (rawBytes: Uint8Array) => {
      const peer = this.peers.get(sessionId);
      if (!peer || !canProcessBinaryChunk(peer.admission, peer.verified) || !this.aesKey) return;
      peer.lastSeenAt = Date.now();
      let unpacked;
      try {
        unpacked = unpackBinaryChunk(rawBytes);
      } catch {
        return;
      }
      const rec = this.incoming.get(unpacked.id);
      if (!rec) {
        if (pendingCtrl > 0) {
          const list = earlyChunks.get(unpacked.id) ?? [];
          if (list.length < 64) {
            list.push(rawBytes.slice());
            earlyChunks.set(unpacked.id, list);
          }
        }
        return;
      }
      if (rec.cancelled || unpacked.idx < 0 || unpacked.idx >= rec.total) return;

      let plain: Uint8Array;
      try {
        plain = await aesGcmDecrypt(
          this.aesKey,
          unpacked.iv,
          unpacked.ct,
          chunkAadBytes(unpacked.id, unpacked.idx),
        );
      } catch {
        rec.cancelled = true;
        rec.chunks.length = 0;
        this.incoming.delete(unpacked.id);
        this.updateTransferStatus(
          unpacked.id,
          'failed',
          `${formatBytes(rec.size)} · Decryption/integrity check failed`,
          0,
          false,
        );
        return;
      }

      if (rec.cancelled || !this.incoming.has(unpacked.id)) return;
      if (!rec.chunks[unpacked.idx]) {
        rec.chunks[unpacked.idx] = plain;
        rec.got++;
        rec.bytes += plain.byteLength;
      }

      const now = Date.now();
      if (rec.got >= rec.total || !rec.lastUiAt || now - rec.lastUiAt >= UI_PROGRESS_THROTTLE_MS) {
        rec.lastUiAt = now;
        const elapsed = Math.max(0.05, (now - rec.startedAt) / 1000);
        const speed = rec.bytes / elapsed;
        const rem = Math.max(0, rec.size - rec.bytes);
        const pct = rec.size > 0 ? Math.min(100, Math.round((rec.bytes / rec.size) * 100)) : 100;
        this.upsertTransfer({
          id: unpacked.id,
          name: rec.name,
          size: rec.size,
          mime: rec.mime,
          direction: 'receive',
          transferred: rec.bytes,
          pct,
          speedBps: speed,
          etaSec: speed > 0 ? Math.ceil(rem / speed) : null,
          status: 'active',
          detail: `${formatBytes(rec.bytes)} / ${formatBytes(rec.size)} · ${formatSpeed(speed)} · ETA ${formatEta(rem, speed)}`,
          canCancel: true,
          canSave: false,
          canDiscard: false,
          updatedAt: now,
        });
      }

      if (rec.got >= rec.total) {
        if (rec.hasDone || rec.sha256) {
          await this.finalizeIncoming(unpacked.id, dc);
        } else {
          rec.awaitingDone = true;
          this.updateTransferStatus(
            unpacked.id,
            'verifying',
            `${formatBytes(rec.size)} · Verifying SHA-256`,
            100,
            true,
          );
        }
      }
    };

    dc.onmessage = async (event) => {
      const peer = this.peers.get(sessionId);
      const isBinary =
        event.data instanceof ArrayBuffer ||
        ArrayBuffer.isView(event.data) ||
        (typeof Blob !== 'undefined' && event.data instanceof Blob);

      if (isBinary) {
        if (!peer || !canProcessBinaryChunk(peer.admission, peer.verified)) return;
        const rawBytes =
          event.data instanceof ArrayBuffer
            ? new Uint8Array(event.data)
            : ArrayBuffer.isView(event.data)
              ? new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength)
              : new Uint8Array(await event.data.arrayBuffer());
        await processChunk(rawBytes);
        return;
      }

      let envelope: ControlEnvelope;
      try {
        envelope = JSON.parse(String(event.data)) as ControlEnvelope;
      } catch {
        return;
      }
      if (!envelope?._wt || !this.aesKey) return;

      pendingCtrl++;
      try {
        let msg: ControlMessage;
        try {
          msg = await decryptControlMessage(this.aesKey, envelope);
        } catch {
          this.notice = {
            id: generateUuid(),
            tone: 'warn',
            title: 'Key mismatch',
            message: 'A peer connected with a different room key. Both devices must use the same invite link.',
          };
          this.emit();
          return;
        }

        if (!peer || !canProcessControlMessage(peer.admission, peer.verified, msg.kind)) {
          return;
        }

        peer.lastSeenAt = Date.now();

        if (msg.kind === 'ping') {
          void this.sendControl(dc, { kind: 'pong', ts: Number(msg.ts || Date.now()) });
          return;
        }

        if (msg.kind === 'pong') {
          const ts = Number(msg.ts || 0);
          if (ts > 0) {
            peer.rttMs = Math.max(1, Date.now() - ts);
            this.emit();
          }
          return;
        }

        if (msg.kind === 'bye') {
          this.removePeer(sessionId);
          return;
        }

        if (msg.kind === 'hello') {
          const remotePub = String(msg.pub || '').trim();
          const remoteInstanceId = String(msg.instanceId || '').trim();
          if (!remotePub || !remoteInstanceId) {
            this.removePeer(sessionId);
            return;
          }
          peer.name = String(msg.name || 'Remote device').slice(0, 40);
          peer.deviceType =
            msg.deviceType === 'mobile' || msg.deviceType === 'tablet' ? msg.deviceType : 'desktop';
          peer.os = String(msg.os || 'Unknown OS').slice(0, 24);
          peer.browser = String(msg.browser || 'Browser').slice(0, 24);
          peer.remoteIsHost = Boolean(msg.isHost);
          peer.instanceId = remoteInstanceId;
          peer.pub = remotePub;
          peer.verified = true;

          if (this.identity?.pubB64u) {
            peer.sasWords = await computePairwiseSasWords(
              this.room,
              this.identity.pubB64u,
              remotePub,
            );
          }

          // Deduplicate strictly by verified instanceId.
          this.deduplicateByInstanceId(sessionId, remoteInstanceId);
          if (!this.peers.has(sessionId)) return;

          // Only tie-break when both claim host (never promote guest-guest!).
          const iAmHost = resolveHostTieBreaker(
            { isHost: this.isHost, createdAt: this.roomCreatedAt, instanceId: this.myInstanceId },
            {
              isHost: peer.remoteIsHost,
              createdAt: Number(msg.createdAt || Date.now()),
              instanceId: remoteInstanceId,
            },
          );
          if (this.isHost && !iAmHost) {
            this.isHost = false;
            persistHostRoom(null);
            persistHostIdentity(null);
          }

          // If neither side is host (guest-to-guest discovery in a 3+ peer room), drop silently
          // so guests only maintain a direct P2P channel with the authenticated Host.
          if (!this.isHost && !peer.remoteIsHost) {
            this.removePeer(sessionId);
            return;
          }

          // If we have a pinned hostPub and this remote claims host with a different key, reject it.
          if (!this.isHost && peer.remoteIsHost && this.pinnedHostPub && remotePub !== this.pinnedHostPub) {
            this.notice = {
              id: generateUuid(),
              tone: 'error',
              title: 'Host identity mismatch',
              message: 'A peer claimed to be Host with a different cryptographic key than your invite link.',
            };
            this.removePeer(sessionId);
            return;
          }

          peer.admission = peer.admission === 'approved' ? 'approved' : 'pending';
          this.emit();

          if (this.isHost && this.settings.autoAccept && peer.admission === 'pending') {
            this.acceptPeer(sessionId);
          }
          return;
        }

        // Security rule: Host MUST IGNORE ALL incoming host:* control messages.
        if (isHostControlKind(msg.kind)) {
          if (this.isHost) return;
          if (!peer.verified || !peer.pub) return;
          const m = msg as ControlMessage & SignedHostFields;
          if (
            typeof m.sig !== 'string' ||
            typeof m.hostPub !== 'string' ||
            typeof m.room !== 'string' ||
            typeof m.targetInstanceId !== 'string' ||
            typeof m.seq !== 'number' ||
            typeof m.issuedAt !== 'number'
          ) {
            return;
          }
          if (normalizeRoomCode(m.room) !== this.room) return;
          if (m.targetInstanceId !== this.myInstanceId) return;
          if (m.seq <= peer.lastHostSeq) return;
          if (m.hostPub !== peer.pub) return;
          if (this.pinnedHostPub && m.hostPub !== this.pinnedHostPub) return;

          const ok = await verifyPayloadBytes(
            m.hostPub,
            canonicalHostPayload(
              m.kind as 'host:approved' | 'host:declined' | 'host:kicked',
              m.room,
              m.hostPub,
              m.targetInstanceId,
              m.seq,
              m.issuedAt,
            ),
            m.sig,
          );
          if (!ok) {
            this.notice = {
              id: generateUuid(),
              tone: 'error',
              title: 'Rejected forged host message',
              message: 'Received an invalid host approval signature.',
            };
            this.emit();
            return;
          }

          peer.lastHostSeq = m.seq;
          if (!this.pinnedHostPub) {
            this.pinnedHostPub = m.hostPub;
          }

          if (msg.kind === 'host:approved') {
            peer.name = String(msg.name || peer.name).slice(0, 40);
            peer.deviceType =
              msg.deviceType === 'mobile' || msg.deviceType === 'tablet'
                ? msg.deviceType
                : peer.deviceType;
            peer.os = String(msg.os || peer.os).slice(0, 24);
            peer.browser = String(msg.browser || peer.browser).slice(0, 24);
            peer.remoteIsHost = true;
            peer.admission = 'approved';
            this.blockedReason = '';
            this.emit();
            void this.refreshPeerStats(sessionId);
            setTimeout(() => void this.refreshPeerStats(sessionId), 1000);
            return;
          }

          const reason: BlockedReason = msg.kind === 'host:kicked' ? 'kicked' : 'declined';
          this.cancelTransfersForPeer(sessionId);
          this.stopConnections();
          this.blockedReason = reason;
          this.emit();
          return;
        }

        if (msg.kind === 'note') {
          this.notes = [
            {
              id: msg.id || generateUuid(),
              senderName: String(msg.senderName || 'Peer').slice(0, 40),
              isSelf: false,
              text: String(msg.text || ''),
              sentAt: Number(msg.sentAt || Date.now()),
            },
            ...this.notes,
          ];
          this.emit();
          return;
        }

        if (msg.kind === 'file:cancel') {
          await this.cancelTransfer(String(msg.id || ''), true);
          return;
        }

        if (msg.kind === 'file:offer') {
          const size = Math.max(0, Number(msg.size || 0));
          const fallbackChunk =
            typeof msg.chunkSize === 'number' && msg.chunkSize > 0
              ? msg.chunkSize
              : computeChunkSize(null);
          const rawTotal = Math.max(0, Number(msg.totalChunks || 0));
          const total = rawTotal > 0 ? rawTotal : size > 0 ? Math.ceil(size / fallbackChunk) : 0;
          const name = sanitizeFileName(msg.name || 'file.bin');
          this.incoming.set(msg.id, {
            peerId: sessionId,
            name,
            size,
            mime: msg.mime || 'application/octet-stream',
            sha256: String(msg.sha256 || ''),
            hasDone: Boolean(msg.sha256),
            total,
            chunks: new Array(total).fill(null),
            got: 0,
            bytes: 0,
            startedAt: Date.now(),
            lastUiAt: 0,
            cancelled: false,
            awaitingDone: false,
            finalizing: false,
          });
          this.upsertTransfer({
            id: msg.id,
            name,
            size,
            mime: msg.mime || 'application/octet-stream',
            direction: 'receive',
            transferred: 0,
            pct: 0,
            speedBps: 0,
            etaSec: null,
            status: 'starting',
            detail: `0 B / ${formatBytes(size)} · Starting`,
            canCancel: true,
            canSave: false,
            canDiscard: false,
            updatedAt: Date.now(),
          });
          const queued = earlyChunks.get(msg.id);
          if (queued) {
            earlyChunks.delete(msg.id);
            for (const qRaw of queued) {
              void processChunk(qRaw);
            }
          }
          if (total === 0 && msg.sha256) {
            await this.finalizeIncoming(msg.id, dc);
          }
          return;
        }

        if (msg.kind === 'file:done') {
          const rec = this.incoming.get(msg.id);
          if (!rec || rec.cancelled) return;
          rec.sha256 = String(msg.sha256 || '');
          rec.hasDone = true;
          if (rec.got >= rec.total) {
            await this.finalizeIncoming(msg.id, dc);
          }
          return;
        }

        if (msg.kind === 'file:verified') {
          this.activeSends.delete(msg.id);
          const ok = Boolean(msg.verified);
          const existing = this.transfers.get(msg.id);
          const size = existing?.size ?? 0;
          const label =
            msg.mode === 'gcm'
              ? 'Verified (AES-GCM)'
              : ok
                ? 'SHA-256 verified'
                : 'Hash mismatch';
          this.updateTransferStatus(
            msg.id,
            ok ? (msg.mode === 'gcm' ? 'verified_gcm' : 'verified') : 'mismatch',
            `${formatBytes(size)} · ${label}`,
            100,
            false,
          );
        }
      } finally {
        pendingCtrl = Math.max(0, pendingCtrl - 1);
        if (pendingCtrl === 0) earlyChunks.clear();
      }
    };
  }

  private triggerDownload(url: string, fileName: string): void {
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch {
      // User can tap Save manually
    }
  }

  private async finalizeIncoming(id: string, dc: RTCDataChannel): Promise<void> {
    const rec = this.incoming.get(id);
    if (!rec || rec.cancelled || rec.finalizing) return;
    rec.finalizing = true;

    try {
      const merged = new Uint8Array(rec.size);
      let offset = 0;
      for (let i = 0; i < rec.chunks.length; i++) {
        const chunk = rec.chunks[i];
        if (chunk) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
          rec.chunks[i] = null;
        }
      }
      rec.chunks.length = 0;

      const useSha = Boolean(rec.sha256);
      const verified = useSha ? (await sha256Hex(merged)) === rec.sha256 : offset === rec.size;
      if (rec.cancelled || !this.incoming.has(id)) return;
      this.incoming.delete(id);

      if (!verified) {
        this.updateTransferStatus(
          id,
          'mismatch',
          `${formatBytes(rec.size)} · Hash mismatch · discarded`,
          100,
          false,
        );
        await this.sendControl(dc, {
          kind: 'file:verified',
          id,
          verified: false,
          mode: useSha ? 'sha256' : 'gcm',
        });
        return;
      }

      const blob = new Blob([merged], { type: rec.mime });
      const url = URL.createObjectURL(blob);
      this.blobUrls.set(id, url);

      let autoSaved = false;
      if (this.settings.autoSaveFiles) {
        try {
          this.triggerDownload(url, rec.name);
          autoSaved = true;
        } catch {
          // ignore
        }
      }

      const baseLabel = useSha ? 'SHA-256 verified' : 'Verified (AES-GCM)';
      this.upsertTransfer({
        id,
        name: rec.name,
        size: rec.size,
        mime: rec.mime,
        direction: 'receive',
        transferred: rec.size,
        pct: 100,
        speedBps: 0,
        etaSec: null,
        status: autoSaved ? 'saved' : useSha ? 'verified' : 'verified_gcm',
        detail: `${formatBytes(rec.size)} · ${autoSaved ? `${baseLabel} · auto-saved (in memory)` : `${baseLabel} · waiting to save`}`,
        blobUrl: url,
        canCancel: false,
        canSave: true,
        canDiscard: true,
        updatedAt: Date.now(),
      });

      await this.sendControl(dc, {
        kind: 'file:verified',
        id,
        verified: true,
        mode: useSha ? 'sha256' : 'gcm',
      });
    } catch (err) {
      rec.chunks.length = 0;
      this.incoming.delete(id);
      this.revokeBlob(id);
      const message = err instanceof Error ? err.message : 'Verification error';
      this.updateTransferStatus(id, 'failed', `${formatBytes(rec.size)} · Failed: ${message}`, 0, false);
    }
  }

  private async refreshPeerStats(remoteId: string): Promise<void> {
    const peer = this.peers.get(remoteId);
    if (!peer || peer.admission !== 'approved') return;
    try {
      const stats = await peer.pc.getStats();
      let chosen: RTCIceCandidatePairStats | null = null;
      stats.forEach((report) => {
        if (report.type === 'candidate-pair' && report.state === 'succeeded') {
          if (report.nominated) chosen = report as RTCIceCandidatePairStats;
          else if (!chosen) chosen = report as RTCIceCandidatePairStats;
        }
      });
      if (!chosen) return;
      const pair = chosen as RTCIceCandidatePairStats;
      const loc = pair.localCandidateId
        ? (stats.get(pair.localCandidateId) as Record<string, unknown> | undefined)
        : undefined;
      const rem = pair.remoteCandidateId
        ? (stats.get(pair.remoteCandidateId) as Record<string, unknown> | undefined)
        : undefined;

      peer.candidateType = String(rem?.candidateType ?? loc?.candidateType ?? 'direct');
      peer.remoteIp = typeof rem?.address === 'string' ? rem.address : typeof rem?.ip === 'string' ? rem.ip : null;
      peer.remotePort = typeof rem?.port === 'number' ? rem.port : null;
      peer.protocol = String(rem?.protocol ?? loc?.protocol ?? '').toUpperCase() || null;
      if (typeof pair.currentRoundTripTime === 'number') {
        peer.rttMs = Math.max(1, Math.round(pair.currentRoundTripTime * 1000));
      }
      this.emit();
    } catch {
      // Ignore stats failure
    }
  }

  private async sendControl(dc: RTCDataChannel, payload: ControlMessage): Promise<void> {
    if (!this.aesKey || dc.readyState !== 'open') return;
    const envelope = await encryptControlMessage(this.aesKey, payload);
    dc.send(JSON.stringify(envelope));
  }

  private stopConnections(): void {
    this.swarmGen++;
    for (const ws of this.trackerSockets.values()) {
      try {
        ws.onclose = null;
        ws.close();
      } catch {
        // ignore
      }
    }
    this.trackerSockets.clear();
    this.trackerOpenedAt.clear();
    for (const pending of this.pendingOffers.values()) {
      try {
        pending.pc.close();
      } catch {
        // ignore
      }
    }
    for (const peer of this.peers.values()) {
      try {
        peer.dc.onclose = null;
        peer.pc.close();
      } catch {
        // ignore
      }
    }
    if (this.manualPc) {
      try {
        this.manualPc.close();
      } catch {
        // ignore
      }
      this.manualPc = null;
    }
    this.pendingOffers.clear();
    this.answeredOfferIds.clear();
    this.peers.clear();
  }

  private cancelTransfersForPeer(remoteId: string): void {
    for (const [id, st] of this.activeSends.entries()) {
      if (st.peerIds.has(remoteId)) {
        st.peerIds.delete(remoteId);
        if (st.peerIds.size === 0) {
          st.cancelled = true;
          this.activeSends.delete(id);
          const item = this.transfers.get(id);
          this.updateTransferStatus(
            id,
            'cancelled',
            `${formatBytes(item?.size ?? 0)} · Cancelled (peer disconnected)`,
            0,
            false,
          );
        }
      }
    }
    for (const [id, rec] of this.incoming.entries()) {
      if (rec.peerId === remoteId) {
        rec.cancelled = true;
        rec.chunks.length = 0;
        this.incoming.delete(id);
        this.revokeBlob(id);
        this.updateTransferStatus(
          id,
          'cancelled',
          `${formatBytes(rec.size)} · Cancelled (peer disconnected)`,
          0,
          false,
        );
      }
    }
  }

  private cleanupEphemeralTransfers(): void {
    for (const rec of this.incoming.values()) {
      rec.cancelled = true;
      rec.chunks.length = 0;
    }
    this.incoming.clear();
    for (const st of this.activeSends.values()) {
      st.cancelled = true;
    }
    this.activeSends.clear();
    for (const url of this.blobUrls.values()) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    this.blobUrls.clear();
  }

  private revokeBlob(id: string): void {
    const url = this.blobUrls.get(id);
    if (url) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
      this.blobUrls.delete(id);
    }
  }

  private upsertTransfer(item: TransferItem): void {
    this.transfers.set(item.id, item);
    this.emit();
  }

  private updateTransferStatus(
    id: string,
    status: TransferItem['status'],
    detail: string,
    pct: number,
    canCancel: boolean,
  ): void {
    const existing = this.transfers.get(id);
    if (!existing) return;
    this.upsertTransfer({
      ...existing,
      status,
      detail,
      pct,
      speedBps: 0,
      etaSec: null,
      canCancel,
      canSave: status === 'saved' || status === 'verified' || status === 'verified_gcm' ? existing.canSave : false,
      canDiscard: status === 'saved' || status === 'verified' || status === 'verified_gcm' ? existing.canDiscard : false,
      updatedAt: Date.now(),
    });
  }

  private updateAddressBar(): void {
    if (typeof location === 'undefined') return;
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
    try {
      const hostPart = this.pinnedHostPub ? `&h=${encodeURIComponent(this.pinnedHostPub)}` : '';
      history.replaceState(
        null,
        '',
        `?room=${encodeURIComponent(this.room)}#k=${encodeURIComponent(this.keyRaw)}${hostPart}`,
      );
    } catch {
      // ignore
    }
  }

  private async holdWakeLock(): Promise<void> {
    if (this.wakeLock || !navigator.wakeLock?.request) return;
    try {
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLock.addEventListener('release', () => {
        this.wakeLock = null;
      });
    } catch {
      // ignore
    }
  }

  private dropWakeLock(): void {
    if (this.wakeLock) {
      void this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    }
  }
}
