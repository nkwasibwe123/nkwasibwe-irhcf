# HAND OF GOD — Observation and Global Intelligence

## Supported observation modes

- **Owner CCTV:** connect cameras/NVRs through documented local or vendor interfaces after owner authorization.
- **Operator-shared CCTV:** use only feeds explicitly shared by an authorized operator.
- **Public CCTV:** use public feeds only where viewing is permitted by the operator's terms.
- **Public satellite imagery:** retrieve public Earth-observation data and always show acquisition time, resolution, coverage and cloud/visibility limitations.
- **Provider live satellite:** mark as provider-dependent; do not imply that ordinary satellite imagery is live video.

## Non-negotiable limits

HAND OF GOD does not discover or open private CCTV streams by bypassing authentication, expose camera credentials, or claim worldwide camera coverage. It does not gain access to satellites or operator systems without authorization. Live availability is a property of the connected provider/feed and must be verified at runtime.

## Execution lifecycle

1. Discover a source and identify its operator/provider.
2. Check whether it is public or explicitly authorized.
3. Connect using documented APIs/RTSP or vendor SDKs with secrets stored server-side.
4. Verify the stream/data timestamp and health.
5. Apply privacy, retention and audit controls.
6. Display stale/offline/unavailable status honestly; never fabricate a live view.

Satellite imagery is generally periodic Earth-observation imagery, not continuous live video. A live satellite feed can only be offered where a specific provider actually supplies that service and grants access.
