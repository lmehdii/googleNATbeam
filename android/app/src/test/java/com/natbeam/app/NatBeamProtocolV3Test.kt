package com.natbeam.app

import com.natbeam.app.crypto.NatBeamProtocolV3
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NatBeamProtocolV3Test {
    private fun hex(s: String): ByteArray =
        ByteArray(s.length / 2) { i -> s.substring(i * 2, i * 2 + 2).toInt(16).toByte() }

    private fun toHex(b: ByteArray): String = b.joinToString("") { "%02x".format(it) }

    private fun makePoint(fill: Int): ByteArray = ByteArray(65).apply {
        this[0] = 0x04
        for (i in 1 until 65) this[i] = fill.toByte()
    }

    @Test
    fun sasWordlistHas256UniqueEntries() {
        assertEquals(256, NatBeamProtocolV3.SAS_WORDS_256.size)
        assertEquals(256, NatBeamProtocolV3.SAS_WORDS_256.toSet().size)
    }

    @Test
    fun matchesRfc4231AndRfc5869Vectors() {
        val mac = NatBeamProtocolV3.hmacSha256(
            "Jefe".toByteArray(Charsets.UTF_8),
            "what do ya want for nothing?".toByteArray(Charsets.UTF_8)
        )
        assertEquals("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843", toHex(mac))

        val okm1 = NatBeamProtocolV3.hkdfSha256(
            ByteArray(22) { 0x0b },
            hex("000102030405060708090a0b0c"),
            hex("f0f1f2f3f4f5f6f7f8f9"),
            42
        )
        assertEquals(
            "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
            toHex(okm1)
        )

        val okm3 = NatBeamProtocolV3.hkdfSha256(ByteArray(22) { 0x0b }, ByteArray(0), ByteArray(0), 42)
        assertEquals(
            "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8",
            toHex(okm3)
        )
    }

    @Test
    fun matchesSharedProtocolV3GoldenVectorsByteForByte() {
        val iNonce = hex("1111111111111111111111111111111111111111111111111111111111111111")
        val rNonce = hex("2222222222222222222222222222222222222222222222222222222222222222")
        val sharedX = hex("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        val roomKey = hex("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")

        val sid = NatBeamProtocolV3.computeSessionId("ABCD-2345", iNonce, rNonce)
        assertEquals("539fd896530101a474e23da24a54e6df", toHex(sid))

        val input = NatBeamProtocolV3.TranscriptInput(
            roomCode = "ABCD-2345",
            sessionId = sid,
            transport = "webrtc",
            initiatorInstanceId = "inst-alpha",
            responderInstanceId = "inst-beta",
            initiatorIdPub = makePoint(1),
            responderIdPub = makePoint(2),
            initiatorEcdhPub = makePoint(3),
            responderEcdhPub = makePoint(4),
            initiatorNonce = iNonce,
            responderNonce = rNonce,
            initiatorIsHost = false,
            responderIsHost = true,
            hasRoomKey = true
        )
        val tHash = NatBeamProtocolV3.computeTranscriptHash(input)
        assertEquals("a01da1e07575b5ba833a1e83cd4855376d430e3815c8b36e87e77d6ece044599", toHex(tHash))
        assertEquals(
            "000000134e41544265616d2d76332d7369672d696e697400000020a01da1e07575b5ba833a1e83cd4855376d430e3815c8b36e87e77d6ece044599",
            toHex(NatBeamProtocolV3.buildSignaturePayload(NatBeamProtocolV3.Role.INITIATOR, tHash))
        )
        assertEquals(
            "000000134e41544265616d2d76332d7369672d7265737000000020a01da1e07575b5ba833a1e83cd4855376d430e3815c8b36e87e77d6ece044599",
            toHex(NatBeamProtocolV3.buildSignaturePayload(NatBeamProtocolV3.Role.RESPONDER, tHash))
        )

        val sch = NatBeamProtocolV3.deriveSessionKeySchedule(sharedX, tHash, roomKey)
        assertEquals("12a22a57ffd567a5d4332dd000ae2bf445e963da3d1ddcf8029f360c4d450ecf", toHex(sch.i2rCtrlKey))
        assertEquals("9fbfb2a1c2307c699d071aca81f2e8a2befa80f74f8c87bdf04430318a966c54", toHex(sch.r2iCtrlKey))
        assertEquals("26ad7d375dc044b5ef3455e20ed9a046cf9773763bee32d6231abd3adc103695", toHex(sch.i2rDataKey))
        assertEquals("99c3b191bf6ca429ad374ae0b0be497221e319b05ea44e3a7b8fb1db570fc1df", toHex(sch.r2iDataKey))
        assertEquals("7cd9a4e3", toHex(sch.i2rCtrlIvSalt))
        assertEquals("68722142", toHex(sch.r2iCtrlIvSalt))
        assertEquals("5b9410d7", toHex(sch.i2rDataIvSalt))
        assertEquals("9704895c", toHex(sch.r2iDataIvSalt))

        assertEquals(
            "fbc9e8700e5aae6f62b8e6b5b326f77e81afd69140b33aef401d0a9e5d2d7767",
            toHex(NatBeamProtocolV3.computeKeyConfirmMac(NatBeamProtocolV3.Role.INITIATOR, sch.confirmInitKey, tHash))
        )
        assertEquals(
            "03e4cf3c71ca173b91643dfd01986017bc8e99503f1fc5e8da65aad848f73a51",
            toHex(NatBeamProtocolV3.computeKeyConfirmMac(NatBeamProtocolV3.Role.RESPONDER, sch.confirmRespKey, tHash))
        )

        val sas = NatBeamProtocolV3.deriveSasV3(sch.sasSecret, tHash)
        assertEquals(listOf("coast", "circle", "cart", "cape", "deck", "brook"), sas.words)
        assertEquals("4890", sas.code)

        assertEquals("5b9410d70000000000000007", toHex(NatBeamProtocolV3.buildDirectionalIv(sch.i2rDataIvSalt, 7L)))
        assertEquals(
            "000000086e62332d6374726c000000010300000010539fd896530101a474e23da24a54e6df0000000101000000080000000000000003",
            toHex(NatBeamProtocolV3.buildCtrlAad(sid, NatBeamProtocolV3.DIR_I2R, 3L))
        )
        assertEquals(
            "000000086e62332d64617461000000010300000010539fd896530101a474e23da24a54e6df00000001020000000800000000000000090000000774782d64656d6f0000000400000004",
            toHex(NatBeamProtocolV3.buildDataAad(sid, NatBeamProtocolV3.DIR_R2I, 9L, "tx-demo", 4))
        )

        // Mutating transport must change transcript hash
        val altered = NatBeamProtocolV3.computeTranscriptHash(input.copy(transport = "lan_tcp"))
        assertNotEquals(toHex(tHash), toHex(altered))
    }

    @Test
    fun replayWindowAndChunkFramingWork() {
        val rw = NatBeamProtocolV3.ReplayWindow()
        assertTrue(rw.canAccept(0L))
        assertTrue(rw.markAccepted(0L))
        assertFalse(rw.canAccept(0L))
        assertTrue(rw.markAccepted(10L))
        assertTrue(rw.markAccepted(5L))
        assertFalse(rw.markAccepted(5L))
        assertTrue(rw.markAccepted(300L))
        assertFalse(rw.canAccept(10L))

        val ct = ByteArray(24) { it.toByte() }
        val packed = NatBeamProtocolV3.packBinaryChunkV3("xfer-v3", 12, 42L, ct)
        val unpacked = NatBeamProtocolV3.unpackBinaryChunkV3(packed)
        assertEquals("xfer-v3", unpacked.id)
        assertEquals(12, unpacked.idx)
        assertEquals(42L, unpacked.seq)
        assertArrayEquals(ct, unpacked.ct)
        assertEquals(NatBeamProtocolV3.Role.INITIATOR, NatBeamProtocolV3.compareRoleOrder("inst-a", "inst-b"))
        assertEquals(NatBeamProtocolV3.Role.RESPONDER, NatBeamProtocolV3.compareRoleOrder("inst-b", "inst-a"))
    }
}
