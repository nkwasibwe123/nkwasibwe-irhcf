"use strict";

/**
 * Observation-source planner for HAND OF GOD.
 * CCTV is viewable only through an explicitly authorized feed.
 * Satellite imagery is not represented as live video unless a provider
 * explicitly supplies a live stream product and grants access.
 */
const { TARGET_CLASSES } = require("./technology-intelligence-planner");

const SOURCE_TYPES = Object.freeze({
  OWNER_CCTV: "OWNER_CCTV",
  OPERATOR_SHARED_CCTV: "OPERATOR_SHARED_CCTV",
  PUBLIC_CCTV: "PUBLIC_CCTV",
  PUBLIC_SATELLITE_IMAGERY: "PUBLIC_SATELLITE_IMAGERY",
  PROVIDER_LIVE_SATELLITE: "PROVIDER_LIVE_SATELLITE"
});

function clean(value, max = 240) {
  return String(value ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
}

function planObservation(request = {}, access = {}) {
  const target = clean(request.target || request.location);
  if (!target) {
    const error = new Error("A location or observation target is required.");
    error.code = "HOG_OBSERVATION_TARGET_REQUIRED";
    throw error;
  }

  const sourceType = Object.values(SOURCE_TYPES).includes(request.sourceType)
    ? request.sourceType
    : SOURCE_TYPES.PUBLIC_SATELLITE_IMAGERY;
  const authorized = access.authorized === true;
  const publicSource = sourceType === SOURCE_TYPES.PUBLIC_CCTV ||
    sourceType === SOURCE_TYPES.PUBLIC_SATELLITE_IMAGERY;
  const isCctv = [
    SOURCE_TYPES.OWNER_CCTV,
    SOURCE_TYPES.OPERATOR_SHARED_CCTV,
    SOURCE_TYPES.PUBLIC_CCTV
  ].includes(sourceType);
  const isSatellite = [
    SOURCE_TYPES.PUBLIC_SATELLITE_IMAGERY,
    SOURCE_TYPES.PROVIDER_LIVE_SATELLITE
  ].includes(sourceType);

  const canView = publicSource || authorized;
  const liveAvailability = isCctv
    ? (canView ? "FEED_DEPENDENT" : "AUTHORIZATION_REQUIRED")
    : sourceType === SOURCE_TYPES.PROVIDER_LIVE_SATELLITE
      ? (authorized ? "PROVIDER_DEPENDENT" : "AUTHORIZATION_REQUIRED")
      : "NOT_LIVE_IMAGERY";

  return {
    product: "HAND_OF_GOD",
    target,
    targetClass: isCctv ? TARGET_CLASSES.CCTV_CAMERA_FEED : TARGET_CLASSES.SATELLITE_INFORMATION,
    sourceType,
    access: canView ? (publicSource ? "PUBLIC" : "AUTHORIZED") : "AUTHORIZATION_REQUIRED",
    canView,
    liveAvailability,
    mayDiscoverNearbySources: true,
    mayUsePublicDatasets: true,
    mayAccessPrivateCameraWithoutAuthorization: false,
    mayInferOrExposePrivateCameraCredentials: false,
    mayClaimGlobalCoverage: false,
    requirements: isCctv
      ? ["documented camera/NVR API or explicitly shared stream", "valid owner/operator authorization", "privacy and retention controls"]
      : sourceType === SOURCE_TYPES.PROVIDER_LIVE_SATELLITE
        ? ["provider must actually offer a live product", "active subscription or approved research access", "provider terms and geographic coverage"]
        : ["public Earth-observation dataset", "capture timestamp and spatial resolution", "cloud/visibility and revisit limitations"],
    nextAction: !canView
      ? "Find the official operator access process and continue with public imagery or other public sources."
      : isCctv
        ? "Connect only an authorized camera feed; verify its stream status and display the capture time."
        : sourceType === SOURCE_TYPES.PROVIDER_LIVE_SATELLITE
          ? "Check provider coverage and whether the supplied product is genuinely live."
          : "Retrieve the newest available public imagery and label its acquisition time; do not describe it as live video."
  };
}

module.exports = { SOURCE_TYPES, planObservation };
