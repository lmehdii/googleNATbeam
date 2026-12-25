package com.natbeam.app.discovery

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
