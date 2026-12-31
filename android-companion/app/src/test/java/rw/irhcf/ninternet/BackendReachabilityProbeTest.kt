package rw.irhcf.ninternet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BackendReachabilityProbeTest {
    @Test fun rejectsNonHttpsEndpoint() {
        val result = BackendReachabilityProbe.check(endpoint = "http://example.com")
        assertFalse(result.reachable)
        assertEquals("HTTPS is required", result.reason)
    }

    @Test fun rejectsInvalidEndpoint() {
        val result = BackendReachabilityProbe.check(endpoint = "not a url")
        assertFalse(result.reachable)
        assertEquals("Invalid endpoint", result.reason)
    }

    @Test fun acceptsOnlyHttpsAsTransport() {
        val result = BackendReachabilityProbe.check(endpoint = "https://127.0.0.1:1/health", connectTimeoutMillis = 100, readTimeoutMillis = 100)
        assertFalse(result.reachable)
        assertTrue(result.reason == "Connection failed or timed out" || result.reason == "HTTP response was not successful")
    }
}
