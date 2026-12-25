import type { AndroidProjectFile } from './types';

export const CORE_LAYER_FILES: AndroidProjectFile[] = [
  {
    path: 'app/src/main/java/com/natbeam/app/NatBeamApp.kt',
    category: 'core',
    summary: 'Application entrypoint: purges stale cacheDir temp files on startup and creates low-importance transfer channel',
    content: `package com.natbeam.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import android.os.Process
import android.util.Log
import java.io.PrintWriter
import java.io.StringWriter
import java.time.Instant
import com.natbeam.app.service.TransferForegroundService
import com.natbeam.app.storage.TempTransferStorage

class NatBeamApp : Application() {
    override fun onCreate() {
        super.onCreate()
        installCrashRecorder()
        // Cleanup is best-effort: stale temp cleanup must never prevent the app from opening.
        runCatching { TempTransferStorage(this).cleanupStaleFiles() }
            .onFailure { Log.w("NATBeam", "Temporary-file cleanup failed", it) }
        createNotificationChannel()
    }

    private fun installCrashRecorder() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching {
                val stack = StringWriter().also { writer -> error.printStackTrace(PrintWriter(writer)) }.toString()
                val report = buildString {
                    appendLine("NATBeam unexpected shutdown")
                    appendLine("Time: \${Instant.now()}")
                    appendLine("Android: \${Build.VERSION.RELEASE} (SDK \${Build.VERSION.SDK_INT})")
                    appendLine("Thread: \${thread.name}")
                    appendLine()
                    append(stack)
                }
                openFileOutput("natbeam-last-crash.txt", MODE_PRIVATE).use { it.write(report.toByteArray(Charsets.UTF_8)) }
                Log.e("NATBeam", "Unexpected application shutdown; report saved internally", error)
            }
            if (previous != null) previous.uncaughtException(thread, error)
            else {
                Process.killProcess(Process.myPid())
                kotlin.system.exitProcess(10)
            }
        }
    }

    private fun createNotificationChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            TransferForegroundService.CHANNEL_ID,
            getString(R.string.transfer_channel_name),
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = getString(R.string.transfer_channel_desc)
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/model/NatBeamModels.kt',
    category: 'core',
    summary: 'Immutable protocol models, peer admission states, transfer progress w/ saved URI, trackers, and UI state',
    content: `package com.natbeam.app.model

import com.natbeam.app.BuildConfig

enum class PeerAdmission { PENDING, APPROVED }

enum class TransportKind { WEBRTC, DIRECT_LAN, HOTSPOT_WS }

enum class TransferDirection { SEND, RECEIVE }

enum class TransferStatus {
    STARTING,
    ACTIVE,
    PAUSED,
    VERIFYING,
    SAVED,
    VERIFIED,
    VERIFIED_GCM,
    FAILED,
    HASH_MISMATCH,
    CANCELLED
}

enum class TrackerStatus { READY, CONNECTING, CONNECTED, CLOSED, ERROR, TIMEOUT }

data class PeerState(
    val id: String,
    val instanceId: String = "",
    val name: String = "Remote device",
    val deviceType: String = "desktop",
    val os: String = "",
    val browser: String = "",
    val transport: TransportKind = TransportKind.WEBRTC,
    val candidateType: String = "direct",
    val remoteIp: String? = null,
    val remotePort: Int? = null,
    val protocol: String? = null,
    val rttMs: Int? = null,
    val verified: Boolean = false,
    val securityReady: Boolean = false,
    val securityVersion: Int? = null,
    val admission: PeerAdmission = PeerAdmission.PENDING,
    val remoteIsHost: Boolean = false,
    val pub: String = "",
    val sasWords: String = "",
    val isIpOnlyPaired: Boolean = false,
    val lastSeenAt: Long = System.currentTimeMillis()
)

data class TransferState(
    val id: String,
    val peerId: String,
    val name: String,
    val size: Long,
    val mime: String,
    val direction: TransferDirection,
    val transferredBytes: Long = 0L,
    val progressPct: Int = 0,
    val speedBps: Long = 0L,
    val etaSeconds: Long? = null,
    val status: TransferStatus = TransferStatus.STARTING,
    val detail: String = "",
    val savedUri: String? = null,
    val canPauseResume: Boolean = false,
    val canCancel: Boolean = true,
    val updatedAt: Long = System.currentTimeMillis()
)

data class SharedNoteState(
    val id: String,
    val senderName: String,
    val isSelf: Boolean,
    val text: String,
    val sentAt: Long
)

data class TrackerState(
    val url: String,
    val status: TrackerStatus = TrackerStatus.READY,
    val latencyMs: Long? = null,
    val isCustom: Boolean = false
)

data class TurnSettings(
    val enabled: Boolean = false,
    val url: String = "",
    val username: String = "",
    val credential: String = ""
)

data class AppSettings(
    val webBaseUrl: String = BuildConfig.DEFAULT_WEB_BASE_URL,
    val deviceName: String = "Android Phone",
    val customTrackers: List<String> = emptyList(),
    val turn: TurnSettings = TurnSettings(),
    val autoAccept: Boolean = false,
    val preferredHotspotSsid: String = "NATBeam-Hotspot",
    val preferredHotspotPassword: String = ""
)

data class QueuedShareFile(
    val uriString: String,
    val name: String,
    val size: Long
)

data class HotspotState(
    val active: Boolean = false,
    val starting: Boolean = false,
    val ssid: String = "",
    val password: String = "",
    val hostIp: String = "",
    val httpPort: Int = 0,
    val tcpPort: Int = 0,
    val isManualFallback: Boolean = false,
    val errorMessage: String = ""
)

data class NatBeamUiState(
    val roomCode: String = "",
    val sasWords: String = "—",
    val isHost: Boolean = true,
    val sessionClosed: Boolean = false,
    val isOffline: Boolean = false,
    val blockedReason: String = "",
    val lanRaceActive: Boolean = false,
    val hotspot: HotspotState = HotspotState(),
    val peers: List<PeerState> = emptyList(),
    val transfers: List<TransferState> = emptyList(),
    val notes: List<SharedNoteState> = emptyList(),
    val trackers: List<TrackerState> = emptyList(),
    val queuedShares: List<QueuedShareFile> = emptyList(),
    val feedUpdatedAt: Long = 0L,
    val directSignalOut: String = "",
    val directSignalStatus: String = "",
    val noticeTitle: String = "",
    val noticeMessage: String = "",
    val noticeIsError: Boolean = false,
    val settings: AppSettings = AppSettings()
)
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/crypto/NatBeamCrypto.kt',
    category: 'core',
    summary: 'Versioned P-256 ECDH/ECDSA, HKDF-SHA256 directional session keys, AES-256-GCM nonce/replay protection and secure storage',
    content: `package com.natbeam.app.crypto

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
        val transcript = ("NATBeam-Session-Transcript-v3\\n3\\n" + roomCode.trim().uppercase() + "\\n" +
            lowIdentity + "\\n" + highIdentity + "\\n" + lowEcdh + "\\n" + highEcdh + "\\n" +
            lowNonce + "\\n" + highNonce).toByteArray(Charsets.UTF_8)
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
            "\${SAS_WORDS[(value ushr 6) and 0x3F]}-\${SAS_WORDS[value and 0x3F]}"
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
        return "NATBeam-PeerKey-v3\\n3\\n\${roomCode.trim().uppercase()}\\n$identityPub\\n$ecdhPub\\n$nonceB64u".toByteArray(Charsets.UTF_8)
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
        val input = "natbeam-pair-key-v2|\${roomCode.trim().uppercase()}|\${encodeBase64Url(sharedX32)}|\${sorted[0]}|\${sorted[1]}"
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
        val input = "natbeam-wt-discovery-v1:\${roomCode.trim().uppercase()}".toByteArray(Charsets.UTF_8)
        return MessageDigest.getInstance("SHA-1").digest(input).copyOf(20)
    }

    /**
     * Derives an unlinkable 12-hex LAN discovery tag using HMAC-SHA256 keyed with the room key.
     * Prevents observers on shared Wi-Fi from guessing room codes or correlating rooms.
     */
    fun deriveLanServiceTag(roomCode: String, keyBytes: ByteArray): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(keyBytes, "HmacSHA256"))
        val digest = mac.doFinal("natbeam-lan-v2:\${roomCode.trim().uppercase()}".toByteArray(Charsets.UTF_8))
        return digest.take(6).joinToString("") { "%02x".format(it) }
    }

    fun toLatin1String(bytes: ByteArray): String = String(bytes, Charsets.ISO_8859_1)

    fun computePairwiseSasWords(roomCode: String, localPubB64u: String, remotePubB64u: String): List<String> {
        val sorted = listOf(localPubB64u, remotePubB64u).sorted()
        val input = "NATBeam-SAS-v2|\${roomCode.trim().uppercase()}|\${sorted[0]}|\${sorted[1]}"
            .toByteArray(Charsets.UTF_8)
        val digest = MessageDigest.getInstance("SHA-256").digest(input)
        return (0 until 4).map { idx -> SAS_WORDS[(digest[idx].toInt() and 0xFF) % SAS_WORDS.size] }
    }

    fun computeSasWords(roomCode: String, keyB64u: String): List<String> {
        val input = "NATBeam-SAS-v1:\${roomCode.trim().uppercase()}:$keyB64u".toByteArray(Charsets.UTF_8)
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
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/protocol/NatBeamProtocol.kt',
    category: 'core',
    summary: 'Room codes, binary chunk framing, adaptive 192KB/64KB chunks, NB1/NB2 deflate codec, tie-breaker, admission gate, tracker helpers',
    content: `package com.natbeam.app.protocol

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
        return if (cleaned.length == 8) "\${cleaned.substring(0, 4)}-\${cleaned.substring(4)}"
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
                if (uri.rawPath.endsWith("/")) uri.rawPath else "\${uri.rawPath}/"
            }
            val port = if (uri.port > 0) ":\${uri.port}" else ""
            "\${uri.scheme}://\${uri.host}$port$path"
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
        val hostPart = if (fp.isNotEmpty()) "&hf=\${java.net.URLEncoder.encode(fp, "UTF-8")}" else ""
        return "\${cleanBase}?room=\${normalizeRoomCode(roomCode)}#k=$keyB64u$hostPart"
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
                '\\\\', ';', ',', ':', '"' -> {
                    append('\\\\')
                    append(ch)
                }
                else -> append(ch)
            }
        }
    }

    fun buildWifiQrPayload(ssid: String, password: String): String =
        "WIFI:T:WPA;S:\${escapeWifiQrValue(ssid)};P:\${escapeWifiQrValue(password)};;"

    fun buildHotspotBrowserUrl(
        hostIp: String,
        httpPort: Int,
        roomCode: String,
        keyB64u: String,
        hostPubOrFpB64u: String? = null
    ): String {
        val fp = hostPubOrFpB64u?.takeIf { it.isNotBlank() }?.let { NatBeamCrypto.computeHostFingerprintB64u(it) }.orEmpty()
        val hostPart = if (fp.isNotEmpty()) "&hf=\${java.net.URLEncoder.encode(fp, "UTF-8")}" else ""
        return "http://$hostIp:$httpPort/?room=\${normalizeRoomCode(roomCode)}#k=$keyB64u$hostPart"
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
        val hostPart = if (fp.isNotEmpty()) "&hf=\${java.net.URLEncoder.encode(fp, "UTF-8")}" else ""
        return "natbeam-hs://join?s=$encS&p=$encP&ip=$hostIp&port=$tcpPort&room=\${normalizeRoomCode(roomCode)}#k=$keyB64u$hostPart"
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
            Regex("^172\\\\.(1[6-9]|2[0-9]|3[0-1])\\\\.").containsMatchIn(h)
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
        "natbeam-chunk-v2|$id|\${index and 0xFFFFFFFFL}".toByteArray(Charsets.UTF_8)

    fun canonicalHostPayload(
        kind: String,
        roomCode: String,
        hostPub: String,
        targetInstanceId: String,
        seq: Long,
        issuedAt: Long
    ): ByteArray =
        "natbeam-host-v2|$kind|\${normalizeRoomCode(roomCode)}|$hostPub|$targetInstanceId|$seq|$issuedAt"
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
        "natbeam-pair-v2|\${normalizeRoomCode(roomCode)}|$hostPub|$hostEcdhPub|$clientIdPub|$clientEcdhPub|$issuedAt"
            .toByteArray(Charsets.UTF_8)

    fun canonicalEcdhBindingPayload(
        roomCode: String,
        idPub: String,
        ecdhPub: String
    ): ByteArray =
        "natbeam-ecdh-v2|\${normalizeRoomCode(roomCode)}|$idPub|$ecdhPub"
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
        if (forceRaw) return "$kind:r:\${NatBeamCrypto.encodeBase64Url(raw)}"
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
            "$kind:z:\${NatBeamCrypto.encodeBase64Url(out.toByteArray())}"
        }.getOrElse {
            "$kind:r:\${NatBeamCrypto.encodeBase64Url(raw)}"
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
        val port = if (uri.port > 0 && uri.port != 443) ":\${uri.port}" else ""
        val path = uri.rawPath.orEmpty().trimEnd('/')
        val query = uri.rawQuery?.let { "?$it" } ?: ""
        "wss://$host$port$path$query"
    }.getOrNull()

    fun isValidTurnUrl(raw: String): Boolean {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return true
        return Regex("^turns?:[^/\\\\s]+(:\\\\d+)?(\\\\?.*)?$", RegexOption.IGNORE_CASE).matches(trimmed)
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
        name.replace(Regex("[\\\\\\\\/:*?\\"<>|\\\\u0000-\\\\u001f]"), "_")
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
        return if (idx == 0) "\${value.toInt()} B"
        else if (value >= 100.0) "%.0f %s".format(value, units[idx])
        else "%.1f %s".format(value, units[idx])
    }

    fun formatSpeed(bytesPerSec: Long): String =
        if (bytesPerSec <= 0L) "0 B/s" else "\${formatBytes(bytesPerSec)}/s"

    fun formatEta(remainingBytes: Long, bytesPerSec: Long): String {
        if (bytesPerSec <= 0L || remainingBytes <= 0L) return "—"
        val sec = (remainingBytes + bytesPerSec - 1) / bytesPerSec
        return when {
            sec < 60 -> "\${sec}s"
            sec < 3600 -> "\${sec / 60}m \${sec % 60}s"
            else -> "\${sec / 3600}h \${(sec % 3600) / 60}m"
        }
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/storage/SecureSettingsStore.kt',
    category: 'core',
    summary: 'EncryptedSharedPreferences store for TURN credentials, custom trackers, base URL, device name, Wi-Fi Direct, and feed cache',
    content: `package com.natbeam.app.storage

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.natbeam.app.model.AppSettings
import com.natbeam.app.model.TurnSettings
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.natbeam.app.protocol.NatBeamProtocol
import org.json.JSONArray
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Stores non-secret preferences normally and encrypts credentials/identity material
 * with a non-exportable Android Keystore AES-256-GCM key. If Keystore operations fail,
 * secret persistence fails closed rather than writing private keys in plaintext.
 */
class SecureSettingsStore(context: Context) {
    private val appContext = context.applicationContext
    // Retain the existing preference stores so upgrades preserve settings and identity records.
    // Secrets are additionally wrapped with a dedicated Android Keystore key below, so a
    // failure of EncryptedSharedPreferences cannot turn private-key writes into plaintext.
    private val prefs: SharedPreferences = runCatching {
        val masterKey = MasterKey.Builder(appContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            appContext,
            "natbeam_secure_prefs",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }.getOrElse {
        appContext.getSharedPreferences("natbeam_fallback_prefs", Context.MODE_PRIVATE)
    }

    private companion object {
        const val KEY_ALIAS = "com.natbeam.settings.wrap.v1"
        const val SECRET_PREFIX = "ks1:"
        const val GCM_IV_BYTES = 12
        const val GCM_TAG_BITS = 128
    }

    private fun getOrCreateWrappingKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val builder = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            builder.setUnlockedDeviceRequired(false)
        }
        generator.init(builder.build())
        return generator.generateKey()
    }

    private fun protectSecret(value: String, purpose: String): String {
        val key = getOrCreateWrappingKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD("NATBeam-Settings-v1:$purpose".toByteArray(StandardCharsets.UTF_8))
        val encrypted = cipher.doFinal(value.toByteArray(StandardCharsets.UTF_8))
        val iv = cipher.iv
        require(iv.size == GCM_IV_BYTES) { "Unexpected Android Keystore GCM IV size" }
        val packed = ByteBuffer.allocate(iv.size + encrypted.size).put(iv).put(encrypted).array()
        return SECRET_PREFIX + Base64.encodeToString(packed, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    private fun unprotectSecret(value: String, purpose: String): String? {
        if (!value.startsWith(SECRET_PREFIX)) return null
        return runCatching {
            val packed = Base64.decode(value.removePrefix(SECRET_PREFIX), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
            require(packed.size > GCM_IV_BYTES + 16) { "Protected preference is truncated" }
            val iv = packed.copyOfRange(0, GCM_IV_BYTES)
            val ciphertext = packed.copyOfRange(GCM_IV_BYTES, packed.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateWrappingKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.updateAAD("NATBeam-Settings-v1:$purpose".toByteArray(StandardCharsets.UTF_8))
            String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8)
        }.getOrNull()
    }

    /** Migrates a legacy plaintext value only after Keystore encryption succeeds. */
    private fun readSecret(key: String, purpose: String): String {
        val stored = prefs.getString(key, null) ?: return ""
        if (stored.startsWith(SECRET_PREFIX)) return unprotectSecret(stored, purpose).orEmpty()
        if (stored.isBlank()) return ""
        val protected = runCatching { protectSecret(stored, purpose) }.getOrNull() ?: return ""
        if (!prefs.edit().putString(key, protected).commit()) {
            // Fail closed without crashing startup or retaining a usable plaintext secret.
            runCatching { prefs.edit().remove(key).commit() }
            return ""
        }
        return stored
    }

    private fun writeSecret(key: String, purpose: String, value: String) {
        val protected = if (value.isEmpty()) "" else protectSecret(value, purpose)
        check(prefs.edit().putString(key, protected).commit()) { "Could not persist protected setting: $key" }
    }

    fun loadSettings(): AppSettings {
        val defaultName = Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android Phone"
        val customJson = prefs.getString("custom_trackers", "[]") ?: "[]"
        val custom = runCatching {
            val arr = JSONArray(customJson)
            (0 until arr.length()).mapNotNull { NatBeamProtocol.canonicalizeWss(arr.getString(it)) }
        }.getOrDefault(emptyList())

        return AppSettings(
            webBaseUrl = NatBeamProtocol.normalizeWebBaseUrl(
                prefs.getString("web_base_url", NatBeamProtocol.DEFAULT_WEB_BASE_URL)
                    ?: NatBeamProtocol.DEFAULT_WEB_BASE_URL
            ),
            deviceName = prefs.getString("device_name", defaultName)?.take(40) ?: defaultName,
            customTrackers = custom,
            turn = TurnSettings(
                enabled = prefs.getBoolean("turn_enabled", false),
                url = prefs.getString("turn_url", "") ?: "",
                username = readSecret("turn_user", "turn_user"),
                credential = readSecret("turn_pass", "turn_pass")
            ),
            autoAccept = prefs.getBoolean("auto_accept", false),
            preferredHotspotSsid = prefs.getString("hs_ssid", "NATBeam-Hotspot")
                ?.takeIf { it.isNotBlank() }?.take(32) ?: "NATBeam-Hotspot",
            preferredHotspotPassword = readSecret("hs_password", "hs_password").take(63)
        )
    }

    fun saveSettings(settings: AppSettings) {
        val arr = JSONArray()
        settings.customTrackers.mapNotNull { NatBeamProtocol.canonicalizeWss(it) }.forEach { arr.put(it) }
        check(prefs.edit()
            .putString("web_base_url", NatBeamProtocol.normalizeWebBaseUrl(settings.webBaseUrl))
            .putString("device_name", settings.deviceName.trim().take(40))
            .putString("custom_trackers", arr.toString())
            .putBoolean("turn_enabled", settings.turn.enabled)
            .putString("turn_url", settings.turn.url.trim())
            .putBoolean("auto_accept", settings.autoAccept)
            .putString("hs_ssid", settings.preferredHotspotSsid.trim().take(32).ifEmpty { "NATBeam-Hotspot" })
            .commit()) { "Could not persist NATBeam settings" }
        writeSecret("turn_user", "turn_user", settings.turn.username.trim())
        writeSecret("turn_pass", "turn_pass", settings.turn.credential)
        writeSecret("hs_password", "hs_password", settings.preferredHotspotPassword.take(63))
    }

    fun loadCachedFeed(): Pair<List<String>, Long> {
        val ts = prefs.getLong("feed_ts", 0L)
        val raw = prefs.getString("feed_urls", "[]") ?: "[]"
        val urls = runCatching {
            val arr = JSONArray(raw)
            (0 until arr.length()).mapNotNull { NatBeamProtocol.canonicalizeWss(arr.getString(it)) }
        }.getOrDefault(emptyList())
        return urls to ts
    }

    fun saveCachedFeed(urls: List<String>, timestamp: Long) {
        val arr = JSONArray()
        urls.forEach { arr.put(it) }
        prefs.edit().putLong("feed_ts", timestamp).putString("feed_urls", arr.toString()).apply()
    }

    fun clearFeedCache() {
        prefs.edit().remove("feed_ts").remove("feed_urls").apply()
    }

    data class PersistedHostIdentity(
        val room: String,
        val pubB64u: String,
        val privPkcs8B64u: String,
        val seq: Long
    )

    fun saveHostIdentity(room: String, pubB64u: String, privPkcs8B64u: String, seq: Long) {
        val protectedPrivate = protectSecret(privPkcs8B64u, "host_identity_private_key")
        check(prefs.edit()
            .putString("host_id_room", room.trim().uppercase())
            .putString("host_id_pub", pubB64u)
            .putString("host_id_priv", protectedPrivate)
            .putLong("host_id_seq", seq)
            .commit()) { "Could not persist protected host identity" }
    }

    fun loadHostIdentity(room: String): PersistedHostIdentity? {
        val savedRoom = prefs.getString("host_id_room", "")?.trim()?.uppercase().orEmpty()
        if (savedRoom.isEmpty() || savedRoom != room.trim().uppercase()) return null
        val pub = prefs.getString("host_id_pub", "").orEmpty()
        val storedPrivate = prefs.getString("host_id_priv", "").orEmpty()
        if (pub.isEmpty() || storedPrivate.isEmpty()) return null
        val privateKey = if (storedPrivate.startsWith(SECRET_PREFIX)) {
            unprotectSecret(storedPrivate, "host_identity_private_key") ?: return null
        } else {
            // Legacy data was stored in plaintext. Migrate only if it can be encrypted
            // successfully; otherwise refuse to load it and never perpetuate plaintext.
            val encrypted = runCatching { protectSecret(storedPrivate, "host_identity_private_key") }.getOrNull()
                ?: return null
            if (!prefs.edit().putString("host_id_priv", encrypted).commit()) return null
            storedPrivate
        }
        return PersistedHostIdentity(savedRoom, pub, privateKey, prefs.getLong("host_id_seq", 0L))
    }

    fun clearHostIdentity() {
        prefs.edit()
            .remove("host_id_room")
            .remove("host_id_pub")
            .remove("host_id_priv")
            .remove("host_id_seq")
            .apply()
    }
}
`,
  },
  {
    path: 'app/src/main/java/com/natbeam/app/storage/TempTransferStorage.kt',
    category: 'core',
    summary: 'Private cacheDir RandomAccessFile streaming, SHA-256 verify, atomic MediaStore export returning saved Uri for Open action',
    content: `package com.natbeam.app.storage

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import com.natbeam.app.crypto.NatBeamCrypto
import com.natbeam.app.crypto.NatBeamCrypto.toHex
import java.io.File
import java.io.FileInputStream
import java.io.RandomAccessFile

class TempTransferStorage(private val context: Context) {
    private val tempDir: File = File(context.cacheDir, "natbeam_tmp").apply { mkdirs() }

    fun cleanupStaleFiles() {
        tempDir.listFiles()?.forEach { file -> runCatching { file.delete() } }
    }

    private fun safeId(transferId: String): String =
        transferId.replace(Regex("[^A-Za-z0-9_-]"), "_").take(80).ifEmpty { "xfer" }

    fun createOrOpenTempFile(transferId: String): File = File(tempDir, "\${safeId(transferId)}.part")

    fun deleteTempFile(transferId: String) {
        runCatching {
            val file = File(tempDir, "\${safeId(transferId)}.part")
            if (file.exists()) file.delete()
        }
    }

    fun writeChunkAtOffset(file: File, offset: Long, data: ByteArray) {
        RandomAccessFile(file, "rw").use { raf ->
            raf.seek(offset)
            raf.write(data)
        }
    }

    fun verifySha256(file: File, expectedSha256: String): Boolean {
        if (!file.exists()) return false
        if (expectedSha256.isBlank()) return true
        val digest = NatBeamCrypto.newSha256()
        FileInputStream(file).use { input ->
            val buf = ByteArray(128 * 1024)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return NatBeamCrypto.constantTimeEqualsHex(digest.digest().toHex(), expectedSha256)
    }

    /**
     * Verifies SHA-256 and atomically exports the temp file into Downloads/NATBeam/ via MediaStore.
     * Returns the saved content Uri on success, or null if verification/export failed.
     * Always deletes the temporary cache file before returning.
     */
    fun verifyAndExportAtomically(
        transferId: String,
        displayName: String,
        mimeType: String,
        expectedSha256: String
    ): Uri? {
        val tempFile = createOrOpenTempFile(transferId)
        if (!tempFile.exists()) return null

        if (!verifySha256(tempFile, expectedSha256)) {
            deleteTempFile(transferId)
            return null
        }

        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, displayName)
            put(MediaStore.MediaColumns.MIME_TYPE, mimeType.ifBlank { "application/octet-stream" })
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.MediaColumns.RELATIVE_PATH, "\${Environment.DIRECTORY_DOWNLOADS}/NATBeam")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
        }

        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: run {
            deleteTempFile(transferId)
            return null
        }

        return try {
            resolver.openOutputStream(uri)?.use { out ->
                FileInputStream(tempFile).use { input ->
                    val buffer = ByteArray(128 * 1024)
                    while (true) {
                        val n = input.read(buffer)
                        if (n <= 0) break
                        out.write(buffer, 0, n)
                    }
                    out.flush()
                }
            } ?: throw IllegalStateException("MediaStore output stream unavailable")

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val ready = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                resolver.update(uri, ready, null, null)
            }
            uri
        } catch (_: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            null
        } finally {
            deleteTempFile(transferId)
        }
    }
}
`,
  },
];
