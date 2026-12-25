import type { AndroidProjectFile } from './types';

export const NETWORK_LAYER_FILES: AndroidProjectFile[] = [
  {
    path: 'app/src/main/java/com/natbeam/app/signaling/WebTorrentTrackerClient.kt',
    category: 'network',
    summary: 'Canonical wss:// WebTorrent signaling, latency tracking, 6h ngosang trackerslist auto-sync',
    content: `package com.natbeam.app.signaling

import com.natbeam.app.protocol.NatBeamProtocol
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class WebTorrentTrackerClient(
    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
) {
    companion object {
        const val FEED_URL =
            "https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_all_ws.txt"
    }

    suspend fun fetchLiveTrackers(): List<String> = withContext(Dispatchers.IO) {
        runCatching {
            val request = Request.Builder().url(FEED_URL).header("Cache-Control", "no-store").build()
            httpClient.newCall(request).execute().use { res ->
                if (!res.isSuccessful) emptyList()
                else res.body?.string().orEmpty()
                    .lineSequence()
                    .mapNotNull { NatBeamProtocol.canonicalizeWss(it) }
                    .distinct()
                    .toList()
            }
        }.getOrDefault(emptyList())
    }

    fun connect(
        url: String,
        onOpen: (WebSocket, Long) -> Unit,
        onMessage: (WebSocket, JSONObject) -> Unit,
        onState: (String) -> Unit
    ): WebSocket {
        val started = System.currentTimeMillis()
        onState("connecting")
        val request = Request.Builder().url(url).build()
        return httpClient.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val rtt = (System.currentTimeMillis() - started).coerceAtLeast(1L)
                onState("connected")
                onOpen(webSocket, rtt)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                runCatching { JSONObject(text) }.onSuccess { onMessage(webSocket, it) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                onState("error")
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                onState("closed")
            }
        })
    }

    fun buildOffersAnnounce(
        infoHashBinary: String,
        peerId: String,
        offers: List<Pair<String, String>>
    ): String {
        val arr = JSONArray()
        offers.forEach { (offerId, sdp) ->
            arr.put(
                JSONObject()
                    .put("offer_id", offerId)
                    .put("offer", JSONObject().put("type", "offer").put("sdp", sdp))
            )
        }
        return JSONObject()
            .put("action", "announce")
            .put("info_hash", infoHashBinary)
            .put("peer_id", peerId)
            .put("numwant", 5)
            .put("uploaded", 0)
            .put("downloaded", 0)
            .put("left", 1)
            .put("offers", arr)
            .toString()
    }

    fun buildAnswerAnnounce(
        infoHashBinary: String,
        peerId: String,
        toPeerId: String,
        offerId: String,
        answerSdp: String
    ): String = JSONObject()
        .put("action", "announce")
        .put("info_hash", infoHashBinary)
        .put("peer_id", peerId)
        .put("to_peer_id", toPeerId)
        .put("offer_id", offerId)
        .put("numwant", 0)
        .put("answer", JSONObject().put("type", "answer").put("sdp", answerSdp))
        .toString()
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/discovery/LanDiscoveryManager.kt',
    category: 'network',
    summary: 'Android NSD (mDNS) discovery with MulticastLock and hashed room tags so room keys/codes stay private on Wi-Fi',
    content: `package com.natbeam.app.discovery

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager

class LanDiscoveryManager(context: Context) {
    private val nsdManager = context.getSystemService(Context.NSD_SERVICE) as NsdManager
    private val wifiManager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
    private var multicastLock: WifiManager.MulticastLock? = null
    private var registrationListener: NsdManager.RegistrationListener? = null
    private var discoveryListener: NsdManager.DiscoveryListener? = null
    private var activeServiceName: String? = null

    companion object {
        const val SERVICE_TYPE = "_natbeam._tcp."
    }

    private fun acquireMulticastLock() {
        if (multicastLock?.isHeld == true) return
        runCatching {
            val lock = wifiManager?.createMulticastLock("natbeam_nsd")?.apply {
                setReferenceCounted(false)
                acquire()
            }
            multicastLock = lock
        }
    }

    private fun releaseMulticastLockIfIdle() {
        if (registrationListener != null || discoveryListener != null) return
        runCatching {
            if (multicastLock?.isHeld == true) multicastLock?.release()
        }
        multicastLock = null
    }

    fun advertise(hashedRoomTag: String, instancePrefix: String, port: Int) {
        stopAdvertising()
        acquireMulticastLock()
        val info = NsdServiceInfo().apply {
            serviceName = "nb-\$hashedRoomTag-\$instancePrefix"
            serviceType = SERVICE_TYPE
            setPort(port)
        }
        val listener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(serviceInfo: NsdServiceInfo) {
                activeServiceName = serviceInfo.serviceName
            }
            override fun onRegistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) = Unit
            override fun onServiceUnregistered(serviceInfo: NsdServiceInfo) = Unit
            override fun onUnregistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) = Unit
        }
        registrationListener = listener
        runCatching {
            nsdManager.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
        }.onFailure {
            registrationListener = null
            releaseMulticastLockIfIdle()
        }
    }

    private val resolveQueue = java.util.ArrayDeque<Pair<NsdServiceInfo, (String, Int) -> Unit>>()
    private var resolving = false

    private fun drainResolveQueue() {
        val next = synchronized(resolveQueue) {
            if (resolving) return
            resolveQueue.pollFirst()?.also { resolving = true }
        } ?: return
        val (service, callback) = next
        @Suppress("DEPRECATION")
        runCatching {
            nsdManager.resolveService(service, object : NsdManager.ResolveListener {
                override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                    synchronized(resolveQueue) { resolving = false }
                    drainResolveQueue()
                }
                override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                    val host = serviceInfo.host?.hostAddress
                    val port = serviceInfo.port
                    if (host != null && port > 0) callback(host, port)
                    synchronized(resolveQueue) { resolving = false }
                    drainResolveQueue()
                }
            })
        }.onFailure {
            synchronized(resolveQueue) { resolving = false }
            drainResolveQueue()
        }
    }

    fun discover(hashedRoomTag: String, onPeerResolved: (host: String, port: Int) -> Unit) {
        stopDiscovery()
        acquireMulticastLock()
        val expectedPrefix = "nb-\$hashedRoomTag-"
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(regType: String) = Unit

            override fun onServiceFound(service: NsdServiceInfo) {
                if (service.serviceName == activeServiceName) return
                if (!service.serviceName.startsWith(expectedPrefix)) return
                synchronized(resolveQueue) {
                    resolveQueue.addLast(service to onPeerResolved)
                }
                drainResolveQueue()
            }

            override fun onServiceLost(service: NsdServiceInfo) = Unit
            override fun onDiscoveryStopped(serviceType: String) = Unit
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) = Unit
        }
        discoveryListener = listener
        runCatching {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        }.onFailure {
            discoveryListener = null
            releaseMulticastLockIfIdle()
        }
    }

    fun stopAdvertising() {
        registrationListener?.let { runCatching { nsdManager.unregisterService(it) } }
        registrationListener = null
        activeServiceName = null
        releaseMulticastLockIfIdle()
    }

    fun stopDiscovery() {
        discoveryListener?.let { runCatching { nsdManager.stopServiceDiscovery(it) } }
        discoveryListener = null
        releaseMulticastLockIfIdle()
    }

    fun stopAll() {
        stopAdvertising()
        stopDiscovery()
        runCatching {
            if (multicastLock?.isHeld == true) multicastLock?.release()
        }
        multicastLock = null
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/discovery/LanBeaconDiscovery.kt',
    category: 'network',
    summary: 'Fast UDP multicast + subnet broadcast probe carrying only an HMAC-SHA256 room tag (catches peers even when mDNS is dropped)',
    content: `package com.natbeam.app.discovery

import android.content.Context
import android.net.wifi.WifiManager
import com.natbeam.app.protocol.NatBeamProtocol
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.MulticastSocket
import java.net.NetworkInterface

/**
 * Complements NSD (mDNS) for fast same-network peer detection before touching online trackers.
 * Broadcasts only an HMAC-SHA256 tag derived from the room key and code — never the key or plain code.
 */
class LanBeaconDiscovery(
    context: Context,
    private val scope: CoroutineScope
) {
    companion object {
        const val MULTICAST_GROUP = "239.255.77.77"
        const val PROBE_INTERVAL_MS = 350L
    }

    private val wifiManager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
    private var multicastLock: WifiManager.MulticastLock? = null
    private var listenJob: Job? = null
    private var beaconJob: Job? = null
    private var listenSocket: MulticastSocket? = null
    private var sendSocket: DatagramSocket? = null

    fun start(
        hmacRoomTag: String,
        instancePrefix: String,
        tcpPort: Int,
        shouldPause: () -> Boolean = { false },
        onPeerFound: (host: String, port: Int, instancePrefix: String) -> Unit
    ) {
        stop()
        if (hmacRoomTag.isBlank() || tcpPort !in 1..65535) return
        acquireLock()

        val localAddresses = collectLocalIpv4Addresses()
        val payload = JSONObject()
            .put("v", 1)
            .put("tag", hmacRoomTag)
            .put("p", tcpPort)
            .put("i", instancePrefix)
            .toString()
            .toByteArray(Charsets.UTF_8)

        listenJob = scope.launch(Dispatchers.IO) {
            runCatching {
                val sock = MulticastSocket(null).apply {
                    reuseAddress = true
                    bind(InetSocketAddress(NatBeamProtocol.LAN_BEACON_PORT))
                    soTimeout = 1000
                }
                listenSocket = sock
                runCatching {
                    sock.joinGroup(InetAddress.getByName(MULTICAST_GROUP))
                }
                val buf = ByteArray(512)
                while (isActive && !sock.isClosed) {
                    val pkt = DatagramPacket(buf, buf.size)
                    val ok = runCatching { sock.receive(pkt); true }.getOrDefault(false)
                    if (!ok) continue
                    val senderIp = pkt.address?.hostAddress ?: continue
                    if (senderIp in localAddresses) continue
                    val text = String(pkt.data, pkt.offset, pkt.length, Charsets.UTF_8)
                    val json = runCatching { JSONObject(text) }.getOrNull() ?: continue
                    if (json.optInt("v", 0) != 1) continue
                    if (json.optString("tag", "") != hmacRoomTag) continue
                    val remotePrefix = json.optString("i", "")
                    if (remotePrefix == instancePrefix) continue
                    val remotePort = json.optInt("p", 0)
                    if (remotePort in 1..65535) {
                        onPeerFound(senderIp, remotePort, remotePrefix)
                    }
                }
            }
        }

        beaconJob = scope.launch(Dispatchers.IO) {
            val sock = runCatching {
                DatagramSocket().apply { broadcast = true }
            }.getOrNull() ?: return@launch
            sendSocket = sock
            val multicastAddr = runCatching { InetAddress.getByName(MULTICAST_GROUP) }.getOrNull()
            val globalBroadcast = runCatching { InetAddress.getByName("255.255.255.255") }.getOrNull()
            val startedAt = System.currentTimeMillis()
            while (isActive && !sock.isClosed) {
                if (!shouldPause()) {
                    val targets = LinkedHashSet<InetAddress>()
                    multicastAddr?.let { targets.add(it) }
                    globalBroadcast?.let { targets.add(it) }
                    collectDirectedBroadcasts().forEach { targets.add(it) }
                    targets.forEach { addr ->
                        runCatching {
                            sock.send(DatagramPacket(payload, payload.size, addr, NatBeamProtocol.LAN_BEACON_PORT))
                        }
                    }
                }
                val elapsed = System.currentTimeMillis() - startedAt
                delay(if (elapsed < 5000L) PROBE_INTERVAL_MS else 3000L)
            }
        }
    }

    private fun acquireLock() {
        if (multicastLock?.isHeld == true) return
        runCatching {
            multicastLock = wifiManager?.createMulticastLock("natbeam_udp_beacon")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        }
    }

    private fun collectLocalIpv4Addresses(): Set<String> {
        val out = HashSet<String>()
        runCatching {
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return@runCatching
            while (ifaces.hasMoreElements()) {
                val ni = ifaces.nextElement()
                val addrs = ni.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address) addr.hostAddress?.let { out.add(it) }
                }
            }
        }
        return out
    }

    private fun collectDirectedBroadcasts(): List<InetAddress> {
        val out = ArrayList<InetAddress>()
        runCatching {
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return@runCatching
            while (ifaces.hasMoreElements()) {
                val ni = ifaces.nextElement()
                if (!ni.isUp || ni.isLoopback) continue
                ni.interfaceAddresses.forEach { ia ->
                    val bcast = ia.broadcast
                    if (bcast is Inet4Address) out.add(bcast)
                }
            }
        }
        return out
    }

    fun stop() {
        listenJob?.cancel()
        listenJob = null
        beaconJob?.cancel()
        beaconJob = null
        runCatching { listenSocket?.close() }
        listenSocket = null
        runCatching { sendSocket?.close() }
        sendSocket = null
        runCatching {
            if (multicastLock?.isHeld == true) multicastLock?.release()
        }
        multicastLock = null
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/discovery/HotspotManager.kt',
    category: 'network',
    summary: 'Offline LocalOnlyHotspot lifecycle, real AP interface IP detection, manual hotspot fallback, and Android 10+ WifiNetworkSpecifier auto-join',
    content: `package com.natbeam.app.discovery

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiManager
import android.net.wifi.WifiNetworkSpecifier
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import java.net.Inet4Address
import java.net.NetworkInterface

/**
 * Replaces Wi-Fi Direct with a rock-solid temporary hotspot host flow that works with Android,
 * iPhone, Windows, macOS, and Linux via standard Wi-Fi + embedded local HTTP/WebSocket/TCP server.
 */
class HotspotManager(private val context: Context) {
    private val wifiManager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
    private val connectivityManager = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    private var reservation: WifiManager.LocalOnlyHotspotReservation? = null
    private var guestNetworkCallback: ConnectivityManager.NetworkCallback? = null

    data class HotspotCredentials(
        val ssid: String,
        val password: String,
        val hostIp: String
    )

    @SuppressLint("MissingPermission")
    fun startLocalHotspot(
        onStarted: (HotspotCredentials) -> Unit,
        onError: (String) -> Unit
    ) {
        stopHotspot()
        val mgr = wifiManager ?: run {
            onError("Wi-Fi service unavailable on this device.")
            return
        }
        val mainHandler = Handler(Looper.getMainLooper())
        runCatching {
            mgr.startLocalOnlyHotspot(object : WifiManager.LocalOnlyHotspotCallback() {
                override fun onStarted(res: WifiManager.LocalOnlyHotspotReservation) {
                    reservation = res
                    val cfg = res.softApConfiguration
                    val ssid = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        cfg.ssid.orEmpty()
                    } else {
                        @Suppress("DEPRECATION")
                        res.wifiConfiguration?.SSID.orEmpty().trim('"')
                    }
                    val password = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        cfg.passphrase.orEmpty()
                    } else {
                        @Suppress("DEPRECATION")
                        res.wifiConfiguration?.preSharedKey.orEmpty().trim('"')
                    }
                    // Poll until the kernel assigns the AP interface IPv4 address (up to ~2.5s).
                    val startedWaitMs = System.currentTimeMillis()
                    val pollIp = object : Runnable {
                        override fun run() {
                            val detected = detectHotspotIpv4Address()
                            if (detected != null || System.currentTimeMillis() - startedWaitMs >= 2500L) {
                                onStarted(HotspotCredentials(ssid, password, detected ?: "192.168.43.1"))
                            } else {
                                mainHandler.postDelayed(this, 150L)
                            }
                        }
                    }
                    mainHandler.postDelayed(pollIp, 150L)
                }

                override fun onStopped() {
                    reservation = null
                }

                override fun onFailed(reason: Int) {
                    val msg = when (reason) {
                        WifiManager.LocalOnlyHotspotCallback.ERROR_TETHERING_DISALLOWED ->
                            "Hotspot blocked by device policy. Turn on Mobile Hotspot manually in Settings."
                        WifiManager.LocalOnlyHotspotCallback.ERROR_NO_CHANNEL ->
                            "No Wi-Fi channel available right now. Turn off Wi-Fi or retry."
                        WifiManager.LocalOnlyHotspotCallback.ERROR_INCOMPATIBLE_MODE ->
                            "Incompatible Wi-Fi mode active. Turn on Mobile Hotspot manually."
                        else ->
                            "Could not start hotspot automatically (code \$reason). Enable Mobile Hotspot manually."
                    }
                    onError(msg)
                }
            }, mainHandler)
        }.onFailure { err ->
            onError(err.message ?: "Location/Nearby Wi-Fi permission required to start hotspot.")
        }
    }

    /**
     * Auto-joins the Host's offline hotspot on Android 10+ when scanning a single NATBeam QR code.
     */
    fun connectGuestToHotspot(
        ssid: String,
        password: String,
        onConnected: (Network) -> Unit,
        onUnavailable: () -> Unit
    ) {
        releaseGuestNetwork()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || ssid.isBlank()) {
            onUnavailable()
            return
        }
        val cm = connectivityManager ?: run {
            onUnavailable()
            return
        }
        val spec = WifiNetworkSpecifier.Builder()
            .setSsid(ssid)
            .apply { if (password.isNotBlank()) setWpa2Passphrase(password) }
            .build()
        val req = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .setNetworkSpecifier(spec)
            .build()
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                cm.bindProcessToNetwork(network)
                onConnected(network)
            }

            override fun onUnavailable() {
                onUnavailable()
            }
        }
        guestNetworkCallback = cb
        runCatching { cm.requestNetwork(req, cb) }.onFailure {
            guestNetworkCallback = null
            onUnavailable()
        }
    }

    fun releaseGuestNetwork() {
        val cm = connectivityManager
        guestNetworkCallback?.let { cb ->
            runCatching { cm?.unregisterNetworkCallback(cb) }
        }
        guestNetworkCallback = null
        runCatching { cm?.bindProcessToNetwork(null) }
    }

    fun detectHotspotIpv4Address(): String? {
        val candidates = ArrayList<Pair<Int, String>>()
        runCatching {
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return@runCatching
            while (ifaces.hasMoreElements()) {
                val ni = ifaces.nextElement()
                if (!ni.isUp || ni.isLoopback) continue
                val name = ni.name.lowercase()
                val score = when {
                    name.startsWith("swlan") || name.startsWith("softap") || name.startsWith("ap") -> 100
                    name.startsWith("wlan1") || name.startsWith("wlan2") -> 90
                    name.startsWith("p2p") -> 60
                    name.startsWith("wlan0") -> 40
                    else -> 10
                }
                val addrs = ni.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress && addr.isSiteLocalAddress) {
                        val ip = addr.hostAddress ?: continue
                        val bonus = if (ip.startsWith("192.168.43.") || ip.startsWith("192.168.49.") || ip.endsWith(".1")) 20 else 0
                        candidates.add((score + bonus) to ip)
                    }
                }
            }
        }
        return candidates.maxByOrNull { it.first }?.second
    }

    fun openSystemHotspotSettings() {
        val intent = Intent(Settings.ACTION_WIRELESS_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { context.startActivity(intent) }
    }

    fun stopHotspot() {
        runCatching { reservation?.close() }
        reservation = null
    }

    fun dispose() {
        stopHotspot()
        releaseGuestNetwork()
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/transport/LocalWebServer.kt',
    category: 'network',
    summary: 'Zero-dependency embedded HTTP/1.1 + RFC 6455 WebSocket server serving offline_index.html for offline iPhone/PC browsers',
    content: `package com.natbeam.app.transport

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap

/**
 * Serves the self-contained offline web UI (assets/offline_index.html) over plain LAN HTTP and
 * bridges browser clients via RFC 6455 WebSocket (/ws) directly into NatBeamViewModel.
 * No SSL cert warnings, no mixed content, and full AES-256-GCM + SHA-256 E2E via bundled @noble crypto.
 */
class LocalWebServer(
    context: Context,
    private val scope: CoroutineScope,
    private val onClientConnected: (WsClient) -> Unit,
    private val onTextMessage: (WsClient, String) -> Unit,
    private val onBinaryMessage: (WsClient, ByteArray) -> Unit,
    private val onClientClosed: (WsClient) -> Unit
) {
    companion object {
        private const val WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        private const val MAX_WS_PAYLOAD_BYTES = 4 * 1024 * 1024
    }

    class WsClient(
        val id: String,
        val socket: Socket,
        private val out: DataOutputStream
    ) {
        @Volatile var open: Boolean = true

        fun sendText(text: String): Boolean = sendFrame(0x01, text.toByteArray(Charsets.UTF_8))

        fun sendBinary(bytes: ByteArray): Boolean = sendFrame(0x02, bytes)

        private fun sendFrame(opcode: Int, payload: ByteArray): Boolean {
            if (!open || socket.isClosed) return false
            return try {
                synchronized(out) {
                    out.writeByte(0x80 or opcode)
                    val len = payload.size
                    when {
                        len <= 125 -> out.writeByte(len)
                        len <= 65535 -> {
                            out.writeByte(126)
                            out.writeShort(len)
                        }
                        else -> {
                            out.writeByte(127)
                            out.writeLong(len.toLong())
                        }
                    }
                    out.write(payload)
                    out.flush()
                }
                true
            } catch (_: android.os.NetworkOnMainThreadException) {
                false
            } catch (_: Exception) {
                open = false
                false
            }
        }

        fun sendPong(payload: ByteArray) {
            sendFrame(0x0A, payload)
        }

        fun close() {
            open = false
            runCatching { socket.close() }
        }
    }

    private val appHtml: ByteArray = runCatching {
        context.assets.open("offline_index.html").use { it.readBytes() }
    }.getOrElse {
        "<!doctype html><html><body><h1>NATBeam Offline Asset Missing</h1></body></html>".toByteArray(Charsets.UTF_8)
    }

    private var serverSocket: ServerSocket? = null
    private var acceptJob: Job? = null
    private val clients = ConcurrentHashMap<String, WsClient>()

    fun start(preferredPort: Int = 0): Int {
        stop()
        val server = if (preferredPort > 0) {
            runCatching {
                ServerSocket().apply {
                    reuseAddress = true
                    bind(InetSocketAddress(preferredPort))
                }
            }.getOrElse {
                ServerSocket().apply {
                    reuseAddress = true
                    bind(InetSocketAddress(0))
                }
            }
        } else {
            ServerSocket().apply {
                reuseAddress = true
                bind(InetSocketAddress(0))
            }
        }
        serverSocket = server
        acceptJob = scope.launch(Dispatchers.IO) {
            while (isActive && !server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                launch(Dispatchers.IO) { handleSocket(socket) }
            }
        }
        return server.localPort
    }

    private fun handleSocket(socket: Socket) {
        try {
            if (clients.size >= 16) {
                socket.close()
                return
            }
            socket.tcpNoDelay = true
            socket.soTimeout = 30_000
            val input = BufferedInputStream(socket.getInputStream(), 256 * 1024)
            val output = BufferedOutputStream(socket.getOutputStream(), 256 * 1024)
            val requestHeader = readHttpHeader(input) ?: run {
                socket.close()
                return
            }
            val lines = requestHeader.split("\\r\\n")
            val firstParts = lines.firstOrNull().orEmpty().split(" ")
            val path = firstParts.getOrNull(1).orEmpty().substringBefore('?')
            val headers = HashMap<String, String>()
            for (i in 1 until lines.size) {
                val colon = lines[i].indexOf(':')
                if (colon > 0) {
                    headers[lines[i].substring(0, colon).trim().lowercase()] = lines[i].substring(colon + 1).trim()
                }
            }

            if (path == "/ws" && headers["upgrade"]?.equals("websocket", ignoreCase = true) == true) {
                val wsKey = headers["sec-websocket-key"] ?: run {
                    socket.close()
                    return
                }
                val accept = Base64.getEncoder().encodeToString(
                    MessageDigest.getInstance("SHA-1").digest((wsKey + WS_MAGIC).toByteArray(Charsets.UTF_8))
                )
                val handshake = "HTTP/1.1 101 Switching Protocols\\r\\n" +
                    "Upgrade: websocket\\r\\n" +
                    "Connection: Upgrade\\r\\n" +
                    "Sec-WebSocket-Accept: \$accept\\r\\n\\r\\n"
                output.write(handshake.toByteArray(Charsets.ISO_8859_1))
                output.flush()
                runWebSocketLoop(socket, DataInputStream(input), DataOutputStream(output))
                return
            }

            if (path == "/health") {
                val body = """{"ok":true,"app":"NATBeam"}""".toByteArray(Charsets.UTF_8)
                writeHttpResponse(output, "200 OK", "application/json; charset=utf-8", body)
            } else {
                writeHttpResponse(output, "200 OK", "text/html; charset=utf-8", appHtml)
            }
            socket.close()
        } catch (_: Exception) {
            runCatching { socket.close() }
        }
    }

    private fun runWebSocketLoop(socket: Socket, input: DataInputStream, output: DataOutputStream) {
        val clientId = "ws-\${System.nanoTime()}"
        val client = WsClient(clientId, socket, output)
        clients[clientId] = client
        onClientConnected(client)
        try {
            var fragOpcode = 0
            var fragBuffer = ByteArrayOutputStream()
            while (client.open && !socket.isClosed) {
                val b1 = input.readUnsignedByte()
                val b2 = input.readUnsignedByte()
                val fin = (b1 and 0x80) != 0
                val opcode = b1 and 0x0F
                val masked = (b2 and 0x80) != 0
                var payloadLen = (b2 and 0x7F).toLong()
                if (payloadLen == 126L) {
                    payloadLen = input.readUnsignedShort().toLong()
                } else if (payloadLen == 127L) {
                    payloadLen = input.readLong()
                }
                if (payloadLen < 0L || payloadLen > MAX_WS_PAYLOAD_BYTES) break
                val maskKey = if (masked) ByteArray(4).also { input.readFully(it) } else null
                val payload = ByteArray(payloadLen.toInt())
                input.readFully(payload)
                if (maskKey != null) {
                    for (i in payload.indices) {
                        payload[i] = (payload[i].toInt() xor maskKey[i % 4].toInt()).toByte()
                    }
                }
                when (opcode) {
                    0x08 -> break // Close
                    0x09 -> client.sendPong(payload) // Ping
                    0x0A -> Unit // Pong
                    0x00 -> {
                        fragBuffer.write(payload)
                        if (fin) {
                            dispatchMessage(client, fragOpcode, fragBuffer.toByteArray())
                            fragBuffer = ByteArrayOutputStream()
                            fragOpcode = 0
                        }
                    }
                    0x01, 0x02 -> {
                        if (fin) {
                            dispatchMessage(client, opcode, payload)
                        } else {
                            fragOpcode = opcode
                            fragBuffer = ByteArrayOutputStream()
                            fragBuffer.write(payload)
                        }
                    }
                }
            }
        } catch (_: Exception) {
            // Client closed or timed out
        } finally {
            client.open = false
            clients.remove(clientId)
            runCatching { socket.close() }
            onClientClosed(client)
        }
    }

    private fun dispatchMessage(client: WsClient, opcode: Int, payload: ByteArray) {
        if (opcode == 0x01) {
            onTextMessage(client, String(payload, Charsets.UTF_8))
        } else if (opcode == 0x02) {
            onBinaryMessage(client, payload)
        }
    }

    private fun readHttpHeader(input: BufferedInputStream): String? {
        val out = ByteArrayOutputStream()
        var matched = 0
        while (out.size() < 16384) {
            val b = input.read()
            if (b < 0) return null
            out.write(b)
            matched = when {
                matched == 0 && b == '\\r'.code -> 1
                matched == 1 && b == '\\n'.code -> 2
                matched == 2 && b == '\\r'.code -> 3
                matched == 3 && b == '\\n'.code -> 4
                b == '\\r'.code -> 1
                else -> 0
            }
            if (matched == 4) return String(out.toByteArray(), Charsets.ISO_8859_1)
        }
        return null
    }

    private fun writeHttpResponse(out: BufferedOutputStream, status: String, contentType: String, body: ByteArray) {
        val headers = "HTTP/1.1 \$status\\r\\n" +
            "Content-Type: \$contentType\\r\\n" +
            "Content-Length: \${body.size}\\r\\n" +
            "Cache-Control: no-store\\r\\n" +
            "X-Content-Type-Options: nosniff\\r\\n" +
            "Connection: close\\r\\n\\r\\n"
        out.write(headers.toByteArray(Charsets.ISO_8859_1))
        out.write(body)
        out.flush()
    }

    fun stop() {
        acceptJob?.cancel()
        acceptJob = null
        clients.values.toList().forEach { it.close() }
        clients.clear()
        runCatching { serverSocket?.close() }
        serverSocket = null
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/transport/DirectLanTransport.kt',
    category: 'network',
    summary: 'Router-speed TCP transport w/ pooled streams, room AES-256-GCM key, TCP_NODELAY, and byte-offset Pause/Resume',
    content: `package com.natbeam.app.transport

import com.natbeam.app.crypto.NatBeamCrypto
import com.natbeam.app.crypto.NatBeamProtocolV3
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap

/**
 * High-speed Android <-> Android direct TCP transport with zero WebRTC/DTLS double overhead.
 *
 * Wire frame format:
 *   Legacy pre-v3 handshake wrapper (only before V3SessionContext is installed):
 *     [1 byte type: 0x01=control JSON, 0x02=binary, 0x03=resume, 0x04=ping, 0x05=pong]
 *     [4 bytes BE payloadLen] [12 bytes random IV] [AES-256-GCM ciphertext + 16 byte tag]
 *
 *   Protocol v3 authenticated session frames (strictly enforced once setSessionContext is called):
 *     [1 byte type: 0x11=v3 control JSON, 0x12=v3 binary chunk]
 *     [4 bytes BE payloadLen] [8 bytes BE seq] [AES-256-GCM ciphertext + 16 byte tag]
 *     Nonce = directional IV salt (4B) || seq (8B BE). Replay window updated ONLY after GCM tag passes.
 */
class DirectLanTransport(
    private val scope: CoroutineScope,
    private val roomKey: ByteArray,
    private val onConnected: (Socket, Boolean) -> Unit,
    private val onControl: (String, Socket, Boolean) -> Unit,
    private val onBinary: (ByteArray, Socket) -> Unit,
    private val onResumeRequested: (String, Socket) -> Unit,
    private val onDisconnected: (Socket) -> Unit
) {
    companion object {
        const val TYPE_CONTROL: Byte = 0x01
        const val TYPE_BINARY: Byte = 0x02
        const val TYPE_RESUME: Byte = 0x03
        const val TYPE_PING: Byte = 0x04
        const val TYPE_PONG: Byte = 0x05
        const val TYPE_V3_CONTROL: Byte = 0x11
        const val TYPE_V3_BINARY: Byte = 0x12
        const val SOCKET_BUFFER_BYTES = 512 * 1024
        const val MAX_FRAME_BYTES = 4 * 1024 * 1024
    }

    private var serverSocket: ServerSocket? = null
    private var acceptJob: Job? = null
    private val outputStreams = ConcurrentHashMap<Socket, DataOutputStream>()
    private val sessionContexts = ConcurrentHashMap<Socket, NatBeamProtocolV3.V3SessionContext>()

    fun setSessionContext(socket: Socket, ctx: NatBeamProtocolV3.V3SessionContext) {
        sessionContexts.put(socket, ctx)?.zero()
    }

    fun hasSessionContext(socket: Socket): Boolean = sessionContexts.containsKey(socket)

    private fun frameAad(frameType: Byte): ByteArray =
        "natbeam-lan-v2|\${frameType.toInt()}".toByteArray(Charsets.UTF_8)

    fun startServer(preferredPort: Int = 0): Int {
        close()
        val server = if (preferredPort > 0) {
            runCatching {
                ServerSocket().apply {
                    reuseAddress = true
                    bind(InetSocketAddress(preferredPort))
                }
            }.getOrElse {
                ServerSocket().apply {
                    reuseAddress = true
                    bind(InetSocketAddress(0))
                }
            }
        } else {
            ServerSocket().apply {
                reuseAddress = true
                bind(InetSocketAddress(0))
            }
        }
        serverSocket = server
        acceptJob = scope.launch(Dispatchers.IO) {
            while (isActive && !server.isClosed) {
                val client = runCatching { server.accept() }.getOrNull() ?: break
                tuneSocket(client)
                outputStreams[client] = DataOutputStream(BufferedOutputStream(client.getOutputStream(), SOCKET_BUFFER_BYTES))
                onConnected(client, true)
                launchReader(client)
            }
        }
        return server.localPort
    }

    fun connect(host: String, port: Int) {
        scope.launch(Dispatchers.IO) {
            val socket = Socket()
            runCatching {
                tuneSocket(socket)
                socket.connect(InetSocketAddress(host, port), 5000)
                outputStreams[socket] = DataOutputStream(BufferedOutputStream(socket.getOutputStream(), SOCKET_BUFFER_BYTES))
                onConnected(socket, false)
                launchReader(socket)
            }.onFailure {
                runCatching { socket.close() }
            }
        }
    }

    fun sendFrame(socket: Socket, frameType: Byte, payload: ByteArray): Boolean {
        if (socket.isClosed) return false
        return runCatching {
            val out = outputStreams.getOrPut(socket) {
                DataOutputStream(BufferedOutputStream(socket.getOutputStream(), SOCKET_BUFFER_BYTES))
            }
            val ctx = sessionContexts[socket]
            if (ctx != null) {
                val v3Type: Byte
                val seq: Long
                val key: ByteArray
                val iv: ByteArray
                val aad: ByteArray
                if (frameType == TYPE_BINARY || frameType == TYPE_V3_BINARY) {
                    v3Type = TYPE_V3_BINARY
                    seq = ctx.sendDataSeq.allocate()
                    key = ctx.sendDataKey
                    iv = NatBeamProtocolV3.buildDirectionalIv(ctx.sendDataSalt, seq)
                    aad = NatBeamProtocolV3.concatBytes(
                        NatBeamProtocolV3.encodeCanonicalBytes(
                            "nb3-lan-data",
                            NatBeamProtocolV3.u8(NatBeamProtocolV3.PROTOCOL_VERSION),
                            ctx.sessionId,
                            NatBeamProtocolV3.u8(ctx.sendDir),
                            NatBeamProtocolV3.u64be(seq)
                        )
                    )
                } else {
                    v3Type = TYPE_V3_CONTROL
                    seq = ctx.sendCtrlSeq.allocate()
                    key = ctx.sendCtrlKey
                    iv = NatBeamProtocolV3.buildDirectionalIv(ctx.sendCtrlSalt, seq)
                    aad = NatBeamProtocolV3.buildCtrlAad(ctx.sessionId, ctx.sendDir, seq)
                }
                val seqBytes = NatBeamProtocolV3.u64be(seq)
                val ct = NatBeamCrypto.encryptAesGcm(key, iv, payload, aad)
                synchronized(socket) {
                    out.writeByte(v3Type.toInt())
                    out.writeInt(seqBytes.size + ct.size)
                    out.write(seqBytes)
                    out.write(ct)
                    out.flush()
                }
                return@runCatching true
            }

            // Pre-v3 handshake phase only: refuse binary/resume frames before V3SessionContext is active.
            if (frameType == TYPE_BINARY || frameType == TYPE_RESUME || frameType == TYPE_V3_BINARY || frameType == TYPE_V3_CONTROL) {
                return@runCatching false
            }
            val iv = NatBeamCrypto.randomIv()
            val ct = NatBeamCrypto.encryptAesGcm(roomKey, iv, payload, frameAad(frameType))
            synchronized(socket) {
                out.writeByte(frameType.toInt())
                out.writeInt(iv.size + ct.size)
                out.write(iv)
                out.write(ct)
                out.flush()
            }
            true
        }.getOrDefault(false)
    }

    fun closeSocket(socket: Socket) {
        outputStreams.remove(socket)
        sessionContexts.remove(socket)?.zero()
        runCatching { socket.close() }
    }

    private fun launchReader(socket: Socket) {
        scope.launch(Dispatchers.IO) {
            try {
                val input = DataInputStream(BufferedInputStream(socket.getInputStream(), SOCKET_BUFFER_BYTES))
                while (isActive && !socket.isClosed) {
                    val frameType = input.readByte()
                    val length = input.readInt()
                    if (length !in 24..MAX_FRAME_BYTES) break
                    val buf = ByteArray(length)
                    input.readFully(buf)

                    val ctx = sessionContexts[socket]
                    if (frameType == TYPE_V3_CONTROL || frameType == TYPE_V3_BINARY) {
                        if (ctx == null || length < 8 + NatBeamProtocolV3.GCM_TAG_BYTES) break
                        val seq = NatBeamProtocolV3.readU64be(buf, 0)
                        val ct = buf.copyOfRange(8, buf.size)
                        val isData = frameType == TYPE_V3_BINARY
                        val replay = if (isData) ctx.recvDataReplay else ctx.recvCtrlReplay
                        if (!replay.canAccept(seq)) continue
                        val iv = NatBeamProtocolV3.buildDirectionalIv(
                            if (isData) ctx.recvDataSalt else ctx.recvCtrlSalt,
                            seq
                        )
                        val aad = if (isData) {
                            NatBeamProtocolV3.encodeCanonicalBytes(
                                "nb3-lan-data",
                                NatBeamProtocolV3.u8(NatBeamProtocolV3.PROTOCOL_VERSION),
                                ctx.sessionId,
                                NatBeamProtocolV3.u8(ctx.recvDir),
                                NatBeamProtocolV3.u64be(seq)
                            )
                        } else {
                            NatBeamProtocolV3.buildCtrlAad(ctx.sessionId, ctx.recvDir, seq)
                        }
                        val plain = NatBeamCrypto.decryptAesGcm(
                            if (isData) ctx.recvDataKey else ctx.recvCtrlKey,
                            iv,
                            ct,
                            aad
                        )
                        // Advance replay window ONLY after GCM authentication passes.
                        if (!replay.markAccepted(seq)) continue
                        if (isData) {
                            onBinary(plain, socket)
                        } else {
                            onControl(String(plain, Charsets.UTF_8), socket, true)
                        }
                        continue
                    }

                    // Strict no-downgrade: once V3SessionContext is active, reject all legacy frames.
                    if (ctx != null) break
                    if (length < 12 + NatBeamProtocolV3.GCM_TAG_BYTES) break
                    val iv = buf.copyOfRange(0, 12)
                    val ct = buf.copyOfRange(12, buf.size)
                    val plain = NatBeamCrypto.decryptAesGcm(roomKey, iv, ct, frameAad(frameType))
                    when (frameType) {
                        TYPE_CONTROL -> onControl(String(plain, Charsets.UTF_8), socket, false)
                        TYPE_PING -> sendFrame(socket, TYPE_PONG, plain)
                        else -> Unit
                    }
                }
            } catch (_: Exception) {
                // Socket closed or tampered/downgraded frame rejected by GCM tag or replay check
            } finally {
                outputStreams.remove(socket)
                sessionContexts.remove(socket)?.zero()
                runCatching { socket.close() }
                onDisconnected(socket)
            }
        }
    }

    private fun tuneSocket(socket: Socket) {
        socket.tcpNoDelay = true
        socket.soTimeout = 30_000
        runCatching { socket.sendBufferSize = SOCKET_BUFFER_BYTES }
        runCatching { socket.receiveBufferSize = SOCKET_BUFFER_BYTES }
    }

    fun close() {
        acceptJob?.cancel()
        acceptJob = null
        outputStreams.keys.toList().forEach { sock ->
            runCatching { sock.close() }
        }
        outputStreams.clear()
        sessionContexts.values.forEach { it.zero() }
        sessionContexts.clear()
        runCatching { serverSocket?.close() }
        serverSocket = null
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/transport/WebRtcTransportManager.kt',
    category: 'network',
    summary: 'WebRTC DataChannel (natbeam-wt), observer-safe backpressure, Offer/Answer ICE gathering, and RTCStats path/RTT extraction',
    content: `package com.natbeam.app.transport

import android.content.Context
import com.natbeam.app.model.TurnSettings
import com.natbeam.app.protocol.NatBeamProtocol
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

data class WebRtcPathStats(
    val candidateType: String = "direct",
    val remoteIp: String? = null,
    val remotePort: Int? = null,
    val protocol: String? = null,
    val rttMs: Int? = null
)

class WebRtcTransportManager(context: Context) {
    private val factory: PeerConnectionFactory
    private val iceListeners = ConcurrentHashMap<PeerConnection, () -> Unit>()
    private val drainWaiters = ConcurrentHashMap<DataChannel, CopyOnWriteArrayList<CompletableDeferred<Unit>>>()

    init {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(context.applicationContext)
                .createInitializationOptions()
        )
        factory = PeerConnectionFactory.builder().createPeerConnectionFactory()
    }

    fun buildRtcConfig(turn: TurnSettings): PeerConnection.RTCConfiguration {
        val servers = mutableListOf<PeerConnection.IceServer>()
        NatBeamProtocol.DEFAULT_STUN_SERVERS.forEach { url ->
            servers.add(PeerConnection.IceServer.builder(url).createIceServer())
        }
        if (turn.enabled && turn.url.isNotBlank()) {
            val builder = PeerConnection.IceServer.builder(turn.url.trim())
            if (turn.username.isNotBlank()) builder.setUsername(turn.username.trim())
            if (turn.credential.isNotEmpty()) builder.setPassword(turn.credential)
            servers.add(builder.createIceServer())
        }
        return PeerConnection.RTCConfiguration(servers).apply {
            iceCandidatePoolSize = 4
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }
    }

    fun createPeerConnection(
        turn: TurnSettings,
        onDataChannel: (DataChannel) -> Unit,
        onIceStateChanged: (PeerConnection.IceConnectionState) -> Unit
    ): PeerConnection? {
        var ref: PeerConnection? = null
        val observer = object : PeerConnection.Observer {
            override fun onSignalingChange(state: PeerConnection.SignalingState) = Unit
            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) = onIceStateChanged(state)
            override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {
                if (state == PeerConnection.IceGatheringState.COMPLETE) {
                    ref?.let { iceListeners.remove(it)?.invoke() }
                }
            }
            override fun onIceCandidate(candidate: IceCandidate) = Unit
            override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) = Unit
            override fun onAddStream(stream: MediaStream) = Unit
            override fun onRemoveStream(stream: MediaStream) = Unit
            override fun onDataChannel(dc: DataChannel) = onDataChannel(dc)
            override fun onRenegotiationNeeded() = Unit
        }
        ref = factory.createPeerConnection(buildRtcConfig(turn), observer)
        return ref
    }

    fun createOrderedDataChannel(pc: PeerConnection): DataChannel? {
        val init = DataChannel.Init().apply { ordered = true }
        return pc.createDataChannel(NatBeamProtocol.DATA_CHANNEL_LABEL, init)
    }

    /**
     * Attaches a SINGLE observer per DataChannel so backpressure waiters never replace message listeners.
     */
    fun attachDataChannelObserver(
        dc: DataChannel,
        onOpen: () -> Unit,
        onClose: () -> Unit,
        onText: (String) -> Unit,
        onBinary: (ByteArray) -> Unit
    ) {
        drainWaiters.putIfAbsent(dc, CopyOnWriteArrayList())
        dc.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(previousAmount: Long) {
                if (dc.bufferedAmount() <= NatBeamProtocol.BUFFER_LOW_BYTES) {
                    notifyDrainWaiters(dc)
                }
            }

            override fun onStateChange() {
                when (dc.state()) {
                    DataChannel.State.OPEN -> onOpen()
                    DataChannel.State.CLOSED -> {
                        notifyDrainWaiters(dc)
                        drainWaiters.remove(dc)
                        onClose()
                    }
                    else -> Unit
                }
            }

            override fun onMessage(buffer: DataChannel.Buffer) {
                val data = buffer.data
                val bytes = ByteArray(data.remaining())
                data.get(bytes)
                if (buffer.binary) onBinary(bytes)
                else onText(String(bytes, Charsets.UTF_8))
            }
        })
        if (dc.state() == DataChannel.State.OPEN) {
            onOpen()
        }
    }

    private fun notifyDrainWaiters(dc: DataChannel) {
        val list = drainWaiters[dc] ?: return
        val snapshot = list.toList()
        list.clear()
        snapshot.forEach { it.complete(Unit) }
    }

    fun sendText(dc: DataChannel, text: String): Boolean {
        if (dc.state() != DataChannel.State.OPEN) return false
        val bytes = text.toByteArray(Charsets.UTF_8)
        return dc.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), false))
    }

    suspend fun sendBinaryWithBackpressure(
        dc: DataChannel,
        bytes: ByteArray,
        isCancelled: () -> Boolean
    ): Boolean {
        if (isCancelled() || dc.state() != DataChannel.State.OPEN) return false
        if (dc.bufferedAmount() > NatBeamProtocol.BUFFER_HIGH_BYTES) {
            val drained = CompletableDeferred<Unit>()
            val list = drainWaiters.getOrPut(dc) { CopyOnWriteArrayList() }
            list.add(drained)
            // Recheck right after registering to avoid lost wakeups.
            if (isCancelled() || dc.state() != DataChannel.State.OPEN || dc.bufferedAmount() <= NatBeamProtocol.BUFFER_LOW_BYTES) {
                list.remove(drained)
                drained.complete(Unit)
            }
            withTimeoutOrNull(15_000L) { drained.await() }
            list.remove(drained)
        }
        if (isCancelled() || dc.state() != DataChannel.State.OPEN) return false
        return dc.send(DataChannel.Buffer(ByteBuffer.wrap(bytes), true))
    }

    suspend fun createOfferAndWaitIce(pc: PeerConnection, timeoutMs: Long = 1500L): String? {
        val gatherDone = CompletableDeferred<Unit>()
        if (pc.iceGatheringState() == PeerConnection.IceGatheringState.COMPLETE) {
            gatherDone.complete(Unit)
        } else {
            iceListeners[pc] = { gatherDone.complete(Unit) }
        }
        val offerSdp = CompletableDeferred<String?>()
        pc.createOffer(object : SimpleSdpObserver() {
            override fun onCreateSuccess(desc: SessionDescription) {
                pc.setLocalDescription(object : SimpleSdpObserver() {
                    override fun onSetSuccess() {
                        offerSdp.complete(desc.description)
                    }
                    override fun onSetFailure(error: String?) {
                        offerSdp.complete(null)
                    }
                }, desc)
            }
            override fun onCreateFailure(error: String?) {
                offerSdp.complete(null)
            }
        }, MediaConstraints())
        val sdp = offerSdp.await() ?: run {
            iceListeners.remove(pc)
            return null
        }
        withTimeoutOrNull(timeoutMs) { gatherDone.await() }
        iceListeners.remove(pc)
        return pc.localDescription?.description ?: sdp
    }

    suspend fun createAnswerAndWaitIce(
        pc: PeerConnection,
        remoteOfferSdp: String,
        timeoutMs: Long = 2500L
    ): String? {
        val remoteDone = CompletableDeferred<Boolean>()
        val offerDesc = SessionDescription(SessionDescription.Type.OFFER, remoteOfferSdp)
        pc.setRemoteDescription(object : SimpleSdpObserver() {
            override fun onSetSuccess() { remoteDone.complete(true) }
            override fun onSetFailure(error: String?) { remoteDone.complete(false) }
        }, offerDesc)
        if (!remoteDone.await()) return null

        val gatherDone = CompletableDeferred<Unit>()
        if (pc.iceGatheringState() == PeerConnection.IceGatheringState.COMPLETE) {
            gatherDone.complete(Unit)
        } else {
            iceListeners[pc] = { gatherDone.complete(Unit) }
        }

        val answerSdp = CompletableDeferred<String?>()
        pc.createAnswer(object : SimpleSdpObserver() {
            override fun onCreateSuccess(desc: SessionDescription) {
                pc.setLocalDescription(object : SimpleSdpObserver() {
                    override fun onSetSuccess() { answerSdp.complete(desc.description) }
                    override fun onSetFailure(error: String?) { answerSdp.complete(null) }
                }, desc)
            }
            override fun onCreateFailure(error: String?) { answerSdp.complete(null) }
        }, MediaConstraints())

        val sdp = answerSdp.await() ?: run {
            iceListeners.remove(pc)
            return null
        }
        withTimeoutOrNull(timeoutMs) { gatherDone.await() }
        iceListeners.remove(pc)
        return pc.localDescription?.description ?: sdp
    }

    suspend fun setRemoteAnswer(pc: PeerConnection, answerSdp: String): Boolean {
        val done = CompletableDeferred<Boolean>()
        val desc = SessionDescription(SessionDescription.Type.ANSWER, answerSdp)
        pc.setRemoteDescription(object : SimpleSdpObserver() {
            override fun onSetSuccess() { done.complete(true) }
            override fun onSetFailure(error: String?) { done.complete(false) }
        }, desc)
        return done.await()
    }

    fun extractStats(pc: PeerConnection, onResult: (WebRtcPathStats) -> Unit) {
        pc.getStats { report ->
            val stats = report.statsMap
            var activePair: org.webrtc.RTCStats? = null
            for (stat in stats.values) {
                if (stat.type == "candidate-pair") {
                    val state = stat.members["state"]?.toString()
                    val nominated = stat.members["nominated"] as? Boolean == true
                    if (state == "succeeded" && (nominated || activePair == null)) {
                        activePair = stat
                        if (nominated) break
                    }
                }
            }
            if (activePair == null) {
                onResult(WebRtcPathStats())
                return@getStats
            }
            val remoteId = activePair.members["remoteCandidateId"]?.toString()
            val remote = if (remoteId != null) stats[remoteId] else null
            val rttSec = (activePair.members["currentRoundTripTime"] as? Number)?.toDouble()
            val rttMs = rttSec?.let { (it * 1000.0).toInt().coerceAtLeast(1) }
            val cType = remote?.members?.get("candidateType")?.toString() ?: "direct"
            val ip = (remote?.members?.get("address") ?: remote?.members?.get("ip"))?.toString()
            val port = (remote?.members?.get("port") as? Number)?.toInt()
            val protocol = remote?.members?.get("protocol")?.toString()?.uppercase()
            onResult(WebRtcPathStats(cType, ip, port, protocol, rttMs))
        }
    }

    fun closePeerConnection(pc: PeerConnection) {
        iceListeners.remove(pc)
        runCatching { pc.close() }
        runCatching { pc.dispose() }
    }

    fun restartIce(pc: PeerConnection) {
        runCatching { pc.restartIce() }
    }

    fun dispose() {
        iceListeners.clear()
        drainWaiters.values.forEach { list -> list.forEach { it.complete(Unit) } }
        drainWaiters.clear()
        runCatching { factory.dispose() }
    }

    private open class SimpleSdpObserver : SdpObserver {
        override fun onCreateSuccess(desc: SessionDescription) = Unit
        override fun onSetSuccess() = Unit
        override fun onCreateFailure(error: String?) = Unit
        override fun onSetFailure(error: String?) = Unit
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/service/TransferForegroundService.kt',
    category: 'network',
    summary: 'Android 14/15-safe dataSync foreground service (ServiceCompat + onTimeout) with live progress, speed, ETA, and Cancel action',
    content: `package com.natbeam.app.service

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.natbeam.app.R
import com.natbeam.app.ui.MainActivity

class TransferForegroundService : Service() {
    companion object {
        const val CHANNEL_ID = "natbeam_transfers"
        const val NOTIFICATION_ID = 4201
        const val ACTION_UPDATE = "com.natbeam.app.ACTION_UPDATE_TRANSFER"
        const val ACTION_CANCEL = "com.natbeam.app.ACTION_CANCEL_TRANSFER"
        const val ACTION_STOP = "com.natbeam.app.ACTION_STOP_TRANSFER"

        @Volatile
        var onCancelRequested: (() -> Unit)? = null

        fun updateProgress(context: Context, title: String, subtitle: String, progressPct: Int) {
            val intent = Intent(context, TransferForegroundService::class.java).apply {
                action = ACTION_UPDATE
                putExtra("title", title)
                putExtra("subtitle", subtitle)
                putExtra("progress", progressPct)
            }
            runCatching { ContextCompat.startForegroundService(context, intent) }
        }

        fun stop(context: Context) {
            runCatching {
                context.startService(
                    Intent(context, TransferForegroundService::class.java).setAction(ACTION_STOP)
                )
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_CANCEL -> {
                onCancelRequested?.invoke()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_STOP -> {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            else -> {
                val title = intent?.getStringExtra("title") ?: "NATBeam transfer"
                val subtitle = intent?.getStringExtra("subtitle") ?: "Encrypted P2P transfer active"
                val pct = intent?.getIntExtra("progress", 0) ?: 0
                val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                } else {
                    0
                }
                ServiceCompat.startForeground(this, NOTIFICATION_ID, buildNotification(title, subtitle, pct), fgsType)
            }
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        onCancelRequested?.invoke()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun buildNotification(title: String, subtitle: String, pct: Int): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            99,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val cancelIntent = PendingIntent.getService(
            this,
            100,
            Intent(this, TransferForegroundService::class.java).setAction(ACTION_CANCEL),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_natbeam)
            .setColor(ContextCompat.getColor(this, R.color.natbeam_brand))
            .setContentTitle(title)
            .setContentText(subtitle)
            .setContentIntent(openIntent)
            .setProgress(100, pct.coerceIn(0, 100), pct <= 0)
            .addAction(0, "Cancel", cancelIntent)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .build()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
`,
  },
];
