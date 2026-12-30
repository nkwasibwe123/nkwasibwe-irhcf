package rw.nkwasibwe.ncc

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.charset.StandardCharsets
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.util.UUID

/**
 * NCC request signer for Android. The private P-256 key is generated and retained
 * by Android Keystore; it is never returned to the caller or exported.
 *
 * Pass the exact request-target (raw encoded path + query) and exact body bytes
 * that the HTTP client will send. Do not serialize or normalize them after signing.
 */
class NccDeviceSigner(
    private val alias: String = "ncc.device.signing.v1",
    private val keyStore: KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) },
    private val random: SecureRandom = SecureRandom()
) {
    data class PublicJwk(val kty: String, val crv: String, val x: String, val y: String)
    data class SignedHeaders(
        val deviceId: String,
        val timestamp: String,
        val nonce: String,
        val signature: String
    )

    fun createKeyIfAbsent(): PublicJwk {
        if (!keyStore.containsAlias(alias)) {
            val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
            generator.initialize(
                KeyGenParameterSpec.Builder(
                    alias,
                    KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY
                )
                    .setAlgorithmParameterSpec(java.security.spec.ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setUserAuthenticationRequired(false)
                    .build()
            )
            generator.generateKeyPair()
        }
        return publicJwk()
    }

    fun publicJwk(): PublicJwk {
        val cert = keyStore.getCertificate(alias)
            ?: throw IllegalStateException("NCC device key is not enrolled on this phone")
        val publicKey = cert.publicKey as? ECPublicKey
            ?: throw IllegalStateException("Stored NCC key is not an EC public key")
        return PublicJwk(
            kty = "EC",
            crv = "P-256",
            x = b64url(unsigned32(publicKey.w.affineX)),
            y = b64url(unsigned32(publicKey.w.affineY))
        )
    }

    fun sign(
        deviceId: String,
        method: String,
        requestTarget: String,
        bodyBytes: ByteArray = ByteArray(0),
        timestampMillis: Long = System.currentTimeMillis()
    ): SignedHeaders {
        require(UUID.fromString(deviceId).toString() == deviceId.lowercase()) { "Invalid NCC device UUID" }
        require(method.matches(Regex("[A-Za-z]+"))) { "Invalid HTTP method" }
        require(requestTarget.startsWith("/") && !requestTarget.contains("#")) { "Use the exact path and query, without fragment" }
        require(!requestTarget.contains("\n") && !requestTarget.contains("\r")) { "Invalid request target" }

        val timestamp = timestampMillis.toString()
        val nonceBytes = ByteArray(24).also(random::nextBytes)
        val nonce = b64url(nonceBytes)
        val bodyHash = MessageDigest.getInstance("SHA-256").digest(bodyBytes).toHex()
        val canonical = listOf(method.uppercase(), requestTarget, timestamp, nonce, bodyHash)
            .joinToString("\n")
            .toByteArray(StandardCharsets.UTF_8)

        val privateKey = keyStore.getKey(alias, null) as? java.security.PrivateKey
            ?: throw IllegalStateException("NCC device private key is missing; verified recovery is required")
        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(privateKey, random)
        signer.update(canonical)
        val der = signer.sign()
        return SignedHeaders(deviceId.lowercase(), timestamp, nonce, b64url(derToP1363(der)))
    }

    private fun unsigned32(value: java.math.BigInteger): ByteArray {
        val source = value.toByteArray().let { if (it.size == 33 && it[0] == 0.toByte()) it.copyOfRange(1, 33) else it }
        require(source.size <= 32) { "Invalid P-256 coordinate" }
        return ByteArray(32).also { source.copyInto(it, 32 - source.size) }
    }

    private fun derToP1363(der: ByteArray): ByteArray {
        var i = 0
        require(der[i++].toInt() and 0xff == 0x30) { "Invalid ECDSA DER sequence" }
        val sequenceLength = der[i++].toInt() and 0xff
        require(sequenceLength == der.size - i) { "Invalid ECDSA DER length" }
        fun integer(): ByteArray {
            require(der[i++].toInt() and 0xff == 0x02) { "Invalid ECDSA integer" }
            val length = der[i++].toInt() and 0xff
            require(length in 1..33 && i + length <= der.size) { "Invalid ECDSA integer length" }
            val value = der.copyOfRange(i, i + length); i += length
            val stripped = if (value.size == 33 && value[0] == 0.toByte()) value.copyOfRange(1, 33) else value
            require(stripped.size <= 32) { "ECDSA integer exceeds P-256 width" }
            return ByteArray(32).also { stripped.copyInto(it, 32 - stripped.size) }
        }
        val r = integer()
        val s = integer()
        require(i == der.size) { "Unexpected ECDSA DER trailing data" }
        return r + s
    }

    private fun b64url(bytes: ByteArray): String =
        Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    private fun ByteArray.toHex(): String =
        joinToString("") { "%02x".format(it.toInt() and 0xff) }
}
