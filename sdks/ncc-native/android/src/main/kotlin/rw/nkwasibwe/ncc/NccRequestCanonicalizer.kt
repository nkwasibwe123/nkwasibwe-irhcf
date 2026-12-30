package rw.nkwasibwe.ncc

import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * Pure protocol encoding shared by the Android signer and JVM unit tests.
 * Inputs are the exact transport method, raw encoded request target and body bytes.
 */
internal object NccRequestCanonicalizer {
    fun bodyHash(bodyBytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bodyBytes).toHex()

    fun canonical(
        method: String,
        requestTarget: String,
        timestamp: String,
        nonce: String,
        bodyBytes: ByteArray
    ): ByteArray {
        require(method.matches(Regex("[A-Za-z]+"))) { "Invalid HTTP method" }
        require(requestTarget.startsWith("/") && !requestTarget.contains("#")) {
            "Use the exact path and query, without fragment"
        }
        require(!requestTarget.contains("\n") && !requestTarget.contains("\r")) {
            "Invalid request target"
        }
        require(timestamp.matches(Regex("[0-9]{1,16}"))) { "Invalid timestamp" }
        require(nonce.matches(Regex("[A-Za-z0-9_-]{22,128}"))) { "Invalid NCC nonce" }

        return listOf(method.uppercase(), requestTarget, timestamp, nonce, bodyHash(bodyBytes))
            .joinToString("\n")
            .toByteArray(StandardCharsets.UTF_8)
    }

    private fun ByteArray.toHex(): String =
        joinToString("") { "%02x".format(it.toInt() and 0xff) }
}
