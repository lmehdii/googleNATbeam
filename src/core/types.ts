import type { DownloadMode, DownloadState } from './downloads';

export type PeerAdmissionState = 'pending' | 'approved';

export type DeviceType = 'mobile' | 'tablet' | 'desktop';

export type BlockedReason = '' | 'declined' | 'kicked';

export type TrackerStatus = 'ready' | 'connecting' | 'connected' | 'closed' | 'error' | 'timeout' | 'unavailable';

export type TransferDirection = 'send' | 'receive';

export type TransferStatus =
  | 'starting'
  | 'active'
  | 'verifying'
  | 'verified'
  | 'verified_gcm'
  | 'saved'
  | 'failed'
  | 'mismatch'
  | 'cancelled'
  | 'discarded';

export interface ClientInfo {
  deviceType: DeviceType;
  os: string;
  browser: string;
}

export interface PeerInfo {
  id: string;
  name: string;
  deviceType: DeviceType;
  os: string;
  browser: string;
  candidateType: string;
  remoteIp: string | null;
  remotePort: number | null;
  protocol: string | null;
  rttMs: number | null;
  verified: boolean;
  admission: PeerAdmissionState;
  remoteIsHost: boolean;
  transport: 'webrtc' | 'lan';
  pub: string | null;
  sasWords: string[] | null;
  sasCode?: string | null;
  protocolVersion?: number;
  v3State?: string;
  isIpOnlyPaired?: boolean;
  lastSeenAt: number;
}

export interface TransferItem {
  id: string;
  name: string;
  size: number;
  mime: string;
  direction: TransferDirection;
  transferred: number;
  pct: number;
  speedBps: number;
  etaSec: number | null;
  status: TransferStatus;
  detail: string;
  blobUrl?: string;
  downloadState?: DownloadState;
  verified?: boolean;
  canCancel: boolean;
  canSave: boolean;
  canSaveAgain: boolean;
  canFreeRam: boolean;
  canDiscard: boolean;
  updatedAt: number;
}

export interface SharedNote {
  id: string;
  senderName: string;
  isSelf: boolean;
  text: string;
  sentAt: number;
}

export interface TrackerEntry {
  url: string;
  status: TrackerStatus;
  latencyMs: number | null;
  isCustom: boolean;
}

export interface TurnConfig {
  enabled: boolean;
  url: string;
  username: string;
  credential: string;
}

export interface AppSettings {
  webBaseUrl: string;
  deviceName: string;
  customTrackers: string[];
  turn: TurnConfig;
  autoAccept: boolean;
  downloadMode: DownloadMode;
}

export interface NatCheckResult {
  status: 'idle' | 'running' | 'ok' | 'warn' | 'error';
  localIps: string[];
  publicIp: string | null;
  natType: string;
  relaySeen: boolean;
  detail: string;
  checkedAt: number;
}

export interface ControlEnvelope {
  _wt: {
    iv: string;
    ct: string;
  };
}

export interface V3ControlEnvelope {
  _nb3: {
    s: number;
    ct: string;
  };
}

export interface SignedHostFields {
  room: string;
  hostPub: string;
  targetInstanceId: string;
  seq: number;
  issuedAt: number;
  sig: string;
}

export type ControlMessage =
  | {
      kind: 'hs:init';
      v: 3;
      suite: string;
      room: string;
      instanceId: string;
      idPub: string;
      ecdhPub: string;
      nonce: string;
      isHost: boolean;
      createdAt: number;
      hasRoomKey: boolean;
      name: string;
      deviceType: DeviceType;
      os: string;
      browser: string;
    }
  | {
      kind: 'hs:resp';
      v: 3;
      suite: string;
      room: string;
      instanceId: string;
      idPub: string;
      ecdhPub: string;
      nonce: string;
      isHost: boolean;
      createdAt: number;
      hasRoomKey: boolean;
      sig: string;
      mac: string;
      name: string;
      deviceType: DeviceType;
      os: string;
      browser: string;
    }
  | {
      kind: 'hs:confirm';
      v: 3;
      sig: string;
      mac: string;
    }
  | {
      kind: 'hs:error';
      v: 3;
      reason: string;
    }
  | {
      kind: 'hello';
      name: string;
      deviceType: DeviceType;
      os: string;
      browser: string;
      isHost: boolean;
      createdAt: number;
      instanceId: string;
      pub: string;
      ecdhPub?: string;
      ecdhSig?: string;
    }
  | ({
      kind: 'host:approved';
      name: string;
      deviceType: DeviceType;
      os: string;
      browser: string;
      ecdhPub?: string;
    } & SignedHostFields)
  | ({ kind: 'host:declined' } & SignedHostFields)
  | ({ kind: 'host:kicked' } & SignedHostFields)
  | { kind: 'ping'; ts: number }
  | { kind: 'pong'; ts: number }
  | { kind: 'bye'; reason?: string }
  | {
      kind: 'note';
      id: string;
      senderName: string;
      text: string;
      sentAt: number;
    }
  | {
      kind: 'file:offer';
      id: string;
      name: string;
      size: number;
      mime: string;
      sha256: string;
      totalChunks: number;
      chunkSize?: number;
      senderName: string;
    }
  | {
      kind: 'file:done';
      id: string;
      sha256: string;
    }
  | {
      kind: 'file:verified';
      id: string;
      verified: boolean;
      mode?: 'sha256' | 'gcm';
    }
  | {
      kind: 'file:cancel';
      id: string;
    };

export interface NoticeBanner {
  id: string;
  tone: 'info' | 'warn' | 'error';
  title: string;
  message: string;
}
