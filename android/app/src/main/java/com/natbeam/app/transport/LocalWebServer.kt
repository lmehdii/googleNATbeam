package com.natbeam.app.transport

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
            val lines = requestHeader.split("\r\n")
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
                val handshake = "HTTP/1.1 101 Switching Protocols\r\n" +
                    "Upgrade: websocket\r\n" +
                    "Connection: Upgrade\r\n" +
                    "Sec-WebSocket-Accept: $accept\r\n\r\n"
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
        val clientId = "ws-${System.nanoTime()}"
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
                matched == 0 && b == '\r'.code -> 1
                matched == 1 && b == '\n'.code -> 2
                matched == 2 && b == '\r'.code -> 3
                matched == 3 && b == '\n'.code -> 4
                b == '\r'.code -> 1
                else -> 0
            }
            if (matched == 4) return String(out.toByteArray(), Charsets.ISO_8859_1)
        }
        return null
    }

    private fun writeHttpResponse(out: BufferedOutputStream, status: String, contentType: String, body: ByteArray) {
        val headers = "HTTP/1.1 $status\r\n" +
            "Content-Type: $contentType\r\n" +
            "Content-Length: ${body.size}\r\n" +
            "Cache-Control: no-store\r\n" +
            "X-Content-Type-Options: nosniff\r\n" +
            "Connection: close\r\n\r\n"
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
