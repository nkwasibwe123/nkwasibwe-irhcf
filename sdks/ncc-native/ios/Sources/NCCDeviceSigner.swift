#if canImport(Security) && canImport(CryptoKit)
import Foundation
import CryptoKit
import Security

/// NCC P-256 signer backed by Apple's Secure Enclave.
/// The private key is non-exportable; only its opaque Secure Enclave
/// representation is stored in Keychain.
public final class NCCDeviceSigner {
    public struct SignedHeaders {
        public let deviceID: String
        public let timestamp: String
        public let nonce: String
        public let signature: String

        /// Apply these exact field names to the same request bytes that were signed.
        public var httpHeaderFields: [String: String] {
            [
                "X-NCC-Device-ID": deviceID,
                "X-NCC-Timestamp": timestamp,
                "X-NCC-Nonce": nonce,
                "X-NCC-Signature": signature
            ]
        }

        public func apply(to request: inout URLRequest) {
            for (name, value) in httpHeaderFields {
                request.setValue(value, forHTTPHeaderField: name)
            }
        }
    }

    private let service: String
    private let account: String

    public init(service: String = "rw.nkwasibwe.ncc.device", account: String = "signing-key-v1") {
        self.service = service
        self.account = account
    }

    /// Creates a Secure Enclave key once and returns its public P-256 JWK.
    public func createKeyIfAbsent() throws -> [String: String] {
        guard SecureEnclave.isAvailable else {
            throw NSError(domain: "NCCDeviceSigner", code: 4,
                          userInfo: [NSLocalizedDescriptionKey: "This device does not support Secure Enclave; NCC signing is unavailable"])
        }
        var key: SecureEnclave.P256.Signing.PrivateKey
        if let representation = try loadRepresentation() {
            key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: representation)
        } else {
            guard let access = SecAccessControlCreateWithFlags(
                nil,
                kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                [.privateKeyUsage],
                nil
            ) else {
                throw NSError(domain: "NCCDeviceSigner", code: 5,
                              userInfo: [NSLocalizedDescriptionKey: "Unable to create Secure Enclave key access policy"])
            }
            key = try SecureEnclave.P256.Signing.PrivateKey(compactRepresentable: false, accessControl: access)
            do {
                try saveRepresentation(key.dataRepresentation)
            } catch {
                // Another concurrent caller may have completed first enrollment.
                guard let existing = try loadRepresentation() else { throw error }
                key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: existing)
            }
        }
        let point = key.publicKey.x963Representation
        guard point.count == 65, point[0] == 0x04 else {
            throw NSError(domain: "NCCDeviceSigner", code: 1, userInfo: [NSLocalizedDescriptionKey: "Unexpected P-256 public key"])
        }
        return [
            "kty": "EC",
            "crv": "P-256",
            "x": point.subdata(in: 1..<33).base64URLEncodedString(),
            "y": point.subdata(in: 33..<65).base64URLEncodedString()
        ]
    }

    /// Signs the one-time enrollment challenge exactly as the backend expects:
    /// ECDSA P-256 with SHA-256 over the UTF-8 challenge bytes, IEEE-P1363 output.
    public func signChallenge(_ challenge: String) throws -> String {
        guard !challenge.isEmpty, challenge.utf8.count <= 128 else {
            throw NSError(domain: "NCCDeviceSigner", code: 6,
                          userInfo: [NSLocalizedDescriptionKey: "Invalid NCC enrollment challenge"])
        }
        guard SecureEnclave.isAvailable else {
            throw NSError(domain: "NCCDeviceSigner", code: 4,
                          userInfo: [NSLocalizedDescriptionKey: "This device does not support Secure Enclave; NCC signing is unavailable"])
        }
        guard let representation = try loadRepresentation() else {
            throw NSError(domain: "NCCDeviceSigner", code: 3,
                          userInfo: [NSLocalizedDescriptionKey: "NCC device key is missing; verified recovery is required"])
        }
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: representation)
        let signature = try key.signature(for: Data(challenge.utf8))
        return signature.rawRepresentation.base64URLEncodedString()
    }

    public func sign(
        deviceID: String,
        method: String,
        requestTarget: String,
        body: Data = Data(),
        timestampMillis: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) throws -> SignedHeaders {
        guard SecureEnclave.isAvailable else {
            throw NSError(domain: "NCCDeviceSigner", code: 4,
                          userInfo: [NSLocalizedDescriptionKey: "This device does not support Secure Enclave; NCC signing is unavailable"])
        }
        guard UUID(uuidString: deviceID) != nil,
              method.range(of: "^[A-Za-z]+$", options: .regularExpression) != nil,
              requestTarget.hasPrefix("/"),
              !requestTarget.contains("#"),
              !requestTarget.contains("\n"),
              !requestTarget.contains("\r") else {
            throw NSError(domain: "NCCDeviceSigner", code: 2, userInfo: [NSLocalizedDescriptionKey: "Invalid NCC request metadata"])
        }

        guard let representation = try loadRepresentation() else {
            throw NSError(domain: "NCCDeviceSigner", code: 3, userInfo: [NSLocalizedDescriptionKey: "NCC device key is missing; verified recovery is required"])
        }
        let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: representation)
        let timestamp = String(timestampMillis)
        var nonceBytes = Data(count: 24)
        let status = nonceBytes.withUnsafeMutableBytes {
            SecRandomCopyBytes(kSecRandomDefault, 24, $0.baseAddress!)
        }
        guard status == errSecSuccess else {
            throw NSError(domain: "NCCDeviceSigner", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "Secure random generation failed"])
        }
        let nonce = nonceBytes.base64URLEncodedString()
        let canonical = try NCCRequestCanonicalizer.canonical(
            method: method,
            requestTarget: requestTarget,
            timestamp: timestamp,
            nonce: nonce,
            body: body
        )
        let signature = try key.signature(for: canonical)
        return SignedHeaders(
            deviceID: deviceID.lowercased(),
            timestamp: timestamp,
            nonce: nonce,
            signature: signature.rawRepresentation.base64URLEncodedString()
        )
    }

    private func loadRepresentation() throws -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else {
            throw NSError(domain: "NCCDeviceSigner", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "Unable to read NCC key reference"])
        }
        return data
    }

    private func saveRepresentation(_ data: Data) throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw NSError(domain: "NCCDeviceSigner", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "Unable to store NCC Secure Enclave key reference"])
        }
    }
}

private extension Data {
    func base64URLEncodedString() -> String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
#endif
