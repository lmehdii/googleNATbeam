package com.natbeam.app

import com.natbeam.app.crypto.NatBeamCrypto
import com.natbeam.app.protocol.NatBeamProtocol
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Verifies byte-for-byte wire compatibility against real WebCrypto AES-256-GCM + ECDSA P-256 fixtures
 * generated directly by the browser implementation (src/core/protocol.ts).
 */
class NatBeamInteropTest {
    companion object {
        private const val TEST_KEY_B64U = "DRQbIikwNz5FTFNaYWhvdn2Ei5KZoKeutbzDytHY3-Y"
        private const val HOST_PUB_B64U = "BK4F2aznO7oCOlf_Bui903TYTFsmNPAHSicJ_gjmnsWBl_F_uhuVTtgwRUZuYxHFvoVAx12DsFVCfUm8ONfLQe4"
        private const val GUEST_PUB_B64U = "BAiqogWGPboSNdk1AkrtkXSqg8o7i0QWpn6ccH9g3oaWZmJTp_JevFQjtf5T7eVpf40rPSwzHt1co_ea4gLKKTY"
        private const val HELLO_ENV = "{\"_wt\":{\"iv\":\"AQQHCg0QExYZHB8i\",\"ct\":\"WqF41_4hdMva_4VCQ-NxUv4T4kb9HBsmHxxskNRVVGeNLYL0r3oj9o_1RVYH5B9Oe-BsfAh3S91Crzbb6uhN-ruTwTZKZV5_ETBJkxYt60rI6Z86DrELMcZGF1Frbdmcf8mNxYns06zHjT0juI8lJP4lH2ITvglOc_J6Vyu5SQ4c-xAPVwunjT2igd7meKwRkIYC7c07JH1IHd3riZSxDlnlwkGrtf6cSs2BjZ2hUoA4vXJxlAGFSPfvSWvWaAALhLyK22kVdfObDT0ENPPRI_ylxydSZ6qLR58tUMybIRQ3lcHtH_IaEq5C9MPbmPQaR9ae9aLy2OR5TG6z78IwbMa_mUzfAb6ND2PVk7pSVHQ\"}}"
        private const val APPROVED_ENV = "{\"_wt\":{\"iv\":\"Cw4RFBcaHSAjJiks\",\"ct\":\"vbFS8P_Ot2_58P9khbhDAhkaEaT_I9r7OsdaU6Erir0D1B6VuZcID9Yfe1wUGS9vKLZY8Wm5ualGeRhNVZvbFvv6uRmrk_kM_m53ANZEpL_btfZ5GKOmxr5a14BFfGo7d7EK_t4ehIvJdS14GvkGx4gBZ7ona22pGkl3MEan8paDLPNsvw6PIL-XVWC0cIgFU1V7GRC159NBXT-DV9OOggD5SD8U4o-1kdulvKDF5mQ5ie_1PvDmhwUt9a0iUQhm-6nA7hJjzH3NUQrnxTrD_ojFhuRhEdu5n8eHJoz8FA2D-6m6jn-LK60WL5BI0f8WXWtT5NP7rr4G3iHLEy3nUXdWENuZjs13geWp-e1Ln22aOhtgicyr4K9Q1eBAsL6Dph1Kb2T8lXT51rKvW9DFDuEOFxeTV1CRrJ8d4hc4xysC1CPM5SuIKVtShdD74-X6MDADi8ejbWpq1N6Ko4G-fELi8Gw3DwWeePV9wy7s4GcsYfvM2nuUsMYp4txN0KTP2VCUzG3JGm8CF8NDvNmjChs\"}}"
        private const val NOTE_ENV = "{\"_wt\":{\"iv\":\"FRgbHiEkJyotMDM2\",\"ct\":\"QdbHXQT7aR9iiRGUbSHQectcMALzoHl85t-_zJJjW-grGz0qRbknkIiS0e6oEc54i9DAtdpLi42t7fM3JL5Qm2p_gEWMDvil2Yw0RvPSFA7tSA0Kgggvs2lh1oTbFUHSepW8_Tr9ajXFF1IDKqCd3QCMNzLnHFHYCx_0NzNuU5Qm\"}}"
        private const val OFFER_ENV = "{\"_wt\":{\"iv\":\"HyIlKCsuMTQ3Oj1A\",\"ct\":\"ZC1bgx__bQq_Jrk2os9ZnT7KRdGXfo0Iu2mLMG2aY0RxvqzwrHTYcaJov3QatDc57fmos_28EnzGJsuOq8OgnBEDQta7vvUwSTw82qFJPzasKytdlEECCNIbpbXVdOc32lawBi0O8F4MImneNorr6vwBXl8bHuyWSWXBckGcDVj_m4N161FIX8C_u-GsYtiTxBD5VpI8ozgO3MROdrChy02V4rEHh67UbzUgxrgLuhxyVdJAAsOoO9LnS6pjLtwwkYX4mlIvKA\"}}"
        private const val DONE_ENV = "{\"_wt\":{\"iv\":\"KSwvMjU4Oz5BREdK\",\"ct\":\"275d1tXDeui_PXTplTsST5mpMMId71wjuIJBVtaVlwS91HHgmvTyAEpdsG4biAIOjUGqEXshKw60lXtm03i4_gry1bpsaRhokeDuXHpuONgC73dMbHFtbUTI0hU4hi3sfxdX__8h802r7rCxBlPfcE-1hYV8C4WAo5LqSon5LcG96TFXeAA\"}}"
        private const val VERIFIED_ENV = "{\"_wt\":{\"iv\":\"MzY5PD9CRUhLTlFU\",\"ct\":\"r0M4m2v4ftgECmCs_Jleq2QYlK25FXzeAigdewSAoo4YdI1f6Di9rSwOgIlkqJzhQ_5EBUDDVktQ-N-9ajn3cWKxzd19i2q8hhNOMYagfQfLfZPds4m2FAPLbujJeQ\"}}"
        private const val CHUNK_PACKET_B64U = "DnhmZXItaW50ZXJvcC0xAAAAAlpbXF1eX2BhYmNkZV1ieCGZ-oyRFgLLX-jTQeRNpgN8H6C3LicGky8NCod0n6oKfEgPjin_GbSLizGaIyXw-QHH62FRoEh2vPcYPQ"
    }

    @Test
    fun decryptsAllBrowserControlEnvelopesAndVerifiesSignedHostApproval() {
        val key = NatBeamCrypto.decodeBase64Url(TEST_KEY_B64U)

        val hello = NatBeamCrypto.decryptControlEnvelope(key, HELLO_ENV)
        assertNotNull(hello)
        assertEquals("hello", hello?.optString("kind"))
        assertEquals("Chrome PC", hello?.optString("name"))
        assertEquals("web-inst-001", hello?.optString("instanceId"))
        assertEquals(HOST_PUB_B64U, hello?.optString("pub"))
        assertTrue(hello?.optBoolean("isHost") == true)

        val approved = NatBeamCrypto.decryptControlEnvelope(key, APPROVED_ENV)!!
        assertEquals("host:approved", approved.optString("kind"))
        assertEquals("Chrome PC", approved.optString("name"))
        val payload = NatBeamProtocol.canonicalHostPayload(
            "host:approved",
            approved.optString("room"),
            approved.optString("hostPub"),
            approved.optString("targetInstanceId"),
            approved.optLong("seq"),
            approved.optLong("issuedAt")
        )
        assertTrue(NatBeamCrypto.verifyP256B64u(HOST_PUB_B64U, payload, approved.optString("sig")))
        val forged = NatBeamProtocol.canonicalHostPayload("host:approved", "ABCD-2345", HOST_PUB_B64U, "other", 1L, approved.optLong("issuedAt"))
        assertFalse(NatBeamCrypto.verifyP256B64u(HOST_PUB_B64U, forged, approved.optString("sig")))

        val note = NatBeamCrypto.decryptControlEnvelope(key, NOTE_ENV)
        assertEquals("note", note?.optString("kind"))
        assertEquals("hello from browser", note?.optString("text"))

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

        val sas = NatBeamCrypto.computePairwiseSasWords("ABCD-2345", HOST_PUB_B64U, GUEST_PUB_B64U)
        assertEquals(listOf("ridge", "quartz", "sable", "meadow"), sas)
    }

    @Test
    fun unpacksAndDecryptsAadBoundBrowserBinaryChunkPacket() {
        val key = NatBeamCrypto.decodeBase64Url(TEST_KEY_B64U)
        val packet = NatBeamCrypto.decodeBase64Url(CHUNK_PACKET_B64U)
        val unpacked = NatBeamProtocol.unpackChunk(packet)
        assertEquals("xfer-interop-1", unpacked.id)
        assertEquals(2L, unpacked.index)
        val aad = NatBeamProtocol.chunkAadBytes(unpacked.id, unpacked.index)
        val plain = NatBeamCrypto.decryptAesGcm(key, unpacked.iv, unpacked.ct, aad)
        assertEquals("NATBeam cross-platform binary chunk 0123456789!", String(plain, Charsets.UTF_8))

        val tampered = runCatching {
            NatBeamCrypto.decryptAesGcm(key, unpacked.iv, unpacked.ct, NatBeamProtocol.chunkAadBytes(unpacked.id, 99L))
        }
        assertTrue(tampered.isFailure)
    }
    @Test
    fun v3RejectsEndpointsWithTheSameIdentity() {
        val ecdh = NatBeamCrypto.generateP256KeyPair()
        val ecdhPub = NatBeamCrypto.encodeUncompressedP256PublicKeyB64u(ecdh.public)
        val result = runCatching {
            NatBeamCrypto.derivePairSessionKeysV3(
                "ABCD-2345", ByteArray(32), "same-identity", "same-identity",
                ecdhPub, ecdhPub, "nonce-a", "nonce-b"
            )
        }
        assertTrue(result.isFailure)
        assertTrue(result.exceptionOrNull()?.message?.contains("Self-pairing") == true)
    }

    @Test
    fun v3HkdfMatchesCrossPlatformFixedProtocolVector() {
        val shared = ByteArray(32) { it.toByte() }
        val keys = NatBeamCrypto.derivePairSessionKeysV3(
            "ABCD-2345", shared, "A-Identity", "B-Identity", "A-ECDH", "B-ECDH", "AAA", "BBB"
        )
        assertEquals("OQ2lCFya6O86Wqyx6N5Vy02sLUfWvrH-BYKar-xR1Xk", NatBeamCrypto.encodeBase64Url(keys.sendControlKey))
        assertEquals("XGojtC5G6twZ-Z08dgUmbFaRMRQ7FMfilK-AhP8tp5o", NatBeamCrypto.encodeBase64Url(keys.receiveControlKey))
        assertEquals("dmc7NM6PgHKqI9hgUJw83dc8hNaRjGDRqmnhHt22zY4", NatBeamCrypto.encodeBase64Url(keys.sendDataKey))
        assertEquals("yrk0DRBh__wZwvVV6fGeQVpXR-7Rjw4v1eSiLqZ52O0", NatBeamCrypto.encodeBase64Url(keys.receiveDataKey))
        assertEquals("yNcnPNfjlEEfTnoFLNHh4YaWfN09Y2J6nbaXh_cdZUA", keys.transcriptHashB64u)
    }

}
