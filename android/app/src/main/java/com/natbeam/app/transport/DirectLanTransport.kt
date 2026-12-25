package com.natbeam.app.transport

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
        "natbeam-lan-v2|${frameType.toInt()}".toByteArray(Charsets.UTF_8)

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
