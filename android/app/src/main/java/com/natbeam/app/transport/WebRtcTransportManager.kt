package com.natbeam.app.transport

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
import java.util.concurrent.atomic.AtomicBoolean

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
    private val observedChannels = ConcurrentHashMap.newKeySet<DataChannel>()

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
            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) {
                runCatching { onIceStateChanged(state) }
            }
            override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {
                runCatching {
                    if (state == PeerConnection.IceGatheringState.COMPLETE) {
                        ref?.let { iceListeners.remove(it)?.invoke() }
                    }
                }
            }
            override fun onIceCandidate(candidate: IceCandidate) = Unit
            override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) = Unit
            override fun onAddStream(stream: MediaStream) = Unit
            override fun onRemoveStream(stream: MediaStream) = Unit
            override fun onDataChannel(dc: DataChannel) {
                runCatching { onDataChannel(dc) }
            }
            override fun onRenegotiationNeeded() = Unit
        }
        ref = runCatching { factory.createPeerConnection(buildRtcConfig(turn), observer) }.getOrNull()
        return ref
    }

    fun createOrderedDataChannel(pc: PeerConnection): DataChannel? {
        val init = DataChannel.Init().apply { ordered = true }
        return runCatching { pc.createDataChannel(NatBeamProtocol.DATA_CHANNEL_LABEL, init) }.getOrNull()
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
        if (!observedChannels.add(dc)) return
        drainWaiters.putIfAbsent(dc, CopyOnWriteArrayList())
        val openDelivered = AtomicBoolean(false)
        val closeDelivered = AtomicBoolean(false)
        fun deliverOpenOnce() {
            if (openDelivered.compareAndSet(false, true)) runCatching { onOpen() }
        }
        fun deliverCloseOnce() {
            if (closeDelivered.compareAndSet(false, true)) runCatching { onClose() }
        }
        try {
            dc.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(previousAmount: Long) {
                runCatching {
                    if (dc.bufferedAmount() <= NatBeamProtocol.BUFFER_LOW_BYTES) {
                        notifyDrainWaiters(dc)
                    }
                }
            }

            override fun onStateChange() {
                runCatching {
                    when (dc.state()) {
                        DataChannel.State.OPEN -> deliverOpenOnce()
                        DataChannel.State.CLOSED -> {
                            notifyDrainWaiters(dc)
                            drainWaiters.remove(dc)
                            observedChannels.remove(dc)
                            deliverCloseOnce()
                        }
                        else -> Unit
                    }
                }
            }

            override fun onMessage(buffer: DataChannel.Buffer) {
                runCatching {
                    val data = buffer.data
                    val bytes = ByteArray(data.remaining())
                    data.get(bytes)
                    if (buffer.binary) onBinary(bytes)
                    else onText(String(bytes, Charsets.UTF_8))
                }
            }
            })
            if (dc.state() == DataChannel.State.OPEN) {
                deliverOpenOnce()
            }
        } catch (error: Throwable) {
            observedChannels.remove(dc)
            drainWaiters.remove(dc)
            runCatching { onClose() }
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
