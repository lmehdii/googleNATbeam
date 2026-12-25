package com.natbeam.app

import com.natbeam.app.crypto.NatBeamCrypto
import com.natbeam.app.model.TransportKind
import com.natbeam.app.protocol.NatBeamProtocol
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NatBeamProtocolTest {

    @Test
    fun roomCodesAndInviteUrlsAreValid() {
        val code = NatBeamProtocol.generateRoomCode()
        assertTrue(NatBeamProtocol.isValidRoomCode(code))
        val key = NatBeamCrypto.encodeBase64Url(NatBeamCrypto.generateRoomKeyBytes())
        val url = NatBeamProtocol.buildInviteUrl("https://lmehdi.netlify.app", code, key)
        assertTrue(url.startsWith("https://lmehdi.netlify.app/?room=$code#k=$key"))
        val parsed = NatBeamProtocol.parseInviteInput(url)
        assertNotNull(parsed)
        assertEquals(code, parsed?.room)
        assertEquals(key, parsed?.key)
    }

    @Test
    fun aesGcmAndWtEnvelopeRoundTrip() {
        val key = NatBeamCrypto.generateRoomKeyBytes()
        val iv = NatBeamCrypto.randomIv()
        val msg = "NATBeam end-to-end payload".toByteArray(Charsets.UTF_8)
        val ct = NatBeamCrypto.encryptAesGcm(key, iv, msg)
        assertArrayEquals(msg, NatBeamCrypto.decryptAesGcm(key, iv, ct))

        val env = NatBeamCrypto.encryptControlEnvelope(
            key,
            JSONObject().put("kind", "note").put("id", "n1").put("senderName", "Android").put("text", "hi").put("sentAt", 1L)
        )
        assertTrue(env.contains("\"_wt\""))
        val decoded = NatBeamCrypto.decryptControlEnvelope(key, env)
        assertNotNull(decoded)
        assertEquals("note", decoded?.optString("kind"))
        assertEquals("hi", decoded?.optString("text"))
    }

    @Test
    fun binaryAndLanChunkFramingRoundTrip() {
        val key = NatBeamCrypto.generateRoomKeyBytes()
        val iv = NatBeamCrypto.randomIv()
        val plain = "chunk-bytes-0123456789".toByteArray(Charsets.UTF_8)
        val ct = NatBeamCrypto.encryptAesGcm(key, iv, plain)
        val frame = NatBeamProtocol.packChunk("xfer42", 7L, iv, ct)
        val unpacked = NatBeamProtocol.unpackChunk(frame)
        assertEquals("xfer42", unpacked.id)
        assertEquals(7L, unpacked.index)
        assertArrayEquals(plain, NatBeamCrypto.decryptAesGcm(key, unpacked.iv, unpacked.ct))

        val lanFrame = NatBeamProtocol.packPlainLanChunk("lan9", 12L, plain)
        val lanUnpacked = NatBeamProtocol.unpackPlainLanChunk(lanFrame)
        assertEquals("lan9", lanUnpacked.id)
        assertEquals(12L, lanUnpacked.index)
        assertArrayEquals(plain, lanUnpacked.data)
    }

    @Test
    fun chunkSizingAndNegotiationMatchBrowser() {
        assertEquals(65280, NatBeamProtocol.computeChunkSize(65536))
        assertEquals(65280, NatBeamProtocol.computeChunkSize(0))
        assertEquals(196608, NatBeamProtocol.computeChunkSize(262144))
        assertEquals(3L, NatBeamProtocol.computeTotalChunks(150_000L, 65280))
        assertEquals(0L, NatBeamProtocol.computeTotalChunks(0L, 65280))
        assertEquals(196608, NatBeamProtocol.inferChunkSize(196608, 500_000L, 3L))
        assertEquals(65280, NatBeamProtocol.inferChunkSize(0, 150_000L, 3L))
        assertEquals(196608, NatBeamProtocol.inferChunkSize(0, 500_000L, 3L))
    }

    @Test
    fun directHandshakeDeflateCodecRoundTrip() {
        val sdp = "v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\ns=-\r\n"
        val offerToken = NatBeamProtocol.encodeDirectSignal("NB1", sdp)
        assertTrue(offerToken.startsWith("NB1:z:"))
        val decoded = NatBeamProtocol.decodeDirectSignal(offerToken)
        assertNotNull(decoded)
        assertEquals("NB1", decoded?.first)
        assertEquals(sdp, decoded?.second)
    }

    @Test
    fun hostTieBreakerAndAdmissionGateAreStrict() {
        assertTrue(NatBeamProtocol.resolveHostWins(true, 100L, "bbb", true, 200L, "aaa"))
        assertFalse(NatBeamProtocol.resolveHostWins(true, 200L, "bbb", true, 100L, "aaa"))
        assertTrue(NatBeamProtocol.resolveHostWins(true, 100L, "aaa", true, 100L, "bbb"))

        assertTrue(NatBeamProtocol.canProcessControl(false, false, "hello"))
        assertFalse(NatBeamProtocol.canProcessControl(true, false, "file:offer"))
        assertFalse(NatBeamProtocol.canProcessControl(true, false, "note"))
        assertFalse(NatBeamProtocol.canProcessBinary(true, false))
        assertTrue(NatBeamProtocol.canProcessBinary(true, true))
    }

    @Test
    fun trackerTurnSanitizeAndFormatHelpersWork() {
        assertEquals("wss://tracker.openwebtorrent.com", NatBeamProtocol.canonicalizeWss("WSS://tracker.openwebtorrent.com:443/"))
        assertNull(NatBeamProtocol.canonicalizeWss("ws://insecure.example"))
        assertTrue(NatBeamProtocol.isValidTurnUrl("turns:turn.example.com:5349"))
        assertTrue(NatBeamProtocol.isValidTurnUrl(""))
        assertFalse(NatBeamProtocol.isValidTurnUrl("http://not-turn.example"))
        assertEquals("Local Wi-Fi (Direct TCP)", NatBeamProtocol.pathLabel("host", TransportKind.DIRECT_LAN))
        assertEquals("Offline Hotspot (Browser WS)", NatBeamProtocol.pathLabel("host", TransportKind.HOTSPOT_WS))
        assertEquals("Relay (TURN)", NatBeamProtocol.pathLabel("relay", TransportKind.WEBRTC))
        assertEquals("report_2026_.pdf", NatBeamProtocol.sanitizeFileName("report/2026?.pdf"))
        assertEquals("1.5 KB", NatBeamProtocol.formatBytes(1536L))
        assertEquals("1m 5s", NatBeamProtocol.formatEta(65_000L, 1_000L))
    }

    @Test
    fun hotspotQrAndHmacLanTagWork() {
        val wifiQr = NatBeamProtocol.buildWifiQrPayload("My;Hot:Spot", "pa,ss\"1")
        assertEquals("WIFI:T:WPA;S:My\\;Hot\\:Spot;P:pa\\,ss\\\"1;;", wifiQr)

        val key = NatBeamCrypto.encodeBase64Url(NatBeamCrypto.generateRoomKeyBytes())
        val browserUrl = NatBeamProtocol.buildHotspotBrowserUrl("192.168.43.1", 45457, "ABCD-2345", key)
        assertEquals("http://192.168.43.1:45457/?room=ABCD-2345#k=$key", browserUrl)
        assertTrue(NatBeamProtocol.isPrivateLanHost("192.168.43.1"))
        assertTrue(NatBeamProtocol.isPrivateLanHost("10.0.0.5"))
        assertFalse(NatBeamProtocol.isPrivateLanHost("8.8.8.8"))

        val appQr = NatBeamProtocol.buildHotspotAppQrPayload("DIRECT-NB", "secret123", "192.168.43.1", 45455, "ABCD-2345", key)
        val parsed = NatBeamProtocol.parseHotspotAppQr(appQr)
        assertNotNull(parsed)
        assertEquals("DIRECT-NB", parsed?.ssid)
        assertEquals("secret123", parsed?.password)
        assertEquals("192.168.43.1", parsed?.hostIp)
        assertEquals(45455, parsed?.tcpPort)
        assertEquals("ABCD-2345", parsed?.room)
        assertEquals(key, parsed?.key)

        val k1 = NatBeamCrypto.generateRoomKeyBytes()
        val k2 = NatBeamCrypto.generateRoomKeyBytes()
        val t1 = NatBeamCrypto.deriveLanServiceTag("ABCD-2345", k1)
        val t2 = NatBeamCrypto.deriveLanServiceTag("ABCD-2345", k2)
        assertEquals(12, t1.length)
        assertFalse(t1 == t2)
    }

    @Test
    fun v2CryptoAadEcdsaEcdhPairwiseSasAndDirectSignalExtras() {
        // Guest-guest tie-breaker must NEVER promote a guest to host
        assertFalse(NatBeamProtocol.resolveHostWins(false, 100L, "aaa", false, 200L, "bbb"))
        assertFalse(NatBeamProtocol.resolveHostWins(false, 200L, "bbb", false, 100L, "aaa"))

        // AES-GCM chunk AAD rejects wrong index or wrong transfer ID
        val key = NatBeamCrypto.generateRoomKeyBytes()
        val iv = NatBeamCrypto.randomIv()
        val plain = "aad-bound-chunk".toByteArray(Charsets.UTF_8)
        val aadGood = NatBeamProtocol.chunkAadBytes("xfer-1", 3L)
        val ct = NatBeamCrypto.encryptAesGcm(key, iv, plain, aadGood)
        assertArrayEquals(plain, NatBeamCrypto.decryptAesGcm(key, iv, ct, aadGood))
        val wrongIdx = runCatching { NatBeamCrypto.decryptAesGcm(key, iv, ct, NatBeamProtocol.chunkAadBytes("xfer-1", 4L)) }
        val wrongId = runCatching { NatBeamCrypto.decryptAesGcm(key, iv, ct, NatBeamProtocol.chunkAadBytes("xfer-2", 3L)) }
        assertTrue(wrongIdx.isFailure)
        assertTrue(wrongId.isFailure)

        // ECDSA P-256 sign/verify over canonical host payload
        val hostKp = NatBeamCrypto.generateP256KeyPair()
        val otherKp = NatBeamCrypto.generateP256KeyPair()
        val hostPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(hostKp.public)
        val otherPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(otherKp.public)
        val payload = NatBeamProtocol.canonicalHostPayload("host:approved", "ABCD-2345", hostPub, "guest-1", 1L, 1700000000000L)
        val sig = NatBeamCrypto.signP256B64u(hostKp.private, payload)
        assertTrue(NatBeamCrypto.verifyP256B64u(hostPub, payload, sig))
        assertFalse(NatBeamCrypto.verifyP256B64u(otherPub, payload, sig))
        val wrongTarget = NatBeamProtocol.canonicalHostPayload("host:approved", "ABCD-2345", hostPub, "guest-2", 1L, 1700000000000L)
        assertFalse(NatBeamCrypto.verifyP256B64u(hostPub, wrongTarget, sig))

        // ECDH shared secret symmetry & derived per-session key
        val hostEph = NatBeamCrypto.generateP256KeyPair()
        val guestEph = NatBeamCrypto.generateP256KeyPair()
        val hostEphPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(hostEph.public)
        val guestEphPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(guestEph.public)
        val s1 = NatBeamCrypto.ecdhSharedX32(hostEph.private, guestEphPub)
        val s2 = NatBeamCrypto.ecdhSharedX32(guestEph.private, hostEphPub)
        assertArrayEquals(s1, s2)
        val kA = NatBeamCrypto.derivePairSessionKey("ABCD-2345", s1, hostEphPub, guestEphPub)
        val kB = NatBeamCrypto.derivePairSessionKey("ABCD-2345", s2, guestEphPub, hostEphPub)
        assertArrayEquals(kA, kB)

        // Pairwise SAS symmetry & uniqueness
        val sas1 = NatBeamCrypto.computePairwiseSasWords("ABCD-2345", hostPub, otherPub)
        val sas2 = NatBeamCrypto.computePairwiseSasWords("ABCD-2345", otherPub, hostPub)
        assertEquals(sas1, sas2)
        assertEquals(4, sas1.size)

        // NB1 carries room, key, and hostPub; invite URL carries compact #hf= (legacy #h= still parses)
        val keyB64u = NatBeamCrypto.encodeBase64Url(key)
        val nb1 = NatBeamProtocol.encodeDirectSignal("NB1", "v=0\r\ns=-\r\n", room = "ABCD-2345", key = keyB64u, hostPub = hostPub)
        val decoded = NatBeamProtocol.decodeDirectSignalDetails(nb1)
        assertNotNull(decoded)
        assertEquals("ABCD-2345", decoded?.room)
        assertEquals(keyB64u, decoded?.key)
        assertEquals(hostPub, decoded?.hostPub)
        val expectedFp = NatBeamCrypto.computeHostFingerprintB64u(hostPub)
        val invite = NatBeamProtocol.buildInviteUrl("https://lmehdi.netlify.app", "ABCD-2345", keyB64u, hostPub)
        assertTrue(invite.contains("&hf="))
        val parsedInvite = NatBeamProtocol.parseInviteInput(invite)
        assertNull(parsedInvite?.hostPub)
        assertEquals(expectedFp, parsedInvite?.hostFp)
        val legacyInvite = "https://lmehdi.netlify.app/?room=ABCD-2345#k=$keyB64u&h=${java.net.URLEncoder.encode(hostPub, "UTF-8")}"
        val parsedLegacy = NatBeamProtocol.parseInviteInput(legacyInvite)
        assertEquals(hostPub, parsedLegacy?.hostPub)
        assertEquals(expectedFp, parsedLegacy?.hostFp)

        // Deterministic duplicate-peer tie-breaker matches Web protocol exactly
        assertTrue(
            NatBeamProtocol.shouldReplaceDuplicatePeer(
                existingApproved = false, existingIsDirect = false, existingInitiatorId = "ph-bbb", existingOfferId = "o2",
                incomingApproved = false, incomingIsDirect = false, incomingInitiatorId = "pc-aaa", incomingOfferId = "o1"
            )
        )
        assertFalse(
            NatBeamProtocol.shouldReplaceDuplicatePeer(
                existingApproved = false, existingIsDirect = false, existingInitiatorId = "pc-aaa", existingOfferId = "o1",
                incomingApproved = false, incomingIsDirect = false, incomingInitiatorId = "ph-bbb", incomingOfferId = "o2"
            )
        )
        assertFalse(
            NatBeamProtocol.shouldReplaceDuplicatePeer(
                existingApproved = true, existingIsDirect = false, existingInitiatorId = "ph-bbb", existingOfferId = "o9",
                incomingApproved = false, incomingIsDirect = true, incomingInitiatorId = "pc-aaa", incomingOfferId = "o0"
            )
        )
        assertTrue(
            NatBeamProtocol.shouldReplaceDuplicatePeer(
                existingApproved = false, existingIsDirect = false, existingInitiatorId = "pc-aaa", existingOfferId = "o9",
                incomingApproved = false, incomingIsDirect = false, incomingInitiatorId = "pc-aaa", incomingOfferId = "o2"
            )
        )
    }
}
