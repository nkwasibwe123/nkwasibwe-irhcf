package rw.nkwasibwe.ncc

import org.junit.Assert.assertEquals
import org.junit.Test

class NccRequestCanonicalizerTest {
    @Test
    fun sharedProtocolVectorMatchesExactHashAndCanonicalBytes() {
        val body = """{"message":"NCC protocol vector","count":7}""".toByteArray(Charsets.UTF_8)
        val hash = NccRequestCanonicalizer.bodyHash(body)
        assertEquals(
            "8897dac084f5dc26aa5d9334e670b53608667cda94315128fb87a3136419e1c4",
            hash
        )

        val canonical = NccRequestCanonicalizer.canonical(
            method = "POST",
            requestTarget = "/api/ncc/card?view=full&lang=rw",
            timestamp = "1798650000000",
            nonce = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYX",
            bodyBytes = body
        ).toString(Charsets.UTF_8)

        assertEquals(
            "POST\n/api/ncc/card?view=full&lang=rw\n1798650000000\n" +
                "AAECAwQFBgcICQoLDA0ODxAREhMUFRYX\n" +
                "8897dac084f5dc26aa5d9334e670b53608667cda94315128fb87a3136419e1c4",
            canonical
        )
    }

    @Test
    fun rejectsPathFragmentsAndMalformedNonce() {
        val body = ByteArray(0)
        try {
            NccRequestCanonicalizer.canonical("GET", "/path#fragment", "1798650000000",
                "AAECAwQFBgcICQoLDA0ODxAREhMUFRYX", body)
            throw AssertionError("Expected fragment rejection")
        } catch (_: IllegalArgumentException) { }

        try {
            NccRequestCanonicalizer.canonical("GET", "/path", "1798650000000", "short", body)
            throw AssertionError("Expected nonce rejection")
        } catch (_: IllegalArgumentException) { }
    }
}
