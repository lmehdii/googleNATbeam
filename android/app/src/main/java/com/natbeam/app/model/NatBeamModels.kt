package com.natbeam.app.model

import com.natbeam.app.BuildConfig

enum class PeerAdmission { PENDING, APPROVED }

enum class TransportKind { WEBRTC, DIRECT_LAN, HOTSPOT_WS }

enum class TransferDirection { SEND, RECEIVE }

enum class TransferStatus {
    STARTING,
    ACTIVE,
    PAUSED,
    VERIFYING,
    SAVED,
    VERIFIED,
    VERIFIED_GCM,
    FAILED,
    HASH_MISMATCH,
    CANCELLED
}

enum class TrackerStatus { READY, CONNECTING, CONNECTED, CLOSED, ERROR, TIMEOUT }

data class PeerState(
    val id: String,
    val instanceId: String = "",
    val name: String = "Remote device",
    val deviceType: String = "desktop",
    val os: String = "",
    val browser: String = "",
    val transport: TransportKind = TransportKind.WEBRTC,
    val candidateType: String = "direct",
    val remoteIp: String? = null,
    val remotePort: Int? = null,
    val protocol: String? = null,
    val rttMs: Int? = null,
    val verified: Boolean = false,
    val securityReady: Boolean = false,
    val securityVersion: Int? = null,
    val admission: PeerAdmission = PeerAdmission.PENDING,
    val remoteIsHost: Boolean = false,
    val pub: String = "",
    val sasWords: String = "",
    val isIpOnlyPaired: Boolean = false,
    val lastSeenAt: Long = System.currentTimeMillis()
)

data class TransferState(
    val id: String,
    val peerId: String,
    val name: String,
    val size: Long,
    val mime: String,
    val direction: TransferDirection,
    val transferredBytes: Long = 0L,
    val progressPct: Int = 0,
    val speedBps: Long = 0L,
    val etaSeconds: Long? = null,
    val status: TransferStatus = TransferStatus.STARTING,
    val detail: String = "",
    val savedUri: String? = null,
    val canPauseResume: Boolean = false,
    val canCancel: Boolean = true,
    val updatedAt: Long = System.currentTimeMillis()
)

data class SharedNoteState(
    val id: String,
    val senderName: String,
    val isSelf: Boolean,
    val text: String,
    val sentAt: Long
)

data class TrackerState(
    val url: String,
    val status: TrackerStatus = TrackerStatus.READY,
    val latencyMs: Long? = null,
    val isCustom: Boolean = false
)

data class TurnSettings(
    val enabled: Boolean = false,
    val url: String = "",
    val username: String = "",
    val credential: String = ""
)

data class AppSettings(
    val webBaseUrl: String = BuildConfig.DEFAULT_WEB_BASE_URL,
    val deviceName: String = "Android Phone",
    val customTrackers: List<String> = emptyList(),
    val turn: TurnSettings = TurnSettings(),
    val autoAccept: Boolean = false,
    val preferredHotspotSsid: String = "NATBeam-Hotspot",
    val preferredHotspotPassword: String = ""
)

data class QueuedShareFile(
    val uriString: String,
    val name: String,
    val size: Long
)

data class HotspotState(
    val active: Boolean = false,
    val starting: Boolean = false,
    val ssid: String = "",
    val password: String = "",
    val hostIp: String = "",
    val httpPort: Int = 0,
    val tcpPort: Int = 0,
    val isManualFallback: Boolean = false,
    val errorMessage: String = ""
)

data class NatBeamUiState(
    val roomCode: String = "",
    val sasWords: String = "—",
    val isHost: Boolean = true,
    val sessionClosed: Boolean = false,
    val isOffline: Boolean = false,
    val blockedReason: String = "",
    val lanRaceActive: Boolean = false,
    val hotspot: HotspotState = HotspotState(),
    val peers: List<PeerState> = emptyList(),
    val transfers: List<TransferState> = emptyList(),
    val notes: List<SharedNoteState> = emptyList(),
    val trackers: List<TrackerState> = emptyList(),
    val queuedShares: List<QueuedShareFile> = emptyList(),
    val feedUpdatedAt: Long = 0L,
    val directSignalOut: String = "",
    val directSignalStatus: String = "",
    val noticeTitle: String = "",
    val noticeMessage: String = "",
    val noticeIsError: Boolean = false,
    val settings: AppSettings = AppSettings()
)
