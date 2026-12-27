"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createSecurityMonitor}=require("./security-monitor");
test("security monitor HMAC-hashes source and account identifiers before persistence",async()=>{
  const calls=[];
  const pool={async query(sql,params=[]){calls.push({sql,params});if(sql.startsWith("SELECT COUNT"))return {rows:[{auth_failures:1,distinct_accounts:1,permission_denials:0,integrity_failures:0}]};return {rows:[]};}};
  const monitor=createSecurityMonitor({pool,secret:"x".repeat(48),now:()=>Date.parse("2026-12-27T08:00:00Z")});
  await monitor.ensureSchema();
  const result=await monitor.recordAuthFailure({source:"203.0.113.10",accountIdentifier:"person@example.test"});
  assert.equal(result.recorded,true);
  const insert=calls.find(x=>x.sql.startsWith("INSERT INTO irhcf_security_events"));
  assert.equal(insert.params.includes("203.0.113.10"),false);
  assert.equal(insert.params.includes("person@example.test"),false);
  assert.match(insert.params[1],/^[a-f0-9]{64}$/);
  assert.match(insert.params[2],/^[a-f0-9]{64}$/);
});
test("security monitor creates brute-force and credential-stuffing alerts at thresholds",async()=>{
  const calls=[];
  const pool={async query(sql,params=[]){calls.push({sql,params});if(sql.startsWith("SELECT COUNT"))return {rows:[{auth_failures:8,distinct_accounts:8,permission_denials:0,integrity_failures:0}]};if(sql.startsWith("INSERT INTO irhcf_security_alerts"))return {rows:[{id:1,alert_code:params[1],severity:params[2],event_count:params[4]}]};return {rows:[]};}};
  const monitor=createSecurityMonitor({pool,secret:"s".repeat(48),now:()=>Date.parse("2026-12-27T08:00:00Z")});
  await monitor.ensureSchema();
  const result=await monitor.recordAuthFailure({source:"198.51.100.8",accountIdentifier:"user-8"});
  assert.deepEqual(result.alerts.map(a=>a.code).sort(),["POSSIBLE_BRUTE_FORCE","POSSIBLE_CREDENTIAL_STUFFING"].sort());
});
test("security monitor fails closed before schema setup or without a strong HMAC secret",async()=>{
  const pool={async query(){return {rows:[]};}};
  const monitor=createSecurityMonitor({pool,secret:"short"});
  assert.equal((await monitor.recordAuthFailure({source:"1.2.3.4",accountIdentifier:"x"})).reason,"SECURITY_SCHEMA_NOT_READY");
  await monitor.ensureSchema();
  assert.equal((await monitor.recordAuthFailure({source:"1.2.3.4",accountIdentifier:"x"})).reason,"HMAC_SECRET_NOT_CONFIGURED");
});

test("security monitor returns only safe alert fields and validates state transitions",async()=>{
  const pool={async query(sql,params=[]){
    if(sql.startsWith("SELECT id,alert_code"))return {rows:[{id:1,alert_code:"POSSIBLE_BRUTE_FORCE",severity:"high",event_count:5,status:"open"}]};
    if(sql.startsWith("UPDATE irhcf_security_alerts"))return {rows:[{id:1,alert_code:"POSSIBLE_BRUTE_FORCE",severity:"high",event_count:5,status:params[1]}]};
    return {rows:[]};
  }};
  const monitor=createSecurityMonitor({pool,secret:"s".repeat(48)});
  await monitor.ensureSchema();
  const alerts=await monitor.listAlerts(10);
  assert.equal(alerts[0].alert_code,"POSSIBLE_BRUTE_FORCE");
  assert.equal((await monitor.updateAlertStatus(1,"acknowledged")).status,"acknowledged");
  await assert.rejects(()=>monitor.updateAlertStatus(1,"deleted"));
});

test("security event retention removes old raw hashes and only old acknowledged alerts",async()=>{
  const statements=[];
  const pool={async query(sql,params=[]){statements.push({sql,params});if(sql.includes("COUNT(*)::int AS count"))return {rows:[{count:1}]};return {rows:[]};}};
  const fixedNow=Date.parse("2026-12-27T08:00:00Z");
  const monitor=createSecurityMonitor({pool,secret:"r".repeat(48),now:()=>fixedNow});
  await monitor.ensureSchema();
  await monitor.record({type:"auth_failure",source:"192.0.2.4",actor:"person@example.invalid"});
  const deletes=statements.filter(item=>item.sql.includes("DELETE FROM"));
  assert.equal(deletes[0].sql.includes("DELETE FROM irhcf_security_events"),true);
  assert.equal(deletes[1].sql.includes("status IN ('acknowledged','resolved')"),true);
  assert.equal(deletes[0].params[0],new Date(fixedNow-30*24*60*60*1000).toISOString());
});
