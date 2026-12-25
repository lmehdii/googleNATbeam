import {
  BUFFER_HIGH_WATER_BYTES,
  BUFFER_LOW_THRESHOLD_BYTES,
  DATA_CHANNEL_LABEL,
  DEFAULT_STUN_SERVERS,
  ENCRYPT_PIPELINE_DEPTH,
  TRACKERS_FEED_URL,
  UI_PROGRESS_THROTTLE_MS,
  buildRtcConfig,
  canProcessBinaryChunk,
  canonicalHostPayload,
  canonicalizeWssUrl,
  computeChunkSize,
  computeHostFingerprintB64u,
  decodeDirectSignalAsync,
  detectClient,
  encodeDirectSignalAsync,
  formatBytes,
  formatEta,
  formatSpeed,
  fromBase64Url,
  generateOfferId,
  generatePeerId,
  generateRoomCode,
  generateUuid,
  getRandomBytes,
  isHostControlKind,
  mergeTrackers,
  normalizeRoomCode,
  resolveHostTieBreaker,
  sanitizeFileName,
  shouldReplaceDuplicatePeer,
  sortTrackersByStatusAndLatency,
  toBase64Url,
  validateFileOffer,
} from './protocol';
import {
  PROTOCOL_V3_FRAME_MAGIC,
  PROTOCOL_V3_SUITE,
  PROTOCOL_V3_VERSION,
  buildSignaturePayload,
  canProcessV3Control,
  compareRoleOrder,
  computeKeyConfirmMac,
  computeSessionIdV3,
  computeTranscriptHash,
  constantTimeEqual,
  deriveSasV3,
  deriveSessionKeySchedule,
  validateUncompressedP256Point,
  type HandshakeRole,
  type V3SessionState,
} from './protocolV3';
import {
  createV3SessionContext,
  decryptChunkV3,
  decryptControlMessage,
  decryptControlV3,
  deriveEcdhSharedX32,
  deriveInfoHashBinary,
  destroyV3SessionContext,
  encryptChunkV3,
  encryptControlMessage,
  encryptControlV3,
  generateEcdhKeypair,
  generateIdentityKeypair,
  generateRoomKeyB64u,
  importAes256Key,
  signPayloadBytes,
  verifyPayloadBytes,
  type EcdhKeyPair,
  type IdentityKeyPair,
  type V3SessionContext,
} from './crypto';
import { Sha256 } from './sha256';
import {
  BLOB_GRACE_MS,
  promptSaveFileHandle,
  sanitizeDownloadName,
  supportsSaveFilePicker,
  triggerAnchorDownload,
  type DownloadState,
  type FileSystemWritableLike,
} from './downloads';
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
  NatCheckResult,
  NoticeBanner,
  PeerInfo,
  SharedNote,
  SignedHostFields,
  TrackerEntry,
  TrackerStatus,
  TransferItem,
  V3ControlEnvelope,
} from './types';

const HEARTBEAT_INTERVAL_MS = 8000;
const PEER_IDLE_TIMEOUT_MS = 22000;
const UNVERIFIED_TIMEOUT_MS = 12000;
const PENDING_OFFER_TTL_MS = 90000;
const TRACKER_RECONNECT_INTERVAL_MS = 15000;
const TRACKER_REANNOUNCE_INTERVAL_MS = 45000;
const TRACKER_BASE_BACKOFF_MS = 5000;
const TRACKER_MAX_BACKOFF_MS = 120000;

interface IncomingRecord {
  peerId: string;
  name: string;
  size: number;
  mime: string;
  chunkSize: number;
  sha256: string;
  hasDone: boolean;
  total: number;
  chunks: Array<Uint8Array | null>;
  receivedMask: Uint8Array;
  hasher: Sha256;
  nextHashIdx: number;
  got: number;
  bytes: number;
  startedAt: number;
  lastUiAt: number;
  cancelled: boolean;
  awaitingDone: boolean;
  finalizing: boolean;
  writable: FileSystemWritableLike | null;
  writeChain: Promise<void>;
  savedToDisk: boolean;
}

interface ActiveSendRecord {
  id: string;
  cancelled: boolean;
  peerIds: Set<string>;
}

interface PeerHandshakeTemp {
  localEcdh: EcdhKeyPair;
  localNonce: Uint8Array;
  remoteNonce?: Uint8Array;
  remoteIdPub?: Uint8Array;
  remoteEcdhPub?: Uint8Array;
  remoteIsHost?: boolean;
  remoteCreatedAt?: number;
  remoteHasRoomKey?: boolean;
  role?: HandshakeRole;
  sessionId?: Uint8Array;
  transcriptHash?: Uint8Array;
  expectedRemoteMac?: Uint8Array;
  pendingCtx?: V3SessionContext;
  pendingSas?: { words: string[]; code: string };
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
  v3State: V3SessionState;
  v3Ctx: V3SessionContext | null;
  hs: PeerHandshakeTemp | null;
}

export interface EngineSnapshot {
  room: string;
  keyRaw: string;
  hostPub: string;
  hostFp: string;
  sasWords: string[];
  sasCode: string;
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
  natCheck: NatCheckResult;
  supportsDiskStream: boolean;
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
  private roomKeyBytes: Uint8Array | null = null;
  private identity: IdentityKeyPair | null = null;
  private pinnedHostPub = '';
  private pinnedHostFp = '';
  private hostSeq = 0;
  private isHost = true;
  private sessionClosed = false;
  private roomCreatedAt = Date.now();
  private blockedReason: BlockedReason = '';
  private notice: NoticeBanner | null = null;
  private directSignalOut = '';
  private directSignalStatus = '';
  private natCheck: NatCheckResult = {
    status: 'idle',
    localIps: [],
    publicIp: null,
    natType: '',
    relaySeen: false,
    detail: '',
    checkedAt: 0,
  };

  private swarmGen = 0;
  private dcSeq = 0;
  private currentInfoHash = '';
  private trackerSockets = new Map<string, WebSocket>();
  private trackerOpenedAt = new Map<string, number>();
  private trackerFailCounts = new Map<string, number>();
  private trackerNextRetryAt = new Map<string, number>();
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
  private blobReleaseTimers = new Map<string, ReturnType<typeof setTimeout>>();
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
      ({
        pc: _pc,
        dc: _dc,
        instanceId: _iid,
        connectedAt: _cat,
        lastPingSentAt: _lp,
        lastHostSeq: _lhs,
        v3Ctx: _ctx,
        hs: _hs,
        ...info
      }) => info,
    );

    const primaryPeer = peerList.find((p) => p.verified && p.sasWords) ?? null;
    const transferList = Array.from(this.transfers.values()).sort(
      (a, b) => b.updatedAt - a.updatedAt,
    );

    const activeHostPub = this.isHost ? (this.identity?.pubB64u ?? '') : this.pinnedHostPub;
    const activeHostFp = this.isHost
      ? computeHostFingerprintB64u(this.identity?.pubB64u ?? '')
      : (this.pinnedHostFp || computeHostFingerprintB64u(this.pinnedHostPub));

    return {
      room: this.room,
      keyRaw: this.keyRaw,
      hostPub: activeHostPub,
      hostFp: activeHostFp,
      sasWords: primaryPeer?.sasWords ?? [],
      sasCode: primaryPeer?.sasCode ?? '',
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
      natCheck: this.natCheck,
      supportsDiskStream: supportsSaveFilePicker(),
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  public updateSettings(next: AppSettings, reconnectTrackers = false): void {
    const prevCustom = this.settings.customTrackers.join('\n');
    this.settings = next;
    this.trackerUrls = mergeTrackers(this.settings.customTrackers, this.feedUrls);
    const trackersChanged = next.customTrackers.join('\n') !== prevCustom;
    this.emit();
    // Never tear down live approved peers or active file transfers when saving settings!
    if ((reconnectTrackers || trackersChanged) && !this.sessionClosed && this.currentInfoHash && this.aesKey) {
      const keep = new Set(this.trackerUrls);
      for (const [url, ws] of Array.from(this.trackerSockets.entries())) {
        if (!keep.has(url)) {
          try {
            ws.onclose = null;
            ws.close();
          } catch {
            // ignore
          }
          this.trackerSockets.delete(url);
        }
      }
      for (const url of this.trackerUrls) {
        this.trackerFailCounts.delete(url);
        this.trackerNextRetryAt.delete(url);
      }
      this.reconnectDeadTrackers(true);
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
    pinnedHostPubOrFp?: string | null,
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

    // Purge any legacy exportable JWK stored by older builds; generate fresh non-extractable ECDSA identity in RAM.
    loadPersistedHostIdentity();
    try {
      this.identity = await generateIdentityKeypair();
      if (this.isHost) {
        this.hostSeq = 0;
      }
    } catch {
      this.identity = null;
    }

    if (this.isHost) {
      this.pinnedHostPub = this.identity?.pubB64u ?? '';
      this.pinnedHostFp = computeHostFingerprintB64u(this.pinnedHostPub);
      persistHostRoom(this.room);
      this.persistCurrentHostIdentity();
    } else {
      const rawPin = pinnedHostPubOrFp?.trim() || '';
      if (rawPin && rawPin.length > 32) {
        this.pinnedHostPub = rawPin;
        this.pinnedHostFp = computeHostFingerprintB64u(rawPin);
      } else {
        this.pinnedHostPub = '';
        this.pinnedHostFp = rawPin;
      }
      persistHostRoom(null);
      persistHostIdentity(null);
    }

    this.updateAddressBar();
    this.trackerUrls = mergeTrackers(this.settings.customTrackers, this.feedUrls);
    this.emit();

    try {
      this.roomKeyBytes = fromBase64Url(this.keyRaw);
      this.aesKey = await importAes256Key(this.keyRaw);
    } catch (err) {
      this.roomKeyBytes = null;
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
    // Ephemeral non-extractable keys stay strictly in RAM; never write private JWKs to browser storage.
    persistHostIdentity(null);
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
      this.trackerFailCounts.delete(url);
      this.trackerNextRetryAt.delete(url);
      this.trackerLatencies.set(url, Math.max(1, Date.now() - t0));
      this.trackerStatuses.set(url, 'connected');
      this.emit();
      await this.announceOnSocket(ws, infoHash);
    };

    ws.onerror = () => {
      clearTimeout(timer);
      if (currentGen !== this.swarmGen) return;
      this.scheduleTrackerBackoff(url);
      this.trackerStatuses.set(url, 'error');
      this.emit();
    };

    ws.onclose = () => {
      clearTimeout(timer);
      if (this.trackerSockets.get(url) === ws) {
        this.trackerSockets.delete(url);
      }
      if (currentGen !== this.swarmGen) return;
      this.scheduleTrackerBackoff(url);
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

  private scheduleTrackerBackoff(url: string): void {
    const fails = Math.min(6, (this.trackerFailCounts.get(url) ?? 0) + 1);
    this.trackerFailCounts.set(url, fails);
    const delay = Math.min(TRACKER_MAX_BACKOFF_MS, TRACKER_BASE_BACKOFF_MS * Math.pow(2, fails - 1));
    this.trackerNextRetryAt.set(url, Date.now() + delay);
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
        const nextAllowed = this.trackerNextRetryAt.get(url) ?? 0;
        if (!forceReannounce && now < nextAllowed) continue;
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
    void this.startSwarm(this.room, this.keyRaw, false, this.pinnedHostPub || this.pinnedHostFp || null);
  }

  public retryTrackers(): void {
    if (this.sessionClosed) return;
    this.lastAnnounceAt = 0;
    for (const url of this.trackerUrls) {
      this.trackerFailCounts.delete(url);
      this.trackerNextRetryAt.delete(url);
    }
    if (this.currentInfoHash && this.aesKey) {
      this.trackerUrls = mergeTrackers(this.settings.customTrackers, this.feedUrls);
      this.reconnectDeadTrackers(true);
      this.emit();
      return;
    }
    void this.startSwarm(this.room, this.keyRaw, this.isHost, this.pinnedHostPub || this.pinnedHostFp || null);
  }

  public async testNetworkNat(): Promise<void> {
    if (typeof RTCPeerConnection === 'undefined') {
      this.natCheck = {
        status: 'error',
        localIps: [],
        publicIp: null,
        natType: 'Unavailable',
        relaySeen: false,
        detail: 'WebRTC is unavailable in this browser.',
        checkedAt: Date.now(),
      };
      this.emit();
      return;
    }
    this.natCheck = {
      status: 'running',
      localIps: [],
      publicIp: null,
      natType: 'Testing…',
      relaySeen: false,
      detail: 'Probing STUN servers…',
      checkedAt: Date.now(),
    };
    this.emit();

    const localIps = new Set<string>();
    const srflxIps = new Set<string>();
    const srflxPorts = new Set<number>();
    let relaySeen = false;

    const pc = new RTCPeerConnection({ iceServers: [...DEFAULT_STUN_SERVERS] });
    try {
      pc.createDataChannel('nat-probe');
      pc.onicecandidate = (ev) => {
        const cand = ev.candidate;
        if (!cand?.candidate) return;
        const type = cand.type;
        const addr = cand.address;
        if (type === 'host' && addr && !addr.endsWith('.local')) localIps.add(addr);
        if (type === 'srflx' && addr) {
          srflxIps.add(addr);
          if (typeof cand.port === 'number') srflxPorts.add(cand.port);
        }
        if (type === 'relay') relaySeen = true;
      };
      await pc.setLocalDescription(await pc.createOffer());
      await waitIceComplete(pc, 3500);

      const pubList = Array.from(srflxIps);
      const locList = Array.from(localIps);
      const publicIp = pubList[0] ?? null;

      if (srflxPorts.size > 1 || pubList.length > 1) {
        this.natCheck = {
          status: 'warn',
          localIps: locList,
          publicIp,
          natType: 'Symmetric / Strict NAT',
          relaySeen,
          detail: 'Public port varies across STUN servers. Add a TURN relay if remote peers time out.',
          checkedAt: Date.now(),
        };
      } else if (publicIp) {
        this.natCheck = {
          status: 'ok',
          localIps: locList,
          publicIp,
          natType: 'Direct P2P ready',
          relaySeen,
          detail: `STUN reached (${publicIp}). Direct connections should work across most networks.`,
          checkedAt: Date.now(),
        };
      } else {
        this.natCheck = {
          status: 'warn',
          localIps: locList,
          publicIp: null,
          natType: 'No public STUN reply',
          relaySeen,
          detail: 'UDP STUN may be blocked by a firewall or VPN. Same Wi-Fi or TURN relay will still work.',
          checkedAt: Date.now(),
        };
      }
    } catch {
      this.natCheck = {
        status: 'error',
        localIps: [],
        publicIp: null,
        natType: 'Check failed',
        relaySeen: false,
        detail: 'Could not run STUN probe.',
        checkedAt: Date.now(),
      };
    } finally {
      try {
        pc.close();
      } catch {
        // ignore
      }
      this.emit();
    }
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
    this.pinnedHostFp = '';
    this.identity = null;
    if (this.roomKeyBytes) {
      this.roomKeyBytes.fill(0);
      this.roomKeyBytes = null;
    }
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
      await this.sendControl(peer.dc, msg, peer);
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
      canSaveAgain: false,
      canFreeRam: false,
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
        await this.sendControl(
          peer.dc,
          {
            kind: 'file:offer',
            id,
            name: cleanName,
            size: file.size,
            mime: file.type || 'application/octet-stream',
            sha256: '',
            totalChunks,
            chunkSize,
            senderName: this.settings.deviceName,
          },
          peer,
        );
      }

      // Compute full SHA-256 independently of peer availability so one peer disconnecting
      // can never corrupt the checksum sent to other recipients.
      const hasher = new Sha256();
      const startedAt = Date.now();
      let lastUiAt = 0;
      const fileHashPromise = (async (): Promise<string> => {
        for (let index = 0; index < totalChunks; index++) {
          if (sendState.cancelled) return '';
          const start = index * chunkSize;
          const end = Math.min(file.size, start + chunkSize);
          const plain = new Uint8Array(await file.slice(start, end).arrayBuffer());
          hasher.update(plain);
        }
        return hasher.digestHex();
      })();

      // Per-peer independent send loops prevent one slow peer from stalling faster peers.
      const primaryPid = Array.from(targetIds)[0];
      const sendToPeer = async (pid: string): Promise<boolean> => {
        const peer = this.peers.get(pid);
        if (!peer || peer.admission !== 'approved' || !peer.v3Ctx || peer.dc.readyState !== 'open') return false;
        const v3Ctx = peer.v3Ctx;
        const isProgressOwner = pid === primaryPid;
        let peerSentAny = false;

        for (let base = 0; base < totalChunks; base += ENCRYPT_PIPELINE_DEPTH) {
          if (sendState.cancelled) break;
          const batchCount = Math.min(ENCRYPT_PIPELINE_DEPTH, totalChunks - base);
          const tasks: Array<Promise<{ index: number; end: number; packet: Uint8Array }>> = [];

          for (let k = 0; k < batchCount; k++) {
            const index = base + k;
            const start = index * chunkSize;
            const end = Math.min(file.size, start + chunkSize);
            tasks.push(
              file
                .slice(start, end)
                .arrayBuffer()
                .then(async (ab) => {
                  const plain = new Uint8Array(ab);
                  const packet = await encryptChunkV3(v3Ctx, id, index, plain);
                  return { index, end, packet };
                }),
            );
          }

          const batch = await Promise.all(tasks);
          if (sendState.cancelled) break;

          let lastEnd = 0;
          for (const item of batch) {
            if (sendState.cancelled) break;
            const curPeer = this.peers.get(pid);
            if (!curPeer || curPeer.admission !== 'approved' || curPeer.dc.readyState !== 'open') {
              return peerSentAny;
            }
            if (curPeer.dc.bufferedAmount > BUFFER_HIGH_WATER_BYTES) {
              await waitBufferLow(curPeer.dc, BUFFER_LOW_THRESHOLD_BYTES, sendState);
            }
            if (!sendState.cancelled && curPeer.dc.readyState === 'open') {
              curPeer.dc.send(item.packet as unknown as ArrayBufferView<ArrayBuffer>);
              peerSentAny = true;
              lastEnd = item.end;
            }
          }

          if (isProgressOwner && lastEnd > 0) {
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
                canSaveAgain: false,
                canFreeRam: false,
                canDiscard: false,
                updatedAt: now,
              });
            }
          }
        }
        return peerSentAny;
      };

      const peerResults = await Promise.all(Array.from(sendState.peerIds).map((pid) => sendToPeer(pid)));
      const sentAnyOverall = peerResults.some(Boolean);
      const sha = await fileHashPromise;

      if (!sendState.cancelled && this.activeSends.has(id)) {
        if (totalChunks > 0 && !sentAnyOverall) {
          this.activeSends.delete(id);
          this.updateTransferStatus(id, 'failed', `${formatBytes(file.size)} · Peer disconnected`, 0, false);
          return;
        }
        if (sendState.cancelled || !sha) return;
        for (const pid of Array.from(sendState.peerIds)) {
          const peer = this.peers.get(pid);
          if (peer && peer.admission === 'approved' && peer.dc.readyState === 'open') {
            await this.sendControl(peer.dc, { kind: 'file:done', id, sha256: sha }, peer);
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
          void this.sendControl(peer.dc, { kind: 'file:cancel', id }, peer);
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
            void this.sendControl(peer.dc, { kind: 'file:cancel', id }, peer);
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
      if (rec.writable) {
        void rec.writable.abort?.().catch(() => {});
        rec.writable = null;
      }
      this.incoming.delete(id);
      this.revokeBlob(id);
      if (!fromRemote) {
        const peer = this.peers.get(rec.peerId);
        if (peer && peer.dc.readyState === 'open') {
          void this.sendControl(peer.dc, { kind: 'file:cancel', id }, peer);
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

  private scheduleBlobAutoRelease(id: string): void {
    const prev = this.blobReleaseTimers.get(id);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.blobReleaseTimers.delete(id);
      if (!this.blobUrls.has(id)) return;
      this.revokeBlob(id);
      const cur = this.transfers.get(id);
      if (!cur) return;
      const verifyTag = cur.verified === false ? 'Hash mismatch' : 'SHA-256 verified';
      this.upsertTransfer({
        ...cur,
        status: 'saved',
        downloadState: 'released',
        detail: `${formatBytes(cur.size)} · Downloaded · ${verifyTag}`,
        blobUrl: undefined,
        canCancel: false,
        canSave: false,
        canSaveAgain: false,
        canFreeRam: false,
        canDiscard: false,
        updatedAt: Date.now(),
      });
    }, BLOB_GRACE_MS);
    this.blobReleaseTimers.set(id, timer);
  }

  public saveFile(id: string): void {
    const existing = this.transfers.get(id);
    const url = this.blobUrls.get(id);
    if (!existing || !url) return;
    triggerAnchorDownload(url, sanitizeDownloadName(existing.name));
    const verifyTag = existing.verified === false ? 'Hash mismatch' : 'SHA-256 verified';
    this.upsertTransfer({
      ...existing,
      status: 'saved',
      downloadState: 'downloaded',
      detail: `${formatBytes(existing.size)} · Downloaded · ${verifyTag}`,
      canCancel: false,
      canSave: false,
      canSaveAgain: true,
      canFreeRam: true,
      canDiscard: false,
      updatedAt: Date.now(),
    });
    // Safe 10-minute grace window so slow/mobile downloads never break.
    this.scheduleBlobAutoRelease(id);
  }

  public saveAndClearFile(id: string): void {
    this.saveFile(id);
  }

  public releaseReceivedFile(id: string): void {
    this.revokeBlob(id);
    const existing = this.transfers.get(id);
    if (!existing) return;
    const wasDownloaded = existing.downloadState === 'downloaded' || existing.status === 'saved';
    const verifyTag = existing.verified === false ? 'Hash mismatch' : 'SHA-256 verified';
    this.upsertTransfer({
      ...existing,
      status: wasDownloaded ? 'saved' : 'discarded',
      downloadState: 'released',
      detail: wasDownloaded
        ? `${formatBytes(existing.size)} · Downloaded · ${verifyTag}`
        : `${formatBytes(existing.size)} · Memory freed`,
      blobUrl: undefined,
      canCancel: false,
      canSave: false,
      canSaveAgain: false,
      canFreeRam: false,
      canDiscard: false,
      updatedAt: Date.now(),
    });
  }

  public discardReceivedFile(id: string): void {
    this.releaseReceivedFile(id);
  }

  public async streamIncomingToDisk(id: string): Promise<boolean> {
    const rec = this.incoming.get(id);
    if (!rec || rec.cancelled || rec.writable || !supportsSaveFilePicker()) return false;
    const handle = await promptSaveFileHandle(sanitizeDownloadName(rec.name));
    if (!handle) return false;
    try {
      const writable = await handle.createWritable({ keepExistingData: false });
      rec.writable = writable;
      rec.savedToDisk = true;
      // Flush any chunks already buffered in RAM directly to disk and free them.
      for (let i = 0; i < rec.chunks.length; i++) {
        const chunk = rec.chunks[i];
        if (!chunk) continue;
        const pos = i * rec.chunkSize;
        rec.writeChain = rec.writeChain.then(() =>
          writable.write({ type: 'write', position: pos, data: chunk }),
        );
        rec.chunks[i] = null;
      }
      await rec.writeChain;
      this.emit();
      return true;
    } catch {
      rec.writable = null;
      rec.savedToDisk = false;
      return false;
    }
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
      }
      this.pinnedHostPub = this.identity.pubB64u;
      this.pinnedHostFp = computeHostFingerprintB64u(this.identity.pubB64u);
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
        this.stopConnections();
        this.cleanupEphemeralTransfers();
        this.sessionClosed = false;
        this.isHost = false;
        this.blockedReason = '';
        persistHostRoom(null);
        persistHostIdentity(null);

        // Adopt room, encryption key, and pinned host identity directly from NB1 offer.
        if (parsed.room) this.room = parsed.room;
        if (parsed.key) {
          this.keyRaw = parsed.key;
          this.roomKeyBytes = fromBase64Url(parsed.key);
          this.aesKey = await importAes256Key(parsed.key);
        }
        if (parsed.hostPub) {
          this.pinnedHostPub = parsed.hostPub;
          this.pinnedHostFp = computeHostFingerprintB64u(parsed.hostPub);
        }
        this.identity = await generateIdentityKeypair();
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
    if (peer.v3Ctx) {
      destroyV3SessionContext(peer.v3Ctx);
      peer.v3Ctx = null;
    }
    if (peer.hs?.pendingCtx) {
      destroyV3SessionContext(peer.hs.pendingCtx);
    }
    peer.hs = null;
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
      const localEcdh = await generateEcdhKeypair();
      const localNonce = getRandomBytes(32);
      const peerRecord: PeerConnectionRecord = {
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
        sasCode: null,
        protocolVersion: PROTOCOL_V3_VERSION,
        v3State: 'transport_connected',
        isIpOnlyPaired: false,
        connectedAt: now,
        lastSeenAt: now,
        lastPingSentAt: 0,
        lastHostSeq: 0,
        v3Ctx: null,
        hs: { localEcdh, localNonce },
      };
      this.peers.set(sessionId, peerRecord);
      this.emit();

      if (!this.identity) {
        this.removePeer(sessionId);
        return;
      }
      peerRecord.v3State = 'hs_init_sent';
      await this.sendControl(
        dc,
        {
          kind: 'hs:init',
          v: PROTOCOL_V3_VERSION,
          suite: PROTOCOL_V3_SUITE,
          room: this.room,
          instanceId: this.myInstanceId,
          idPub: this.identity.pubB64u,
          ecdhPub: localEcdh.pubB64u,
          nonce: toBase64Url(localNonce),
          isHost: this.isHost,
          createdAt: this.roomCreatedAt,
          hasRoomKey: Boolean(this.roomKeyBytes && this.roomKeyBytes.byteLength === 32),
          name: this.settings.deviceName,
          deviceType: this.selfClient.deviceType,
          os: this.selfClient.os,
          browser: this.selfClient.browser,
        },
        peerRecord,
      );
    };

    dc.onclose = () => {
      if (this.peers.get(sessionId)?.dc !== dc) return;
      this.removePeer(sessionId);
    };

    const earlyChunks = new Map<string, Uint8Array[]>();
    let pendingCtrl = 0;

    const finalizeV3Identity = async (
      peer: PeerConnectionRecord,
      remoteInstanceId: string,
      remotePub: string,
      remoteIsHost: boolean,
      remoteCreatedAt: number,
      meta: { name?: string; deviceType?: string; os?: string; browser?: string },
      sas: { words: string[]; code: string },
    ): Promise<boolean> => {
      peer.name = String(meta.name || 'Remote device').slice(0, 40);
      peer.deviceType =
        meta.deviceType === 'mobile' || meta.deviceType === 'tablet' ? meta.deviceType : 'desktop';
      peer.os = String(meta.os || 'Unknown OS').slice(0, 24);
      peer.browser = String(meta.browser || 'Browser').slice(0, 24);
      peer.remoteIsHost = remoteIsHost;
      peer.instanceId = remoteInstanceId;
      peer.pub = remotePub;
      peer.sasWords = sas.words;
      peer.sasCode = sas.code;
      peer.verified = true;
      peer.protocolVersion = PROTOCOL_V3_VERSION;
      peer.v3State = 'awaiting_approval';

      // Deduplicate strictly by verified instanceId.
      this.deduplicateByInstanceId(sessionId, remoteInstanceId);
      if (!this.peers.has(sessionId)) return false;

      // Only tie-break when both claim host (never promote guest-guest!).
      const iAmHost = resolveHostTieBreaker(
        { isHost: this.isHost, createdAt: this.roomCreatedAt, instanceId: this.myInstanceId },
        { isHost: remoteIsHost, createdAt: remoteCreatedAt, instanceId: remoteInstanceId },
      );
      if (this.isHost && !iAmHost) {
        this.isHost = false;
        persistHostRoom(null);
        persistHostIdentity(null);
      }

      // Drop guest-to-guest connections in multi-peer rooms so guests talk only to Host.
      if (!this.isHost && !peer.remoteIsHost) {
        this.removePeer(sessionId);
        return false;
      }

      // Verify host identity against pinned full pubkey (&h=) or compact fingerprint (&hf=).
      const remoteFp = computeHostFingerprintB64u(remotePub);
      const pubMismatch = this.pinnedHostPub && remotePub !== this.pinnedHostPub;
      const fpMismatch = this.pinnedHostFp && remoteFp !== this.pinnedHostFp;
      if (!this.isHost && peer.remoteIsHost && (pubMismatch || fpMismatch)) {
        this.notice = {
          id: generateUuid(),
          tone: 'error',
          title: 'Host identity mismatch',
          message: 'A peer claimed to be Host with a different cryptographic key than your invite link.',
        };
        this.removePeer(sessionId);
        return false;
      }

      peer.admission = peer.admission === 'approved' ? 'approved' : 'pending';
      this.emit();

      if (this.isHost && this.settings.autoAccept && !peer.isIpOnlyPaired && peer.admission === 'pending') {
        this.acceptPeer(sessionId);
      }
      return true;
    };

    const processChunk = async (rawBytes: Uint8Array) => {
      const peer = this.peers.get(sessionId);
      // Strict Protocol v3: require authenticated v3Ctx AND approved admission AND 0x03 frame magic.
      if (!peer || !peer.v3Ctx || !canProcessBinaryChunk(peer.admission, peer.verified)) return;
      if (rawBytes.byteLength < 2 || rawBytes[0] !== PROTOCOL_V3_FRAME_MAGIC) return;
      peer.lastSeenAt = Date.now();

      let decrypted: { id: string; idx: number; plain: Uint8Array };
      try {
        decrypted = await decryptChunkV3(peer.v3Ctx, rawBytes);
      } catch {
        // Ignore replayed/spoofed frames without destroying active valid transfers unless active rec failed auth.
        return;
      }

      const rec = this.incoming.get(decrypted.id);
      if (!rec) {
        if (pendingCtrl > 0) {
          const list = earlyChunks.get(decrypted.id) ?? [];
          if (list.length < 64) {
            list.push(rawBytes.slice());
            earlyChunks.set(decrypted.id, list);
          }
        }
        return;
      }
      if (rec.cancelled || decrypted.idx < 0 || decrypted.idx >= rec.total) return;
      if (rec.receivedMask[decrypted.idx] === 1) return; // Ignore duplicate chunk index
      rec.receivedMask[decrypted.idx] = 1;

      const plain = decrypted.plain;
      if (rec.nextHashIdx === decrypted.idx) {
        rec.hasher.update(plain);
        rec.nextHashIdx++;
        while (rec.nextHashIdx < rec.total && rec.chunks[rec.nextHashIdx]) {
          rec.hasher.update(rec.chunks[rec.nextHashIdx]!);
          if (rec.writable) {
            const flushIdx = rec.nextHashIdx;
            const flushData = rec.chunks[flushIdx]!;
            const pos = flushIdx * rec.chunkSize;
            rec.writeChain = rec.writeChain.then(() =>
              rec.writable!.write({ type: 'write', position: pos, data: flushData }),
            );
            rec.chunks[flushIdx] = null;
          }
          rec.nextHashIdx++;
        }
      }

      if (rec.writable && rec.nextHashIdx > decrypted.idx) {
        const pos = decrypted.idx * rec.chunkSize;
        rec.writeChain = rec.writeChain.then(() =>
          rec.writable!.write({ type: 'write', position: pos, data: plain }),
        );
        rec.got++;
        rec.bytes += plain.byteLength;
      } else if (!rec.chunks[decrypted.idx]) {
        rec.chunks[decrypted.idx] = plain;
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
          id: decrypted.id,
          name: rec.name,
          size: rec.size,
          mime: rec.mime,
          direction: 'receive',
          transferred: rec.bytes,
          pct,
          speedBps: speed,
          etaSec: speed > 0 ? Math.ceil(rem / speed) : null,
          status: 'active',
          detail: `${formatBytes(rec.bytes)} / ${formatBytes(rec.size)} · ${formatSpeed(speed)} · ETA ${formatEta(rem, speed)}${rec.savedToDisk ? ' · disk' : ''}`,
          canCancel: true,
          canSave: false,
          canSaveAgain: false,
          canFreeRam: false,
          canDiscard: false,
          updatedAt: now,
        });
      }

      if (rec.got >= rec.total) {
        if (rec.hasDone || rec.sha256) {
          await this.finalizeIncoming(decrypted.id, dc);
        } else {
          rec.awaitingDone = true;
          this.updateTransferStatus(
            decrypted.id,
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
      if (!peer) return;

      const isBinary =
        event.data instanceof ArrayBuffer ||
        ArrayBuffer.isView(event.data) ||
        (typeof Blob !== 'undefined' && event.data instanceof Blob);

      if (isBinary) {
        if (!peer.v3Ctx || !canProcessBinaryChunk(peer.admission, peer.verified)) return;
        const rawBytes =
          event.data instanceof ArrayBuffer
            ? new Uint8Array(event.data)
            : ArrayBuffer.isView(event.data)
              ? new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength)
              : new Uint8Array(await event.data.arrayBuffer());
        await processChunk(rawBytes);
        return;
      }

      let rawEnv: Partial<ControlEnvelope & V3ControlEnvelope>;
      try {
        rawEnv = JSON.parse(String(event.data)) as Partial<ControlEnvelope & V3ControlEnvelope>;
      } catch {
        return;
      }

      pendingCtrl++;
      try {
        let msg: ControlMessage;
        let usedV3 = false;

        if (rawEnv?._nb3) {
          // Strict Protocol v3 envelope — requires established v3Ctx and passes replay check.
          if (!peer.v3Ctx) return;
          try {
            msg = await decryptControlV3(peer.v3Ctx, rawEnv as V3ControlEnvelope);
            usedV3 = true;
          } catch {
            // Do NOT fall back to room key when a v3 envelope fails auth or replay check!
            return;
          }
        } else if (rawEnv?._wt && this.aesKey) {
          // Strict no-downgrade: once v3Ctx is active, NEVER accept _wt room-key envelopes!
          if (peer.v3Ctx || peer.v3State === 'hs_confirmed' || peer.v3State === 'awaiting_approval' || peer.v3State === 'ready') {
            this.notice = {
              id: generateUuid(),
              tone: 'error',
              title: 'Rejected downgrade attempt',
              message: 'A peer sent a legacy room-key message after secure session setup.',
            };
            this.removePeer(sessionId);
            return;
          }
          try {
            msg = await decryptControlMessage(this.aesKey, rawEnv as ControlEnvelope);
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
          // Reject legacy v2 clients cleanly instead of downgrading.
          if (msg.kind === 'hello') {
            void this.sendControl(
              dc,
              { kind: 'hs:error', v: PROTOCOL_V3_VERSION, reason: 'Protocol v3 required — update this device.' },
              peer,
            );
            this.notice = {
              id: generateUuid(),
              tone: 'warn',
              title: 'Update required',
              message: 'The other device uses an older NATBeam protocol. Update both devices to connect securely.',
            };
            this.removePeer(sessionId);
            return;
          }
        } else {
          return;
        }

        if (!canProcessV3Control(peer.v3State, msg.kind)) return;
        peer.lastSeenAt = Date.now();

        if (msg.kind === 'hs:error') {
          this.notice = {
            id: generateUuid(),
            tone: 'warn',
            title: 'Connection incompatible',
            message: String(msg.reason || 'Peer rejected Protocol v3 handshake.'),
          };
          this.removePeer(sessionId);
          return;
        }

        if (msg.kind === 'hs:init' && !usedV3) {
          if (
            msg.v !== PROTOCOL_V3_VERSION ||
            msg.suite !== PROTOCOL_V3_SUITE ||
            normalizeRoomCode(msg.room || '') !== this.room ||
            !msg.hasRoomKey ||
            !this.roomKeyBytes ||
            !this.identity ||
            !peer.hs
          ) {
            this.removePeer(sessionId);
            return;
          }
          const remoteInstanceId = String(msg.instanceId || '').trim();
          if (!remoteInstanceId || remoteInstanceId === this.myInstanceId) {
            this.removePeer(sessionId);
            return;
          }
          const remoteIdPub = fromBase64Url(msg.idPub);
          const remoteEcdhPub = fromBase64Url(msg.ecdhPub);
          const remoteNonce = fromBase64Url(msg.nonce);
          if (
            !validateUncompressedP256Point(remoteIdPub) ||
            !validateUncompressedP256Point(remoteEcdhPub) ||
            remoteNonce.byteLength !== 32
          ) {
            this.removePeer(sessionId);
            return;
          }

          peer.hs.remoteNonce = remoteNonce;
          peer.hs.remoteIdPub = remoteIdPub;
          peer.hs.remoteEcdhPub = remoteEcdhPub;
          peer.hs.remoteIsHost = Boolean(msg.isHost);
          peer.hs.remoteCreatedAt = Number(msg.createdAt || Date.now());
          peer.hs.remoteHasRoomKey = true;
          peer.instanceId = remoteInstanceId;
          peer.name = String(msg.name || 'Remote device').slice(0, 40);
          peer.deviceType =
            msg.deviceType === 'mobile' || msg.deviceType === 'tablet' ? msg.deviceType : 'desktop';
          peer.os = String(msg.os || 'Unknown OS').slice(0, 24);
          peer.browser = String(msg.browser || 'Browser').slice(0, 24);

          const myRole = compareRoleOrder(this.myInstanceId, remoteInstanceId);
          peer.hs.role = myRole;

          if (myRole === 'responder') {
            const sessionIdBytes = computeSessionIdV3(this.room, remoteNonce, peer.hs.localNonce);
            const tHash = computeTranscriptHash({
              roomCode: this.room,
              sessionId: sessionIdBytes,
              transport: 'webrtc',
              initiatorInstanceId: remoteInstanceId,
              responderInstanceId: this.myInstanceId,
              initiatorIdPub: remoteIdPub,
              responderIdPub: fromBase64Url(this.identity.pubB64u),
              initiatorEcdhPub: remoteEcdhPub,
              responderEcdhPub: fromBase64Url(peer.hs.localEcdh.pubB64u),
              initiatorNonce: remoteNonce,
              responderNonce: peer.hs.localNonce,
              initiatorIsHost: Boolean(msg.isHost),
              responderIsHost: this.isHost,
              hasRoomKey: true,
            });
            const sharedX = await deriveEcdhSharedX32(peer.hs.localEcdh.privateKey, msg.ecdhPub);
            const schedule = deriveSessionKeySchedule(sharedX, tHash, this.roomKeyBytes);
            const sas = deriveSasV3(schedule.sasSecret, tHash);
            const respMac = computeKeyConfirmMac('responder', schedule.confirmRespKey, tHash);
            const expectedInitMac = computeKeyConfirmMac('initiator', schedule.confirmInitKey, tHash);
            const respSig = await signPayloadBytes(
              this.identity.privateKey,
              buildSignaturePayload('responder', tHash),
            );
            const pendingCtx = await createV3SessionContext('responder', sessionIdBytes, schedule);

            peer.hs.sessionId = sessionIdBytes;
            peer.hs.transcriptHash = tHash;
            peer.hs.expectedRemoteMac = expectedInitMac;
            peer.hs.pendingCtx = pendingCtx;
            peer.hs.pendingSas = { words: sas.words, code: sas.code };
            peer.v3State = 'hs_resp_sent';

            await this.sendControl(
              dc,
              {
                kind: 'hs:resp',
                v: PROTOCOL_V3_VERSION,
                suite: PROTOCOL_V3_SUITE,
                room: this.room,
                instanceId: this.myInstanceId,
                idPub: this.identity.pubB64u,
                ecdhPub: peer.hs.localEcdh.pubB64u,
                nonce: toBase64Url(peer.hs.localNonce),
                isHost: this.isHost,
                createdAt: this.roomCreatedAt,
                hasRoomKey: true,
                sig: respSig,
                mac: toBase64Url(respMac),
                name: this.settings.deviceName,
                deviceType: this.selfClient.deviceType,
                os: this.selfClient.os,
                browser: this.selfClient.browser,
              },
              peer,
            );
          }
          return;
        }

        if (msg.kind === 'hs:resp' && !usedV3) {
          if (
            msg.v !== PROTOCOL_V3_VERSION ||
            msg.suite !== PROTOCOL_V3_SUITE ||
            normalizeRoomCode(msg.room || '') !== this.room ||
            !msg.hasRoomKey ||
            !this.roomKeyBytes ||
            !this.identity ||
            !peer.hs ||
            peer.hs.role !== 'initiator'
          ) {
            this.removePeer(sessionId);
            return;
          }
          const remoteInstanceId = String(msg.instanceId || '').trim();
          const remoteIdPub = fromBase64Url(msg.idPub);
          const remoteEcdhPub = fromBase64Url(msg.ecdhPub);
          const remoteNonce = fromBase64Url(msg.nonce);
          if (
            remoteInstanceId !== peer.instanceId ||
            !validateUncompressedP256Point(remoteIdPub) ||
            !validateUncompressedP256Point(remoteEcdhPub) ||
            remoteNonce.byteLength !== 32
          ) {
            this.removePeer(sessionId);
            return;
          }
          const sessionIdBytes = computeSessionIdV3(this.room, peer.hs.localNonce, remoteNonce);
          const tHash = computeTranscriptHash({
            roomCode: this.room,
            sessionId: sessionIdBytes,
            transport: 'webrtc',
            initiatorInstanceId: this.myInstanceId,
            responderInstanceId: remoteInstanceId,
            initiatorIdPub: fromBase64Url(this.identity.pubB64u),
            responderIdPub: remoteIdPub,
            initiatorEcdhPub: fromBase64Url(peer.hs.localEcdh.pubB64u),
            responderEcdhPub: remoteEcdhPub,
            initiatorNonce: peer.hs.localNonce,
            responderNonce: remoteNonce,
            initiatorIsHost: this.isHost,
            responderIsHost: Boolean(msg.isHost),
            hasRoomKey: true,
          });
          const sigOk = await verifyPayloadBytes(
            msg.idPub,
            buildSignaturePayload('responder', tHash),
            msg.sig,
          );
          if (!sigOk) {
            this.removePeer(sessionId);
            return;
          }
          const sharedX = await deriveEcdhSharedX32(peer.hs.localEcdh.privateKey, msg.ecdhPub);
          const schedule = deriveSessionKeySchedule(sharedX, tHash, this.roomKeyBytes);
          const expectedRespMac = computeKeyConfirmMac('responder', schedule.confirmRespKey, tHash);
          if (!constantTimeEqual(fromBase64Url(msg.mac), expectedRespMac)) {
            this.removePeer(sessionId);
            return;
          }
          const initMac = computeKeyConfirmMac('initiator', schedule.confirmInitKey, tHash);
          const initSig = await signPayloadBytes(
            this.identity.privateKey,
            buildSignaturePayload('initiator', tHash),
          );
          const sas = deriveSasV3(schedule.sasSecret, tHash);
          const ctx = await createV3SessionContext('initiator', sessionIdBytes, schedule);

          // Send hs:confirm using room-key wrapper strictly BEFORE installing peer.v3Ctx.
          await this.sendControl(
            dc,
            {
              kind: 'hs:confirm',
              v: PROTOCOL_V3_VERSION,
              sig: initSig,
              mac: toBase64Url(initMac),
            },
            peer,
          );

          // From this line onward, peer.v3Ctx is active — ZERO room-key fallback allowed!
          peer.v3Ctx = ctx;
          peer.hs = null;
          peer.v3State = 'hs_confirmed';

          await finalizeV3Identity(
            peer,
            remoteInstanceId,
            msg.idPub,
            Boolean(msg.isHost),
            Number(msg.createdAt || Date.now()),
            msg,
            { words: sas.words, code: sas.code },
          );
          return;
        }

        if (msg.kind === 'hs:confirm' && !usedV3) {
          if (
            msg.v !== PROTOCOL_V3_VERSION ||
            !peer.hs ||
            peer.hs.role !== 'responder' ||
            !peer.hs.pendingCtx ||
            !peer.hs.transcriptHash ||
            !peer.hs.remoteIdPub ||
            !peer.hs.expectedRemoteMac ||
            !peer.hs.pendingSas
          ) {
            this.removePeer(sessionId);
            return;
          }
          const remotePubB64u = toBase64Url(peer.hs.remoteIdPub);
          const sigOk = await verifyPayloadBytes(
            remotePubB64u,
            buildSignaturePayload('initiator', peer.hs.transcriptHash),
            msg.sig,
          );
          const macOk = constantTimeEqual(fromBase64Url(msg.mac), peer.hs.expectedRemoteMac);
          if (!sigOk || !macOk) {
            this.removePeer(sessionId);
            return;
          }

          const ctx = peer.hs.pendingCtx;
          const sas = peer.hs.pendingSas;
          const remoteInstanceId = peer.instanceId;
          const remoteIsHost = Boolean(peer.hs.remoteIsHost);
          const remoteCreatedAt = Number(peer.hs.remoteCreatedAt || Date.now());
          const meta = {
            name: peer.name,
            deviceType: peer.deviceType,
            os: peer.os,
            browser: peer.browser,
          };

          peer.v3Ctx = ctx;
          peer.hs = null;
          peer.v3State = 'hs_confirmed';

          await finalizeV3Identity(
            peer,
            remoteInstanceId,
            remotePubB64u,
            remoteIsHost,
            remoteCreatedAt,
            meta,
            sas,
          );
          return;
        }

        // All post-handshake messages MUST arrive over the authenticated _nb3 directional channel.
        if (!usedV3 || !peer.v3Ctx) return;

        if (msg.kind === 'ping') {
          void this.sendControl(dc, { kind: 'pong', ts: Number(msg.ts || Date.now()) }, peer);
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
          if (this.pinnedHostFp && computeHostFingerprintB64u(m.hostPub) !== this.pinnedHostFp) return;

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
            this.pinnedHostFp = computeHostFingerprintB64u(m.hostPub);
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
            peer.v3State = 'ready';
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
          const cid = String(msg.id || '');
          const recv = this.incoming.get(cid);
          const send = this.activeSends.get(cid);
          // Ownership check: only the owning sender/recipient may cancel a transfer.
          if (recv && recv.peerId !== sessionId) return;
          if (send && !send.peerIds.has(sessionId)) return;
          await this.cancelTransfer(cid, true);
          return;
        }

        if (msg.kind === 'file:offer') {
          const size = Math.max(0, Number(msg.size || 0));
          const chunkSize =
            typeof msg.chunkSize === 'number' && msg.chunkSize > 0
              ? msg.chunkSize
              : computeChunkSize(null);
          const rawTotal = Number(msg.totalChunks ?? (size > 0 ? Math.ceil(size / chunkSize) : 0));
          const total = rawTotal >= 0 ? rawTotal : 0;
          if (!validateFileOffer(size, chunkSize, total)) {
            this.notice = {
              id: generateUuid(),
              tone: 'warn',
              title: 'Rejected malformed file offer',
              message: 'A peer sent invalid file size or chunk metadata.',
            };
            this.emit();
            return;
          }
          const name = sanitizeFileName(msg.name || 'file.bin');
          this.incoming.set(msg.id, {
            peerId: sessionId,
            name,
            size,
            mime: msg.mime || 'application/octet-stream',
            chunkSize,
            sha256: String(msg.sha256 || ''),
            hasDone: Boolean(msg.sha256),
            total,
            chunks: new Array(total).fill(null),
            receivedMask: new Uint8Array(total),
            hasher: new Sha256(),
            nextHashIdx: 0,
            got: 0,
            bytes: 0,
            startedAt: Date.now(),
            lastUiAt: 0,
            cancelled: false,
            awaitingDone: false,
            finalizing: false,
            writable: null,
            writeChain: Promise.resolve(),
            savedToDisk: false,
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
            canSaveAgain: false,
            canFreeRam: false,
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
          if (!rec || rec.cancelled || rec.peerId !== sessionId) return;
          rec.sha256 = String(msg.sha256 || '');
          rec.hasDone = true;
          if (rec.got >= rec.total) {
            await this.finalizeIncoming(msg.id, dc);
          }
          return;
        }

        if (msg.kind === 'file:verified') {
          const send = this.activeSends.get(msg.id);
          if (send && !send.peerIds.has(sessionId)) return;
          if (send) {
            send.peerIds.delete(sessionId);
            if (send.peerIds.size === 0) {
              this.activeSends.delete(msg.id);
            }
          }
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

  private async finalizeIncoming(id: string, dc: RTCDataChannel): Promise<void> {
    const rec = this.incoming.get(id);
    if (!rec || rec.cancelled || rec.finalizing) return;
    rec.finalizing = true;
    const peer = this.peers.get(rec.peerId);

    try {
      // Hash any remaining out-of-order chunks sequentially without merging into a giant RAM copy.
      while (rec.nextHashIdx < rec.total) {
        const chunk = rec.chunks[rec.nextHashIdx];
        if (chunk) {
          rec.hasher.update(chunk);
          if (rec.writable) {
            const pos = rec.nextHashIdx * rec.chunkSize;
            rec.writeChain = rec.writeChain.then(() =>
              rec.writable!.write({ type: 'write', position: pos, data: chunk }),
            );
            rec.chunks[rec.nextHashIdx] = null;
          }
        }
        rec.nextHashIdx++;
      }

      if (rec.writable) {
        await rec.writeChain;
      }

      const useSha = Boolean(rec.sha256);
      const computedHex = rec.hasher.digestHex();
      const verified = useSha ? computedHex === rec.sha256 : rec.bytes === rec.size;
      if (rec.cancelled || !this.incoming.has(id)) {
        if (rec.writable) {
          await rec.writable.abort?.().catch(() => {});
          rec.writable = null;
        }
        return;
      }
      this.incoming.delete(id);

      if (!verified) {
        if (rec.writable) {
          await rec.writable.abort?.().catch(() => {});
          rec.writable = null;
        }
        rec.chunks.length = 0;
        this.updateTransferStatus(
          id,
          'mismatch',
          `${formatBytes(rec.size)} · Checksum mismatch · discarded`,
          100,
          false,
        );
        await this.sendControl(
          dc,
          { kind: 'file:verified', id, verified: false, mode: useSha ? 'sha256' : 'gcm' },
          peer,
        );
        return;
      }

      // Commit file handle ONLY after full SHA-256 verification passes!
      if (rec.writable) {
        await rec.writable.close();
        rec.writable = null;
      }

      const verifyLabel = useSha ? 'SHA-256 verified' : 'Verified (AES-GCM)';

      if (rec.savedToDisk) {
        rec.chunks.length = 0;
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
          status: 'saved',
          downloadState: 'saved_to_disk',
          verified: true,
          detail: `${formatBytes(rec.size)} · Saved to disk · ${verifyLabel}`,
          canCancel: false,
          canSave: false,
          canSaveAgain: false,
          canFreeRam: false,
          canDiscard: false,
          updatedAt: Date.now(),
        });
        await this.sendControl(
          dc,
          { kind: 'file:verified', id, verified: true, mode: useSha ? 'sha256' : 'gcm' },
          peer,
        );
        return;
      }

      // Zero-copy Blob construction straight from chunk array (avoids allocating a second giant Uint8Array).
      const blobParts = rec.chunks.filter((c): c is Uint8Array => c !== null) as BlobPart[];
      rec.chunks.length = 0;
      const blob = new Blob(blobParts, { type: rec.mime });
      const url = URL.createObjectURL(blob);
      this.blobUrls.set(id, url);

      let downloadState: DownloadState = 'pending';
      if (this.settings.downloadMode === 'auto') {
        try {
          triggerAnchorDownload(url, sanitizeDownloadName(rec.name));
          downloadState = 'downloaded';
          this.scheduleBlobAutoRelease(id);
        } catch {
          downloadState = 'pending';
        }
      }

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
        status: downloadState === 'downloaded' ? 'saved' : useSha ? 'verified' : 'verified_gcm',
        downloadState,
        verified: true,
        detail: `${formatBytes(rec.size)} · ${downloadState === 'downloaded' ? `Downloaded · ${verifyLabel}` : `Ready to save · ${verifyLabel}`}`,
        blobUrl: url,
        canCancel: false,
        canSave: downloadState === 'pending',
        canSaveAgain: downloadState === 'downloaded',
        canFreeRam: downloadState === 'downloaded',
        canDiscard: downloadState === 'pending',
        updatedAt: Date.now(),
      });

      await this.sendControl(
        dc,
        { kind: 'file:verified', id, verified: true, mode: useSha ? 'sha256' : 'gcm' },
        peer,
      );
    } catch (err) {
      rec.chunks.length = 0;
      if (rec.writable) {
        void rec.writable.abort?.().catch(() => {});
        rec.writable = null;
      }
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

  private findPeerByDc(dc: RTCDataChannel): PeerConnectionRecord | null {
    for (const peer of this.peers.values()) {
      if (peer.dc === dc) return peer;
    }
    return null;
  }

  private async sendControl(
    dc: RTCDataChannel,
    payload: ControlMessage,
    peerOverride?: PeerConnectionRecord | null,
  ): Promise<void> {
    if (dc.readyState !== 'open') return;
    const peer = peerOverride ?? this.findPeerByDc(dc);
    const isPreSessionHs =
      payload.kind === 'hs:init' ||
      payload.kind === 'hs:resp' ||
      payload.kind === 'hs:confirm' ||
      payload.kind === 'hs:error';

    let wireJson: string;
    if (peer?.v3Ctx && !isPreSessionHs) {
      const env = await encryptControlV3(peer.v3Ctx, payload);
      wireJson = JSON.stringify(env);
    } else if (isPreSessionHs || payload.kind === 'bye') {
      if (!this.aesKey) return;
      const env = await encryptControlMessage(this.aesKey, payload);
      wireJson = JSON.stringify(env);
    } else {
      // Strict no-downgrade: never send post-handshake control messages over the room key.
      return;
    }

    if (dc.readyState !== 'open') return;
    try {
      dc.send(wireJson);
    } catch {
      // Ignore send on closed/closing channel
    }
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
      if (peer.v3Ctx) {
        destroyV3SessionContext(peer.v3Ctx);
        peer.v3Ctx = null;
      }
      if (peer.hs?.pendingCtx) {
        destroyV3SessionContext(peer.hs.pendingCtx);
      }
      peer.hs = null;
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
    for (const timer of this.blobReleaseTimers.values()) {
      clearTimeout(timer);
    }
    this.blobReleaseTimers.clear();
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
    const timer = this.blobReleaseTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.blobReleaseTimers.delete(id);
    }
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
    const keepActions = status === 'saved' || status === 'verified' || status === 'verified_gcm';
    this.upsertTransfer({
      ...existing,
      status,
      detail,
      pct,
      speedBps: 0,
      etaSec: null,
      canCancel,
      canSave: keepActions ? existing.canSave : false,
      canSaveAgain: keepActions ? existing.canSaveAgain : false,
      canFreeRam: keepActions ? existing.canFreeRam : false,
      canDiscard: keepActions ? existing.canDiscard : false,
      updatedAt: Date.now(),
    });
  }

  private updateAddressBar(): void {
    if (typeof location === 'undefined') return;
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
    try {
      const fp = this.pinnedHostFp || computeHostFingerprintB64u(this.pinnedHostPub);
      const hostPart = fp ? `&hf=${encodeURIComponent(fp)}` : '';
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
