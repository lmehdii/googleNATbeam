package com.natbeam.app.protocol

import com.natbeam.app.BuildConfig
import com.natbeam.app.crypto.NatBeamCrypto
import com.natbeam.app.model.TransportKind
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.URI
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.SecureRandom
import java.util.zip.Deflater
import java.util.zip.Inflater

object NatBeamProtocol {
    const val ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    const val PEER_ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
    const val DATA_CHANNEL_LABEL = "natbeam-wt"
    const val DEFAULT_WEB_BASE_URL = BuildConfig.DEFAULT_WEB_BASE_URL
    const val MAX_ACTIVE_TRACKERS = 5
    const val FEED_TTL_MS = 6L * 3600L * 1000L
    const val UI_THROTTLE_MS = 120L
    const val NOTIF_THROTTLE_MS = 500L
    const val BUFFER_LOW_BYTES = 2L * 1024L * 1024L
    const val BUFFER_HIGH_BYTES = 8L * 1024L * 1024L
    const val ENCRYPT_PIPELINE_DEPTH = 4
    const val LAN_CHUNK_BYTES = 256 * 1024
    const val LAN_TCP_PORT = 45455
    const val LAN_BEACON_PORT = 45456
    const val LOCAL_HTTP_PORT = 45457
    const val LAN_HEAD_START_MS = 900L
    const val DEFAULT_FALLBACK_CHUNK_BYTES = 64 * 1024 - 256 // 65280 — matches browser computeChunkSize(65536)
    const val MAX_TRANSFER_CHUNK_SIZE = 1024 * 1024
    const val MAX_TRANSFER_TOTAL_CHUNKS = 4_000_000L

    val DEFAULT_TRACKERS = listOf(
        "wss://tracker.openwebtorrent.com",
        "wss://tracker.webtorrent.dev",
        "wss://tracker.novage.com.ua"
    )

    val DEFAULT_STUN_SERVERS = listOf(
        "stun:stun.l.google.com:19302",
        "stun:stun1.l.google.com:19302",
        "stun:stun.cloudflare.com:3478"
    )

    private val random = SecureRandom()
    private val PRE_ADMISSION_KINDS = setOf("hello", "session:confirm", "host:approved", "host:declined", "host:kicked", "ping", "pong", "bye")

    fun isHostControlKind(kind: String): Boolean =
        kind == "host:approved" || kind == "host:declined" || kind == "host:kicked"

    fun generateRoomCode(): String = buildString(9) {
        repeat(8) { idx ->
            append(ROOM_ALPHABET[random.nextInt(ROOM_ALPHABET.length)])
            if (idx == 3) append('-')
        }
    }

    fun normalizeRoomCode(raw: String): String {
        val cleaned = raw.trim().uppercase().replace(Regex("[^A-Z0-9]"), "")
        return if (cleaned.length == 8) "${cleaned.substring(0, 4)}-${cleaned.substring(4)}"
        else raw.trim().uppercase()
    }

    fun isValidRoomCode(code: String): Boolean {
        val upper = code.trim().uppercase()
        if (upper.length != 9 || upper[4] != '-') return false
        return upper.filter { it != '-' }.all { it in ROOM_ALPHABET }
    }

    fun generatePeerId(): String = "-NB0001-" + buildString(12) {
        repeat(12) { append(PEER_ID_CHARS[random.nextInt(PEER_ID_CHARS.length)]) }
    }

    fun normalizeWebBaseUrl(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return DEFAULT_WEB_BASE_URL
        return runCatching {
            val withScheme = if (trimmed.startsWith("http://", true) || trimmed.startsWith("https://", true)) {
                trimmed
            } else "https://$trimmed"
            val uri = URI(withScheme)
            val path = if (uri.rawPath.isNullOrEmpty() || uri.rawPath == "/") "/" else {
                if (uri.rawPath.endsWith("/")) uri.rawPath else "${uri.rawPath}/"
            }
            val port = if (uri.port > 0) ":${uri.port}" else ""
            "${uri.scheme}://${uri.host}$port$path"
        }.getOrDefault(DEFAULT_WEB_BASE_URL)
    }

    fun buildInviteUrl(
        baseUrl: String,
        roomCode: String,
        keyB64u: String,
        hostPubOrFpB64u: String? = null
    ): String {
        val cleanBase = normalizeWebBaseUrl(baseUrl)
        val fp = hostPubOrFpB64u?.takeIf { it.isNotBlank() }?.let { NatBeamCrypto.computeHostFingerprintB64u(it) }.orEmpty()
        val hostPart = if (fp.isNotEmpty()) "&hf=${java.net.URLEncoder.encode(fp, "UTF-8")}" else ""
        return "${cleanBase}?room=${normalizeRoomCode(roomCode)}#k=$keyB64u$hostPart"
    }

    data class ParsedInvite(
        val room: String,
        val key: String?,
        val hostPub: String? = null,
        val hostFp: String? = null
    )

    fun parseInviteInput(raw: String): ParsedInvite? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        if (trimmed.contains("?room=") || trimmed.startsWith("http", ignoreCase = true)) {
            val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
            val queryParams = uri.rawQuery.orEmpty().split("&").mapNotNull { part ->
                val eq = part.indexOf('=')
                if (eq > 0) part.substring(0, eq) to part.substring(eq + 1) else null
            }.toMap()
            val fragmentParams = uri.rawFragment.orEmpty().split("&").mapNotNull { part ->
                val eq = part.indexOf('=')
                if (eq > 0) part.substring(0, eq) to part.substring(eq + 1) else null
            }.toMap()
            val room = queryParams["room"]?.takeIf { it.isNotBlank() } ?: return null
            val hostPub = fragmentParams["h"]?.takeIf { it.isNotBlank() }
                ?.let { runCatching { java.net.URLDecoder.decode(it, "UTF-8") }.getOrDefault(it) }
            val hostFp = fragmentParams["hf"]?.takeIf { it.isNotBlank() }
                ?.let { runCatching { java.net.URLDecoder.decode(it, "UTF-8") }.getOrDefault(it) }
                ?: hostPub?.let { NatBeamCrypto.computeHostFingerprintB64u(it).takeIf { f -> f.isNotEmpty() } }
            return ParsedInvite(normalizeRoomCode(room), fragmentParams["k"]?.takeIf { it.isNotBlank() }, hostPub, hostFp)
        }
        val normalized = normalizeRoomCode(trimmed)
        return if (Regex("^[A-Z0-9-]{4,16}$").matches(normalized)) ParsedInvite(normalized, null, null, null) else null
    }

    fun validateFileOffer(size: Long, chunkSize: Int, totalChunks: Long): Boolean {
        if (size < 0L) return false
        if (chunkSize !in 1..MAX_TRANSFER_CHUNK_SIZE) return false
        if (totalChunks < 0L || totalChunks > MAX_TRANSFER_TOTAL_CHUNKS) return false
        val expected = if (size == 0L) 0L else (size + chunkSize.toLong() - 1L) / chunkSize.toLong()
        return totalChunks == expected
    }

    fun escapeWifiQrValue(value: String): String = buildString(value.length + 4) {
        value.forEach { ch ->
            when (ch) {
                '\\', ';', ',', ':', '"' -> {
                    append('\\')
                    append(ch)
                }
                else -> append(ch)
            }
        }
    }

    fun buildWifiQrPayload(ssid: String, password: String): String =
        "WIFI:T:WPA;S:${escapeWifiQrValue(ssid)};P:${escapeWifiQrValue(password)};;"

    fun buildHotspotBrowserUrl(
        hostIp: String,
        httpPort: Int,
        roomCode: String,
        keyB64u: String,
        hostPubOrFpB64u: String? = null
    ): String {
        val fp = hostPubOrFpB64u?.takeIf { it.isNotBlank() }?.let { NatBeamCrypto.computeHostFingerprintB64u(it) }.orEmpty()
        val hostPart = if (fp.isNotEmpty()) "&hf=${java.net.URLEncoder.encode(fp, "UTF-8")}" else ""
        return "http://$hostIp:$httpPort/?room=${normalizeRoomCode(roomCode)}#k=$keyB64u$hostPart"
    }

    fun buildHotspotAppQrPayload(
        ssid: String,
        password: String,
        hostIp: String,
        tcpPort: Int,
        roomCode: String,
        keyB64u: String,
        hostPubOrFpB64u: String? = null
    ): String {
        val encS = java.net.URLEncoder.encode(ssid, "UTF-8")
        val encP = java.net.URLEncoder.encode(password, "UTF-8")
        val fp = hostPubOrFpB64u?.takeIf { it.isNotBlank() }?.let { NatBeamCrypto.computeHostFingerprintB64u(it) }.orEmpty()
        val hostPart = if (fp.isNotEmpty()) "&hf=${java.net.URLEncoder.encode(fp, "UTF-8")}" else ""
        return "natbeam-hs://join?s=$encS&p=$encP&ip=$hostIp&port=$tcpPort&room=${normalizeRoomCode(roomCode)}#k=$keyB64u$hostPart"
    }

    data class HotspotJoinPayload(
        val ssid: String,
        val password: String,
        val hostIp: String,
        val tcpPort: Int,
        val room: String,
        val key: String,
        val hostPub: String? = null,
        val hostFp: String? = null
    )

    fun parseHotspotAppQr(raw: String): HotspotJoinPayload? {
        val trimmed = raw.trim()
        if (!trimmed.startsWith("natbeam-hs://join?", ignoreCase = true)) return null
        return runCatching {
            val uri = URI(trimmed)
            val query = uri.rawQuery.orEmpty().split("&").mapNotNull { part ->
                val eq = part.indexOf('=')
                if (eq > 0) part.substring(0, eq) to java.net.URLDecoder.decode(part.substring(eq + 1), "UTF-8") else null
            }.toMap()
            val fragment = uri.rawFragment.orEmpty().split("&").mapNotNull { part ->
                val eq = part.indexOf('=')
                if (eq > 0) part.substring(0, eq) to part.substring(eq + 1) else null
            }.toMap()
            val ssid = query["s"].orEmpty()
            val password = query["p"].orEmpty()
            val hostIp = query["ip"].orEmpty()
            val port = query["port"]?.toIntOrNull() ?: 0
            val room = query["room"]?.let { normalizeRoomCode(it) }.orEmpty()
            val key = fragment["k"].orEmpty()
            val hostPub = fragment["h"]?.takeIf { it.isNotBlank() }
                ?.let { runCatching { java.net.URLDecoder.decode(it, "UTF-8") }.getOrDefault(it) }
            val hostFp = fragment["hf"]?.takeIf { it.isNotBlank() }
                ?.let { runCatching { java.net.URLDecoder.decode(it, "UTF-8") }.getOrDefault(it) }
                ?: hostPub?.let { NatBeamCrypto.computeHostFingerprintB64u(it).takeIf { f -> f.isNotEmpty() } }
            if (hostIp.isBlank() || port !in 1..65535 || room.isBlank() || key.isBlank()) null
            else HotspotJoinPayload(ssid, password, hostIp, port, room, key, hostPub, hostFp)
        }.getOrNull()
    }

    fun isPrivateLanHost(host: String): Boolean {
        val h = host.trim()
        return h.startsWith("192.168.") ||
            h.startsWith("10.") ||
            Regex("^172\\.(1[6-9]|2[0-9]|3[0-1])\\.").containsMatchIn(h)
    }

    fun computeChunkSize(maxMessageSize: Int): Int {
        val ms = if (maxMessageSize > 0) maxMessageSize else 65536
        return if (ms >= 256 * 1024) minOf(192 * 1024, ms - 512)
        else maxOf(8 * 1024, minOf(64 * 1024 - 256, ms - 256))
    }

    fun computeTotalChunks(size: Long, chunkSize: Int): Long {
        if (size <= 0L || chunkSize <= 0) return 0L
        return (size + chunkSize.toLong() - 1L) / chunkSize.toLong()
    }

    /**
     * Resolves exact sender chunk size when a peer omits chunkSize in file:offer.
     * Prefers explicit offeredChunkSize; otherwise checks browser standard sizes against totalChunks,
     * falling back to DEFAULT_FALLBACK_CHUNK_BYTES (65280).
     */
    fun inferChunkSize(offeredChunkSize: Int, size: Long, totalChunks: Long): Int {
        if (offeredChunkSize > 0) return offeredChunkSize
        if (size > 0L && totalChunks > 0L) {
            val candidates = listOf(192 * 1024, DEFAULT_FALLBACK_CHUNK_BYTES, 64 * 1024, 32 * 1024, 16 * 1024)
            for (c in candidates) {
                if (computeTotalChunks(size, c) == totalChunks) return c
            }
        }
        return DEFAULT_FALLBACK_CHUNK_BYTES
    }

    fun computeResumeOffset(receivedBytes: Long, chunkSize: Int): Long {
        if (receivedBytes <= 0L || chunkSize <= 0) return 0L
        return (receivedBytes / chunkSize) * chunkSize
    }

    fun packChunk(id: String, index: Long, iv: ByteArray, ctWithTag: ByteArray): ByteArray {
        val idBytes = id.toByteArray(Charsets.UTF_8)
        require(idBytes.size in 1..255) { "Transfer ID must be 1..255 bytes" }
        require(iv.size == 12) { "IV must be 12 bytes" }
        val buffer = ByteBuffer.allocate(1 + idBytes.size + 4 + 12 + ctWithTag.size)
            .order(ByteOrder.BIG_ENDIAN)
        buffer.put(idBytes.size.toByte())
        buffer.put(idBytes)
        buffer.putInt(index.toInt())
        buffer.put(iv)
        buffer.put(ctWithTag)
        return buffer.array()
    }

    data class UnpackedChunk(val id: String, val index: Long, val iv: ByteArray, val ct: ByteArray)

    fun unpackChunk(packet: ByteArray): UnpackedChunk {
        require(packet.size >= 1 + 1 + 4 + 12 + 16) { "Chunk frame too short" }
        val idLen = packet[0].toInt() and 0xFF
        require(idLen > 0 && packet.size >= 1 + idLen + 4 + 12 + 16) { "Malformed chunk header" }
        val id = String(packet, 1, idLen, Charsets.UTF_8)
        val idx = ByteBuffer.wrap(packet, 1 + idLen, 4)
            .order(ByteOrder.BIG_ENDIAN)
            .int.toLong() and 0xFFFFFFFFL
        val iv = packet.copyOfRange(1 + idLen + 4, 1 + idLen + 16)
        val ct = packet.copyOfRange(1 + idLen + 16, packet.size)
        return UnpackedChunk(id, idx, iv, ct)
    }

    /** Packs unencrypted chunk payload for DirectLanTransport (outer TCP frame applies AES-256-GCM once). */
    fun packPlainLanChunk(id: String, index: Long, plainData: ByteArray): ByteArray {
        val idBytes = id.toByteArray(Charsets.UTF_8)
        val buffer = ByteBuffer.allocate(1 + idBytes.size + 4 + plainData.size)
            .order(ByteOrder.BIG_ENDIAN)
        buffer.put(idBytes.size.toByte())
        buffer.put(idBytes)
        buffer.putInt(index.toInt())
        buffer.put(plainData)
        return buffer.array()
    }

    data class UnpackedPlainLanChunk(val id: String, val index: Long, val data: ByteArray)

    fun unpackPlainLanChunk(packet: ByteArray): UnpackedPlainLanChunk {
        val idLen = packet[0].toInt() and 0xFF
        val id = String(packet, 1, idLen, Charsets.UTF_8)
        val idx = ByteBuffer.wrap(packet, 1 + idLen, 4)
            .order(ByteOrder.BIG_ENDIAN)
            .int.toLong() and 0xFFFFFFFFL
        val data = packet.copyOfRange(1 + idLen + 4, packet.size)
        return UnpackedPlainLanChunk(id, idx, data)
    }

    fun chunkAadBytes(id: String, index: Long): ByteArray =
        "natbeam-chunk-v2|$id|${index and 0xFFFFFFFFL}".toByteArray(Charsets.UTF_8)

    fun canonicalHostPayload(
        kind: String,
        roomCode: String,
        hostPub: String,
        targetInstanceId: String,
        seq: Long,
        issuedAt: Long
    ): ByteArray =
        "natbeam-host-v2|$kind|${normalizeRoomCode(roomCode)}|$hostPub|$targetInstanceId|$seq|$issuedAt"
            .toByteArray(Charsets.UTF_8)

    fun canonicalPeerKeyBindingPayloadV3(
        roomCode: String,
        identityPub: String,
        ecdhPub: String,
        nonceB64u: String
    ): ByteArray = NatBeamCrypto.canonicalPeerKeyBindingPayloadV3(
        normalizeRoomCode(roomCode), identityPub, ecdhPub, nonceB64u
    )

    fun canonicalPairAckPayload(
        roomCode: String,
        hostPub: String,
        hostEcdhPub: String,
        clientIdPub: String,
        clientEcdhPub: String,
        issuedAt: Long
    ): ByteArray =
        "natbeam-pair-v2|${normalizeRoomCode(roomCode)}|$hostPub|$hostEcdhPub|$clientIdPub|$clientEcdhPub|$issuedAt"
            .toByteArray(Charsets.UTF_8)

    fun canonicalEcdhBindingPayload(
        roomCode: String,
        idPub: String,
        ecdhPub: String
    ): ByteArray =
        "natbeam-ecdh-v2|${normalizeRoomCode(roomCode)}|$idPub|$ecdhPub"
            .toByteArray(Charsets.UTF_8)

    data class DecodedDirectSignal(
        val kind: String,
        val sdp: String,
        val room: String? = null,
        val key: String? = null,
        val hostPub: String? = null,
        val guestPub: String? = null
    )

    fun encodeDirectSignal(
        kind: String,
        sdp: String,
        forceRaw: Boolean = false,
        room: String? = null,
        key: String? = null,
        hostPub: String? = null,
        guestPub: String? = null
    ): String {
        val json = JSONObject().put("s", sdp)
        if (kind == "NB1") {
            if (!room.isNullOrBlank()) json.put("r", normalizeRoomCode(room))
            if (!key.isNullOrBlank()) json.put("k", key)
            if (!hostPub.isNullOrBlank()) json.put("h", hostPub)
        } else if (!guestPub.isNullOrBlank()) {
            json.put("p", guestPub)
        }
        val raw = json.toString().toByteArray(Charsets.UTF_8)
        if (forceRaw) return "$kind:r:${NatBeamCrypto.encodeBase64Url(raw)}"
        return runCatching {
            val deflater = Deflater(Deflater.BEST_COMPRESSION, true)
            deflater.setInput(raw)
            deflater.finish()
            val out = ByteArrayOutputStream()
            val buf = ByteArray(1024)
            while (!deflater.finished()) {
                val n = deflater.deflate(buf)
                out.write(buf, 0, n)
            }
            deflater.end()
            "$kind:z:${NatBeamCrypto.encodeBase64Url(out.toByteArray())}"
        }.getOrElse {
            "$kind:r:${NatBeamCrypto.encodeBase64Url(raw)}"
        }
    }

    fun decodeDirectSignalDetails(token: String): DecodedDirectSignal? {
        val match = Regex("^(NB1|NB2):(z|r):([A-Za-z0-9_-]+)$").matchEntire(token.trim()) ?: return null
        val (kind, mode, data) = match.destructured
        return runCatching {
            val rawBytes = NatBeamCrypto.decodeBase64Url(data)
            val jsonBytes = if (mode == "z") {
                val inflater = Inflater(true)
                inflater.setInput(rawBytes)
                val out = ByteArrayOutputStream()
                val buf = ByteArray(1024)
                while (!inflater.finished()) {
                    val n = inflater.inflate(buf)
                    if (n == 0 && inflater.needsInput()) break
                    out.write(buf, 0, n)
                }
                inflater.end()
                out.toByteArray()
            } else rawBytes
            val obj = JSONObject(String(jsonBytes, Charsets.UTF_8))
            val sdp = obj.optString("s", "")
            if (sdp.isBlank()) null
            else DecodedDirectSignal(
                kind = kind,
                sdp = sdp,
                room = obj.optString("r", "").takeIf { it.isNotBlank() }?.let { normalizeRoomCode(it) },
                key = obj.optString("k", "").takeIf { it.isNotBlank() },
                hostPub = obj.optString("h", "").takeIf { it.isNotBlank() },
                guestPub = obj.optString("p", "").takeIf { it.isNotBlank() }
            )
        }.getOrNull()
    }

    fun decodeDirectSignal(token: String): Pair<String, String>? =
        decodeDirectSignalDetails(token)?.let { it.kind to it.sdp }

    fun resolveHostWins(
        selfIsHost: Boolean,
        selfCreatedAt: Long,
        selfInstanceId: String,
        remoteIsHost: Boolean,
        remoteCreatedAt: Long,
        remoteInstanceId: String
    ): Boolean = when {
        selfIsHost && remoteIsHost ->
            if (selfCreatedAt != remoteCreatedAt) selfCreatedAt < remoteCreatedAt
            else selfInstanceId < remoteInstanceId
        // Two guests must NEVER promote one of themselves to Host.
        !selfIsHost && !remoteIsHost -> false
        else -> selfIsHost
    }

    /**
     * Pure deterministic duplicate-channel tie-breaker matching src/core/protocol.ts.
     * Returns true when incoming should replace existing (keep incoming, close existing):
     *   1. approved always beats pending
     *   2. direct LAN / Hotspot always beats WebRTC
     *   3. lexicographically smaller initiatorId (UTF-16) wins
     *   4. lexicographically smaller offerId (UTF-16) wins
     */
    fun shouldReplaceDuplicatePeer(
        existingApproved: Boolean,
        existingIsDirect: Boolean,
        existingInitiatorId: String,
        existingOfferId: String,
        incomingApproved: Boolean,
        incomingIsDirect: Boolean,
        incomingInitiatorId: String,
        incomingOfferId: String
    ): Boolean {
        if (incomingApproved != existingApproved) return incomingApproved
        if (incomingIsDirect != existingIsDirect) return incomingIsDirect
        if (incomingInitiatorId != existingInitiatorId) return incomingInitiatorId < existingInitiatorId
        if (incomingOfferId != existingOfferId) return incomingOfferId < existingOfferId
        return false
    }

    fun canProcessControl(verified: Boolean, approved: Boolean, kind: String): Boolean {
        if (kind in PRE_ADMISSION_KINDS) return true
        return verified && approved
    }

    fun canProcessBinary(verified: Boolean, approved: Boolean): Boolean = verified && approved

    fun canonicalizeWss(raw: String): String? = runCatching {
        val uri = URI(raw.trim())
        if (!uri.scheme.equals("wss", ignoreCase = true)) return null
        val host = uri.host?.lowercase() ?: return null
        val port = if (uri.port > 0 && uri.port != 443) ":${uri.port}" else ""
        val path = uri.rawPath.orEmpty().trimEnd('/')
        val query = uri.rawQuery?.let { "?$it" } ?: ""
        "wss://$host$port$path$query"
    }.getOrNull()

    fun isValidTurnUrl(raw: String): Boolean {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return true
        return Regex("^turns?:[^/\\s]+(:\\d+)?(\\?.*)?$", RegexOption.IGNORE_CASE).matches(trimmed)
    }

    fun mergeTrackers(
        custom: List<String>,
        feed: List<String>,
        defaults: List<String> = DEFAULT_TRACKERS,
        maxCount: Int = MAX_ACTIVE_TRACKERS
    ): List<String> {
        val seen = LinkedHashSet<String>()
        listOf(custom, feed, defaults).forEach { list ->
            list.forEach { raw ->
                val canon = canonicalizeWss(raw)
                if (canon != null && seen.add(canon) && seen.size >= maxCount) {
                    return seen.toList()
                }
            }
        }
        return seen.toList()
    }

    fun sanitizeFileName(name: String): String =
        name.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_")
            .trim()
            .take(180)
            .ifEmpty { "file.bin" }

    fun pathLabel(candidateType: String, transport: TransportKind): String = when (transport) {
        TransportKind.DIRECT_LAN -> "Local Wi-Fi (Direct TCP)"
        TransportKind.HOTSPOT_WS -> "Offline Hotspot (Browser WS)"
        TransportKind.WEBRTC -> when (candidateType.lowercase()) {
            "host" -> "Local Wi-Fi (LAN)"
            "srflx" -> "Direct NAT (STUN)"
            "prflx" -> "Peer-reflexive NAT"
            "relay" -> "Relay (TURN)"
            else -> "Direct P2P"
        }
    }

    fun formatBytes(bytes: Long): String {
        if (bytes <= 0L) return "0 B"
        val units = arrayOf("B", "KB", "MB", "GB", "TB")
        var idx = 0
        var value = bytes.toDouble()
        while (value >= 1024.0 && idx < units.lastIndex) {
            value /= 1024.0
            idx++
        }
        return if (idx == 0) "${value.toInt()} B"
        else if (value >= 100.0) "%.0f %s".format(value, units[idx])
        else "%.1f %s".format(value, units[idx])
    }

    fun formatSpeed(bytesPerSec: Long): String =
        if (bytesPerSec <= 0L) "0 B/s" else "${formatBytes(bytesPerSec)}/s"

    fun formatEta(remainingBytes: Long, bytesPerSec: Long): String {
        if (bytesPerSec <= 0L || remainingBytes <= 0L) return "—"
        val sec = (remainingBytes + bytesPerSec - 1) / bytesPerSec
        return when {
            sec < 60 -> "${sec}s"
            sec < 3600 -> "${sec / 60}m ${sec % 60}s"
            else -> "${sec / 3600}h ${(sec % 3600) / 60}m"
        }
    }
}
