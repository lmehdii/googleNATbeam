package com.natbeam.app.ui

import android.Manifest
import android.app.Application
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.util.Log
import android.provider.OpenableColumns
import androidx.core.content.ContextCompat
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import com.natbeam.app.crypto.NatBeamCrypto
import com.natbeam.app.crypto.NatBeamCrypto.toHex
import com.natbeam.app.discovery.HotspotManager
import com.natbeam.app.discovery.LanBeaconDiscovery
import com.natbeam.app.discovery.LanDiscoveryManager
import com.natbeam.app.model.AppSettings
import com.natbeam.app.model.HotspotState
import com.natbeam.app.model.NatBeamUiState
import com.natbeam.app.model.PeerAdmission
import com.natbeam.app.model.PeerState
import com.natbeam.app.model.QueuedShareFile
import com.natbeam.app.model.SharedNoteState
import com.natbeam.app.model.TrackerState
import com.natbeam.app.model.TrackerStatus
import com.natbeam.app.model.TransferDirection
import com.natbeam.app.model.TransferState
import com.natbeam.app.model.TransferStatus
import com.natbeam.app.model.TransportKind
import com.natbeam.app.protocol.NatBeamProtocol
import com.natbeam.app.service.TransferForegroundService
import com.natbeam.app.signaling.WebTorrentTrackerClient
import com.natbeam.app.storage.SecureSettingsStore
import com.natbeam.app.storage.TempTransferStorage
import com.natbeam.app.transport.DirectLanTransport
import com.natbeam.app.transport.LocalWebServer
import com.natbeam.app.transport.WebRtcTransportManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.WebSocket
import org.json.JSONObject
import org.webrtc.DataChannel
import org.webrtc.PeerConnection
import java.io.File
import java.net.Socket
import java.security.KeyPair
import java.util.BitSet
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

class NatBeamViewModel(
    application: Application,
    private val savedStateHandle: SavedStateHandle
) : AndroidViewModel(application) {

    private data class PeerSession(
        val id: String,
        val transport: TransportKind,
        var instanceId: String = "",
        var trackerPeerId: String = "",
        var offerId: String = "",
        var isInitiator: Boolean = false,
        var pc: PeerConnection? = null,
        var dc: DataChannel? = null,
        var socket: Socket? = null,
        var wsClient: LocalWebServer.WsClient? = null,
        var verified: Boolean = false,
        var approved: Boolean = false,
        var remoteIsHost: Boolean = false,
        var remoteCreatedAt: Long = 0L,
        var pub: String = "",
        var sasWords: String = "",
        var lastSeenAt: Long = System.currentTimeMillis(),
        var lastHostSeq: Long = 0L,
        var isIpOnlyPaired: Boolean = false,
        var localEcdhKeyPair: KeyPair? = null,
        var localEcdhNonce: String = "",
        var sessionKeysV3: NatBeamCrypto.PairSessionKeysV3? = null,
        var sessionConfirmSent: Boolean = false,
        var sessionConfirmReceived: Boolean = false,
        var securityReady: Boolean = false,
        var localHelloSent: Boolean = false,
        var pendingHello: JSONObject? = null,
        val pendingControlEnvelopes: MutableList<String> = mutableListOf(),
        var pendingControlBytes: Int = 0,
        var inboundJob: Job? = null,
        val inboundMutex: Mutex = Mutex(),
        val helloStarting: AtomicBoolean = AtomicBoolean(false),
        var securityVersion: Int? = null,
        val createdAt: Long = System.currentTimeMillis(),
        var openedAt: Long = 0L,
        var name: String = "Remote device",
        var deviceType: String = "desktop",
        var os: String = "",
        var browser: String = "",
        var candidateType: String = "direct",
        var remoteIp: String? = null,
        var remotePort: Int? = null,
        var protocol: String? = null,
        var rttMs: Int? = null,
        var maxMsgSize: Int = 64 * 1024
    )

    private data class PendingOffer(
        val pc: PeerConnection,
        val dc: DataChannel,
        val sessionId: String,
        val createdAt: Long = System.currentTimeMillis()
    )

    private class ActiveSend(
        val id: String,
        val peerId: String,
        val uri: Uri,
        var name: String,
        var size: Long,
        var mime: String,
        val chunkSize: Int,
        val paused: AtomicBoolean = AtomicBoolean(false),
        val cancelled: AtomicBoolean = AtomicBoolean(false),
        val sentBytes: AtomicLong = AtomicLong(0L),
        var resumeOffset: Long = 0L,
        var job: Job? = null
    )

    private data class ActiveReceive(
        val id: String,
        val peerId: String,
        val name: String,
        val size: Long,
        val mime: String,
        val chunkSize: Int,
        val totalChunks: Long,
        val tempFile: File,
        var receivedBytes: Long = 0L,
        val receivedChunks: BitSet = BitSet(),
        var expectedSha256: String = "",
        var doneReceived: Boolean = false,
        var exportStarted: Boolean = false,
        val startMs: Long = System.currentTimeMillis(),
        var lastUiMs: Long = 0L,
        var lastNotifMs: Long = 0L
    )

    private val appContext = application.applicationContext
    private val settingsStore = SecureSettingsStore(appContext)
    private val tempStorage = TempTransferStorage(appContext)
    private val trackerClient = WebTorrentTrackerClient()
    private val lanDiscovery = LanDiscoveryManager(appContext)
    private val lanBeacon = LanBeaconDiscovery(appContext, viewModelScope)
    private val hotspotManager = HotspotManager(appContext)
    private val rtcManager = WebRtcTransportManager(appContext)
    private val connectivityManager =
        appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    private val wakeLock = (appContext.getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "natbeam:transfer")

    private val instanceId = UUID.randomUUID().toString().replace("-", "").take(12)
    private val createdAt = System.currentTimeMillis()
    private var peerId = NatBeamProtocol.generatePeerId()

    private var identityKeyPair: KeyPair = NatBeamCrypto.generateP256KeyPair()
    private var identityPubB64u: String = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(identityKeyPair.public)
    private var pinnedHostPub: String? = null
    private var pinnedHostFp: String? = null
    private val hostSeq = AtomicLong(0L)
    private var sessionClosed: Boolean = false
    private var lastTrackerReconnectMs: Long = 0L

    private var roomCode: String = ""
    private var roomKeyBytes: ByteArray = ByteArray(32)
    private var roomKeyB64u: String = ""
    private var infoHashBinary: String = ""
    private var isHostRole: Boolean = true
    private var blockedReason: String = ""
    private var lanPort: Int = 0
    private var httpPort: Int = 0

    private var lanTransport: DirectLanTransport? = null
    private var localWebServer: LocalWebServer? = null
    private var roomSetupJob: Job? = null
    private var lanRaceJob: Job? = null
    private var heartbeatJob: Job? = null
    private val roomGeneration = AtomicLong(0L)
    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    private val trackerSockets = ConcurrentHashMap<String, WebSocket>()
    private val trackerMap = ConcurrentHashMap<String, TrackerState>()
    private val pendingOffers = ConcurrentHashMap<String, PendingOffer>()
    private val answeredOfferIds = ConcurrentHashMap<String, Long>()
    private var pendingDirectOfferPc: PeerConnection? = null

    private val sessions = ConcurrentHashMap<String, PeerSession>()
    private val socketToSessionId = ConcurrentHashMap<Socket, String>()
    private val wsToSessionId = ConcurrentHashMap<String, String>()
    private val activeSends = ConcurrentHashMap<String, ActiveSend>()
    private val activeReceives = ConcurrentHashMap<String, ActiveReceive>()
    private val earlyChunks = ConcurrentHashMap<String, MutableList<Pair<Long, ByteArray>>>()
    private val earlyChunkBytes = AtomicLong(0L)
    private val maxEarlyChunkBytes = 8L * 1024L * 1024L
    private val maxEarlyChunkTransfers = 64

    private var feedTrackers: List<String> = emptyList()
    private var feedUpdatedAt: Long = 0L

    private val _uiState = MutableStateFlow(
        NatBeamUiState(settings = runCatching { settingsStore.loadSettings() }
            .onFailure { Log.e("NATBeam", "Could not load saved settings; safe defaults will be used", it) }
            .getOrElse { AppSettings() })
    )
    val uiState: StateFlow<NatBeamUiState> = _uiState.asStateFlow()

    init {
        TransferForegroundService.onCancelRequested = { cancelAllActiveTransfers() }

        val (cachedUrls, cachedTs) = runCatching { settingsStore.loadCachedFeed() }
            .onFailure { Log.w("NATBeam", "Could not load cached tracker list", it) }
            .getOrElse { emptyList<String>() to 0L }
        feedTrackers = cachedUrls
        feedUpdatedAt = cachedTs

        registerConnectivityMonitor()
        startHeartbeatLoop()

        val savedHostRoom = savedStateHandle.get<String>("host_room_code")
        val savedHostKey = savedStateHandle.get<String>("host_room_key")
        if (!savedHostRoom.isNullOrBlank() && !savedHostKey.isNullOrBlank()) {
            startRoom(savedHostRoom, savedHostKey, asHost = true)
        } else {
            val newRoom = NatBeamProtocol.generateRoomCode()
            val newKey = NatBeamCrypto.encodeBase64Url(NatBeamCrypto.generateRoomKeyBytes())
            savedStateHandle["host_room_code"] = newRoom
            savedStateHandle["host_room_key"] = newKey
            startRoom(newRoom, newKey, asHost = true)
        }

        if (System.currentTimeMillis() - feedUpdatedAt > NatBeamProtocol.FEED_TTL_MS || feedTrackers.isEmpty()) {
            viewModelScope.launch { syncLiveTrackers(force = false) }
        }
    }

    private fun restoreOrPersistHostIdentity(room: String) {
        val saved = runCatching { settingsStore.loadHostIdentity(room) }
            .onFailure { Log.w("NATBeam", "Could not restore the saved host identity; using a temporary identity", it) }
            .getOrNull()
        if (saved != null) {
            val restored = runCatching {
                val kf = java.security.KeyFactory.getInstance("EC")
                val priv = kf.generatePrivate(java.security.spec.PKCS8EncodedKeySpec(NatBeamCrypto.decodeBase64Url(saved.privPkcs8B64u)))
                val pub = NatBeamCrypto.decodeUncompressedP256PublicKeyB64u(saved.pubB64u)
                KeyPair(pub, priv)
            }.getOrNull()
            if (restored != null) {
                identityKeyPair = restored
                identityPubB64u = saved.pubB64u
                hostSeq.set(saved.seq)
                return
            }
        }
        val privBytes = identityKeyPair.private.encoded
        if (privBytes != null && privBytes.isNotEmpty()) {
            runCatching { settingsStore.saveHostIdentity(room, identityPubB64u, NatBeamCrypto.encodeBase64Url(privBytes), hostSeq.get()) }
                .onFailure { Log.w("NATBeam", "Host identity could not be persisted; this session will use a temporary identity", it) }
        }
    }

    private fun persistHostSeq() {
        if (!isHostRole || roomCode.isBlank()) return
        val privBytes = identityKeyPair.private.encoded
        if (privBytes != null && privBytes.isNotEmpty()) {
            runCatching { settingsStore.saveHostIdentity(roomCode, identityPubB64u, NatBeamCrypto.encodeBase64Url(privBytes), hostSeq.get()) }
                .onFailure { Log.w("NATBeam", "Host identity sequence could not be persisted", it) }
        }
    }

    /** Give every joining flow a guest key distinct from the pinned host identity. */
    private fun prepareGuestIdentity(hostPubB64u: String?, hostFpB64u: String?): Boolean {
        pinnedHostPub = hostPubB64u?.takeIf { it.isNotBlank() }
        pinnedHostFp = hostFpB64u?.takeIf { it.isNotBlank() }
            ?: pinnedHostPub?.let { NatBeamCrypto.computeHostFingerprintB64u(it).takeIf { fingerprint -> fingerprint.isNotEmpty() } }

        // Never reuse the installation's persisted host key as the guest identity.
        // Generate a new signing identity for this guest session and keep the self-pair
        // rejection in the authenticated handshake as a second independent safeguard.
        for (attempt in 0 until 3) {
            val pair = runCatching { NatBeamCrypto.generateP256KeyPair() }
                .onFailure { Log.e("NATBeam", "Could not generate a guest identity", it) }
                .getOrNull() ?: return false
            identityKeyPair = pair
            identityPubB64u = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(identityKeyPair.public)
            val samePinnedIdentity = pinnedHostPub == identityPubB64u ||
                (pinnedHostFp != null && NatBeamCrypto.computeHostFingerprintB64u(identityPubB64u) == pinnedHostFp)
            if (!samePinnedIdentity) return true
        }
        Log.e("NATBeam", "Could not create a guest identity distinct from the invited host after three attempts")
        return false
    }

    fun currentInviteUrl(): String =
        NatBeamProtocol.buildInviteUrl(
            _uiState.value.settings.webBaseUrl,
            roomCode,
            roomKeyB64u,
            if (isHostRole) identityPubB64u else (pinnedHostPub ?: pinnedHostFp)
        )

    fun startRoom(
        code: String,
        keyB64u: String?,
        asHost: Boolean,
        hostPubB64u: String? = null,
        hostFpB64u: String? = null,
        onLanReady: (() -> Unit)? = null
    ) {
        val normalized = NatBeamProtocol.normalizeRoomCode(code)
        val keyBytes = keyB64u?.let { runCatching { NatBeamCrypto.decodeBase64Url(it) }.getOrNull() }
            ?.takeIf { it.size == 32 }
            ?: NatBeamCrypto.generateRoomKeyBytes()
        val encodedKey = NatBeamCrypto.encodeBase64Url(keyBytes)

        // Role is explicit. A guest scanning an invite must not silently inherit the
        // Android installation's previously saved host role for a matching room code.
        isHostRole = asHost
        if (isHostRole) {
            savedStateHandle["host_room_code"] = normalized
            savedStateHandle["host_room_key"] = encodedKey
            restoreOrPersistHostIdentity(normalized)
            pinnedHostPub = identityPubB64u
            pinnedHostFp = NatBeamCrypto.computeHostFingerprintB64u(identityPubB64u)
        } else if (!prepareGuestIdentity(hostPubB64u, hostFpB64u)) {
            showNotice("Could not join", "NATBeam could not create a separate guest identity. Close and reopen the app, then scan the invite again.", isError = true)
            return
        }

        val gen = roomGeneration.incrementAndGet()
        roomCode = normalized
        roomKeyBytes = keyBytes
        roomKeyB64u = encodedKey
        infoHashBinary = NatBeamCrypto.toLatin1String(NatBeamCrypto.deriveInfoHash(normalized))
        peerId = NatBeamProtocol.generatePeerId()
        blockedReason = ""
        sessionClosed = false
        if (!isHostRole) hostSeq.set(0L)

        _uiState.update {
            it.copy(
                roomCode = normalized,
                sasWords = "—",
                isHost = isHostRole,
                sessionClosed = false,
                blockedReason = "",
                peers = emptyList(),
                transfers = emptyList(),
                notes = emptyList(),
                directSignalOut = "",
                directSignalStatus = "",
                noticeTitle = "",
                noticeMessage = "",
                noticeIsError = false,
                lanRaceActive = true
            )
        }

        roomSetupJob?.cancel()
        lanRaceJob?.cancel()
        roomSetupJob = viewModelScope.launch(Dispatchers.IO) {
            runCatching { tearDownTransports() }
            runCatching { tempStorage.cleanupStaleFiles() }
            if (roomGeneration.get() != gen) return@launch

            runCatching { startLanLayer() }
            runCatching { startLocalWebServer() }
            if (roomGeneration.get() != gen) return@launch

            runCatching { onLanReady?.invoke() }

            // Happy Eyeballs LAN-first race: give NSD + UDP HMAC probe 900 ms before touching public trackers.
            lanRaceJob = viewModelScope.launch(Dispatchers.IO) {
                delay(NatBeamProtocol.LAN_HEAD_START_MS)
                if (roomGeneration.get() != gen) return@launch
                _uiState.update { it.copy(lanRaceActive = false) }
                val hasDirectLanPeer = sessions.values.any { it.transport != TransportKind.WEBRTC }
                if ((!hasDirectLanPeer || isHostRole) && !_uiState.value.hotspot.active && !sessionClosed) {
                    runCatching { reconnectTrackers(forceReset = false) }
                }
            }
        }
    }

    fun endSession() {
        sessionClosed = true
        _uiState.update {
            it.copy(
                sessionClosed = true,
                peers = emptyList(),
                lanRaceActive = false,
                directSignalOut = "",
                directSignalStatus = ""
            )
        }
        roomGeneration.incrementAndGet()
        roomSetupJob?.cancel()
        lanRaceJob?.cancel()
        viewModelScope.launch(Dispatchers.IO) {
            sessions.values.toList().forEach { s ->
                runCatching { sendControlBlocking(s, JSONObject().put("kind", "bye")) }
            }
            delay(80L)
            stopOfflineHotspot()
            runCatching { tearDownTransports() }
            runCatching { tempStorage.cleanupStaleFiles() }
        }
    }

    fun startNewSession() {
        val newRoom = NatBeamProtocol.generateRoomCode()
        val newKey = NatBeamCrypto.encodeBase64Url(NatBeamCrypto.generateRoomKeyBytes())
        savedStateHandle["host_room_code"] = newRoom
        savedStateHandle["host_room_key"] = newKey
        startRoom(newRoom, newKey, asHost = true)
    }

    fun clearFinishedTransfers() {
        _uiState.update { state ->
            state.copy(
                transfers = state.transfers.filter { t ->
                    t.status == TransferStatus.STARTING ||
                        t.status == TransferStatus.ACTIVE ||
                        t.status == TransferStatus.PAUSED ||
                        t.status == TransferStatus.VERIFYING
                }
            )
        }
    }

    fun joinRoomInput(rawInput: String): String? {
        val hs = NatBeamProtocol.parseHotspotAppQr(rawInput)
        if (hs != null) {
            handleHotspotAppJoin(hs)
            return null
        }
        val parsed = NatBeamProtocol.parseInviteInput(rawInput)
            ?: return "Enter a full NATBeam invite link containing #k=…."
        val keyToUse = parsed.key?.takeIf { it.isNotBlank() }
            ?: return "Room code alone has no encryption key. Paste the full invite link (#k=…) or scan the QR code."
        startRoom(
            parsed.room,
            keyToUse,
            asHost = false,
            hostPubB64u = parsed.hostPub,
            hostFpB64u = parsed.hostFp
        )
        return null
    }

    fun handleQrPayload(rawText: String) {
        val trimmed = rawText.trim()
        if (trimmed.startsWith("NB1:") || trimmed.startsWith("NB2:")) {
            applyDirectSignal(trimmed)
            return
        }
        val hs = NatBeamProtocol.parseHotspotAppQr(trimmed)
        if (hs != null) {
            handleHotspotAppJoin(hs)
            return
        }
        val parsed = NatBeamProtocol.parseInviteInput(trimmed)
        if (parsed != null) {
            val keyToUse = parsed.key?.takeIf { it.isNotBlank() }
            if (keyToUse == null) {
                showNotice(
                    "Missing encryption key",
                    "This QR code only contains a room code without #k=. Scan the host's invite QR code instead.",
                    isError = true
                )
                return
            }
            val lanProbeHost = runCatching {
                val uri = java.net.URI(trimmed)
                val host = uri.host.orEmpty()
                if (NatBeamProtocol.isPrivateLanHost(host)) host else null
            }.getOrNull()
            startRoom(
                code = parsed.room,
                keyB64u = keyToUse,
                asHost = false,
                hostPubB64u = parsed.hostPub,
                hostFpB64u = parsed.hostFp,
                onLanReady = lanProbeHost?.let { host ->
                    { lanTransport?.connect(host, NatBeamProtocol.LAN_TCP_PORT) }
                }
            )
        } else {
            showNotice("Invalid QR code", "Scan a NATBeam invite link, hotspot QR, or NB1/NB2 handshake QR.", isError = true)
        }
    }

    private fun handleHotspotAppJoin(hs: NatBeamProtocol.HotspotJoinPayload) {
        startRoom(
            code = hs.room,
            keyB64u = hs.key,
            asHost = false,
            hostPubB64u = hs.hostPub,
            hostFpB64u = hs.hostFp,
            onLanReady = {
                if (hs.ssid.isNotBlank()) {
                    hotspotManager.connectGuestToHotspot(
                        ssid = hs.ssid,
                        password = hs.password,
                        onConnected = {
                            lanTransport?.connect(hs.hostIp, hs.tcpPort)
                            showNotice("Offline Hotspot", "Connected to host Wi-Fi. Linking directly…", isError = false)
                        },
                        onUnavailable = {
                            showNotice(
                                "Join Wi-Fi manually",
                                "Connect to ${hs.ssid} in Wi-Fi settings, then tap Retry or rescan.",
                                isError = true
                            )
                        }
                    )
                } else {
                    lanTransport?.connect(hs.hostIp, hs.tcpPort)
                }
            }
        )
        showNotice("Offline Hotspot", "Joining ${hs.ssid.ifBlank { "host hotspot" }}…", isError = false)
    }

    fun handleDeepLink(uri: Uri) {
        val raw = uri.toString()
        if (raw.startsWith("natbeam-hs://", ignoreCase = true)) {
            handleQrPayload(raw)
            return
        }
        val parsed = NatBeamProtocol.parseInviteInput(raw) ?: return
        // Opening an invite/deep link is always a guest action. The local host room is
        // restored independently at app startup; matching room codes must not promote an invite to host.
        val keyToUse = parsed.key?.takeIf { it.isNotBlank() }
        if (keyToUse == null) {
            showNotice(
                "Missing encryption key",
                "This invite link is missing the #k= encryption key. Ask the host for the full link or QR.",
                isError = true
            )
            return
        }
        startRoom(parsed.room, keyToUse, asHost = false, hostPubB64u = parsed.hostPub, hostFpB64u = parsed.hostFp)
    }

    fun enqueueSharedUris(uris: List<Uri>) {
        if (uris.isEmpty()) return
        viewModelScope.launch(Dispatchers.IO) {
            val items = uris.mapNotNull { uri ->
                val meta = queryFileMeta(uri)
                QueuedShareFile(uri.toString(), meta.name, meta.size)
            }
            if (items.isNotEmpty()) {
                _uiState.update { state -> state.copy(queuedShares = (state.queuedShares + items).distinctBy { it.uriString }) }
                val hasApproved = sessions.values.any { it.verified && it.securityReady && it.approved }
                if (hasApproved && blockedReason.isEmpty()) {
                    sendQueuedShares()
                }
            }
        }
    }

    fun sendQueuedShares() {
        val queued = _uiState.value.queuedShares
        if (queued.isEmpty()) return
        val uris = queued.map { Uri.parse(it.uriString) }
        _uiState.update { it.copy(queuedShares = emptyList()) }
        sendFiles(uris)
    }

    fun clearQueuedShares() {
        _uiState.update { it.copy(queuedShares = emptyList()) }
    }

    // --- Trackers ---

    fun retryTrackers() {
        reconnectTrackers(forceReset = true)
    }

    fun syncLiveTrackers(force: Boolean) {
        if (!force && System.currentTimeMillis() - feedUpdatedAt < NatBeamProtocol.FEED_TTL_MS && feedTrackers.isNotEmpty()) {
            return
        }
        viewModelScope.launch {
            val live = trackerClient.fetchLiveTrackers()
            if (live.isNotEmpty()) {
                feedTrackers = live
                feedUpdatedAt = System.currentTimeMillis()
                settingsStore.saveCachedFeed(live, feedUpdatedAt)
                _uiState.update { it.copy(feedUpdatedAt = feedUpdatedAt) }
                reconnectTrackers(forceReset = false)
            }
        }
    }

    fun addCustomTracker(rawUrl: String): String? {
        val canon = NatBeamProtocol.canonicalizeWss(rawUrl) ?: return "Enter a valid wss:// tracker URL."
        val current = _uiState.value.settings
        if (canon in current.customTrackers) return null
        val updated = current.copy(customTrackers = current.customTrackers + canon)
        saveSettings(updated, reconnect = true)
        return null
    }

    fun removeCustomTracker(url: String) {
        val current = _uiState.value.settings
        val updated = current.copy(customTrackers = current.customTrackers.filterNot { it == url })
        saveSettings(updated, reconnect = true)
    }

    private fun reconnectTrackers(forceReset: Boolean = false) {
        if (sessionClosed) return
        lastTrackerReconnectMs = System.currentTimeMillis()

        val custom = _uiState.value.settings.customTrackers
        val merged = NatBeamProtocol.mergeTrackers(custom, feedTrackers)
        val mergedSet = merged.toSet()

        // Close sockets no longer in merged list or when forceReset is requested.
        trackerSockets.keys.toList().forEach { url ->
            val st = trackerMap[url]?.status
            val keepHealthy = !forceReset && url in mergedSet &&
                (st == TrackerStatus.CONNECTED || st == TrackerStatus.CONNECTING)
            if (!keepHealthy) {
                trackerSockets.remove(url)?.let { runCatching { it.close(1000, "reset") } }
                if (url !in mergedSet) trackerMap.remove(url)
            }
        }

        merged.forEach { url ->
            val existing = trackerMap[url]
            val isHealthy = !forceReset && trackerSockets.containsKey(url) &&
                (existing?.status == TrackerStatus.CONNECTED || existing?.status == TrackerStatus.CONNECTING)
            if (!isHealthy) {
                trackerMap[url] = TrackerState(url = url, status = TrackerStatus.CONNECTING, isCustom = url in custom)
            }
        }
        publishTrackers()

        merged.forEach { url ->
            val existing = trackerMap[url]
            val isHealthy = !forceReset && trackerSockets.containsKey(url) &&
                (existing?.status == TrackerStatus.CONNECTED || existing?.status == TrackerStatus.CONNECTING)
            if (isHealthy) return@forEach

            val ws = trackerClient.connect(
                url = url,
                onOpen = { socket, rtt ->
                    trackerMap[url] = TrackerState(url, TrackerStatus.CONNECTED, rtt, url in custom)
                    publishTrackers()
                    viewModelScope.launch { announceOffers(socket) }
                },
                onMessage = { socket, json ->
                    handleTrackerMessage(socket, json)
                },
                onState = { stateName ->
                    val status = when (stateName) {
                        "connecting" -> TrackerStatus.CONNECTING
                        "connected" -> TrackerStatus.CONNECTED
                        "closed" -> TrackerStatus.CLOSED
                        else -> TrackerStatus.ERROR
                    }
                    val prev = trackerMap[url]
                    trackerMap[url] = TrackerState(
                        url = url,
                        status = status,
                        latencyMs = if (status == TrackerStatus.CONNECTED) prev?.latencyMs else null,
                        isCustom = url in custom
                    )
                    publishTrackers()
                }
            )
            trackerSockets[url] = ws
        }
    }

    private fun publishTrackers() {
        val sorted = trackerMap.values.sortedWith(
            compareBy<TrackerState>(
                {
                    when (it.status) {
                        TrackerStatus.CONNECTED -> 0
                        TrackerStatus.CONNECTING -> 1
                        TrackerStatus.READY -> 2
                        else -> 3
                    }
                },
                { it.latencyMs ?: Long.MAX_VALUE }
            )
        )
        _uiState.update { it.copy(trackers = sorted, feedUpdatedAt = feedUpdatedAt) }
    }

    private suspend fun announceOffers(socket: WebSocket) {
        if (blockedReason.isNotEmpty()) return
        val offers = mutableListOf<Pair<String, String>>()
        repeat(2) {
            val offerId = NatBeamCrypto.randomBytes(8).toHex()
            val pair = createRtcOfferEntry(offerId)
            if (pair != null) {
                val (pc, dc, sdp) = pair
                pendingOffers[offerId] = PendingOffer(
                    pc = pc,
                    dc = dc,
                    sessionId = "rtc-$offerId",
                    createdAt = System.currentTimeMillis()
                )
                offers.add(offerId to sdp)
            }
        }
        if (offers.isNotEmpty()) {
            socket.send(trackerClient.buildOffersAnnounce(infoHashBinary, peerId, offers))
        }
    }

    private suspend fun createRtcOfferEntry(offerId: String): Triple<PeerConnection, DataChannel, String>? {
        val sessionId = "rtc-$offerId"
        val pc = rtcManager.createPeerConnection(
            turn = _uiState.value.settings.turn,
            onDataChannel = { _ ->
                // Offerer already owns the locally created DataChannel.
            },
            onIceStateChanged = { state ->
                if (state == PeerConnection.IceConnectionState.FAILED ||
                    state == PeerConnection.IceConnectionState.CLOSED
                ) {
                    handleSessionDisconnected(sessionId)
                }
            }
        ) ?: return null

        val dc = rtcManager.createOrderedDataChannel(pc) ?: run {
            rtcManager.closePeerConnection(pc)
            return null
        }
        val session = PeerSession(
            id = sessionId,
            transport = TransportKind.WEBRTC,
            offerId = offerId,
            isInitiator = true,
            pc = pc,
            dc = dc
        )
        sessions[sessionId] = session
        bindDataChannel(sessionId, dc)

        val sdp = rtcManager.createOfferAndWaitIce(pc, 1500L) ?: run {
            sessions.remove(sessionId)
            rtcManager.closePeerConnection(pc)
            return null
        }
        return Triple(pc, dc, sdp)
    }

    private fun handleTrackerMessage(socket: WebSocket, json: JSONObject) {
        if (blockedReason.isNotEmpty()) return
        val remotePeerId = json.optString("peer_id", "")
        if (remotePeerId == peerId) return

        val offerObj = json.optJSONObject("offer")
        val offerId = json.optString("offer_id", "")
        if (offerObj != null && offerId.isNotBlank() && remotePeerId.isNotBlank()) {
            val alreadyApproved = sessions.values.any {
                it.trackerPeerId == remotePeerId && it.verified && it.securityReady && it.approved && it.openedAt > 0L
            }
            if (alreadyApproved) return
            if (answeredOfferIds.putIfAbsent(offerId, System.currentTimeMillis()) != null) return
            val sdp = offerObj.optString("sdp", "")
            if (sdp.isNotBlank()) {
                viewModelScope.launch {
                    val sessionId = "rtc-ans-$offerId-${remotePeerId.take(6)}"
                    val pc = rtcManager.createPeerConnection(
                        turn = _uiState.value.settings.turn,
                        onDataChannel = { dc ->
                            sessions[sessionId]?.dc = dc
                            bindDataChannel(sessionId, dc)
                        },
                        onIceStateChanged = { state ->
                            if (state == PeerConnection.IceConnectionState.FAILED ||
                                state == PeerConnection.IceConnectionState.CLOSED
                            ) {
                                handleSessionDisconnected(sessionId)
                            }
                        }
                    ) ?: return@launch
                    sessions[sessionId] = PeerSession(
                        id = sessionId,
                        transport = TransportKind.WEBRTC,
                        trackerPeerId = remotePeerId,
                        offerId = offerId,
                        isInitiator = false,
                        pc = pc
                    )
                    val answerSdp = rtcManager.createAnswerAndWaitIce(pc, sdp, 1500L)
                    if (answerSdp != null) {
                        socket.send(
                            trackerClient.buildAnswerAnnounce(infoHashBinary, peerId, remotePeerId, offerId, answerSdp)
                        )
                    } else {
                        sessions.remove(sessionId)
                        rtcManager.closePeerConnection(pc)
                    }
                }
            }
            return
        }

        val answerObj = json.optJSONObject("answer")
        if (answerObj != null && offerId.isNotBlank()) {
            val answerSdp = answerObj.optString("sdp", "")
            val entry = pendingOffers.remove(offerId) ?: return
            val alreadyApproved = sessions.values.any {
                it.trackerPeerId == remotePeerId && it.verified && it.securityReady && it.approved && it.openedAt > 0L
            }
            if (alreadyApproved) {
                closeSession(entry.sessionId)
                return
            }
            sessions[entry.sessionId]?.trackerPeerId = remotePeerId
            if (answerSdp.isNotBlank()) {
                viewModelScope.launch {
                    rtcManager.setRemoteAnswer(entry.pc, answerSdp)
                }
            }
        }
    }

    private fun bindDataChannel(sessionId: String, dc: DataChannel) {
        rtcManager.attachDataChannelObserver(
            dc = dc,
            onOpen = {
                val session = sessions[sessionId] ?: return@attachDataChannelObserver
                val now = System.currentTimeMillis()
                session.openedAt = now
                session.lastSeenAt = now
                sendHello(session)
            },
            onClose = {
                val current = sessions[sessionId]
                if (current == null || current.dc !== dc) return@attachDataChannelObserver
                handleSessionDisconnected(sessionId)
            },
            onText = { raw ->
                val session = sessions[sessionId] ?: return@attachDataChannelObserver
                enqueueControlEnvelope(session, raw, "WebRTC")
            },
            onBinary = { bytes ->
                val session = sessions[sessionId] ?: return@attachDataChannelObserver
                runCatching { handleIncomingBinary(session, bytes, isPlainLan = false) }
                    .onFailure { error -> reportPeerCallbackFailure(session, "WebRTC data", error) }
            }
        )
    }

    // --- Direct LAN TCP, UDP HMAC Beacon & Offline Hotspot ---

    private fun startLanLayer() {
        val tag = NatBeamCrypto.deriveLanServiceTag(roomCode, roomKeyBytes)
        val transport = DirectLanTransport(
            scope = viewModelScope,
            roomKey = roomKeyBytes,
            onConnected = { socket, _ ->
                val sid = "lan-${UUID.randomUUID().toString().take(8)}"
                val session = PeerSession(
                    id = sid,
                    transport = TransportKind.DIRECT_LAN,
                    socket = socket,
                    openedAt = System.currentTimeMillis(),
                    candidateType = "host",
                    remoteIp = socket.inetAddress?.hostAddress,
                    remotePort = socket.port,
                    protocol = "TCP"
                )
                sessions[sid] = session
                socketToSessionId[socket] = sid
                sendHello(session)
            },
            onControl = { rawJson, socket ->
                val sid = socketToSessionId[socket] ?: return@DirectLanTransport
                val session = sessions[sid] ?: return@DirectLanTransport
                enqueueControlEnvelope(session, rawJson, "Direct LAN")
            },
            onBinary = { bytes, socket ->
                val sid = socketToSessionId[socket] ?: return@DirectLanTransport
                val session = sessions[sid] ?: return@DirectLanTransport
                runCatching { handleIncomingBinary(session, bytes, isPlainLan = true) }
                    .onFailure { error -> reportPeerCallbackFailure(session, "Direct LAN data", error) }
            },
            onDisconnected = { socket ->
                runCatching {
                    val sid = socketToSessionId.remove(socket) ?: return@runCatching
                    handleSessionDisconnected(sid)
                }.onFailure { Log.e("NATBeam", "Direct LAN disconnect callback failed", it) }
            }
        )
        lanTransport = transport
        lanPort = runCatching { transport.startServer(NatBeamProtocol.LAN_TCP_PORT) }.getOrDefault(0)
        if (lanPort > 0) {
            val prefix = instanceId.take(6)
            val connectIfNew: (String, Int) -> Unit = { host, port ->
                if (blockedReason.isEmpty()) {
                    val alreadyConnected = sessions.values.any {
                        it.transport == TransportKind.DIRECT_LAN && it.remoteIp == host
                    }
                    if (!alreadyConnected) transport.connect(host, port)
                }
            }
            lanDiscovery.advertise(tag, prefix, lanPort)
            lanDiscovery.discover(tag) { host, port -> connectIfNew(host, port) }
            lanBeacon.start(
                hmacRoomTag = tag,
                instancePrefix = prefix,
                tcpPort = lanPort,
                shouldPause = { sessions.values.any { it.verified && it.securityReady && it.approved } }
            ) { host, port, _ -> connectIfNew(host, port) }
        }
    }

    private fun startLocalWebServer() {
        localWebServer?.stop()
        val server = LocalWebServer(
            context = appContext,
            scope = viewModelScope,
            onClientConnected = { client ->
                val sid = "hs-${UUID.randomUUID().toString().take(8)}"
                val session = PeerSession(
                    id = sid,
                    transport = TransportKind.HOTSPOT_WS,
                    wsClient = client,
                    openedAt = System.currentTimeMillis(),
                    candidateType = "host",
                    remoteIp = client.socket.inetAddress?.hostAddress,
                    remotePort = client.socket.port,
                    protocol = "WS"
                )
                sessions[sid] = session
                wsToSessionId[client.id] = sid
                sendHello(session)
            },
            onTextMessage = { client, rawText ->
                val sid = wsToSessionId[client.id] ?: return@LocalWebServer
                val session = sessions[sid] ?: return@LocalWebServer
                val trimmed = rawText.trimStart()
                if (trimmed.isNotEmpty() && !trimmed.contains("\"_wt\"")) {
                    val plain = runCatching { JSONObject(trimmed) }.getOrNull()
                    if (plain?.optString("kind") == "pair:init") {
                        viewModelScope.launch(Dispatchers.IO) {
                            session.inboundMutex.withLock {
                                runCatching { handlePairInit(session, plain) }
                                    .onFailure { error -> reportPeerCallbackFailure(session, "Hotspot pairing", error) }
                            }
                        }
                        return@LocalWebServer
                    }
                    return@LocalWebServer
                }
                enqueueControlEnvelope(session, rawText, "Hotspot WebSocket")
            },
            onBinaryMessage = { client, bytes ->
                val sid = wsToSessionId[client.id] ?: return@LocalWebServer
                val session = sessions[sid] ?: return@LocalWebServer
                runCatching { handleIncomingBinary(session, bytes, isPlainLan = false) }
                    .onFailure { error -> reportPeerCallbackFailure(session, "Hotspot data", error) }
            },
            onClientClosed = { client ->
                val sid = wsToSessionId.remove(client.id) ?: return@LocalWebServer
                handleSessionDisconnected(sid)
            }
        )
        localWebServer = server
        httpPort = runCatching { server.start(NatBeamProtocol.LOCAL_HTTP_PORT) }.getOrDefault(0)
    }

    fun startOfflineHotspot() {
        if (lanPort <= 0) startLanLayer()
        if (httpPort <= 0) startLocalWebServer()
        _uiState.update { it.copy(hotspot = it.hotspot.copy(starting = true, errorMessage = "", isManualFallback = false)) }
        hotspotManager.startLocalHotspot(
            onStarted = { creds ->
                _uiState.update {
                    it.copy(
                        hotspot = HotspotState(
                            active = true,
                            starting = false,
                            ssid = creds.ssid,
                            password = creds.password,
                            hostIp = creds.hostIp,
                            httpPort = httpPort,
                            tcpPort = lanPort,
                            isManualFallback = false,
                            errorMessage = ""
                        )
                    )
                }
            },
            onError = { message ->
                val detectedIp = hotspotManager.detectHotspotIpv4Address().orEmpty()
                val s = _uiState.value.settings
                _uiState.update {
                    it.copy(
                        hotspot = HotspotState(
                            active = false,
                            starting = false,
                            ssid = s.preferredHotspotSsid,
                            password = s.preferredHotspotPassword,
                            hostIp = detectedIp,
                            httpPort = httpPort,
                            tcpPort = lanPort,
                            isManualFallback = true,
                            errorMessage = message
                        )
                    )
                }
            }
        )
    }

    fun refreshManualHotspotIp() {
        val detectedIp = hotspotManager.detectHotspotIpv4Address()
        if (detectedIp.isNullOrBlank()) {
            showNotice("Hotspot not detected", "Turn on Mobile Hotspot in Settings first, then tap Refresh IP.", isError = true)
            return
        }
        if (lanPort <= 0) startLanLayer()
        if (httpPort <= 0) startLocalWebServer()
        val s = _uiState.value.settings
        _uiState.update {
            it.copy(
                hotspot = HotspotState(
                    active = true,
                    starting = false,
                    ssid = s.preferredHotspotSsid,
                    password = s.preferredHotspotPassword,
                    hostIp = detectedIp,
                    httpPort = httpPort,
                    tcpPort = lanPort,
                    isManualFallback = true,
                    errorMessage = ""
                )
            )
        }
    }

    fun openHotspotSettings() {
        hotspotManager.openSystemHotspotSettings()
    }

    fun stopOfflineHotspot() {
        hotspotManager.stopHotspot()
        hotspotManager.releaseGuestNetwork()
        _uiState.update { it.copy(hotspot = HotspotState()) }
    }

    fun hotspotWifiQr(): String {
        val hs = _uiState.value.hotspot
        return if (hs.ssid.isNotBlank()) NatBeamProtocol.buildWifiQrPayload(hs.ssid, hs.password) else ""
    }

    fun hotspotBrowserUrl(): String {
        val hs = _uiState.value.hotspot
        return if (hs.hostIp.isNotBlank() && hs.httpPort > 0) {
            NatBeamProtocol.buildHotspotBrowserUrl(hs.hostIp, hs.httpPort, roomCode, roomKeyB64u, identityPubB64u)
        } else ""
    }

    fun hotspotAppQr(): String {
        val hs = _uiState.value.hotspot
        return if (hs.hostIp.isNotBlank() && hs.tcpPort > 0) {
            NatBeamProtocol.buildHotspotAppQrPayload(hs.ssid, hs.password, hs.hostIp, hs.tcpPort, roomCode, roomKeyB64u, identityPubB64u)
        } else ""
    }

    // --- Direct Handshake (NB1 / NB2) ---

    fun createDirectOffer() {
        viewModelScope.launch {
            _uiState.update { it.copy(directSignalStatus = "Gathering ICE candidates…") }
            val sessionId = "direct-${UUID.randomUUID().toString().take(8)}"
            val pc = rtcManager.createPeerConnection(
                turn = _uiState.value.settings.turn,
                onDataChannel = { dc ->
                    sessions[sessionId]?.dc = dc
                    bindDataChannel(sessionId, dc)
                },
                onIceStateChanged = { state ->
                    if (state == PeerConnection.IceConnectionState.FAILED ||
                        state == PeerConnection.IceConnectionState.CLOSED
                    ) {
                        handleSessionDisconnected(sessionId)
                    }
                }
            ) ?: run {
                _uiState.update { it.copy(directSignalStatus = "Failed to initialize WebRTC.") }
                return@launch
            }
            val dc = rtcManager.createOrderedDataChannel(pc) ?: run {
                rtcManager.closePeerConnection(pc)
                _uiState.update { it.copy(directSignalStatus = "Failed to open DataChannel.") }
                return@launch
            }
            sessions[sessionId] = PeerSession(
                id = sessionId,
                transport = TransportKind.WEBRTC,
                offerId = "manual",
                isInitiator = true,
                pc = pc,
                dc = dc
            )
            isHostRole = true
            persistHostSeq()
            _uiState.update { it.copy(isHost = true) }
            bindDataChannel(sessionId, dc)
            pendingDirectOfferPc = pc

            val sdp = rtcManager.createOfferAndWaitIce(pc, 1500L)
            if (sdp != null) {
                val token = NatBeamProtocol.encodeDirectSignal(
                    kind = "NB1",
                    sdp = sdp,
                    room = roomCode,
                    key = roomKeyB64u,
                    hostPub = identityPubB64u
                )
                _uiState.update {
                    it.copy(
                        directSignalOut = token,
                        directSignalStatus = "Offer ready. Share this NB1 code or QR with Device 2."
                    )
                }
            } else {
                _uiState.update { it.copy(directSignalStatus = "Could not create offer.") }
            }
        }
    }

    fun applyDirectSignal(rawToken: String) {
        val decoded = NatBeamProtocol.decodeDirectSignalDetails(rawToken)
        if (decoded == null) {
            _uiState.update { it.copy(directSignalStatus = "Invalid handshake code (expected NB1: or NB2:).") }
            return
        }
        val kind = decoded.kind
        val sdp = decoded.sdp
        viewModelScope.launch {
            if (kind == "NB1") {
                runCatching { tearDownTransports() }
                isHostRole = false
                if (!prepareGuestIdentity(decoded.hostPub, null)) {
                    _uiState.update { it.copy(directSignalStatus = "Could not create a separate guest identity.") }
                    return@launch
                }
                if (!decoded.room.isNullOrBlank()) {
                    roomCode = decoded.room
                    infoHashBinary = NatBeamCrypto.toLatin1String(NatBeamCrypto.deriveInfoHash(roomCode))
                }
                if (!decoded.key.isNullOrBlank()) {
                    val kb = runCatching { NatBeamCrypto.decodeBase64Url(decoded.key) }.getOrNull()
                    if (kb != null && kb.size == 32) {
                        roomKeyBytes = kb
                        roomKeyB64u = NatBeamCrypto.encodeBase64Url(kb)
                    }
                }
                pinnedHostPub = decoded.hostPub?.takeIf { it.isNotBlank() }
                pinnedHostFp = pinnedHostPub?.let { NatBeamCrypto.computeHostFingerprintB64u(it).takeIf { f -> f.isNotEmpty() } }
                sessionClosed = false
                _uiState.update {
                    it.copy(
                        roomCode = roomCode,
                        isHost = false,
                        sessionClosed = false,
                        peers = emptyList(),
                        transfers = emptyList(),
                        notes = emptyList(),
                        sasWords = "—",
                        directSignalStatus = "Creating answer…"
                    )
                }
                val sessionId = "direct-ans-${UUID.randomUUID().toString().take(8)}"
                val pc = rtcManager.createPeerConnection(
                    turn = _uiState.value.settings.turn,
                    onDataChannel = { dc ->
                        sessions[sessionId]?.dc = dc
                        bindDataChannel(sessionId, dc)
                    },
                    onIceStateChanged = { state ->
                        if (state == PeerConnection.IceConnectionState.FAILED ||
                            state == PeerConnection.IceConnectionState.CLOSED
                        ) {
                            handleSessionDisconnected(sessionId)
                        }
                    }
                ) ?: run {
                    _uiState.update { it.copy(directSignalStatus = "Failed to initialize WebRTC.") }
                    return@launch
                }
                sessions[sessionId] = PeerSession(
                    id = sessionId,
                    transport = TransportKind.WEBRTC,
                    offerId = "manual",
                    isInitiator = false,
                    pc = pc
                )
                val answerSdp = rtcManager.createAnswerAndWaitIce(pc, sdp, 1500L)
                if (answerSdp != null) {
                    val token = NatBeamProtocol.encodeDirectSignal(
                        kind = "NB2",
                        sdp = answerSdp,
                        guestPub = identityPubB64u
                    )
                    _uiState.update {
                        it.copy(
                            directSignalOut = token,
                            directSignalStatus = "Answer ready. Send this NB2 code back to Device 1."
                        )
                    }
                } else {
                    sessions.remove(sessionId)
                    rtcManager.closePeerConnection(pc)
                    _uiState.update { it.copy(directSignalStatus = "Failed to create answer.") }
                }
            } else {
                val pc = pendingDirectOfferPc
                if (pc == null) {
                    _uiState.update { it.copy(directSignalStatus = "Create an Offer (NB1) first before applying an Answer.") }
                    return@launch
                }
                val ok = rtcManager.setRemoteAnswer(pc, sdp)
                _uiState.update {
                    it.copy(
                        directSignalStatus = if (ok) "Answer applied. Connecting…" else "Could not apply answer SDP."
                    )
                }
                if (ok) pendingDirectOfferPc = null
            }
        }
    }

    // --- Control Messaging, Identity Auth & Admission Gate ---

    private fun handlePairInit(session: PeerSession, json: JSONObject) {
        // Offline hotspot bootstrap has no invite fragment/room capability available to
        // the browser. It therefore proves possession of the client identity key first,
        // then the host signs its ephemeral key and supplies the actual room context.
        if (json.optInt("protocolVersion", 0) != 3) return
        val clientIdPub = json.optString("idPub", "")
        val clientEcdhPub = json.optString("ecdhPub", "")
        val clientNonce = json.optString("ecdhNonce", "")
        val clientSig = json.optString("ecdhSig", "")
        if (clientIdPub.isBlank() || clientEcdhPub.isBlank() || clientNonce.isBlank() || clientSig.isBlank()) return
        val clientProofValid = runCatching {
            NatBeamCrypto.decodeUncompressedP256PublicKeyB64u(clientIdPub)
            NatBeamCrypto.decodeUncompressedP256PublicKeyB64u(clientEcdhPub)
            NatBeamCrypto.verifyP256B64u(
                clientIdPub,
                NatBeamCrypto.canonicalPeerKeyBindingPayloadV3("NATBEAM-HOTSPOT", clientIdPub, clientEcdhPub, clientNonce),
                clientSig
            )
        }.getOrDefault(false)
        if (!clientProofValid || session.localEcdhKeyPair == null || session.localEcdhNonce.isBlank()) return
        if (session.pub.isNotEmpty() && session.pub != clientIdPub) return
        session.isIpOnlyPaired = true

        viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                val hostEcdh = session.localEcdhKeyPair ?: throw IllegalStateException("Host ephemeral key is unavailable")
                val hostEcdhPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(hostEcdh.public)
                val hostNonce = session.localEcdhNonce
                val hostSig = NatBeamCrypto.signP256B64u(
                    identityKeyPair.private,
                    NatBeamProtocol.canonicalPeerKeyBindingPayloadV3(roomCode, identityPubB64u, hostEcdhPub, hostNonce)
                )
                val shared = NatBeamCrypto.ecdhSharedX32(hostEcdh.private, clientEcdhPub)
                try {
                    session.sessionKeysV3 = NatBeamCrypto.derivePairSessionKeysV3(
                        roomCode, shared, identityPubB64u, clientIdPub,
                        hostEcdhPub, clientEcdhPub, hostNonce, clientNonce
                    )
                } finally {
                    shared.fill(0)
                }
                session.pub = clientIdPub
                session.sasWords = session.sessionKeysV3!!.sasWords.joinToString(" · ")
                session.lastSeenAt = System.currentTimeMillis()
                val ack = JSONObject()
                    .put("kind", "pair:ack")
                    .put("protocolVersion", 3)
                    .put("room", roomCode)
                    .put("hostPub", identityPubB64u)
                    .put("hostEcdhPub", hostEcdhPub)
                    .put("hostEcdhNonce", hostNonce)
                    .put("clientIdPub", clientIdPub)
                    .put("clientEcdhPub", clientEcdhPub)
                    .put("clientNonce", clientNonce)
                    .put("sig", hostSig)
                val sent = session.wsClient?.sendText(ack.toString()) == true
                if (!sent) throw IllegalStateException("Could not send signed hotspot handshake response")
            }.onFailure { error ->
                reportPeerCallbackFailure(session, "Hotspot pairing", error)
            }
        }
    }

    private fun buildSignedHostMessage(kind: String, targetInstanceId: String): JSONObject {
        val seq = hostSeq.incrementAndGet()
        persistHostSeq()
        val issuedAt = System.currentTimeMillis()
        val canonical = NatBeamProtocol.canonicalHostPayload(
            kind = kind,
            roomCode = roomCode,
            hostPub = identityPubB64u,
            targetInstanceId = targetInstanceId,
            seq = seq,
            issuedAt = issuedAt
        )
        val sig = NatBeamCrypto.signP256B64u(identityKeyPair.private, canonical)
        val msg = JSONObject()
            .put("kind", kind)
            .put("room", roomCode)
            .put("hostPub", identityPubB64u)
            .put("targetInstanceId", targetInstanceId)
            .put("seq", seq)
            .put("issuedAt", issuedAt)
            .put("sig", sig)
        if (kind == "host:approved") {
            msg.put("name", _uiState.value.settings.deviceName)
                .put("deviceType", "mobile")
                .put("os", "Android ${Build.VERSION.RELEASE}")
                .put("browser", "NATBeam Android")
        }
        return msg
    }

    private fun encryptControlForSession(session: PeerSession, payload: JSONObject): String? {
        val kind = payload.optString("kind", "")
        val keys = session.sessionKeysV3
        return when {
            kind == "hello" && !session.securityReady ->
                NatBeamCrypto.encryptControlEnvelope(roomKeyBytes, payload)
            keys != null -> {
                if (!session.securityReady && kind != "session:confirm") return null
                NatBeamCrypto.encryptControlEnvelopeV3(keys.sendControlKey, payload, keys.sendControlNonces)
            }
            else -> null
        }
    }

    private fun decryptControlForSession(session: PeerSession, raw: String): JSONObject? {
        val keys = session.sessionKeysV3
        val decoded = when {
            keys != null -> NatBeamCrypto.decryptControlEnvelopeV3(
                keys.receiveControlKey, raw, keys.receiveControlReplay
            )
            else -> NatBeamCrypto.decryptControlEnvelope(roomKeyBytes, raw)
        } ?: return null
        val kind = decoded.optString("kind", "")
        if (keys == null && kind != "hello") return null
        return decoded
    }

    private fun sendControlBlocking(session: PeerSession, payload: JSONObject): Boolean = synchronized(session) {
        try {
            val envelope = encryptControlForSession(session, payload) ?: return@synchronized false
            when (session.transport) {
                TransportKind.DIRECT_LAN -> {
                    val sock = session.socket ?: return@synchronized false
                    lanTransport?.sendFrame(sock, DirectLanTransport.TYPE_CONTROL, envelope.toByteArray(Charsets.UTF_8)) == true
                }
                TransportKind.HOTSPOT_WS -> {
                    val ws = session.wsClient ?: return@synchronized false
                    ws.sendText(envelope)
                }
                TransportKind.WEBRTC -> {
                    val dc = session.dc ?: return@synchronized false
                    rtcManager.sendText(dc, envelope)
                }
            }
        } catch (error: Exception) {
            Log.e("NATBeam", "Could not send ${payload.optString("kind", "control")} on ${session.transport}", error)
            false
        }
    }

    private fun sendControl(session: PeerSession, payload: JSONObject): Boolean {
        viewModelScope.launch(Dispatchers.IO) {
            sendControlBlocking(session, payload)
        }
        return true
    }

    private fun sendHello(session: PeerSession) {
        if (!session.helloStarting.compareAndSet(false, true)) return
        try {
            val ephemeral = NatBeamCrypto.generateP256KeyPair()
            val ecdhPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(ephemeral.public)
            val nonce = NatBeamCrypto.encodeBase64Url(NatBeamCrypto.randomBytes(32))
            session.localEcdhKeyPair = ephemeral
            session.localEcdhNonce = nonce
            viewModelScope.launch(Dispatchers.IO) {
                session.inboundMutex.withLock {
                    runCatching {
                        if (sessions[session.id] !== session) return@runCatching
                        val signature = NatBeamCrypto.signP256B64u(
                            identityKeyPair.private,
                            NatBeamProtocol.canonicalPeerKeyBindingPayloadV3(roomCode, identityPubB64u, ecdhPub, nonce)
                        )
                        val hello = JSONObject()
                            .put("kind", "hello")
                            .put("protocolVersion", 3)
                            .put("instanceId", instanceId)
                            .put("name", _uiState.value.settings.deviceName)
                            .put("deviceType", "mobile")
                            .put("os", "Android ${Build.VERSION.RELEASE}")
                            .put("browser", "NATBeam Android")
                            .put("isHost", isHostRole)
                            .put("createdAt", createdAt)
                            .put("pub", identityPubB64u)
                            .put("ecdhPub", ecdhPub)
                            .put("ecdhNonce", nonce)
                            .put("ecdhSig", signature)
                        if (!sendControlBlocking(session, hello)) {
                            throw IllegalStateException("Could not send authenticated hello")
                        }
                        session.localHelloSent = true
                        val pendingHello = session.pendingHello
                        session.pendingHello = null
                        if (pendingHello != null) handleControlMessage(session, pendingHello)

                        // Remote controls may have arrived before our hello finished sending.
                        // Drain them in wire order now: the remote hello establishes the pairwise
                        // keys, and a following session:confirm must then be decrypted with them.
                        while (session.pendingControlEnvelopes.isNotEmpty()) {
                            val pendingRaw = session.pendingControlEnvelopes.removeAt(0)
                            session.pendingControlBytes = (session.pendingControlBytes - pendingRaw.length).coerceAtLeast(0)
                            val pendingControl = decryptControlForSession(session, pendingRaw) ?: continue
                            handleControlMessage(session, pendingControl)
                        }
                    }.onFailure { error ->
                        reportPeerCallbackFailure(session, "Secure pairing", error)
                    }
                }
            }
        } catch (error: Exception) {
            reportPeerCallbackFailure(session, "Secure pairing", error)
        }
    }

    private fun enqueueControlEnvelope(session: PeerSession, raw: String, source: String) {
        // Preserve the exact transport delivery order. Launching one independent coroutine
        // per DataChannel message can otherwise let session:confirm overtake hello on IO.
        synchronized(session) {
            val previous = session.inboundJob
            session.inboundJob = viewModelScope.launch(Dispatchers.IO) {
                if (previous != null) previous.join()
                session.inboundMutex.withLock {
                    if (sessions[session.id] !== session || sessionClosed) return@withLock
                    if (!session.localHelloSent) {
                        val nextBytes = session.pendingControlBytes + raw.length
                        if (session.pendingControlEnvelopes.size >= 16 || nextBytes > 256 * 1024) {
                            reportPeerCallbackFailure(
                                session,
                                source,
                                IllegalStateException("Too many control messages arrived before secure hello completed")
                            )
                            return@withLock
                        }
                        session.pendingControlEnvelopes.add(raw)
                        session.pendingControlBytes = nextBytes
                        return@withLock
                    }
                    runCatching {
                        val decoded = decryptControlForSession(session, raw) ?: return@runCatching
                        handleControlMessage(session, decoded)
                    }.onFailure { error ->
                        reportPeerCallbackFailure(session, source, error)
                    }
                }
            }
        }
    }

    private fun reportPeerCallbackFailure(session: PeerSession, source: String, error: Throwable) {
        Log.e("NATBeam", "$source callback failed for session ${session.id}", error)
        if (sessions[session.id] !== session) return
        val rawMessage = error.message?.takeIf { it.isNotBlank() } ?: "Unexpected secure-session error"
        val userMessage = when {
            rawMessage.contains("Self-pairing", ignoreCase = true) ->
                "Both sides presented the same device identity. The connection was rejected safely. Re-scan the current host invite to start a fresh guest identity."
            else -> rawMessage.take(180)
        }
        runCatching {
            _uiState.update {
                it.copy(
                    noticeTitle = "Secure pairing failed",
                    noticeMessage = "$source: $userMessage",
                    noticeIsError = true
                )
            }
        }
        runCatching { closeSession(session.id) }
            .onFailure { Log.e("NATBeam", "Could not close failed peer session ${session.id}", it) }
    }

    private fun sendSessionConfirmation(session: PeerSession) {
        if (session.sessionConfirmSent || session.sessionKeysV3 == null) return
        val transcriptHash = session.sessionKeysV3!!.transcriptHashB64u
        viewModelScope.launch(Dispatchers.IO) {
            val payload = JSONObject().put("kind", "session:confirm").put("transcriptHash", transcriptHash)
            if (sendControlBlocking(session, payload)) {
                session.sessionConfirmSent = true
                if (session.sessionConfirmReceived) completeSecurityHandshake(session)
            } else {
                closeSession(session.id)
            }
        }
    }

    private fun completeSecurityHandshake(session: PeerSession) {
        if (session.securityReady || !session.sessionConfirmSent || !session.sessionConfirmReceived) return
        session.securityReady = true
        session.securityVersion = 3
        publishPeers()
        if (isHostRole && _uiState.value.settings.autoAccept && !session.approved) acceptPeer(session.id)
    }

    private fun handleControlMessage(session: PeerSession, json: JSONObject) {
        if (sessionClosed) return
        val kind = json.optString("kind", "")
        if (kind.isBlank()) return
        if (!NatBeamProtocol.canProcessControl(session.verified, session.approved, kind)) return
        if (session.sessionKeysV3 == null && kind != "hello") return
        if (!session.securityReady && kind != "hello" && kind != "session:confirm") return
        if (kind == "hello" && !session.localHelloSent) {
            session.pendingHello = JSONObject(json.toString())
            return
        }

        session.lastSeenAt = System.currentTimeMillis()

        when (kind) {
            "ping" -> {
                val ts = json.optLong("ts", System.currentTimeMillis())
                sendControl(session, JSONObject().put("kind", "pong").put("ts", ts))
            }
            "pong" -> {
                val ts = json.optLong("ts", 0L)
                if (ts > 0L) {
                    val rtt = (System.currentTimeMillis() - ts).toInt().coerceIn(1, 60_000)
                    session.rttMs = rtt
                    if (session.verified && session.securityReady && session.approved) publishPeers()
                }
            }
            "bye" -> {
                handleSessionDisconnected(session.id)
            }
            "hello" -> {
                val remoteInst = json.optString("instanceId", "").trim()
                val remotePub = json.optString("pub", "").trim()
                val remoteEcdhPub = json.optString("ecdhPub", "").trim()
                val remoteNonce = json.optString("ecdhNonce", "").trim()
                val remoteSig = json.optString("ecdhSig", "").trim()
                if (json.optInt("protocolVersion", 0) != 3 || remoteInst.isEmpty() || remotePub.isEmpty() ||
                    remoteEcdhPub.isEmpty() || remoteNonce.isEmpty() || remoteSig.isEmpty() ||
                    session.localEcdhKeyPair == null || session.localEcdhNonce.isEmpty()) {
                    closeSession(session.id)
                    return
                }
                if (!NatBeamCrypto.verifyP256B64u(
                        remotePub,
                        NatBeamProtocol.canonicalPeerKeyBindingPayloadV3(roomCode, remotePub, remoteEcdhPub, remoteNonce),
                        remoteSig
                    )) {
                    closeSession(session.id)
                    return
                }
                if (session.pub.isNotEmpty() && session.pub != remotePub) {
                    closeSession(session.id)
                    return
                }
                if (remotePub == identityPubB64u) {
                    throw IllegalStateException("Self-pairing is not allowed: both endpoints advertised the same device identity")
                }

                val localEcdh = session.localEcdhKeyPair ?: run { closeSession(session.id); return }
                val localEcdhPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(localEcdh.public)
                val shared = NatBeamCrypto.ecdhSharedX32(localEcdh.private, remoteEcdhPub)
                try {
                    session.sessionKeysV3 = NatBeamCrypto.derivePairSessionKeysV3(
                        roomCode, shared, identityPubB64u, remotePub, localEcdhPub, remoteEcdhPub,
                        session.localEcdhNonce, remoteNonce
                    )
                } finally {
                    shared.fill(0)
                }
                session.sasWords = session.sessionKeysV3!!.sasWords.joinToString(" · ")
                session.verified = true
                session.instanceId = remoteInst
                session.pub = remotePub
                session.name = json.optString("name", "Remote device").take(40)
                session.deviceType = json.optString("deviceType", "desktop")
                session.os = json.optString("os", "")
                session.browser = json.optString("browser", "")
                session.remoteIsHost = json.optBoolean("isHost", false)
                session.remoteCreatedAt = json.optLong("createdAt", 0L)

                // Guest-to-guest isolation: never maintain an authenticated guest/guest channel.
                if (!isHostRole && !session.remoteIsHost) {
                    closeSession(session.id)
                    return
                }
                if (!isHostRole && session.remoteIsHost) {
                    if ((pinnedHostPub != null && session.pub != pinnedHostPub) ||
                        (pinnedHostFp != null && NatBeamCrypto.computeHostFingerprintB64u(session.pub) != pinnedHostFp)) {
                        closeSession(session.id)
                        return
                    }
                }
                if (!deduplicatePeer(session)) return

                if (isHostRole && session.remoteIsHost) {
                    val selfWins = NatBeamProtocol.resolveHostWins(
                        selfIsHost = true, selfCreatedAt = createdAt, selfInstanceId = instanceId,
                        remoteIsHost = true, remoteCreatedAt = session.remoteCreatedAt,
                        remoteInstanceId = session.instanceId
                    )
                    if (!selfWins) {
                        isHostRole = false
                        pinnedHostPub = session.pub
                        pinnedHostFp = NatBeamCrypto.computeHostFingerprintB64u(session.pub)
                        _uiState.update { it.copy(isHost = false) }
                    }
                }
                sendSessionConfirmation(session)
                publishPeers()
            }
            "session:confirm" -> {
                val keys = session.sessionKeysV3 ?: run { closeSession(session.id); return }
                if (json.optString("transcriptHash", "") != keys.transcriptHashB64u) {
                    closeSession(session.id)
                    return
                }
                session.sessionConfirmReceived = true
                if (session.sessionConfirmSent) completeSecurityHandshake(session)
            }
            "host:approved", "host:declined", "host:kicked" -> {
                // Host NEVER accepts incoming host:* messages.
                if (isHostRole) return
                val hostPub = json.optString("hostPub", "").trim()
                val msgRoom = NatBeamProtocol.normalizeRoomCode(json.optString("room", ""))
                val targetId = json.optString("targetInstanceId", "")
                val seq = json.optLong("seq", -1L)
                val issuedAt = json.optLong("issuedAt", 0L)
                val sig = json.optString("sig", "").trim()

                if (hostPub.isEmpty() || sig.isEmpty() || seq <= session.lastHostSeq) return
                if (msgRoom != roomCode || targetId != instanceId) return
                if (session.pub.isNotEmpty() && hostPub != session.pub) return
                if (pinnedHostPub != null && hostPub != pinnedHostPub) return
                if (pinnedHostFp != null && NatBeamCrypto.computeHostFingerprintB64u(hostPub) != pinnedHostFp) return

                val payloadBytes = NatBeamProtocol.canonicalHostPayload(kind, msgRoom, hostPub, targetId, seq, issuedAt)
                if (!NatBeamCrypto.verifyP256B64u(hostPub, payloadBytes, sig)) return

                session.lastHostSeq = seq
                pinnedHostPub = hostPub
                pinnedHostFp = NatBeamCrypto.computeHostFingerprintB64u(hostPub)
                when (kind) {
                    "host:approved" -> {
                        isHostRole = false
                        session.name = json.optString("name", session.name).take(40)
                        session.deviceType = json.optString("deviceType", session.deviceType)
                        session.os = json.optString("os", session.os)
                        session.browser = json.optString("browser", session.browser)
                        session.remoteIsHost = true
                        session.verified = true
                        session.approved = true
                        blockedReason = ""
                        _uiState.update { it.copy(isHost = false, blockedReason = "") }
                        refreshPeerStats(session)
                        publishPeers()
                    }
                    "host:declined" -> {
                        blockedReason = "declined"
                        cancelTransfersForPeer(session.id)
                        closeSession(session.id)
                        _uiState.update { it.copy(blockedReason = "declined") }
                    }
                    "host:kicked" -> {
                        blockedReason = "kicked"
                        cancelTransfersForPeer(session.id)
                        closeSession(session.id)
                        _uiState.update { it.copy(blockedReason = "kicked") }
                    }
                }
            }
            "note" -> {
                val text = json.optString("text", "").trim()
                if (text.isNotEmpty()) {
                    val note = SharedNoteState(
                        id = json.optString("id", UUID.randomUUID().toString()),
                        senderName = json.optString("senderName", session.name).take(40),
                        isSelf = false,
                        text = text,
                        sentAt = json.optLong("sentAt", System.currentTimeMillis())
                    )
                    _uiState.update { it.copy(notes = listOf(note) + it.notes.take(49)) }
                }
            }
            "file:offer" -> handleFileOffer(session, json)
            "file:done" -> handleFileDone(session, json)
            "file:verified" -> handleFileVerified(session, json)
            "file:cancel" -> handleFileCancel(session, json)
            "file:pause" -> {
                val id = json.optString("id", "")
                val send = activeSends[id]
                if (send != null && send.peerId == session.id) {
                    send.paused.set(true)
                    updateTransferRow(id) { it.copy(status = TransferStatus.PAUSED, detail = "Paused by peer") }
                }
            }
            "file:resume" -> {
                val id = json.optString("id", "")
                val offset = json.optLong("offset", -1L)
                activeSends[id]?.let { send ->
                    if (send.peerId != session.id) return@let
                    if (offset >= 0L) send.resumeOffset = offset
                    send.paused.set(false)
                    updateTransferRow(id) { it.copy(status = TransferStatus.ACTIVE, detail = "Resuming…") }
                }
            }
        }
    }

    /** Returns true if incoming session remains active, false if it was closed as a duplicate. */
    private fun deduplicatePeer(incoming: PeerSession): Boolean {
        val dup = sessions.values.firstOrNull {
            it.id != incoming.id && it.instanceId.isNotEmpty() && it.instanceId == incoming.instanceId
        } ?: return true
        val replaceExisting = NatBeamProtocol.shouldReplaceDuplicatePeer(
            existingApproved = dup.approved,
            existingIsDirect = dup.transport != TransportKind.WEBRTC,
            existingInitiatorId = if (dup.isInitiator) instanceId else dup.instanceId,
            existingOfferId = dup.offerId,
            incomingApproved = incoming.approved,
            incomingIsDirect = incoming.transport != TransportKind.WEBRTC,
            incomingInitiatorId = if (incoming.isInitiator) instanceId else incoming.instanceId,
            incomingOfferId = incoming.offerId
        )
        return if (replaceExisting) {
            closeSession(dup.id)
            true
        } else {
            closeSession(incoming.id)
            false
        }
    }

    fun acceptPeer(peerId: String) {
        if (!isHostRole) return
        val session = sessions[peerId] ?: return
        if (!session.verified || !session.securityReady || session.instanceId.isBlank()) return
        val payload = buildSignedHostMessage("host:approved", session.instanceId)
        viewModelScope.launch(Dispatchers.IO) {
            val sent = sendControlBlocking(session, payload)
            if (sent && sessions[peerId] === session) {
                session.approved = true
                refreshPeerStats(session)
                publishPeers()
            }
        }
    }

    fun declinePeer(peerId: String) {
        if (!isHostRole) return
        val session = sessions[peerId] ?: return
        cancelTransfersForPeer(peerId)
        val payload = buildSignedHostMessage("host:declined", session.instanceId)
        viewModelScope.launch(Dispatchers.IO) {
            sendControlBlocking(session, payload)
            delay(80L)
            closeSession(peerId)
        }
    }

    fun kickPeer(peerId: String) {
        if (!isHostRole) return
        val session = sessions[peerId] ?: return
        cancelTransfersForPeer(peerId)
        val payload = buildSignedHostMessage("host:kicked", session.instanceId)
        viewModelScope.launch(Dispatchers.IO) {
            sendControlBlocking(session, payload)
            delay(80L)
            closeSession(peerId)
        }
    }

    fun disconnectPeer(peerId: String) {
        val session = sessions[peerId] ?: return
        cancelTransfersForPeer(peerId)
        viewModelScope.launch(Dispatchers.IO) {
            sendControlBlocking(session, JSONObject().put("kind", "bye"))
            delay(80L)
            closeSession(peerId)
        }
    }

    fun requestRejoin() {
        blockedReason = ""
        sessionClosed = false
        _uiState.update { it.copy(blockedReason = "", sessionClosed = false) }
        reconnectTrackers(forceReset = true)
        viewModelScope.launch(Dispatchers.IO) { startLanLayer() }
    }

    private fun refreshPeerStats(session: PeerSession) {
        if (!session.verified || !session.securityReady || !session.approved) return
        val pc = session.pc ?: return
        rtcManager.extractStats(pc) { stats ->
            session.candidateType = stats.candidateType
            session.remoteIp = stats.remoteIp
            session.remotePort = stats.remotePort
            session.protocol = stats.protocol
            session.rttMs = stats.rttMs
            publishPeers()
        }
    }

    private fun publishPeers() {
        val verifiedSessions = sessions.values.filter { it.verified && it.securityReady }
        val deduped = linkedMapOf<String, PeerSession>()
        verifiedSessions.forEach { s ->
            val key = s.instanceId.ifEmpty { s.id }
            val existing = deduped[key]
            if (existing == null || (s.approved && !existing.approved)) {
                deduped[key] = s
            }
        }
        val list = deduped.values.map { s ->
            PeerState(
                id = s.id,
                instanceId = s.instanceId,
                name = s.name,
                deviceType = s.deviceType,
                os = if (s.approved) s.os else "",
                browser = if (s.approved) s.browser else "",
                transport = s.transport,
                candidateType = s.candidateType,
                remoteIp = if (s.approved) s.remoteIp else null,
                remotePort = if (s.approved) s.remotePort else null,
                protocol = if (s.approved) s.protocol else null,
                rttMs = if (s.approved) s.rttMs else null,
                verified = true,
                securityReady = s.securityReady,
                securityVersion = s.securityVersion,
                admission = if (s.approved) PeerAdmission.APPROVED else PeerAdmission.PENDING,
                remoteIsHost = s.remoteIsHost,
                pub = s.pub,
                sasWords = s.sasWords,
                lastSeenAt = s.lastSeenAt,
                isIpOnlyPaired = s.isIpOnlyPaired
            )
        }
        val primarySas = list.firstOrNull { it.sasWords.isNotBlank() }?.sasWords ?: "—"
        _uiState.update { it.copy(peers = list, sasWords = primarySas) }
    }

    // --- Shared Clipboard ---

    fun sendNote(text: String): Boolean {
        val clean = text.trim()
        if (clean.isEmpty() || blockedReason.isNotEmpty()) return false
        val targets = sessions.values.filter { it.verified && it.securityReady && it.approved }
        if (targets.isEmpty()) return false
        val noteId = UUID.randomUUID().toString()
        val now = System.currentTimeMillis()
        val payload = JSONObject()
            .put("kind", "note")
            .put("id", noteId)
            .put("senderName", _uiState.value.settings.deviceName)
            .put("text", clean)
            .put("sentAt", now)
        var sentAny = false
        targets.forEach { if (sendControl(it, payload)) sentAny = true }
        if (sentAny) {
            val note = SharedNoteState(noteId, "You", isSelf = true, text = clean, sentAt = now)
            _uiState.update { it.copy(notes = listOf(note) + it.notes.take(49)) }
        }
        return sentAny
    }

    // --- Streaming File Transfers ---

    fun sendFiles(uris: List<Uri>) {
        val targets = sessions.values.filter { it.verified && it.securityReady && it.approved }
        if (targets.isEmpty() || blockedReason.isNotEmpty()) return
        targets.forEach { peer ->
            uris.forEach { uri -> launchFileSend(peer, uri) }
        }
    }

    private fun launchFileSend(peer: PeerSession, uri: Uri) {
        val isLan = peer.transport == TransportKind.DIRECT_LAN
        if (!peer.securityReady || peer.sessionKeysV3 == null) return
        val chunkSize = when (peer.transport) {
            TransportKind.DIRECT_LAN -> NatBeamProtocol.LAN_CHUNK_BYTES
            TransportKind.HOTSPOT_WS -> NatBeamProtocol.DEFAULT_FALLBACK_CHUNK_BYTES
            TransportKind.WEBRTC -> NatBeamProtocol.computeChunkSize(peer.maxMsgSize)
        }
        val xferId = NatBeamCrypto.randomBytes(6).toHex()

        val send = ActiveSend(
            id = xferId,
            peerId = peer.id,
            uri = uri,
            name = "file.bin",
            size = 0L,
            mime = "application/octet-stream",
            chunkSize = chunkSize
        )
        activeSends[xferId] = send

        send.job = viewModelScope.launch(Dispatchers.IO) {
            val meta = queryFileMeta(uri)
            send.name = meta.name
            send.size = meta.size
            send.mime = meta.mime
            val updatedSend = send
            val totalChunks = NatBeamProtocol.computeTotalChunks(meta.size, chunkSize)

            val initial = TransferState(
                id = xferId,
                peerId = peer.id,
                name = meta.name,
                size = meta.size,
                mime = meta.mime,
                direction = TransferDirection.SEND,
                status = TransferStatus.STARTING,
                detail = "Starting stream · ${NatBeamProtocol.formatBytes(meta.size)}",
                canPauseResume = isLan,
                canCancel = true
            )
            addOrReplaceTransfer(initial)
            acquireWakeLock()

            // Zero-pause: emit file:offer immediately with empty sha256 plus both totalChunks and chunkSize.
            val offer = JSONObject()
                .put("kind", "file:offer")
                .put("id", xferId)
                .put("name", meta.name)
                .put("size", meta.size)
                .put("mime", meta.mime)
                .put("sha256", "")
                .put("totalChunks", totalChunks)
                .put("chunkSize", chunkSize)
                .put("senderName", _uiState.value.settings.deviceName)
            sendControl(peer, offer)

            val sha = NatBeamCrypto.newSha256()
            val startedAt = System.currentTimeMillis()
            var lastUiMs = 0L
            var lastNotifMs = 0L
            var chunkIndex = 0L
            var sentBytes = 0L

            try {
                var input = appContext.contentResolver.openInputStream(uri)
                    ?: throw IllegalStateException("Unable to open selected file")
                try {
                    val batch = mutableListOf<Pair<Long, ByteArray>>()
                    val readBuf = ByteArray(chunkSize)
                    while (!updatedSend.cancelled.get()) {
                        var didPause = false
                        while (updatedSend.paused.get() && !updatedSend.cancelled.get()) {
                            didPause = true
                            delay(120L)
                        }
                        if (updatedSend.cancelled.get()) break

                        // Real in-session rewind support over Direct LAN if receiver requested an earlier offset.
                        if (didPause && isLan) {
                            val reqOffset = updatedSend.resumeOffset
                            if (reqOffset in 0L until sentBytes) {
                                val aligned = NatBeamProtocol.computeResumeOffset(reqOffset, chunkSize)
                                runCatching { input.close() }
                                input = appContext.contentResolver.openInputStream(uri)
                                    ?: throw IllegalStateException("Unable to reopen file on resume")
                                sha.reset()
                                var skipped = 0L
                                val skipBuf = ByteArray(chunkSize)
                                while (skipped < aligned) {
                                    val want = minOf(skipBuf.size.toLong(), aligned - skipped).toInt()
                                    val n = input.read(skipBuf, 0, want)
                                    if (n <= 0) break
                                    sha.update(skipBuf, 0, n)
                                    skipped += n.toLong()
                                }
                                sentBytes = skipped
                                chunkIndex = skipped / chunkSize.toLong()
                                updatedSend.sentBytes.set(sentBytes)
                            }
                        }

                        val read = readFullyChunk(input, readBuf)
                        if (read <= 0) break
                        val slice = if (read == readBuf.size) readBuf.copyOf() else readBuf.copyOf(read)
                        sha.update(slice)
                        batch.add(chunkIndex to slice)
                        chunkIndex++

                        if (isLan) {
                            val (idx, plain) = batch.removeAt(0)
                            val sock = peer.socket ?: throw IllegalStateException("LAN socket closed")
                            val keys = peer.sessionKeysV3 ?: throw IllegalStateException("Pairwise session is not established")
                            val (iv, ct) = NatBeamCrypto.encryptSessionDataChunkV3(keys.sendDataKey, keys.sendDataNonces, xferId, idx, plain)
                            val frame = NatBeamProtocol.packChunk(xferId, idx, iv, ct)
                            val ok = lanTransport?.sendFrame(sock, DirectLanTransport.TYPE_BINARY, frame) == true
                            if (!ok) throw IllegalStateException("LAN write failed")
                            sentBytes += plain.size
                        } else if (batch.size >= NatBeamProtocol.ENCRYPT_PIPELINE_DEPTH) {
                            sentBytes += flushWebRtcPipeline(peer, xferId, batch, updatedSend.cancelled)
                            batch.clear()
                        }

                        updatedSend.sentBytes.set(sentBytes)
                        val now = System.currentTimeMillis()
                        if (now - lastUiMs >= NatBeamProtocol.UI_THROTTLE_MS) {
                            lastUiMs = now
                            val pct = if (meta.size > 0) ((sentBytes * 100L) / meta.size).toInt().coerceIn(0, 100) else 0
                            val elapsedSec = ((now - startedAt).coerceAtLeast(1L)) / 1000.0
                            val speed = (sentBytes / elapsedSec).toLong()
                            val eta = NatBeamProtocol.formatEta((meta.size - sentBytes).coerceAtLeast(0L), speed)
                            val detail = "${NatBeamProtocol.formatBytes(sentBytes)} / ${NatBeamProtocol.formatBytes(meta.size)} · ${NatBeamProtocol.formatSpeed(speed)} · ETA $eta"
                            updateTransferRow(xferId) {
                                it.copy(
                                    transferredBytes = sentBytes,
                                    progressPct = pct,
                                    speedBps = speed,
                                    status = TransferStatus.ACTIVE,
                                    detail = detail
                                )
                            }
                            if (now - lastNotifMs >= NatBeamProtocol.NOTIF_THROTTLE_MS) {
                                lastNotifMs = now
                                TransferForegroundService.updateProgress(
                                    appContext,
                                    "Sending ${meta.name}",
                                    "$pct% · ${NatBeamProtocol.formatSpeed(speed)} · ETA $eta",
                                    pct
                                )
                            }
                        }
                    }

                    if (!isLan && batch.isNotEmpty() && !updatedSend.cancelled.get()) {
                        sentBytes += flushWebRtcPipeline(peer, xferId, batch, updatedSend.cancelled)
                        batch.clear()
                    }
                } finally {
                    runCatching { input.close() }
                }

                if (updatedSend.cancelled.get()) {
                    sendControl(peer, JSONObject().put("kind", "file:cancel").put("id", xferId))
                    updateTransferRow(xferId) {
                        it.copy(status = TransferStatus.CANCELLED, detail = "Cancelled", canPauseResume = false, canCancel = false)
                    }
                } else {
                    val digestHex = sha.digest().toHex()
                    sendControl(peer, JSONObject().put("kind", "file:done").put("id", xferId).put("sha256", digestHex))
                    updateTransferRow(xferId) {
                        it.copy(
                            transferredBytes = sentBytes,
                            progressPct = 100,
                            status = TransferStatus.VERIFYING,
                            detail = "Sent · awaiting SHA-256 confirmation…",
                            canPauseResume = false,
                            canCancel = false
                        )
                    }
                }
            } catch (e: Exception) {
                if (!updatedSend.cancelled.get()) {
                    updateTransferRow(xferId) {
                        it.copy(
                            status = TransferStatus.FAILED,
                            detail = e.message ?: "Transfer failed",
                            canPauseResume = false,
                            canCancel = false
                        )
                    }
                }
            } finally {
                activeSends.remove(xferId)
                stopServiceIfIdle()
            }
        }
    }

    private suspend fun flushWebRtcPipeline(
        peer: PeerSession,
        xferId: String,
        batch: List<Pair<Long, ByteArray>>,
        cancelled: AtomicBoolean
    ): Long = coroutineScope {
        val keys = peer.sessionKeysV3 ?: throw IllegalStateException("Pairwise session is not established")
        val encrypted = batch.map { (idx, plain) ->
            async(Dispatchers.Default) {
                val (iv, ct) = NatBeamCrypto.encryptSessionDataChunkV3(keys.sendDataKey, keys.sendDataNonces, xferId, idx, plain)
                Triple(idx, plain.size.toLong(), NatBeamProtocol.packChunk(xferId, idx, iv, ct))
            }
        }.awaitAll().sortedBy { it.first }

        var bytesSent = 0L
        if (peer.transport == TransportKind.HOTSPOT_WS) {
            val ws = peer.wsClient ?: throw IllegalStateException("Hotspot WebSocket unavailable")
            for ((_, plainSize, packet) in encrypted) {
                if (cancelled.get()) break
                if (!ws.sendBinary(packet)) throw IllegalStateException("Hotspot WebSocket send failed")
                bytesSent += plainSize
            }
        } else {
            val dc = peer.dc ?: throw IllegalStateException("DataChannel unavailable")
            for ((_, plainSize, packet) in encrypted) {
                if (cancelled.get()) break
                val ok = rtcManager.sendBinaryWithBackpressure(dc, packet) { cancelled.get() }
                if (!ok) throw IllegalStateException("DataChannel send interrupted")
                bytesSent += plainSize
            }
        }
        bytesSent
    }

    private fun handleFileOffer(session: PeerSession, json: JSONObject) {
        val id = json.optString("id", "").ifBlank { return }
        val name = NatBeamProtocol.sanitizeFileName(json.optString("name", "file.bin"))
        val size = json.optLong("size", 0L).coerceAtLeast(0L)
        val mime = json.optString("mime", "application/octet-stream")
        val rawTotal = json.optLong("totalChunks", 0L).coerceAtLeast(0L)
        val chunkSize = NatBeamProtocol.inferChunkSize(json.optInt("chunkSize", 0), size, rawTotal)
        val totalChunks = if (rawTotal > 0L) rawTotal else NatBeamProtocol.computeTotalChunks(size, chunkSize)
        if (!NatBeamProtocol.validateFileOffer(size, chunkSize, totalChunks)) return
        val sha256 = json.optString("sha256", "")
        val isLan = session.transport == TransportKind.DIRECT_LAN
        if (!session.securityReady || session.sessionKeysV3 == null) return

        val tempFile = tempStorage.createOrOpenTempFile(id)
        if (size == 0L && !tempFile.exists()) {
            runCatching { tempFile.createNewFile() }
        }
        val recv = ActiveReceive(
            id = id,
            peerId = session.id,
            name = name,
            size = size,
            mime = mime,
            chunkSize = chunkSize,
            totalChunks = totalChunks,
            tempFile = tempFile,
            expectedSha256 = sha256,
            doneReceived = sha256.isNotEmpty()
        )
        activeReceives[id] = recv
        acquireWakeLock()

        addOrReplaceTransfer(
            TransferState(
                id = id,
                peerId = session.id,
                name = name,
                size = size,
                mime = mime,
                direction = TransferDirection.RECEIVE,
                status = TransferStatus.ACTIVE,
                detail = "Receiving · ${NatBeamProtocol.formatBytes(size)}",
                canPauseResume = isLan,
                canCancel = true
            )
        )

        val queued = takeEarlyChunks(id)
        queued.forEach { (idx, data) -> writeReceivedChunk(recv, idx, data) }

        if (recv.doneReceived && isReceiveComplete(recv)) {
            tryFinalizeReceive(recv)
        }
    }

    private fun isReceiveComplete(recv: ActiveReceive): Boolean {
        if (!recv.doneReceived) return false
        if (recv.totalChunks == 0L) return recv.size == 0L
        return recv.receivedChunks.cardinality().toLong() >= recv.totalChunks && recv.receivedBytes >= recv.size
    }

    private fun handleIncomingBinary(session: PeerSession, bytes: ByteArray, isPlainLan: Boolean) {
        if (!session.securityReady || !NatBeamProtocol.canProcessBinary(session.verified, session.approved)) return
        val id: String
        val idx: Long
        val plain: ByteArray
        val unpacked = runCatching { NatBeamProtocol.unpackChunk(bytes) }.getOrNull() ?: return
        id = unpacked.id
        idx = unpacked.index
        val keys = session.sessionKeysV3 ?: return
        plain = runCatching {
            NatBeamCrypto.decryptSessionDataChunkV3(keys.receiveDataKey, keys.receiveDataReplay, id, idx, unpacked.iv, unpacked.ct)
        }.getOrElse { return }

        val recv = activeReceives[id]
        if (recv == null) {
            // A small bounded allowance handles a control/data scheduling race without
            // allowing an authenticated peer to force unbounded pre-offer RAM buffering.
            synchronized(earlyChunks) {
                val existing = earlyChunks[id]
                // Do not create empty per-transfer entries when the byte cap is hit.
                // Bound both aggregate bytes and the number of untrusted transfer IDs.
                if (plain.isNotEmpty() && earlyChunkBytes.get() + plain.size.toLong() <= maxEarlyChunkBytes &&
                    (existing != null || earlyChunks.size < maxEarlyChunkTransfers)) {
                    val list = existing ?: mutableListOf<Pair<Long, ByteArray>>().also { earlyChunks[id] = it }
                    if (list.size < 128) {
                        list.add(idx to plain)
                        earlyChunkBytes.addAndGet(plain.size.toLong())
                    }
                }
            }
            return
        }
        writeReceivedChunk(recv, idx, plain)
    }

    private fun takeEarlyChunks(id: String): List<Pair<Long, ByteArray>> = synchronized(earlyChunks) {
        val queued = earlyChunks.remove(id) ?: return@synchronized emptyList()
        earlyChunkBytes.addAndGet(-queued.sumOf { it.second.size.toLong() })
        queued.toList()
    }

    private fun discardEarlyChunks(id: String) {
        synchronized(earlyChunks) {
            val queued = earlyChunks.remove(id) ?: return
            earlyChunkBytes.addAndGet(-queued.sumOf { it.second.size.toLong() })
        }
    }

    private fun writeReceivedChunk(recv: ActiveReceive, index: Long, data: ByteArray) {
        synchronized(recv) {
            if (index < 0L || index >= recv.totalChunks || index > Int.MAX_VALUE) return
            val offset = index * recv.chunkSize.toLong()
            if (offset < 0L || offset >= recv.size) return
            val expectedLength = minOf(recv.chunkSize.toLong(), recv.size - offset).toInt()
            if (data.size != expectedLength || recv.receivedChunks.get(index.toInt())) return
            runCatching { tempStorage.writeChunkAtOffset(recv.tempFile, offset, data) }.onFailure { return }

            recv.receivedChunks.set(index.toInt())
            recv.receivedBytes += data.size.toLong()

            val now = System.currentTimeMillis()
            if (now - recv.lastUiMs >= NatBeamProtocol.UI_THROTTLE_MS || recv.receivedBytes >= recv.size) {
                recv.lastUiMs = now
                val pct = if (recv.size > 0) ((recv.receivedBytes * 100L) / recv.size).toInt().coerceIn(0, 100) else 100
                val elapsedSec = ((now - recv.startMs).coerceAtLeast(1L)) / 1000.0
                val speed = (recv.receivedBytes / elapsedSec).toLong()
                val eta = NatBeamProtocol.formatEta((recv.size - recv.receivedBytes).coerceAtLeast(0L), speed)
                val detail = "${NatBeamProtocol.formatBytes(recv.receivedBytes)} / ${NatBeamProtocol.formatBytes(recv.size)} · ${NatBeamProtocol.formatSpeed(speed)} · ETA $eta"
                updateTransferRow(recv.id) {
                    it.copy(
                        transferredBytes = recv.receivedBytes,
                        progressPct = pct,
                        speedBps = speed,
                        status = TransferStatus.ACTIVE,
                        detail = detail
                    )
                }
                if (now - recv.lastNotifMs >= NatBeamProtocol.NOTIF_THROTTLE_MS) {
                    recv.lastNotifMs = now
                    TransferForegroundService.updateProgress(
                        appContext,
                        "Receiving ${recv.name}",
                        "$pct% · ${NatBeamProtocol.formatSpeed(speed)} · ETA $eta",
                        pct
                    )
                }
            }

            if (isReceiveComplete(recv)) {
                tryFinalizeReceive(recv)
            }
        }
    }

    private fun handleFileDone(session: PeerSession, json: JSONObject) {
        val id = json.optString("id", "").ifBlank { return }
        val recv = activeReceives[id] ?: return
        if (recv.peerId != session.id) return
        synchronized(recv) {
            recv.expectedSha256 = json.optString("sha256", recv.expectedSha256)
            recv.doneReceived = true
            if (isReceiveComplete(recv)) {
                tryFinalizeReceive(recv)
            }
        }
    }

    private fun tryFinalizeReceive(recv: ActiveReceive) {
        if (recv.exportStarted) return
        recv.exportStarted = true
        val useSha = recv.expectedSha256.isNotBlank()
        val verifyMode = if (useSha) "sha256" else "gcm"
        updateTransferRow(recv.id) {
            it.copy(
                progressPct = 100,
                status = TransferStatus.VERIFYING,
                detail = if (useSha) "Verifying SHA-256…" else "Finalizing AES-GCM file…",
                canPauseResume = false,
                canCancel = false
            )
        }
        viewModelScope.launch(Dispatchers.IO) {
            val savedUri = tempStorage.verifyAndExportAtomically(
                transferId = recv.id,
                displayName = recv.name,
                mimeType = recv.mime,
                expectedSha256 = recv.expectedSha256
            )
            activeReceives.remove(recv.id)
            if (savedUri != null) {
                sessions[recv.peerId]?.let { peer ->
                    sendControl(
                        peer,
                        JSONObject()
                            .put("kind", "file:verified")
                            .put("id", recv.id)
                            .put("verified", true)
                            .put("mode", verifyMode)
                    )
                }
                updateTransferRow(recv.id) {
                    it.copy(
                        progressPct = 100,
                        status = TransferStatus.SAVED,
                        savedUri = savedUri.toString(),
                        detail = if (useSha) "Saved to Downloads/NATBeam · SHA-256 verified" else "Saved to Downloads/NATBeam · Verified (AES-GCM)",
                        canPauseResume = false,
                        canCancel = false
                    )
                }
            } else {
                sessions[recv.peerId]?.let { peer ->
                    sendControl(
                        peer,
                        JSONObject()
                            .put("kind", "file:verified")
                            .put("id", recv.id)
                            .put("verified", false)
                            .put("mode", verifyMode)
                    )
                }
                updateTransferRow(recv.id) {
                    it.copy(
                        status = TransferStatus.HASH_MISMATCH,
                        detail = "SHA-256 mismatch — temporary file discarded",
                        canPauseResume = false,
                        canCancel = false
                    )
                }
            }
            stopServiceIfIdle()
        }
    }

    private fun handleFileVerified(session: PeerSession, json: JSONObject) {
        val id = json.optString("id", "")
        val row = _uiState.value.transfers.firstOrNull { it.id == id } ?: return
        if (row.peerId != session.id) return
        val ok = json.optBoolean("verified", false)
        val mode = json.optString("mode", "sha256")
        updateTransferRow(id) {
            if (!ok) {
                it.copy(
                    progressPct = 100,
                    status = TransferStatus.HASH_MISMATCH,
                    detail = "Receiver reported SHA-256 mismatch",
                    canPauseResume = false,
                    canCancel = false
                )
            } else {
                it.copy(
                    progressPct = 100,
                    status = if (mode == "gcm") TransferStatus.VERIFIED_GCM else TransferStatus.VERIFIED,
                    detail = if (mode == "gcm") "Delivered & verified (AES-GCM)" else "Delivered & SHA-256 verified",
                    canPauseResume = false,
                    canCancel = false
                )
            }
        }
    }

    private fun handleFileCancel(session: PeerSession, json: JSONObject) {
        val id = json.optString("id", "")
        val send = activeSends[id]
        val recv = activeReceives[id]
        if (send != null && send.peerId != session.id) return
        if (recv != null && recv.peerId != session.id) return
        if (send == null && recv == null) {
            discardEarlyChunks(id)
            return
        }
        activeSends.remove(id)?.cancelled?.set(true)
        activeReceives.remove(id)?.let { tempStorage.deleteTempFile(it.id) }
        discardEarlyChunks(id)
        updateTransferRow(id) {
            it.copy(status = TransferStatus.CANCELLED, detail = "Cancelled by peer", canPauseResume = false, canCancel = false)
        }
        stopServiceIfIdle()
    }

    fun togglePauseResume(transferId: String) {
        val send = activeSends[transferId]
        if (send != null) {
            val peer = sessions[send.peerId]
            val nextPaused = !send.paused.get()
            send.paused.set(nextPaused)
            if (peer != null) {
                sendControl(
                    peer,
                    JSONObject()
                        .put("kind", if (nextPaused) "file:pause" else "file:resume")
                        .put("id", transferId)
                        .put("offset", send.sentBytes.get())
                )
            }
            updateTransferRow(transferId) {
                it.copy(
                    status = if (nextPaused) TransferStatus.PAUSED else TransferStatus.ACTIVE,
                    detail = if (nextPaused) "Paused" else "Resuming…"
                )
            }
            return
        }
        val recv = activeReceives[transferId]
        if (recv != null) {
            val peer = sessions[recv.peerId] ?: return
            val row = _uiState.value.transfers.firstOrNull { it.id == transferId } ?: return
            val currentlyPaused = row.status == TransferStatus.PAUSED
            val nextPaused = !currentlyPaused
            sendControl(
                peer,
                JSONObject()
                    .put("kind", if (nextPaused) "file:pause" else "file:resume")
                    .put("id", transferId)
                    .put("offset", NatBeamProtocol.computeResumeOffset(recv.receivedBytes, recv.chunkSize))
            )
            updateTransferRow(transferId) {
                it.copy(
                    status = if (nextPaused) TransferStatus.PAUSED else TransferStatus.ACTIVE,
                    detail = if (nextPaused) "Paused" else "Resuming…"
                )
            }
        }
    }

    fun cancelTransfer(transferId: String) {
        activeSends.remove(transferId)?.let { send ->
            send.cancelled.set(true)
            send.job?.cancel()
            sessions[send.peerId]?.let { sendControl(it, JSONObject().put("kind", "file:cancel").put("id", transferId)) }
        }
        activeReceives.remove(transferId)?.let { recv ->
            tempStorage.deleteTempFile(recv.id)
            sessions[recv.peerId]?.let { sendControl(it, JSONObject().put("kind", "file:cancel").put("id", transferId)) }
        }
        discardEarlyChunks(transferId)
        updateTransferRow(transferId) {
            it.copy(status = TransferStatus.CANCELLED, detail = "Cancelled", canPauseResume = false, canCancel = false)
        }
        stopServiceIfIdle()
    }

    fun cancelAllActiveTransfers() {
        (activeSends.keys.toList() + activeReceives.keys.toList()).distinct().forEach { cancelTransfer(it) }
    }

    private fun cancelTransfersForPeer(peerId: String) {
        activeSends.values.filter { it.peerId == peerId }.map { it.id }.forEach { cancelTransfer(it) }
        activeReceives.values.filter { it.peerId == peerId }.map { it.id }.forEach { cancelTransfer(it) }
    }

    // --- Settings & Cache ---

    fun saveSettings(next: AppSettings, reconnect: Boolean) {
        settingsStore.saveSettings(next)
        _uiState.update { it.copy(settings = next) }
        if (reconnect) {
            reconnectTrackers()
        }
    }

    fun clearCache() {
        tempStorage.cleanupStaleFiles()
        settingsStore.clearFeedCache()
        feedTrackers = emptyList()
        feedUpdatedAt = 0L
        _uiState.update { it.copy(feedUpdatedAt = 0L) }
    }

    fun dismissNotice() {
        _uiState.update { it.copy(noticeTitle = "", noticeMessage = "", noticeIsError = false) }
    }

    private fun showNotice(title: String, message: String, isError: Boolean) {
        _uiState.update { it.copy(noticeTitle = title, noticeMessage = message, noticeIsError = isError) }
    }

    // --- Utilities & Cleanup ---

    private fun addOrReplaceTransfer(item: TransferState) {
        _uiState.update { state ->
            val rest = state.transfers.filterNot { it.id == item.id }
            state.copy(transfers = listOf(item) + rest)
        }
    }

    private fun updateTransferRow(id: String, transform: (TransferState) -> TransferState) {
        _uiState.update { state ->
            state.copy(transfers = state.transfers.map { if (it.id == id) transform(it) else it })
        }
    }

    private data class FileMeta(val name: String, val size: Long, val mime: String)

    private fun queryFileMeta(uri: Uri): FileMeta {
        var name = "file.bin"
        var size = 0L
        appContext.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nameIdx >= 0) name = cursor.getString(nameIdx) ?: name
                if (sizeIdx >= 0) size = cursor.getLong(sizeIdx)
            }
        }
        val mime = appContext.contentResolver.getType(uri) ?: "application/octet-stream"
        return FileMeta(NatBeamProtocol.sanitizeFileName(name), size.coerceAtLeast(0L), mime)
    }

    private fun readFullyChunk(input: java.io.InputStream, buf: ByteArray): Int {
        var total = 0
        while (total < buf.size) {
            val n = input.read(buf, total, buf.size - total)
            if (n <= 0) break
            total += n
        }
        return total
    }

    private fun acquireWakeLock() {
        runCatching {
            if (!wakeLock.isHeld) wakeLock.acquire(30L * 60L * 1000L)
        }
    }

    private fun stopServiceIfIdle() {
        if (activeSends.isEmpty() && activeReceives.isEmpty()) {
            TransferForegroundService.stop(appContext)
            runCatching { if (wakeLock.isHeld) wakeLock.release() }
        }
    }

    private fun registerConnectivityMonitor() {
        val currentCaps = connectivityManager.getNetworkCapabilities(connectivityManager.activeNetwork)
        val offlineNow = currentCaps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) != true
        _uiState.update { it.copy(isOffline = offlineNow) }

        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                val wasOffline = _uiState.value.isOffline
                _uiState.update { it.copy(isOffline = false) }
                if (wasOffline) reconnectTrackers()
            }

            override fun onLost(network: Network) {
                val caps = connectivityManager.getNetworkCapabilities(connectivityManager.activeNetwork)
                val stillOnline = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
                _uiState.update { it.copy(isOffline = !stillOnline) }
            }
        }
        networkCallback = cb
        runCatching { connectivityManager.registerDefaultNetworkCallback(cb) }
    }

    private fun closeSession(sessionId: String) {
        val session = sessions.remove(sessionId) ?: return
        session.localEcdhKeyPair = null
        session.localEcdhNonce = ""
        session.sessionKeysV3?.let { keys ->
            keys.sendControlKey.fill(0); keys.receiveControlKey.fill(0)
            keys.sendDataKey.fill(0); keys.receiveDataKey.fill(0)
        }
        session.sessionKeysV3 = null
        session.securityReady = false
        publishPeers()
        // Close sockets and WebRTC handles off the native signaling callback thread to prevent deadlocks.
        viewModelScope.launch(Dispatchers.IO) {
            session.socket?.let {
                socketToSessionId.remove(it)
                lanTransport?.closeSocket(it)
            }
            session.wsClient?.let {
                wsToSessionId.remove(it.id)
                it.close()
            }
            session.dc?.let { runCatching { it.close() } }
            session.pc?.let { rtcManager.closePeerConnection(it) }
        }
    }

    private fun handleSessionDisconnected(sessionId: String) {
        cancelTransfersForPeer(sessionId)
        closeSession(sessionId)
    }

    private fun tearDownTransports() {
        lanRaceJob?.cancel()
        lanRaceJob = null
        cancelAllActiveTransfers()
        trackerSockets.values.forEach { runCatching { it.close(1000, "room change") } }
        trackerSockets.clear()
        val sessionPcs = sessions.values.mapNotNull { it.pc }.toSet()
        pendingOffers.values.forEach { pending ->
            if (pending.pc !in sessionPcs) rtcManager.closePeerConnection(pending.pc)
        }
        pendingOffers.clear()
        answeredOfferIds.clear()
        pendingDirectOfferPc?.let { pc ->
            if (pc !in sessionPcs) rtcManager.closePeerConnection(pc)
        }
        pendingDirectOfferPc = null
        sessions.keys.toList().forEach { closeSession(it) }
        lanDiscovery.stopAll()
        lanBeacon.stop()
        lanTransport?.close()
        lanTransport = null
        localWebServer?.stop()
        localWebServer = null
    }

    private fun startHeartbeatLoop() {
        heartbeatJob?.cancel()
        heartbeatJob = viewModelScope.launch(Dispatchers.IO) {
            while (true) {
                delay(8_000L)
                if (sessionClosed) continue
                val now = System.currentTimeMillis()
                pendingOffers.entries.toList().forEach { (oid, pending) ->
                    if (now - pending.createdAt > 90_000L) {
                        pendingOffers.remove(oid)
                        val s = sessions[pending.sessionId]
                        if (s == null || s.openedAt == 0L) {
                            closeSession(pending.sessionId)
                        }
                    }
                }
                answeredOfferIds.entries.toList().forEach { (oid, ts) ->
                    if (now - ts > 90_000L) {
                        answeredOfferIds.remove(oid)
                    }
                }
                sessions.values.toList().forEach { s ->
                    if (s.verified && s.securityReady && now - s.lastSeenAt > 22_000L) {
                        handleSessionDisconnected(s.id)
                    } else if (!s.securityReady && s.openedAt > 0L && now - s.openedAt > 12_000L) {
                        closeSession(s.id)
                    } else if (s.verified) {
                        runCatching { sendControlBlocking(s, JSONObject().put("kind", "ping").put("ts", now)) }
                    }
                }
                val ui = _uiState.value
                val hasConnectedTracker = trackerMap.values.any { it.status == TrackerStatus.CONNECTED }
                if (!ui.isOffline && !ui.hotspot.active && !ui.lanRaceActive && !hasConnectedTracker &&
                    now - lastTrackerReconnectMs > 25_000L
                ) {
                    reconnectTrackers()
                }
            }
        }
    }

    override fun onCleared() {
        heartbeatJob?.cancel()
        roomSetupJob?.cancel()
        TransferForegroundService.onCancelRequested = null
        networkCallback?.let { runCatching { connectivityManager.unregisterNetworkCallback(it) } }
        tearDownTransports()
        hotspotManager.dispose()
        tempStorage.cleanupStaleFiles()
        rtcManager.dispose()
        super.onCleared()
    }
}
