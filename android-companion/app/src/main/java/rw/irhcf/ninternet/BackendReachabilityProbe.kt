package rw.irhcf.ninternet

import java.net.HttpURLConnection
import java.net.URL

/**
 * Small, bounded reachability check from the phone to the N-Internet API.
 * A successful result proves only that this API endpoint was reachable over
 * Android's current default network; it does not prove gateway forwarding,
 * data provisioning, or that traffic is routed through an N-Internet gateway.
 */
object BackendReachabilityProbe {
    data class Result(val reachable: Boolean, val httpStatus: Int?, val latencyMillis: Long?, val reason: String?)

    fun check(
        endpoint: String = "https://nkwasibwe-irhcf.onrender.com/api/health",
        connectTimeoutMillis: Int = 8_000,
        readTimeoutMillis: Int = 8_000,
        clock: () -> Long = System::currentTimeMillis,
    ): Result {
        val url = try { URL(endpoint) } catch (_: Exception) {
            return Result(false, null, null, "Invalid endpoint")
        }
        if (url.protocol != "https") return Result(false, null, null, "HTTPS is required")
        var connection: HttpURLConnection? = null
        val startedAt = clock()
        return try {
            connection = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = connectTimeoutMillis
                readTimeout = readTimeoutMillis
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Accept", "application/json")
            }
            val status = connection.responseCode
            val elapsed = (clock() - startedAt).coerceAtLeast(0L)
            Result(status in 200..299, status, elapsed, if (status in 200..299) null else "HTTP response was not successful")
        } catch (_: Exception) {
            Result(false, null, (clock() - startedAt).coerceAtLeast(0L), "Connection failed or timed out")
        } finally {
            connection?.disconnect()
        }
    }
}
