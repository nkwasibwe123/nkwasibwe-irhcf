"use strict";

const { validateEphemerisSourceUrl } = require("./n-internet-satellite-ephemeris-source");

// Provider-neutral, fail-closed satellite integration status.
// This module performs no orbital calculations, RF scanning, network calls,
// terminal control, packet forwarding, or provider authentication.
function secureHttpsEndpoint(value) {
  const raw=String(value||"").trim();
  if(!raw) return false;
  try { const url=new URL(raw); return url.protocol==="https:" && !!url.hostname && !url.username && !url.password && !url.search && !url.hash; }
  catch { return false; }
}
function finiteCoordinate(value,min,max) {
  if(value===undefined||value===null||String(value).trim()==="") return false;
  const number=Number(value);
  return Number.isFinite(number)&&number>=min&&number<=max;
}
function getSatelliteDetectorStatus({env=process.env}={}) {
  const allowedHosts=String(env.N_INTERNET_SATELLITE_EPHEMERIS_ALLOWED_HOSTS||"").split(",").map(value=>value.trim()).filter(Boolean);
  const sourceConfigured=validateEphemerisSourceUrl(env.N_INTERNET_SATELLITE_EPHEMERIS_SOURCE_URL,allowedHosts);
  const observerConfigured=finiteCoordinate(env.N_INTERNET_SATELLITE_OBSERVER_LAT,-90,90)&&finiteCoordinate(env.N_INTERNET_SATELLITE_OBSERVER_LON,-180,180);
  const receiverConfigured=/^[A-Za-z0-9._:-]{3,100}$/.test(String(env.N_INTERNET_SATELLITE_RECEIVER_ID||""));
  return Object.freeze({
    state:sourceConfigured&&observerConfigured&&receiverConfigured?"CONFIGURED_UNVERIFIED":"NOT_CONFIGURED",
    ephemerisSource:{configured:sourceConfigured,verified:false},
    observerLocation:{configured:observerConfigured,coordinatesExposed:false},
    receiver:{configured:receiverConfigured,verified:false},
    detectedSatellites:[],
    signalLock:false,
    visibilityPredictionAvailable:false,
    lastObservationAt:null,
    note:"Satellite visibility and signal lock require fresh orbital data plus a compatible, physically connected receiver. Configuration alone is not detection."
  });
}
function getSatelliteConnectorStatus({env=process.env}={}) {
  const provider=String(env.N_INTERNET_SATELLITE_PROVIDER||"").trim();
  const terminalId=String(env.N_INTERNET_SATELLITE_TERMINAL_ID||"").trim();
  const endpointValid=secureHttpsEndpoint(env.N_INTERNET_SATELLITE_CONNECTOR_URL);
  const credentialConfigured=String(env.N_INTERNET_SATELLITE_CONNECTOR_TOKEN||"").trim().length>=20;
  const providerConfigured=/^[A-Za-z0-9._-]{2,80}$/.test(provider);
  const terminalConfigured=/^[A-Za-z0-9._:-]{3,100}$/.test(terminalId);
  const configured=providerConfigured&&terminalConfigured&&endpointValid&&credentialConfigured;
  return Object.freeze({
    state:configured?"CONFIGURED_UNVERIFIED":"NOT_CONFIGURED",
    providerConfigured,terminalConfigured,endpointValid,credentialConfigured,
    authenticated:false,terminalOnline:false,uplinkHealthy:false,
    internetLive:false,networkForwardingActive:false,
    quotaGrantActivated:false,
    note:"A compatible provider terminal, active service, provider authentication and independently verified gateway telemetry are required. No connection is attempted by this status adapter."
  });
}
module.exports={secureHttpsEndpoint,finiteCoordinate,getSatelliteDetectorStatus,getSatelliteConnectorStatus};
