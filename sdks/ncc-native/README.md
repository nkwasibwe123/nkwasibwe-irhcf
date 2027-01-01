# NCC Native Client SDK Starters

These are native SDK source packages for integrating Android and iOS clients with the NCC signed-request protocol. The iOS package separates the portable wire-protocol core from its Apple-only Secure Enclave adapter so protocol correctness can be tested on free Linux CI without paying for hosted macOS runners.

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

- Sources: `ios/Sources/NCCDeviceSigner.swift`, `ios/Sources/NCCDeviceEnrollmentClient.swift`, and `ios/Sources/NCCRequestCanonicalizer.swift`.
- Uses CryptoKit Secure Enclave P-256 signing keys and device-only Keychain storage for the opaque key representation. It never silently downgrades to an exportable software key.
- The enrollment client calls the authenticated `POST /api/ncc/device/challenge` and `POST /api/ncc/device/enroll` endpoints, signs the one-time challenge, and submits only the public JWK. Bearer tokens are supplied per call and are not persisted.
- Signed request headers expose the exact `X-NCC-Device-ID`, `X-NCC-Timestamp`, `X-NCC-Nonce`, and `X-NCC-Signature` fields. The signer uses CryptoKit's raw 64-byte IEEE-P1363 signature format, base64url encoded.
- Secure Enclave availability is device-dependent. Devices without it fail closed; verified NCC recovery is required if the stored key is missing.
- The portable canonicalizer and fixed P-256 signature-vector tests run with `swift test` on free Linux CI using the open-source Swift Crypto package. Apple-only Secure Enclave / Keychain and URLSession enrollment code is conditionally compiled only when Security and CryptoKit are available; it must additionally be compiled and exercised on an Apple device or local Xcode installation before production release. No hosted macOS runner is enabled.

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
7. Use a distinct Keychain account identifier per signed-in IRHCF account when constructing `NCCDeviceSigner`; never share one key slot across unrelated accounts.
7. The current files are SDK source starters, not complete Android Studio/Xcode applications. Apple-platform compilation (local Xcode/macOS), iOS-version matrix, Keychain/Secure Enclave lifecycle, and real-device interoperability tests remain required before production use. Linux CI validates the portable Swift protocol core and shared signature vector only; it does not claim to compile or simulate iOS.

No third-party SDK dependency or paid service is introduced by these source files.
