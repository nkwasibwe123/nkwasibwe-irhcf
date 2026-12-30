# NCC Native Client SDK Starters

These are source-level SDK starters for integrating native Android and iOS clients with the NCC signed-request protocol.

## Android

- Source: `android/src/main/kotlin/rw/nkwasibwe/ncc/NccDeviceSigner.kt`
- Uses Android Keystore, EC P-256, SHA256withECDSA and converts the platform DER signature into the server-required IEEE-P1363 `r || s` form.
- Public JWK coordinates are exported; private key bytes are not.
- Android library project: build from `android/` with Gradle 8.7 and JDK 17 (`gradle testDebugUnitTest assembleDebug`). Minimum SDK is 23.
- JVM unit tests validate the exact shared protocol vector's body hash and canonical request bytes, plus malformed path/nonce rejection.
- Base64url encoding uses Android's `android.util.Base64` for compatibility with the declared minimum SDK.

Usage:
```kotlin
val signer = NccDeviceSigner()
val publicJwk = signer.createKeyIfAbsent() // send this only through the authenticated enrollment challenge
val headers = signer.sign(
    deviceId = enrolledDeviceId,
    method = "POST",
    requestTarget = "/api/social/conversations/12/messages",
    bodyBytes = exactJsonUtf8Bytes
)
// Attach X-NCC-Device-ID, X-NCC-Timestamp, X-NCC-Nonce, X-NCC-Signature
// and the ordinary account Authorization header to the same request.
```

## iOS

- Source: `ios/Sources/NCCDeviceSigner.swift`
- Uses CryptoKit Secure Enclave P-256 signing keys and Keychain storage for the opaque key representation.
- Returns CryptoKit's raw 64-byte P-1363 signature representation, base64url encoded.
- Secure Enclave availability is device-dependent. Do not silently downgrade to an exportable software key.
- Build and run protocol tests from `ios/` with `swift test` using Swift 5.9 or later on a supported Apple platform. The tests validate the same body hash and canonical request bytes as the backend vector, and verify the fixture's raw P-1363 signature with CryptoKit.

Usage:
```swift
let signer = NCCDeviceSigner()
let publicJWK = try signer.createKeyIfAbsent() // enroll through the authenticated NCC challenge
let headers = try signer.sign(
    deviceID: enrolledDeviceID,
    method: "POST",
    requestTarget: "/api/social/conversations/12/messages",
    body: exactJSONBodyData
)
// Attach the four X-NCC-* headers and the account Authorization header.
```

## Shared protocol vector

`protocol-vectors/ncc-p256-request-v1.json` is a fixed signed request fixture used by the backend interoperability test. It verifies body hashing, exact path/query canonicalization and the server's IEEE-P1363 signature format. It is a public test key and must never be used as a real device credential.

## Critical integration rules

1. Serialize a request body once. Sign the exact bytes passed to the HTTP transport.
2. Sign the exact encoded path and query string, preserving query order and percent-encoding.
3. Generate a fresh nonce and timestamp for every request; never retry with the same signature.
4. Keep the device private key inside the platform keystore / Secure Enclave.
5. Enroll the public JWK through the server's authenticated one-time challenge. Never send a private key.
6. If the key is missing or unavailable, stop protected requests and use verified NCC recovery. Do not silently create a new identity.
7. The current files are SDK source starters, not complete Android Studio/Xcode applications. Platform compilation, OS-version matrix, keychain/keystore lifecycle, and real-device interoperability tests remain required before production use.

No third-party SDK dependency or paid service is introduced by these source files.
