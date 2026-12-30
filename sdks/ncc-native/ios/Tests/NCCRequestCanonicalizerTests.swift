import Foundation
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
