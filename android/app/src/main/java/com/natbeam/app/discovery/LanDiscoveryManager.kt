package com.natbeam.app.discovery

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
            serviceName = "nb-$hashedRoomTag-$instancePrefix"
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
        val expectedPrefix = "nb-$hashedRoomTag-"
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
