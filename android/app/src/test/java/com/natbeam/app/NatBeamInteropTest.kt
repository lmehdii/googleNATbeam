package com.natbeam.app

import com.natbeam.app.crypto.NatBeamCrypto
import com.natbeam.app.protocol.NatBeamProtocol
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Verifies byte-for-byte wire compatibility against real WebCrypto AES-256-GCM fixtures
 * generated directly by the browser implementation (src/core/protocol.ts).
 */
class NatBeamInteropTest {
    companion object {
        private const val TEST_KEY_B64U = "DRQbIikwNz5FTFNaYWhvdn2Ei5KZoKeutbzDytHY3-Y"
        private const val HELLO_ENV = "{\"_wt\":{\"iv\":\"AQQHCg0QExYZHB8i\",\"ct\":\"WqF41_4hdMva_4VCQ-NxUv4T4kb9HBsmHxxskNRVVGeNLYL0r3oj9o_1RVYH5B9Oe-BsfAh3S91Crzbb6uhN-ruTwTZKZV5_ETBJkxYt60rI6Z86DrELMcZGF1Frbdmcf8mNxYns06zHjT0juI8lJP4lH2ITvglOc_J6Vyu5SQ4c-xAPVwunjT2igd7meKwRkIYC7c07JH1IHd3riZSxXzxhpzu180lN2UWtpYjdWNQ\"}}"
        private const val APPROVED_ENV = "{\"_wt\":{\"iv\":\"Cw4RFBcaHSAjJiks\",\"ct\":\"vbFS8P_Ot2_58P9khbhDAhkaEaT_I9r7OsdaU6Erir0D1B6VuZcID9Yfe1wUGS9vKLZY8Wm5ualGeRhNVZvbFvv6uRmrk_kM_m53ANZEpL_btfZ5GKOmxr5a14BFfGo7d7EKr9WAiB1qmO3LweBgHSr4QmE\"}}"
        private const val NOTE_ENV = "{\"_wt\":{\"iv\":\"FRgbHiEkJyotMDM2\",\"ct\":\"QdbHXQT7aR9iiRGUbSHQectcMALzoHl85t_ngMokWuI1Uml6J_o5kMTMlt-OAsxwzMqytZAVxpSttddWPLAaimNrm0fQXv-tlYIpCeLTHhHvBl0WkBU-gD9vzsaJSwWjPoe2_Dz9ajWI3DySDNNiiwISiPfn_4tQyQ\"}}"
        private const val OFFER_ENV = "{\"_wt\":{\"iv\":\"HyIlKCsuMTQ3Oj1A\",\"ct\":\"ZC1bgx__bQq_Jrk2os9ZnT7KRdGXfo0Iu2mLMG2aY0RxvqzwrHTYcaJov3QatDc57fmoqvunA2GHPJWL4IGgw1oKTo7krfoxTDw8xrMIdDagZHRdxw4CH8dYpqbRZ6x0lgq3BGteslFFdDmXdZOmsr8edVZcRbHHUX3QckGLClnwnJN05FoBFtSwuvW-LZKVzxXOWpoX4G9dy8xUBfTx10WepoQ267JhQHIQ2f3HqHstK_u5JMbH\"}}"
        private const val DONE_ENV = "{\"_wt\":{\"iv\":\"KSwvMjU4Oz5BREdK\",\"ct\":\"275d1tXDeui_PXTplTsST5mpMMId71wjuIJBVtaVlwS91HHgmvTyAEpdsG4biAIOjUGqEXshKw60lXtm03i4_gry1bpsaRhokeDuXHpuONgC73dMbHFtbUTI0hU4hi3sfxdX__8h802r7rCxBlPfcE-1hYV8C4WAo5LqSon5LcG96TFXeAA\"}}"
        private const val VERIFIED_ENV = "{\"_wt\":{\"iv\":\"MzY5PD9CRUhLTlFU\",\"ct\":\"r0M4m2v4ftgECmCs_Jleq2QYlK25FXzeAigdewSAoo4YdI1f6Di9rSwOgIlkqJzhQ_5EBUDDVktQ-N-9ajn3cWKxzd19i2q8hhNOMYagfQfLfZPds4m2FAPLbujJeQ\"}}"
        private const val CHUNK_PACKET_B64U = "DnhmZXItaW50ZXJvcC0xAAAAAlpbXF1eX2BhYmNkZV1ieCGZ-oyRFgLLX-jTQeRNpgN8H6C3LicGky8NCod0n6oKfEgPjin_GbSLizGarUQmObeOzia6GqeEGbiplg"
    }

    @Test
    fun decryptsAllBrowserControlEnvelopesWithKindSchema() {
        val key = NatBeamCrypto.decodeBase64Url(TEST_KEY_B64U)

        val hello = NatBeamCrypto.decryptControlEnvelope(key, HELLO_ENV)
        assertNotNull(hello)
        assertEquals("hello", hello?.optString("kind"))
        assertEquals("Chrome PC", hello?.optString("name"))
        assertEquals("web-inst-001", hello?.optString("instanceId"))
        assertTrue(hello?.optBoolean("isHost") == true)

        val approved = NatBeamCrypto.decryptControlEnvelope(key, APPROVED_ENV)
        assertEquals("host:approved", approved?.optString("kind"))
        assertEquals("Chrome PC", approved?.optString("name"))

        val note = NatBeamCrypto.decryptControlEnvelope(key, NOTE_ENV)
        assertEquals("note", note?.optString("kind"))
        assertEquals("hello from browser", note?.optString("text"))
        assertEquals("Chrome PC", note?.optString("senderName"))

        val offer = NatBeamCrypto.decryptControlEnvelope(key, OFFER_ENV)
        assertEquals("file:offer", offer?.optString("kind"))
        assertEquals("xfer-interop-1", offer?.optString("id"))
        assertEquals(150_000L, offer?.optLong("size"))
        assertEquals(3L, offer?.optLong("totalChunks"))
        assertEquals(65280, offer?.optInt("chunkSize"))

        val done = NatBeamCrypto.decryptControlEnvelope(key, DONE_ENV)
        assertEquals("file:done", done?.optString("kind"))
        assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", done?.optString("sha256"))

        val verified = NatBeamCrypto.decryptControlEnvelope(key, VERIFIED_ENV)
        assertEquals("file:verified", verified?.optString("kind"))
        assertTrue(verified?.optBoolean("verified") == true)
        assertEquals("sha256", verified?.optString("mode"))
    }

    @Test
    fun unpacksAndDecryptsBrowserBinaryChunkPacket() {
        val key = NatBeamCrypto.decodeBase64Url(TEST_KEY_B64U)
        val packet = NatBeamCrypto.decodeBase64Url(CHUNK_PACKET_B64U)
        val unpacked = NatBeamProtocol.unpackChunk(packet)
        assertEquals("xfer-interop-1", unpacked.id)
        assertEquals(2L, unpacked.index)
        val plain = NatBeamCrypto.decryptAesGcm(key, unpacked.iv, unpacked.ct)
        assertEquals("NATBeam cross-platform binary chunk 0123456789!", String(plain, Charsets.UTF_8))
    }
}
