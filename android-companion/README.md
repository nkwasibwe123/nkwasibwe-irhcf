# N-Internet Android Companion — foundation

Target device: Infinix SMART 10 (X6725), Android 15 / XOS 15.1.0 as shown in the owner's device screenshot.

This directory is a native Android integration foundation, not a released APK. It deliberately does not claim to create internet access, combine two SIM subscriptions, grant data, or bypass carrier restrictions.

## Scope
- Observe the Android default network using public Android connectivity APIs.
- Distinguish Wi-Fi, cellular, Ethernet, and other transports.
- Report whether Android currently marks the network as internet-capable and validated.
- Expose a small, testable state reducer so the UI can show connected, unvalidated, disconnected, and unknown states.
- Keep credentials out of source control and avoid collecting traffic contents.

## Device limitations
Android apps cannot silently select or aggregate both SIMs into one cellular data pipe. The modem, Android telephony stack, carrier configuration, and user-selected default-data SIM control cellular data. A normal app can observe the default network, but cannot assume which physical SIM is carrying it on every device. Per-SIM usage and automatic switching require additional platform permissions or user-mediated settings and must be verified on the actual handset.

## Security and cost
- No VPN service, packet forwarding, proxy, DNS interception, or tethering is enabled.
- No background service or persistent notification is started by this foundation.
- No provider API, paid service, hosting resource, or data grant is created.
- Unknown network state is reported as unknown; it is never treated as usable internet.

## Validation still required
The Kotlin sources must be built with a compatible Android SDK/Gradle toolchain and tested on the physical X6725. Verify Wi-Fi, MTN cellular, Airtel cellular, SIM switching, loss of coverage, airplane mode, and app process restart. Do not label this foundation production-ready until those tests pass.


## Backend reachability diagnostic
The Android screen includes a user-triggered HTTPS request to the production API health endpoint. It reports only whether the endpoint answered and the approximate round-trip time. A successful result proves that the phone's current default network can reach the backend; it does **not** prove that N-Internet is forwarding traffic, that Airtel data has been provisioned by N-Internet, or that a gateway is connected. The check is bounded by connection/read timeouts and does not send credentials or inspect traffic contents.
