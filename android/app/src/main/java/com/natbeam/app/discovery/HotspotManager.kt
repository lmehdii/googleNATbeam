package com.natbeam.app.discovery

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
                            "Could not start hotspot automatically (code $reason). Enable Mobile Hotspot manually."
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
