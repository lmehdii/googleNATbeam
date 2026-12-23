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
}
