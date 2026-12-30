import Foundation
import CryptoKit
import XCTest
@testable import NCCDeviceSigner

final class NCCRequestCanonicalizerTests: XCTestCase {
    func testSharedProtocolVectorMatchesExactHashAndCanonicalBytes() throws {
        let body = Data(#"{"message":"NCC protocol vector","count":7}"#.utf8)
        XCTAssertEqual(
            NCCRequestCanonicalizer.bodyHash(body),
            "8897dac084f5dc26aa5d9334e670b53608667cda94315128fb87a3136419e1c4"
        )

        let canonical = try NCCRequestCanonicalizer.canonical(
            method: "POST",
            requestTarget: "/api/ncc/card?view=full&lang=rw",
            timestamp: "1798650000000",
            nonce: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYX",
            body: body
        )
        XCTAssertEqual(
            String(decoding: canonical, as: UTF8.self),
            "POST\n/api/ncc/card?view=full&lang=rw\n1798650000000\n" +
                "AAECAwQFBgcICQoLDA0ODxAREhMUFRYX\n" +
                "8897dac084f5dc26aa5d9334e670b53608667cda94315128fb87a3136419e1c4"
        )

        let x = try XCTUnwrap(Data(base64URL: "_f6dS_EOVwZI8WWRIv_jOL13M3pbGXfplyeeZ9pcBlc"))
        let y = try XCTUnwrap(Data(base64URL: "gHN4QrwJuHwbi4wbg1eH-NBLTaGIr5A03es2wBs29CE"))
        let publicKey = try P256.Signing.PublicKey(x963Representation: Data([0x04]) + x + y)
        let signatureBytes = try XCTUnwrap(Data(base64URL: "a-Hb76D4X2wRf87LO5KLCVq2SAb8L5KFXctGH6Bbf0SBItmOblUZFyp5NHFQRDQzwEbE3hPZYmW7ZOTaPe7Efw"))
        let signature = try P256.Signing.ECDSASignature(rawRepresentation: signatureBytes)
        XCTAssertTrue(publicKey.isValidSignature(signature, for: canonical))
    }

    func testRejectsFragmentAndMalformedNonce() {
        let body = Data()
        XCTAssertThrowsError(try NCCRequestCanonicalizer.canonical(
            method: "GET", requestTarget: "/path#fragment",
            timestamp: "1798650000000",
            nonce: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYX", body: body
        ))
        XCTAssertThrowsError(try NCCRequestCanonicalizer.canonical(
            method: "GET", requestTarget: "/path",
            timestamp: "1798650000000", nonce: "short", body: body
        ))
    }
}

private extension Data {
    init?(base64URL value: String) {
        var base64 = value.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let padding = (4 - base64.count % 4) % 4
        base64 += String(repeating: "=", count: padding)
        self.init(base64Encoded: base64)
    }
}
