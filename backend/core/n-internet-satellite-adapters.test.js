"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {secureHttpsEndpoint,finiteCoordinate,getSatelliteDetectorStatus,getSatelliteConnectorStatus}=require("./n-internet-satellite-adapters");

test("satellite detector defaults to no detection without orbital source, observer and receiver",()=>{
 const result=getSatelliteDetectorStatus({env:{}});
 assert.equal(result.state,"NOT_CONFIGURED");
 assert.deepEqual(result.detectedSatellites,[]);
 assert.equal(result.signalLock,false);
 assert.equal(result.visibilityPredictionAvailable,false);
 assert.equal(result.ephemerisSource.verified,false);
});
test("satellite detector reports configured but never claims a satellite was detected",()=>{
 const result=getSatelliteDetectorStatus({env:{
  N_INTERNET_SATELLITE_EPHEMERIS_SOURCE_URL:"https://orbit.example/tle",
  N_INTERNET_SATELLITE_EPHEMERIS_ALLOWED_HOSTS:"orbit.example",
  N_INTERNET_SATELLITE_OBSERVER_LAT:"-1.95",
  N_INTERNET_SATELLITE_OBSERVER_LON:"30.06",
  N_INTERNET_SATELLITE_RECEIVER_ID:"dish-rw-001"
 }});
 assert.equal(result.state,"CONFIGURED_UNVERIFIED");
 assert.equal(result.observerLocation.configured,true);
 assert.equal(result.observerLocation.coordinatesExposed,false);
 assert.deepEqual(result.detectedSatellites,[]);
 assert.equal(result.signalLock,false);
});
test("invalid endpoints and out-of-range observer coordinates are rejected",()=>{
 assert.equal(secureHttpsEndpoint("http://orbit.example"),false);
 assert.equal(secureHttpsEndpoint("https://user:pass@orbit.example"),false);
 assert.equal(finiteCoordinate("91",-90,90),false);
 assert.equal(finiteCoordinate("30.06",-180,180),true);
 const result=getSatelliteDetectorStatus({env:{
  N_INTERNET_SATELLITE_EPHEMERIS_SOURCE_URL:"http://orbit.example/tle",
  N_INTERNET_SATELLITE_OBSERVER_LAT:"91",
  N_INTERNET_SATELLITE_OBSERVER_LON:"30",
  N_INTERNET_SATELLITE_RECEIVER_ID:"dish-rw-001"
 }});
 assert.equal(result.state,"NOT_CONFIGURED");
});
test("satellite detector rejects an HTTPS source unless its hostname is explicitly allowlisted",()=>{
 const base={
  N_INTERNET_SATELLITE_EPHEMERIS_SOURCE_URL:"https://orbit.example/tle",
  N_INTERNET_SATELLITE_OBSERVER_LAT:"-1.95",
  N_INTERNET_SATELLITE_OBSERVER_LON:"30.06",
  N_INTERNET_SATELLITE_RECEIVER_ID:"dish-rw-001"
 };
 assert.equal(getSatelliteDetectorStatus({env:base}).state,"NOT_CONFIGURED");
 assert.equal(getSatelliteDetectorStatus({env:{...base,N_INTERNET_SATELLITE_EPHEMERIS_ALLOWED_HOSTS:"other.example"}}).state,"NOT_CONFIGURED");
 assert.equal(getSatelliteDetectorStatus({env:{...base,N_INTERNET_SATELLITE_EPHEMERIS_ALLOWED_HOSTS:"orbit.example"}}).state,"CONFIGURED_UNVERIFIED");
});
test("satellite connector never claims live internet from configuration alone",()=>{
 const result=getSatelliteConnectorStatus({env:{
  N_INTERNET_SATELLITE_PROVIDER:"provider-a",
  N_INTERNET_SATELLITE_TERMINAL_ID:"terminal-rw-001",
  N_INTERNET_SATELLITE_CONNECTOR_URL:"https://provider.example/api",
  N_INTERNET_SATELLITE_CONNECTOR_TOKEN:"x".repeat(32)
 }});
 assert.equal(result.state,"CONFIGURED_UNVERIFIED");
 assert.equal(result.authenticated,false);
 assert.equal(result.terminalOnline,false);
 assert.equal(result.uplinkHealthy,false);
 assert.equal(result.internetLive,false);
 assert.equal(result.networkForwardingActive,false);
 assert.equal(result.quotaGrantActivated,false);
 assert.equal(JSON.stringify(result).includes("x".repeat(32)),false);
});
test("satellite connector fails closed when any required provider setting is absent",()=>{
 const result=getSatelliteConnectorStatus({env:{
  N_INTERNET_SATELLITE_PROVIDER:"provider-a",
  N_INTERNET_SATELLITE_TERMINAL_ID:"terminal-rw-001",
  N_INTERNET_SATELLITE_CONNECTOR_URL:"https://provider.example/api"
 }});
 assert.equal(result.state,"NOT_CONFIGURED");
 assert.equal(result.internetLive,false);
});
