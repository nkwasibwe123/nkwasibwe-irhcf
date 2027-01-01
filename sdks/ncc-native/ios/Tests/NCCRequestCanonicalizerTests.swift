import Foundation
import Crypto
import XCTest
@testable import NCCDeviceSigner

final class NCCRequestCanonicalizerTests: XCTestCase {
    private let nonce = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYX"
    private let timestamp = "1798650000000"

    func testSharedProtocolVectorMatchesExactHashAndCanonicalBytes() throws {
        let body = Data(#"{"message":"NCC protocol vector","count":7}"#.utf8)
        XCTAssertEqual(
            NCCRequestCanonicalizer.bodyHash(body),
            "8897dac084f5dc26aa5d9334e670b53608667cda94315128fb87a3136419e1c4"
        )

        let canonical = try NCCRequestCanonicalizer.canonical(
            method: "POST",
            requestTarget: "/api/ncc/card?view=full&lang=rw",
            timestamp: timestamp,
            nonce: nonce,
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

    func testMethodIsCanonicalizedToUppercase() throws {
        let lower = try NCCRequestCanonicalizer.canonical(
            method: "post", requestTarget: "/api/ncc/card",
            timestamp: timestamp, nonce: nonce, body: Data()
        )
        let upper = try NCCRequestCanonicalizer.canonical(
            method: "POST", requestTarget: "/api/ncc/card",
            timestamp: timestamp, nonce: nonce, body: Data()
        )
        XCTAssertEqual(lower, upper)
    }

    func testBodyBytesAreBoundToSignature() throws {
        let first = try NCCRequestCanonicalizer.canonical(
            method: "POST", requestTarget: "/api/ncc/card",
            timestamp: timestamp, nonce: nonce, body: Data("{}".utf8)
        )
        let changed = try NCCRequestCanonicalizer.canonical(
            method: "POST", requestTarget: "/api/ncc/card",
            timestamp: timestamp, nonce: nonce, body: Data("{ }".utf8)
        )
        XCTAssertNotEqual(first, changed)
    }

    func testRejectsFragmentControlCharactersAndMalformedMetadata() {
        for target in ["/path#fragment", "/path\nInjected: yes", "/path\rInjected: yes"] {
            XCTAssertThrowsError(try NCCRequestCanonicalizer.canonical(
                method: "GET", requestTarget: target,
                timestamp: timestamp, nonce: nonce, body: Data()
            ))
        }
        XCTAssertThrowsError(try NCCRequestCanonicalizer.canonical(
            method: "GET", requestTarget: "/path",
            timestamp: "not-a-timestamp", nonce: nonce, body: Data()
        ))
        XCTAssertThrowsError(try NCCRequestCanonicalizer.canonical(
            method: "GET", requestTarget: "/path",
            timestamp: timestamp, nonce: "short", body: Data()
        ))
        XCTAssertThrowsError(try NCCRequestCanonicalizer.canonical(
            method: "GET /admin", requestTarget: "/path",
            timestamp: timestamp, nonce: nonce, body: Data()
        ))
        XCTAssertThrowsError(try NCCRequestCanonicalizer.canonical(
            method: "GET", requestTarget: "https://example.com/path",
            timestamp: timestamp, nonce: nonce, body: Data()
        ))
    }
}

private extension Data {
    init?(base64URL value: String) {
        var base64 = value.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
        self.init(base64Encoded: base64)
    }
}
