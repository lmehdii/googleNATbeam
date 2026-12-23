package com.natbeam.app.crypto

import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

object NatBeamCrypto {
    private val secureRandom = SecureRandom()
    private val urlEncoder = Base64.getUrlEncoder().withoutPadding()

    private val gcmCipher = ThreadLocal.withInitial { Cipher.getInstance("AES/GCM/NoPadding") }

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

    fun encryptAesGcm(keyBytes: ByteArray, iv: ByteArray, plaintext: ByteArray): ByteArray {
        require(keyBytes.size == 32) { "AES-256 key must be 32 bytes" }
        require(iv.size == 12) { "GCM IV must be 12 bytes" }
        val cipher = gcmCipher.get()!!
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(128, iv))
        return cipher.doFinal(plaintext)
    }

    fun decryptAesGcm(keyBytes: ByteArray, iv: ByteArray, ctWithTag: ByteArray): ByteArray {
        require(keyBytes.size == 32) { "AES-256 key must be 32 bytes" }
        require(iv.size == 12) { "GCM IV must be 12 bytes" }
        require(ctWithTag.size >= 16) { "Ciphertext too short for 16-byte GCM tag" }
        val cipher = gcmCipher.get()!!
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(keyBytes, "AES"), GCMParameterSpec(128, iv))
        return cipher.doFinal(ctWithTag)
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

    fun newSha256(): MessageDigest = MessageDigest.getInstance("SHA-256")

    fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }
}
