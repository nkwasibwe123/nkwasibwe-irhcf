#if canImport(Security) && canImport(CryptoKit)
import Foundation

/// Authenticated client for the NCC one-time device enrollment endpoints.
/// The bearer token is supplied per call and is never persisted by this SDK.
public final class NCCDeviceEnrollmentClient {
    public enum EnrollmentError: Error {
        case insecureBaseURL
        case invalidAccessToken
        case invalidServerResponse
        case serverRejected(status: Int, code: String)
        case transport(Error)
    }

    public struct EnrollmentResult {
        public let deviceID: String
        public let enrolledAt: String?
        public let publicKeyJWK: [String: String]
    }

    private struct ChallengeResponse: Decodable {
        let success: Bool
        let challengeId: String?
        let challenge: String?
        let algorithm: String?
        let code: String?
    }

    private struct EnrollResponse: Decodable {
        struct Device: Decodable {
            let deviceId: String
            let status: String
            let enrolledAt: String?
        }
        let success: Bool
        let device: Device?
        let code: String?
    }

    private let apiBaseURL: URL
    private let session: URLSession
    private let signer: NCCDeviceSigner

    /// apiBaseURL must be the HTTPS API root ending in /api (or a local test origin).
    public init(apiBaseURL: URL, signer: NCCDeviceSigner = NCCDeviceSigner(),
                session: URLSession = .shared) throws {
        guard let scheme = apiBaseURL.scheme?.lowercased(),
              let host = apiBaseURL.host?.lowercased(),
              (scheme == "https" || (scheme == "http" && ["localhost", "127.0.0.1", "::1"].contains(host))),
              apiBaseURL.user == nil, apiBaseURL.password == nil,
              apiBaseURL.query == nil, apiBaseURL.fragment == nil else {
            throw EnrollmentError.insecureBaseURL
        }
        self.apiBaseURL = apiBaseURL.absoluteString.hasSuffix("/")
            ? apiBaseURL : URL(string: apiBaseURL.absoluteString + "/")!
        self.session = session
        self.signer = signer
    }

    /// Creates or reuses the Secure Enclave key, proves possession over a
    /// short-lived server challenge, and binds its public JWK to this account.
    public func enroll(accessToken: String) async throws -> EnrollmentResult {
        guard !accessToken.isEmpty, !accessToken.contains("\n"), !accessToken.contains("\r") else {
            throw EnrollmentError.invalidAccessToken
        }

        let publicJWK = try signer.createKeyIfAbsent()
        let challengeURL = URL(string: "ncc/device/challenge", relativeTo: apiBaseURL)!.absoluteURL
        var challengeRequest = URLRequest(url: challengeURL)
        challengeRequest.httpMethod = "POST"
        challengeRequest.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        challengeRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        challengeRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        challengeRequest.httpBody = Data("{}".utf8)

        let challengeData: Data
        let challengeHTTP: HTTPURLResponse
        do {
            let (data, response) = try await session.data(for: challengeRequest)
            guard let http = response as? HTTPURLResponse else {
                throw EnrollmentError.invalidServerResponse
            }
            challengeData = data
            challengeHTTP = http
        } catch let error as EnrollmentError {
            throw error
        } catch {
            throw EnrollmentError.transport(error)
        }

        let challengePayload = try JSONDecoder().decode(ChallengeResponse.self, from: challengeData)
        guard (200..<300).contains(challengeHTTP.statusCode), challengePayload.success,
              challengePayload.algorithm == "ECDSA-P256-SHA256",
              let challengeID = challengePayload.challengeId,
              let challenge = challengePayload.challenge else {
            throw EnrollmentError.serverRejected(
                status: challengeHTTP.statusCode,
                code: challengePayload.code ?? "NCC_DEVICE_CHALLENGE_FAILED"
            )
        }

        let challengeSignature = try signer.signChallenge(challenge)
        struct EnrollmentBody: Encodable {
            let challengeId: String
            let challenge: String
            let signature: String
            let publicKey: [String: String]
        }
        let body = try JSONEncoder().encode(EnrollmentBody(
            challengeId: challengeID,
            challenge: challenge,
            signature: challengeSignature,
            publicKey: publicJWK
        ))

        let enrollURL = URL(string: "ncc/device/enroll", relativeTo: apiBaseURL)!.absoluteURL
        var enrollRequest = URLRequest(url: enrollURL)
        enrollRequest.httpMethod = "POST"
        enrollRequest.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        enrollRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        enrollRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        enrollRequest.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        enrollRequest.httpBody = body

        let enrollData: Data
        let enrollHTTP: HTTPURLResponse
        do {
            let (data, response) = try await session.data(for: enrollRequest)
            guard let http = response as? HTTPURLResponse else {
                throw EnrollmentError.invalidServerResponse
            }
            enrollData = data
            enrollHTTP = http
        } catch let error as EnrollmentError {
            throw error
        } catch {
            throw EnrollmentError.transport(error)
        }

        let enrolled = try JSONDecoder().decode(EnrollResponse.self, from: enrollData)
        guard (200..<300).contains(enrollHTTP.statusCode), enrolled.success,
              let device = enrolled.device, device.status == "active",
              UUID(uuidString: device.deviceId) != nil else {
            throw EnrollmentError.serverRejected(
                status: enrollHTTP.statusCode,
                code: enrolled.code ?? "NCC_DEVICE_ENROLLMENT_FAILED"
            )
        }

        return EnrollmentResult(
            deviceID: device.deviceId.lowercased(),
            enrolledAt: device.enrolledAt,
            publicKeyJWK: publicJWK
        )
    }
}
#endif
