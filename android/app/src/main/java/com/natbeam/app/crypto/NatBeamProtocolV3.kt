package com.natbeam.app.crypto

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.Arrays
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Pure-Kotlin byte-for-byte implementation of NATBeam Protocol v3 (P256-HKDF-SHA256-AES256GCM).
 * Matches src/core/protocolV3.ts and src/core/protocolV3Vectors.json identically.
 */
object NatBeamProtocolV3 {
    const val PROTOCOL_VERSION = 3
    const val SUITE = "P256-HKDF-SHA256-AES256GCM"
    const val FRAME_MAGIC: Byte = 0x03
    const val DIR_I2R: Int = 1
    const val DIR_R2I: Int = 2
    const val REPLAY_WINDOW_SIZE = 256
    const val MAX_DIRECTION_SEQ: Long = 0xFFFF_FFFFL
    const val SESSION_ID_BYTES = 16
    const val NONCE_BYTES = 32
    const val IV_SALT_BYTES = 4
    const val AES_KEY_BYTES = 32
    const val GCM_IV_BYTES = 12
    const val GCM_TAG_BYTES = 16
    const val P256_UNCOMPRESSED_PUB_BYTES = 65

    enum class Role { INITIATOR, RESPONDER }

    val SAS_WORDS_256: List<String> = listOf(
        "acorn", "adobe", "agate", "alder", "amber", "anchor", "anvil", "apple",
        "apron", "arbor", "arch", "aspen", "atlas", "attic", "badge", "bamboo",
        "basil", "basin", "beach", "beacon", "beech", "bell", "berry", "birch",
        "bison", "blade", "bloom", "board", "boat", "bolt", "book", "booth",
        "bough", "bowl", "branch", "brass", "bread", "brick", "bridge", "brook",
        "brush", "buckle", "bulb", "buoy", "cabin", "cable", "cactus", "cairn",
        "camel", "canal", "candle", "canoe", "canyon", "cape", "card", "carpet",
        "cart", "carve", "castle", "cedar", "cellar", "chain", "chalk", "chart",
        "chest", "chime", "chip", "cider", "cinder", "circle", "clamp", "clay",
        "cliff", "cloak", "clock", "cloud", "clover", "coach", "coast", "cobalt",
        "coin", "collar", "comet", "cone", "copper", "coral", "cord", "cork",
        "corner", "cotton", "cove", "craft", "crane", "crate", "creek", "crest",
        "crown", "crumb", "cube", "cup", "curve", "daisy", "dawn", "deck",
        "delta", "denim", "desk", "dial", "dock", "dome", "door", "dove",
        "drift", "drum", "dune", "dusk", "eagle", "earth", "easel", "echo",
        "edge", "elm", "ember", "entry", "fable", "falcon", "farm", "fence",
        "fern", "ferry", "field", "fig", "finch", "fjord", "flag", "flame",
        "flask", "flax", "flint", "flock", "floor", "flour", "flute", "foam",
        "fog", "ford", "forest", "forge", "fork", "fort", "fox", "frame",
        "frost", "fruit", "gable", "garden", "gate", "gauge", "gecko", "gem",
        "giant", "ginger", "glade", "glass", "glen", "globe", "glove", "gold",
        "goose", "grain", "grape", "grass", "gravel", "grove", "guide", "gull",
        "harbor", "harp", "hatch", "haven", "hawk", "hazel", "hearth", "heath",
        "hedge", "helm", "herb", "heron", "hill", "hinge", "hive", "hollow",
        "honey", "hood", "hook", "horn", "horse", "house", "hull", "index",
        "ink", "inlet", "iris", "iron", "island", "ivory", "jade", "jar",
        "jay", "jet", "joint", "keel", "kelp", "kernel", "kettle", "key",
        "kiln", "kite", "knot", "label", "lace", "ladder", "lake", "lamp",
        "lance", "lane", "larch", "lark", "latch", "lawn", "leaf", "ledge",
        "lemon", "lens", "level", "lichen", "light", "lilac", "lime", "linen",
        "link", "lion", "lock", "lodge", "loft", "log", "loom", "loop",
        "lotus", "lute", "lynx", "maple", "marble", "marsh", "mast", "meadow"
    )

    fun u8(value: Int): ByteArray = byteArrayOf((value and 0xFF).toByte())

    fun u32be(value: Int): ByteArray =
        ByteBuffer.allocate(4).order(ByteOrder.BIG_ENDIAN).putInt(value).array()

    fun u64be(value: Long): ByteArray {
        require(value >= 0L) { "Sequence counter must be non-negative" }
        return ByteBuffer.allocate(8).order(ByteOrder.BIG_ENDIAN).putLong(value).array()
    }

    fun readU64be(bytes: ByteArray, offset: Int): Long =
        ByteBuffer.wrap(bytes, offset, 8).order(ByteOrder.BIG_ENDIAN).long

    fun encodeCanonicalBytes(vararg fields: Any): ByteArray {
        val parts = fields.map { f ->
            when (f) {
                is ByteArray -> f
                is String -> f.toByteArray(Charsets.UTF_8)
                else -> throw IllegalArgumentException("Unsupported canonical field type")
            }
        }
        val total = parts.sumOf { 4 + it.size }
        val buf = ByteBuffer.allocate(total).order(ByteOrder.BIG_ENDIAN)
        for (p in parts) {
            buf.putInt(p.size)
            buf.put(p)
        }
        return buf.array()
    }

    fun concatBytes(vararg parts: ByteArray): ByteArray {
        val total = parts.sumOf { it.size }
        val out = ByteArray(total)
        var pos = 0
        for (p in parts) {
            System.arraycopy(p, 0, out, pos, p.size)
            pos += p.size
        }
        return out
    }

    fun sha256(data: ByteArray): ByteArray =
        MessageDigest.getInstance("SHA-256").digest(data)

    fun hmacSha256(key: ByteArray, message: ByteArray): ByteArray {
        val effectiveKey = if (key.isEmpty()) ByteArray(1) else key
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(effectiveKey, "HmacSHA256"))
        return mac.doFinal(message)
    }

    fun hkdfExtract(salt: ByteArray?, ikm: ByteArray): ByteArray {
        val effectiveSalt = if (salt != null && salt.isNotEmpty()) salt else ByteArray(32)
        return hmacSha256(effectiveSalt, ikm)
    }

    fun hkdfExpand(prk: ByteArray, info: ByteArray, length: Int): ByteArray {
        require(length in 1..(255 * 32)) { "HKDF-Expand output length out of range" }
        val n = (length + 31) / 32
        val okm = ByteArray(n * 32)
        var prev = ByteArray(0)
        for (i in 1..n) {
            prev = hmacSha256(prk, concatBytes(prev, info, u8(i)))
            System.arraycopy(prev, 0, okm, (i - 1) * 32, 32)
        }
        return okm.copyOf(length)
    }

    fun hkdfSha256(ikm: ByteArray, salt: ByteArray?, info: ByteArray, length: Int): ByteArray =
        hkdfExpand(hkdfExtract(salt, ikm), info, length)

    fun compareRoleOrder(selfInstanceId: String, remoteInstanceId: String): Role {
        require(selfInstanceId != remoteInstanceId) { "Peer instance IDs must differ for role assignment" }
        return if (selfInstanceId < remoteInstanceId) Role.INITIATOR else Role.RESPONDER
    }

    fun normalizeRoomCode(raw: String): String {
        val cleaned = raw.trim().uppercase().replace(Regex("[^A-Z0-9]"), "")
        return if (cleaned.length == 8) "${cleaned.substring(0, 4)}-${cleaned.substring(4)}"
        else raw.trim().uppercase()
    }

    fun validateUncompressedP256Point(raw: ByteArray): Boolean {
        if (raw.size != P256_UNCOMPRESSED_PUB_BYTES || raw[0] != 0x04.toByte()) return false
        var xOr = 0
        var yOr = 0
        for (i in 1 until 33) xOr = xOr or (raw[i].toInt() and 0xFF)
        for (i in 33 until 65) yOr = yOr or (raw[i].toInt() and 0xFF)
        return xOr != 0 && yOr != 0
    }

    fun computeSessionId(roomCode: String, initiatorNonce: ByteArray, responderNonce: ByteArray): ByteArray {
        require(initiatorNonce.size == NONCE_BYTES && responderNonce.size == NONCE_BYTES) {
            "Handshake nonces must be 32 bytes"
        }
        val input = encodeCanonicalBytes("NATBeam-v3-sid", normalizeRoomCode(roomCode), initiatorNonce, responderNonce)
        return sha256(input).copyOf(SESSION_ID_BYTES)
    }

    data class TranscriptInput(
        val roomCode: String,
        val sessionId: ByteArray,
        val transport: String,
        val initiatorInstanceId: String,
        val responderInstanceId: String,
        val initiatorIdPub: ByteArray,
        val responderIdPub: ByteArray,
        val initiatorEcdhPub: ByteArray,
        val responderEcdhPub: ByteArray,
        val initiatorNonce: ByteArray,
        val responderNonce: ByteArray,
        val initiatorIsHost: Boolean,
        val responderIsHost: Boolean,
        val hasRoomKey: Boolean
    )

    fun buildHandshakeTranscript(input: TranscriptInput): ByteArray {
        require(input.sessionId.size == SESSION_ID_BYTES) { "sessionId must be 16 bytes" }
        require(input.initiatorNonce.size == NONCE_BYTES && input.responderNonce.size == NONCE_BYTES) {
            "nonces must be 32 bytes"
        }
        require(
            validateUncompressedP256Point(input.initiatorIdPub) &&
                validateUncompressedP256Point(input.responderIdPub) &&
                validateUncompressedP256Point(input.initiatorEcdhPub) &&
                validateUncompressedP256Point(input.responderEcdhPub)
        ) { "Invalid P-256 public key in transcript" }
        val caps = if (input.hasRoomKey) "v3|rk=1" else "v3|rk=0"
        return encodeCanonicalBytes(
            "NATBeam-v3-transcript",
            u8(PROTOCOL_VERSION),
            SUITE,
            normalizeRoomCode(input.roomCode),
            input.sessionId,
            input.transport,
            input.initiatorInstanceId,
            input.responderInstanceId,
            input.initiatorIdPub,
            input.responderIdPub,
            input.initiatorEcdhPub,
            input.responderEcdhPub,
            input.initiatorNonce,
            input.responderNonce,
            u8(if (input.initiatorIsHost) 1 else 0),
            u8(if (input.responderIsHost) 1 else 0),
            caps
        )
    }

    fun computeTranscriptHash(input: TranscriptInput): ByteArray =
        sha256(buildHandshakeTranscript(input))

    fun buildSignaturePayload(role: Role, transcriptHash: ByteArray): ByteArray {
        require(transcriptHash.size == 32) { "transcriptHash must be 32 bytes" }
        val label = if (role == Role.INITIATOR) "NATBeam-v3-sig-init" else "NATBeam-v3-sig-resp"
        return encodeCanonicalBytes(label, transcriptHash)
    }

    data class KeySchedule(
        val i2rCtrlKey: ByteArray,
        val r2iCtrlKey: ByteArray,
        val i2rDataKey: ByteArray,
        val r2iDataKey: ByteArray,
        val i2rCtrlIvSalt: ByteArray,
        val r2iCtrlIvSalt: ByteArray,
        val i2rDataIvSalt: ByteArray,
        val r2iDataIvSalt: ByteArray,
        val confirmInitKey: ByteArray,
        val confirmRespKey: ByteArray,
        val sasSecret: ByteArray
    ) {
        fun zeroAll() {
            Arrays.fill(i2rCtrlKey, 0)
            Arrays.fill(r2iCtrlKey, 0)
            Arrays.fill(i2rDataKey, 0)
            Arrays.fill(r2iDataKey, 0)
            Arrays.fill(confirmInitKey, 0)
            Arrays.fill(confirmRespKey, 0)
            Arrays.fill(sasSecret, 0)
        }
    }

    fun deriveSessionKeySchedule(
        ecdhSharedX32: ByteArray,
        transcriptHash: ByteArray,
        roomKey32: ByteArray? = null
    ): KeySchedule {
        require(ecdhSharedX32.size == 32) { "ecdhSharedX32 must be 32 bytes" }
        require(transcriptHash.size == 32) { "transcriptHash must be 32 bytes" }
        val ikm = if (roomKey32 != null) {
            require(roomKey32.size == 32) { "roomKey32 must be 32 bytes" }
            concatBytes(ecdhSharedX32, roomKey32)
        } else {
            ecdhSharedX32
        }
        val prk = hkdfExtract(transcriptHash, ikm)
        fun exp(label: String, len: Int) = hkdfExpand(prk, label.toByteArray(Charsets.UTF_8), len)
        return KeySchedule(
            i2rCtrlKey = exp("nb3|i2r|ctrl|key", AES_KEY_BYTES),
            r2iCtrlKey = exp("nb3|r2i|ctrl|key", AES_KEY_BYTES),
            i2rDataKey = exp("nb3|i2r|data|key", AES_KEY_BYTES),
            r2iDataKey = exp("nb3|r2i|data|key", AES_KEY_BYTES),
            i2rCtrlIvSalt = exp("nb3|i2r|ctrl|iv", IV_SALT_BYTES),
            r2iCtrlIvSalt = exp("nb3|r2i|ctrl|iv", IV_SALT_BYTES),
            i2rDataIvSalt = exp("nb3|i2r|data|iv", IV_SALT_BYTES),
            r2iDataIvSalt = exp("nb3|r2i|data|iv", IV_SALT_BYTES),
            confirmInitKey = exp("nb3|confirm|init", AES_KEY_BYTES),
            confirmRespKey = exp("nb3|confirm|resp", AES_KEY_BYTES),
            sasSecret = exp("nb3|sas", AES_KEY_BYTES)
        )
    }

    fun computeKeyConfirmMac(role: Role, confirmKey: ByteArray, transcriptHash: ByteArray): ByteArray {
        val label = if (role == Role.INITIATOR) "NATBeam-v3-confirm-init" else "NATBeam-v3-confirm-resp"
        return hmacSha256(confirmKey, encodeCanonicalBytes(label, transcriptHash))
    }

    data class SasV3(val words: List<String>, val code: String) {
        val display: String get() = "${words.joinToString(" · ")}  [$code]"
    }

    fun deriveSasV3(sasSecret: ByteArray, transcriptHash: ByteArray): SasV3 {
        require(sasSecret.size == 32 && transcriptHash.size == 32) { "SAS inputs must be 32 bytes" }
        val digest = sha256(encodeCanonicalBytes("NATBeam-v3-sas", sasSecret, transcriptHash))
        val words = (0 until 6).map { i -> SAS_WORDS_256[digest[i].toInt() and 0xFF] }
        val codeNum = (((digest[6].toInt() and 0xFF) shl 8) or (digest[7].toInt() and 0xFF)) % 10000
        return SasV3(words, "%04d".format(codeNum))
    }

    fun buildDirectionalIv(ivSalt: ByteArray, seq: Long): ByteArray {
        require(ivSalt.size == IV_SALT_BYTES) { "ivSalt must be 4 bytes" }
        return concatBytes(ivSalt, u64be(seq))
    }

    fun buildCtrlAad(sessionId: ByteArray, dirCode: Int, seq: Long): ByteArray {
        require(sessionId.size == SESSION_ID_BYTES) { "sessionId must be 16 bytes" }
        return encodeCanonicalBytes("nb3-ctrl", u8(PROTOCOL_VERSION), sessionId, u8(dirCode), u64be(seq))
    }

    fun buildDataAad(sessionId: ByteArray, dirCode: Int, seq: Long, transferId: String, chunkIndex: Int): ByteArray {
        require(sessionId.size == SESSION_ID_BYTES) { "sessionId must be 16 bytes" }
        return encodeCanonicalBytes(
            "nb3-data",
            u8(PROTOCOL_VERSION),
            sessionId,
            u8(dirCode),
            u64be(seq),
            transferId,
            u32be(chunkIndex)
        )
    }

    fun packBinaryChunkV3(id: String, chunkIndex: Int, seq: Long, ctWithTag: ByteArray): ByteArray {
        val idBytes = id.toByteArray(Charsets.UTF_8)
        require(idBytes.size in 1..255) { "Transfer ID length must be 1..255 bytes" }
        val out = ByteArray(2 + idBytes.size + 12 + ctWithTag.size)
        out[0] = FRAME_MAGIC
        out[1] = idBytes.size.toByte()
        System.arraycopy(idBytes, 0, out, 2, idBytes.size)
        ByteBuffer.wrap(out, 2 + idBytes.size, 4).order(ByteOrder.BIG_ENDIAN).putInt(chunkIndex)
        System.arraycopy(u64be(seq), 0, out, 2 + idBytes.size + 4, 8)
        System.arraycopy(ctWithTag, 0, out, 2 + idBytes.size + 12, ctWithTag.size)
        return out
    }

    data class UnpackedChunkV3(val id: String, val idx: Int, val seq: Long, val ct: ByteArray)

    fun unpackBinaryChunkV3(packet: ByteArray): UnpackedChunkV3 {
        require(packet.size >= 2 + 1 + 12 + GCM_TAG_BYTES) { "v3 binary chunk too short" }
        require(packet[0] == FRAME_MAGIC) { "Unsupported binary chunk frame version" }
        val idLen = packet[1].toInt() and 0xFF
        val headerLen = 2 + idLen + 12
        require(idLen > 0 && packet.size >= headerLen + GCM_TAG_BYTES) { "Malformed v3 binary chunk header" }
        val id = String(packet, 2, idLen, Charsets.UTF_8)
        val idx = ByteBuffer.wrap(packet, 2 + idLen, 4).order(ByteOrder.BIG_ENDIAN).int
        val seq = readU64be(packet, 2 + idLen + 4)
        val ct = packet.copyOfRange(headerLen, packet.size)
        return UnpackedChunkV3(id, idx, seq, ct)
    }

    class SeqCounter {
        private val next = AtomicLong(0L)
        fun allocate(): Long {
            val seq = next.getAndIncrement()
            if (seq > MAX_DIRECTION_SEQ) {
                throw IllegalStateException("Session sequence limit reached — reconnect to rotate keys")
            }
            return seq
        }
    }

    /**
     * Thread-safe 256-slot sliding-window replay detector.
     * Check canAccept(seq) before decrypting and markAccepted(seq) ONLY after GCM tag verification succeeds.
     */
    class ReplayWindow(private val size: Int = REPLAY_WINDOW_SIZE) {
        private var maxSeq: Long = -1L
        private val words = IntArray(size / 32)

        @Synchronized
        fun canAccept(seq: Long): Boolean {
            if (seq < 0L || seq > MAX_DIRECTION_SEQ) return false
            if (maxSeq < 0L || seq > maxSeq) return true
            val delta = (maxSeq - seq).toInt()
            if (delta >= size) return false
            return ((words[delta ushr 5] ushr (delta and 31)) and 1) == 0
        }

        @Synchronized
        fun markAccepted(seq: Long): Boolean {
            if (!canAccept(seq)) return false
            if (maxSeq < 0L) {
                maxSeq = seq
                Arrays.fill(words, 0)
                words[0] = 1
                return true
            }
            if (seq > maxSeq) {
                val shift = (seq - maxSeq).toInt()
                shiftLeft(shift)
                maxSeq = seq
                words[0] = words[0] or 1
                return true
            }
            val delta = (maxSeq - seq).toInt()
            words[delta ushr 5] = words[delta ushr 5] or (1 shl (delta and 31))
            return true
        }

        @Synchronized
        fun reset() {
            maxSeq = -1L
            Arrays.fill(words, 0)
        }

        private fun shiftLeft(shift: Int) {
            if (shift >= size) {
                Arrays.fill(words, 0)
                return
            }
            val wordShift = shift ushr 5
            val bitShift = shift and 31
            for (i in words.indices.reversed()) {
                val src = i - wordShift
                if (src < 0) {
                    words[i] = 0
                    continue
                }
                var v = words[src] shl bitShift
                if (bitShift > 0 && src - 1 >= 0) {
                    v = v or (words[src - 1] ushr (32 - bitShift))
                }
                words[i] = v
            }
        }
    }

    class V3SessionContext(
        val role: Role,
        val sessionId: ByteArray,
        schedule: KeySchedule
    ) {
        val sendDir: Int = if (role == Role.INITIATOR) DIR_I2R else DIR_R2I
        val recvDir: Int = if (role == Role.INITIATOR) DIR_R2I else DIR_I2R
        val sendCtrlKey: ByteArray = (if (role == Role.INITIATOR) schedule.i2rCtrlKey else schedule.r2iCtrlKey).copyOf()
        val recvCtrlKey: ByteArray = (if (role == Role.INITIATOR) schedule.r2iCtrlKey else schedule.i2rCtrlKey).copyOf()
        val sendDataKey: ByteArray = (if (role == Role.INITIATOR) schedule.i2rDataKey else schedule.r2iDataKey).copyOf()
        val recvDataKey: ByteArray = (if (role == Role.INITIATOR) schedule.r2iDataKey else schedule.i2rDataKey).copyOf()
        val sendCtrlSalt: ByteArray = (if (role == Role.INITIATOR) schedule.i2rCtrlIvSalt else schedule.r2iCtrlIvSalt).copyOf()
        val recvCtrlSalt: ByteArray = (if (role == Role.INITIATOR) schedule.r2iCtrlIvSalt else schedule.i2rCtrlIvSalt).copyOf()
        val sendDataSalt: ByteArray = (if (role == Role.INITIATOR) schedule.i2rDataIvSalt else schedule.r2iDataIvSalt).copyOf()
        val recvDataSalt: ByteArray = (if (role == Role.INITIATOR) schedule.r2iDataIvSalt else schedule.i2rDataIvSalt).copyOf()
        val sendCtrlSeq = SeqCounter()
        val sendDataSeq = SeqCounter()
        val recvCtrlReplay = ReplayWindow()
        val recvDataReplay = ReplayWindow()

        fun zero() {
            Arrays.fill(sendCtrlKey, 0)
            Arrays.fill(recvCtrlKey, 0)
            Arrays.fill(sendDataKey, 0)
            Arrays.fill(recvDataKey, 0)
            Arrays.fill(sendCtrlSalt, 0)
            Arrays.fill(recvCtrlSalt, 0)
            Arrays.fill(sendDataSalt, 0)
            Arrays.fill(recvDataSalt, 0)
            Arrays.fill(sessionId, 0)
            recvCtrlReplay.reset()
            recvDataReplay.reset()
        }
    }

    fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean = MessageDigest.isEqual(a, b)
}
