package com.natbeam.app.crypto

import org.json.JSONObject
import java.math.BigInteger
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.io.ByteArrayOutputStream
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.PublicKey
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.util.Base64
import java.util.TreeSet
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

object NatBeamCrypto {
    private val secureRandom = SecureRandom()
    private val urlEncoder = Base64.getUrlEncoder().withoutPadding()

    private val gcmCipher = ThreadLocal.withInitial { Cipher.getInstance("AES/GCM/NoPadding") }

    private val p256Params: ECParameterSpec by lazy {
        val params = AlgorithmParameters.getInstance("EC")
        params.init(ECGenParameterSpec("secp256r1"))
        params.getParameterSpec(ECParameterSpec::class.java)
    }

    val SAS_WORDS = listOf(
        "amber", "anchor", "arch", "atlas", "badge", "beacon", "birch", "bridge",
        "canyon", "cedar", "cinder", "cobalt", "comet", "compass", "copper", "coral",
        "crane", "crest", "drift", "ember", "falcon", "fjord", "flint", "frost",
        "glacier", "granite", "harbor", "hawk", "horizon", "ivory", "juniper", "keel",
        "lantern", "larch", "ledge", "lichen", "linden", "maple", "marble", "meadow",
        "mesa", "north", "oak", "ochre", "orbit", "osprey", "pebble", "pine",
        "plume", "prism", "quartz", "raven", "ridge", "river", "sable", "sage",
        "signal", "slate", "sparrow", "spire", "spruce", "stone", "summit", "timber"
    )

    fun generateRoomKeyBytes(): ByteArray = ByteArray(32).also { secureRandom.nextBytes(it) }

    fun randomIv(): ByteArray = ByteArray(12).also { secureRandom.nextBytes(it) }

    fun randomBytes(length: Int): ByteArray = ByteArray(length).also { secureRandom.nextBytes(it) }

    fun encodeBase64Url(bytes: ByteArray): String = urlEncoder.encodeToString(bytes)

    fun decodeBase64Url(encoded: String): ByteArray {
        val normalized = encoded.trim().replace('-', '+').replace('_', '/')
        val padded = when (normalized.length % 4) {
            2 -> "$normalized=="
            3 -> "$normalized="
            else -> normalized
        }
        return Base64.getDecoder().decode(padded)
    }

    fun encryptAesGcm(
        keyBytes: ByteArray,
        iv: ByteArray,
        plaintext: ByteArray,
        aad: ByteArray? = null
    ): ByteArray {
        require(keyBytes.size == 32) { "AES-256 key must be 32 bytes" }
        require(iv.size == 12) { "GCM IV must be 12 bytes" }
        val cipher = gcmCipher.get()!!
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(128, iv))
        if (aad != null && aad.isNotEmpty()) cipher.updateAAD(aad)
        return cipher.doFinal(plaintext)
    }

    fun decryptAesGcm(
        keyBytes: ByteArray,
        iv: ByteArray,
        ctWithTag: ByteArray,
        aad: ByteArray? = null
    ): ByteArray {
        require(keyBytes.size == 32) { "AES-256 key must be 32 bytes" }
        require(iv.size == 12) { "GCM IV must be 12 bytes" }
        require(ctWithTag.size >= 16) { "Ciphertext too short for 16-byte GCM tag" }
        val cipher = gcmCipher.get()!!
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(128, iv))
        if (aad != null && aad.isNotEmpty()) cipher.updateAAD(aad)
        return cipher.doFinal(ctWithTag)
    }

    fun generateP256KeyPair(): KeyPair {
        val kpg = KeyPairGenerator.getInstance("EC")
        kpg.initialize(ECGenParameterSpec("secp256r1"), secureRandom)
        return kpg.generateKeyPair()
    }

    private fun bigIntToFixed32(value: BigInteger): ByteArray {
        val raw = value.toByteArray()
        return when {
            raw.size == 32 -> raw
            raw.size > 32 -> raw.copyOfRange(raw.size - 32, raw.size)
            else -> ByteArray(32).also { System.arraycopy(raw, 0, it, 32 - raw.size, raw.size) }
        }
    }

    fun encodeUncompressedP256PublicKey(pub: PublicKey): ByteArray {
        val ecPub = pub as ECPublicKey
        val x = bigIntToFixed32(ecPub.w.affineX)
        val y = bigIntToFixed32(ecPub.w.affineY)
        return ByteArray(65).also {
            it[0] = 0x04
            System.arraycopy(x, 0, it, 1, 32)
            System.arraycopy(y, 0, it, 33, 32)
        }
    }

    fun encodeUncompressedP256PublicKeyB64u(pub: PublicKey): String =
        encodeBase64Url(encodeUncompressedP256PublicKey(pub))

    fun decodeUncompressedP256PublicKey(raw: ByteArray): PublicKey {
        require(raw.size == 65 && raw[0] == 0x04.toByte()) { "Expected 65-byte uncompressed P-256 point" }
        val x = BigInteger(1, raw.copyOfRange(1, 33))
        val y = BigInteger(1, raw.copyOfRange(33, 65))
        val spec = ECPublicKeySpec(ECPoint(x, y), p256Params)
        return KeyFactory.getInstance("EC").generatePublic(spec)
    }

    fun decodeUncompressedP256PublicKeyB64u(b64u: String): PublicKey =
        decodeUncompressedP256PublicKey(decodeBase64Url(b64u))

    private fun derToRaw64(der: ByteArray): ByteArray {
        var idx = 0
        require(der.size >= 8 && der[idx++] == 0x30.toByte()) { "Invalid DER sequence" }
        var seqLen = der[idx++].toInt() and 0xFF
        if ((seqLen and 0x80) != 0) {
            val n = seqLen and 0x7F
            seqLen = 0
            repeat(n) { seqLen = (seqLen shl 8) or (der[idx++].toInt() and 0xFF) }
        }
        require(der[idx++] == 0x02.toByte()) { "Expected DER INTEGER r" }
        val rLen = der[idx++].toInt() and 0xFF
        val r = BigInteger(1, der.copyOfRange(idx, idx + rLen))
        idx += rLen
        require(der[idx++] == 0x02.toByte()) { "Expected DER INTEGER s" }
        val sLen = der[idx++].toInt() and 0xFF
        val s = BigInteger(1, der.copyOfRange(idx, idx + sLen))
        return ByteArray(64).also {
            System.arraycopy(bigIntToFixed32(r), 0, it, 0, 32)
            System.arraycopy(bigIntToFixed32(s), 0, it, 32, 32)
        }
    }

    private fun trimDerInteger(bytes32: ByteArray): ByteArray {
        var start = 0
        while (start < bytes32.size - 1 && bytes32[start] == 0.toByte()) start++
        val slice = bytes32.copyOfRange(start, bytes32.size)
        return if ((slice[0].toInt() and 0x80) != 0) {
            ByteArray(slice.size + 1).also { System.arraycopy(slice, 0, it, 1, slice.size) }
        } else slice
    }

    private fun raw64ToDer(raw64: ByteArray): ByteArray {
        require(raw64.size == 64) { "Expected 64-byte IEEE-P1363 signature" }
        val r = trimDerInteger(raw64.copyOfRange(0, 32))
        val s = trimDerInteger(raw64.copyOfRange(32, 64))
        val bodyLen = 2 + r.size + 2 + s.size
        val out = ByteArray(2 + bodyLen)
        var i = 0
        out[i++] = 0x30
        out[i++] = bodyLen.toByte()
        out[i++] = 0x02
        out[i++] = r.size.toByte()
        System.arraycopy(r, 0, out, i, r.size); i += r.size
        out[i++] = 0x02
        out[i++] = s.size.toByte()
        System.arraycopy(s, 0, out, i, s.size)
        return out
    }

    fun signP256B64u(privateKey: PrivateKey, payload: ByteArray): String {
        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(privateKey, secureRandom)
        signer.update(payload)
        return encodeBase64Url(derToRaw64(signer.sign()))
    }

    fun verifyP256B64u(pubB64u: String, payload: ByteArray, sigB64u: String): Boolean = runCatching {
        val pub = decodeUncompressedP256PublicKeyB64u(pubB64u)
        val rawSig = decodeBase64Url(sigB64u)
        if (rawSig.size != 64) return false
        val verifier = Signature.getInstance("SHA256withECDSA")
        verifier.initVerify(pub)
        verifier.update(payload)
        verifier.verify(raw64ToDer(rawSig))
    }.getOrDefault(false)

    fun ecdhSharedX32(privateKey: PrivateKey, peerPubB64u: String): ByteArray {
        val peerPub = decodeUncompressedP256PublicKeyB64u(peerPubB64u)
        val ka = KeyAgreement.getInstance("ECDH")
        ka.init(privateKey)
        ka.doPhase(peerPub, true)
        return ka.generateSecret()
    }


    class NonceSequence {
        private val prefix = randomBytes(4)
        private var nextValue = 0L

        @Synchronized
        fun next(): ByteArray {
            check(nextValue >= 0L && nextValue < Long.MAX_VALUE) { "Session nonce sequence exhausted; reconnect required" }
            val value = nextValue++
            return ByteArray(12).also { out ->
                System.arraycopy(prefix, 0, out, 0, 4)
                for (i in 0 until 8) out[4 + i] = (value ushr (56 - 8 * i)).toByte()
            }
        }
    }

    class ReplayWindow(private val windowSize: Long = 128L) {
        private var prefix: ByteArray? = null
        private var highest = -1L
        private val seen = TreeSet<Long>()

        init { require(windowSize in 1L..1024L) }

        /** Call only after authenticated decryption succeeds. */
        @Synchronized
        fun commit(iv: ByteArray): Boolean {
            if (iv.size != 12) return false
            val nextPrefix = iv.copyOfRange(0, 4)
            if (prefix != null && !MessageDigest.isEqual(prefix, nextPrefix)) return false
            if (prefix == null) prefix = nextPrefix
            var sequence = 0L
            for (i in 4 until 12) {
                if (sequence < 0L) return false
                sequence = (sequence shl 8) or (iv[i].toLong() and 0xFFL)
            }
            if (sequence < 0L) return false
            if (highest >= 0L && sequence <= highest - windowSize) return false
            if (!seen.add(sequence)) return false
            if (sequence > highest) highest = sequence
            val minAllowed = (highest - windowSize + 1L).coerceAtLeast(0L)
            while (seen.isNotEmpty() && seen.first() < minAllowed) seen.pollFirst()
            return true
        }
    }

    data class PairSessionKeysV3(
        val sendControlKey: ByteArray,
        val receiveControlKey: ByteArray,
        val sendDataKey: ByteArray,
        val receiveDataKey: ByteArray,
        val sendControlNonces: NonceSequence = NonceSequence(),
        val receiveControlReplay: ReplayWindow = ReplayWindow(),
        val sendDataNonces: NonceSequence = NonceSequence(),
        val receiveDataReplay: ReplayWindow = ReplayWindow(256L),
        val transcriptHashB64u: String,
        val sasWords: List<String>
    )

    private fun concat(vararg parts: ByteArray): ByteArray {
        val size = parts.sumOf { it.size }
        val out = ByteArray(size)
        var offset = 0
        parts.forEach { part -> System.arraycopy(part, 0, out, offset, part.size); offset += part.size }
        return out
    }

    private fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    private fun hkdfSha256(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
        require(length in 1..(255 * 32))
        val prk = hmacSha256(salt, ikm)
        var previous = ByteArray(0)
        val output = ByteArrayOutputStream()
        var counter = 1
        while (output.size() < length) {
            previous = hmacSha256(prk, concat(previous, info, byteArrayOf(counter.toByte())))
            output.write(previous)
            counter++
        }
        return output.toByteArray().copyOf(length)
    }

    fun derivePairSessionKeysV3(
        roomCode: String,
        sharedSecret: ByteArray,
        localIdentityPub: String,
        remoteIdentityPub: String,
        localEcdhPub: String,
        remoteEcdhPub: String,
        localNonceB64u: String,
        remoteNonceB64u: String
    ): PairSessionKeysV3 {
        require(sharedSecret.size == 32) { "P-256 ECDH secret must be 32 bytes" }
        require(localIdentityPub != remoteIdentityPub) { "Self-pairing is not allowed" }
        val localIsLow = localIdentityPub < remoteIdentityPub
        val lowIdentity = if (localIsLow) localIdentityPub else remoteIdentityPub
        val highIdentity = if (localIsLow) remoteIdentityPub else localIdentityPub
        val lowEcdh = if (localIsLow) localEcdhPub else remoteEcdhPub
        val highEcdh = if (localIsLow) remoteEcdhPub else localEcdhPub
        val lowNonce = if (localIsLow) localNonceB64u else remoteNonceB64u
        val highNonce = if (localIsLow) remoteNonceB64u else localNonceB64u
        val transcript = ("NATBeam-Session-Transcript-v3\n3\n" + roomCode.trim().uppercase() + "\n" +
            lowIdentity + "\n" + highIdentity + "\n" + lowEcdh + "\n" + highEcdh + "\n" +
            lowNonce + "\n" + highNonce).toByteArray(Charsets.UTF_8)
        val transcriptHash = MessageDigest.getInstance("SHA-256").digest(transcript)
        val salt = MessageDigest.getInstance("SHA-256").digest("NATBeam-HKDF-Salt-v3".toByteArray(Charsets.UTF_8))
        val contextLabel = encodeBase64Url(transcriptHash)
        fun derive(label: String): ByteArray = hkdfSha256(
            sharedSecret,
            salt,
            "NATBeam/v3/$label|$contextLabel".toByteArray(Charsets.UTF_8),
            32
        )
        val lowToHighControl = derive("low-to-high-control")
        val highToLowControl = derive("high-to-low-control")
        val lowToHighData = derive("low-to-high-data")
        val highToLowData = derive("high-to-low-data")
        val sasDigest = MessageDigest.getInstance("SHA-256").digest(
            concat("NATBeam-SAS-v3|".toByteArray(Charsets.UTF_8), sharedSecret, transcriptHash)
        )
        val sasWords = (0 until 6).map { index ->
            val value = (((sasDigest[index * 2].toInt() and 0xFF) shl 8) or
                (sasDigest[index * 2 + 1].toInt() and 0xFF)) and 0x0FFF
            "${SAS_WORDS[(value ushr 6) and 0x3F]}-${SAS_WORDS[value and 0x3F]}"
        }
        return PairSessionKeysV3(
            sendControlKey = if (localIsLow) lowToHighControl else highToLowControl,
            receiveControlKey = if (localIsLow) highToLowControl else lowToHighControl,
            sendDataKey = if (localIsLow) lowToHighData else highToLowData,
            receiveDataKey = if (localIsLow) highToLowData else lowToHighData,
            transcriptHashB64u = encodeBase64Url(transcriptHash),
            sasWords = sasWords
        )
    }

    fun canonicalPeerKeyBindingPayloadV3(roomCode: String, identityPub: String, ecdhPub: String, nonceB64u: String): ByteArray {
        require(identityPub.isNotBlank() && ecdhPub.isNotBlank() && nonceB64u.isNotBlank())
        return "NATBeam-PeerKey-v3\n3\n${roomCode.trim().uppercase()}\n$identityPub\n$ecdhPub\n$nonceB64u".toByteArray(Charsets.UTF_8)
    }

    fun encryptControlEnvelopeV3(keyBytes: ByteArray, payload: JSONObject, sequence: NonceSequence): String {
        val iv = sequence.next()
        val seq = ByteBuffer.wrap(iv, 4, 8).order(ByteOrder.BIG_ENDIAN).long
        val aad = "NATBeam-Control-v3|$seq".toByteArray(Charsets.UTF_8)
        val ct = encryptAesGcm(keyBytes, iv, payload.toString().toByteArray(Charsets.UTF_8), aad)
        return JSONObject().put("_wt", JSONObject().put("iv", encodeBase64Url(iv)).put("ct", encodeBase64Url(ct))).toString()
    }

    fun decryptControlEnvelopeV3(keyBytes: ByteArray, rawJson: String, replay: ReplayWindow): JSONObject? {
        val outer = runCatching { JSONObject(rawJson) }.getOrNull() ?: return null
        val wt = outer.optJSONObject("_wt") ?: return null
        val iv = runCatching { decodeBase64Url(wt.optString("iv", "")) }.getOrNull() ?: return null
        val ct = runCatching { decodeBase64Url(wt.optString("ct", "")) }.getOrNull() ?: return null
        if (iv.size != 12 || ct.size < 16) return null
        val seq = ByteBuffer.wrap(iv, 4, 8).order(ByteOrder.BIG_ENDIAN).long
        if (seq < 0L) return null
        val aad = "NATBeam-Control-v3|$seq".toByteArray(Charsets.UTF_8)
        val plain = decryptAesGcm(keyBytes, iv, ct, aad)
        if (!replay.commit(iv)) return null
        return JSONObject(String(plain, Charsets.UTF_8))
    }

    fun encryptSessionDataChunkV3(
        keyBytes: ByteArray,
        sequence: NonceSequence,
        transferId: String,
        index: Long,
        plaintext: ByteArray
    ): Pair<ByteArray, ByteArray> {
        val iv = sequence.next()
        val seq = ByteBuffer.wrap(iv, 4, 8).order(ByteOrder.BIG_ENDIAN).long
        val aad = "NATBeam-Data-v3|$transferId|$index|$seq".toByteArray(Charsets.UTF_8)
        return iv to encryptAesGcm(keyBytes, iv, plaintext, aad)
    }

    fun decryptSessionDataChunkV3(
        keyBytes: ByteArray,
        replay: ReplayWindow,
        transferId: String,
        index: Long,
        iv: ByteArray,
        ciphertext: ByteArray
    ): ByteArray {
        require(iv.size == 12)
        val seq = ByteBuffer.wrap(iv, 4, 8).order(ByteOrder.BIG_ENDIAN).long
        require(seq >= 0L)
        val aad = "NATBeam-Data-v3|$transferId|$index|$seq".toByteArray(Charsets.UTF_8)
        val plain = decryptAesGcm(keyBytes, iv, ciphertext, aad)
        check(replay.commit(iv)) { "Replayed or invalid session data packet" }
        return plain
    }

    fun derivePairSessionKey(
        roomCode: String,
        sharedX32: ByteArray,
        pubA: String,
        pubB: String
    ): ByteArray {
        val sorted = listOf(pubA, pubB).sorted()
        val input = "natbeam-pair-key-v2|${roomCode.trim().uppercase()}|${encodeBase64Url(sharedX32)}|${sorted[0]}|${sorted[1]}"
            .toByteArray(Charsets.UTF_8)
        return MessageDigest.getInstance("SHA-256").digest(input)
    }

    /** Encodes control message strictly as {"_wt":{"iv":"<b64u>","ct":"<b64u>"}} for web compatibility. */
    fun encryptControlEnvelope(keyBytes: ByteArray, payload: JSONObject): String {
        val iv = randomIv()
        val ct = encryptAesGcm(keyBytes, iv, payload.toString().toByteArray(Charsets.UTF_8))
        val inner = JSONObject()
            .put("iv", encodeBase64Url(iv))
            .put("ct", encodeBase64Url(ct))
        return JSONObject().put("_wt", inner).toString()
    }

    fun decryptControlEnvelope(keyBytes: ByteArray, rawJson: String): JSONObject? {
        val outer = runCatching { JSONObject(rawJson) }.getOrNull() ?: return null
        val wt = outer.optJSONObject("_wt") ?: return null
        val ivB64 = wt.optString("iv", "")
        val ctB64 = wt.optString("ct", "")
        if (ivB64.isEmpty() || ctB64.isEmpty()) return null
        val plain = decryptAesGcm(keyBytes, decodeBase64Url(ivB64), decodeBase64Url(ctB64))
        return JSONObject(String(plain, Charsets.UTF_8))
    }

    fun deriveInfoHash(roomCode: String): ByteArray {
        val input = "natbeam-wt-discovery-v1:${roomCode.trim().uppercase()}".toByteArray(Charsets.UTF_8)
        return MessageDigest.getInstance("SHA-1").digest(input).copyOf(20)
    }

    /**
     * Derives an unlinkable 12-hex LAN discovery tag using HMAC-SHA256 keyed with the room key.
     * Prevents observers on shared Wi-Fi from guessing room codes or correlating rooms.
     */
    fun deriveLanServiceTag(roomCode: String, keyBytes: ByteArray): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(keyBytes, "HmacSHA256"))
        val digest = mac.doFinal("natbeam-lan-v2:${roomCode.trim().uppercase()}".toByteArray(Charsets.UTF_8))
        return digest.take(6).joinToString("") { "%02x".format(it) }
    }

    fun toLatin1String(bytes: ByteArray): String = String(bytes, Charsets.ISO_8859_1)

    fun computePairwiseSasWords(roomCode: String, localPubB64u: String, remotePubB64u: String): List<String> {
        val sorted = listOf(localPubB64u, remotePubB64u).sorted()
        val input = "NATBeam-SAS-v2|${roomCode.trim().uppercase()}|${sorted[0]}|${sorted[1]}"
            .toByteArray(Charsets.UTF_8)
        val digest = MessageDigest.getInstance("SHA-256").digest(input)
        return (0 until 4).map { idx -> SAS_WORDS[(digest[idx].toInt() and 0xFF) % SAS_WORDS.size] }
    }

    fun computeSasWords(roomCode: String, keyB64u: String): List<String> {
        val input = "NATBeam-SAS-v1:${roomCode.trim().uppercase()}:$keyB64u".toByteArray(Charsets.UTF_8)
        val digest = MessageDigest.getInstance("SHA-256").digest(input)
        return (0 until 4).map { idx -> SAS_WORDS[(digest[idx].toInt() and 0xFF) % SAS_WORDS.size] }
    }

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).toHex()

    fun constantTimeEqualsHex(a: String, b: String): Boolean =
        MessageDigest.isEqual(
            a.trim().lowercase().toByteArray(Charsets.UTF_8),
            b.trim().lowercase().toByteArray(Charsets.UTF_8)
        )

    fun computeHostFingerprintB64u(pubOrFpB64u: String): String {
        val trimmed = pubOrFpB64u.trim()
        if (trimmed.isEmpty()) return ""
        return runCatching {
            val raw = decodeBase64Url(trimmed)
            if (raw.size == 16) encodeBase64Url(raw)
            else encodeBase64Url(MessageDigest.getInstance("SHA-256").digest(raw).copyOf(16))
        }.getOrDefault("")
    }

    fun newSha256(): MessageDigest = MessageDigest.getInstance("SHA-256")

    fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }
}
