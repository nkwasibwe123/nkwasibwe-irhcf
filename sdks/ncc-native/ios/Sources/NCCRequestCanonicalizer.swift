import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Exact NCC signed-request wire encoding shared by Android, iOS and the backend.
/// The raw path/query and exact transmitted body bytes must be supplied unchanged.
public enum NCCRequestCanonicalizer {
    public static func bodyHash(_ body: Data) -> String {
        Data(SHA256.hash(data: body)).map { String(format: "%02x", $0) }.joined()
    }

    public static func canonical(
        method: String,
        requestTarget: String,
        timestamp: String,
        nonce: String,
        body: Data
    ) throws -> Data {
        let hasControlCharacter = requestTarget.unicodeScalars.contains {
            CharacterSet.controlCharacters.contains($0)
        }
        guard method.range(of: "^[A-Za-z]+$", options: .regularExpression) != nil,
              requestTarget.hasPrefix("/"),
              !requestTarget.contains("#"),
              !hasControlCharacter,
              timestamp.range(of: "^[0-9]{1,16}$", options: .regularExpression) != nil,
              nonce.range(of: "^[A-Za-z0-9_-]{22,128}$", options: .regularExpression) != nil else {
            throw NSError(domain: "NCCRequestCanonicalizer", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "Invalid NCC signed request metadata"])
        }

        let message = [
            method.uppercased(),
            requestTarget,
            timestamp,
            nonce,
            bodyHash(body)
        ].joined(separator: "\n")
        return Data(message.utf8)
    }
}
