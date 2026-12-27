"use strict";
const crypto=require("node:crypto");
const ALLOWED_TYPES=new Set(["auth_failure","permission_denied","integrity_failure"]);
const WINDOW_MS=5*60*1000;
function clean(v,max=300){return String(v??"").replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,max);}
function createSecurityMonitor({pool,secret,now=()=>Date.now(),logger=console}={}){
  if(!pool||typeof pool.query!=="function")throw new Error("Security monitor requires PostgreSQL.");
  const key=clean(secret,4096);
  let ready=false,lastError=null,lastEventAt=null,lastAlertAt=null,lastCleanupAt=0;
  function hashIdentifier(value){
    if(!key||key.length<32)return null;
    const normalized=clean(value,500).toLowerCase();
    if(!normalized)return null;
    return crypto.createHmac("sha256",key).update(normalized).digest("hex");
  }
  async function ensureSchema(){
    await pool.query(`
      CREATE TABLE IF NOT EXISTS irhcf_security_events(
        id BIGSERIAL PRIMARY KEY,
        event_type TEXT NOT NULL CHECK(event_type IN ('auth_failure','permission_denied','integrity_failure')),
        source_hash CHAR(64) NOT NULL,
        actor_hash CHAR(64),
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        occurred_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_irhcf_security_events_source_time
        ON irhcf_security_events(source_hash,occurred_at DESC);
      CREATE TABLE IF NOT EXISTS irhcf_security_alerts(
        id BIGSERIAL PRIMARY KEY,
        fingerprint CHAR(64) NOT NULL UNIQUE,
        alert_code TEXT NOT NULL,
        severity TEXT NOT NULL CHECK(severity IN ('medium','high','critical')),
        source_hash CHAR(64) NOT NULL,
        event_count INTEGER NOT NULL CHECK(event_count>0),
        window_started_at TIMESTAMPTZ NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','acknowledged','resolved')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_irhcf_security_alerts_status_time
        ON irhcf_security_alerts(status,created_at DESC);
    `);
    ready=true;lastError=null;
    return {ready:true};
  }
  async function record({type,source,actor=null,metadata={}}={}){
    if(!ready)return {recorded:false,reason:"SECURITY_SCHEMA_NOT_READY"};
    if(!ALLOWED_TYPES.has(type))return {recorded:false,reason:"EVENT_TYPE_NOT_ALLOWED"};
    const sourceHash=hashIdentifier(source);
    const actorHash=actor?hashIdentifier(actor):null;
    if(!sourceHash)return {recorded:false,reason:"HMAC_SECRET_NOT_CONFIGURED"};
    const timestamp=now();
    if(timestamp-lastCleanupAt>=6*60*60*1000){
      await pool.query("DELETE FROM irhcf_security_events WHERE occurred_at < $1",[new Date(timestamp-30*24*60*60*1000).toISOString()]);
      await pool.query("DELETE FROM irhcf_security_alerts WHERE status IN ('acknowledged','resolved') AND created_at < $1",[new Date(timestamp-180*24*60*60*1000).toISOString()]);
      lastCleanupAt=timestamp;
    }
    const windowStart=Math.floor(timestamp/WINDOW_MS)*WINDOW_MS;
    const occurredAt=new Date(timestamp).toISOString();
    const safeMetadata={};
    if(type==="integrity_failure"&&metadata.component)safeMetadata.component=clean(metadata.component,100);
    if(type==="permission_denied"&&metadata.action)safeMetadata.action=clean(metadata.action,80);
    await pool.query(
      "INSERT INTO irhcf_security_events(event_type,source_hash,actor_hash,metadata,occurred_at) VALUES($1,$2,$3,$4::jsonb,$5)",
      [type,sourceHash,actorHash,JSON.stringify(safeMetadata),occurredAt]
    );
    lastEventAt=occurredAt;
    let counts={auth_failures:0,distinct_accounts:0,permission_denials:0,integrity_failures:0};
    if(type==="auth_failure"||type==="permission_denied"){
      const r=await pool.query(
        "SELECT COUNT(*) FILTER(WHERE event_type='auth_failure')::int AS auth_failures,COUNT(DISTINCT actor_hash) FILTER(WHERE event_type='auth_failure')::int AS distinct_accounts,COUNT(*) FILTER(WHERE event_type='permission_denied')::int AS permission_denials,COUNT(*) FILTER(WHERE event_type='integrity_failure')::int AS integrity_failures FROM irhcf_security_events WHERE source_hash=$1 AND occurred_at >= $2",
        [sourceHash,new Date(timestamp-WINDOW_MS).toISOString()]
      );
      counts={...counts,...(r.rows?.[0]||{})};
    }else counts.integrity_failures=1;
    const candidates=[];
    if(Number(counts.auth_failures)>=5)candidates.push({code:"POSSIBLE_BRUTE_FORCE",severity:"high",count:Number(counts.auth_failures)});
    if(Number(counts.distinct_accounts)>=8)candidates.push({code:"POSSIBLE_CREDENTIAL_STUFFING",severity:"high",count:Number(counts.distinct_accounts)});
    if(Number(counts.permission_denials)>=5)candidates.push({code:"REPEATED_UNAUTHORIZED_ACTIONS",severity:"medium",count:Number(counts.permission_denials)});
    if(Number(counts.integrity_failures)>=1)candidates.push({code:"INTEGRITY_CHECK_FAILED",severity:"critical",count:Number(counts.integrity_failures)});
    const created=[];
    for(const alert of candidates){
      const fingerprint=crypto.createHash("sha256").update([alert.code,sourceHash,new Date(windowStart).toISOString()].join(":")).digest("hex");
      const inserted=await pool.query(
        "INSERT INTO irhcf_security_alerts(fingerprint,alert_code,severity,source_hash,event_count,window_started_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(fingerprint) DO UPDATE SET event_count=GREATEST(irhcf_security_alerts.event_count,EXCLUDED.event_count) RETURNING id,alert_code,severity,event_count",
        [fingerprint,alert.code,alert.severity,sourceHash,alert.count,new Date(windowStart).toISOString()]
      );
      if(inserted.rows?.[0])created.push(inserted.rows[0]);
    }
    if(created.length)lastAlertAt=occurredAt;
    return {recorded:true,alerts:created.map(a=>({code:a.alert_code,severity:a.severity,count:a.event_count}))};
  }
  async function recordAuthFailure({source,accountIdentifier}={}){return record({type:"auth_failure",source,actor:accountIdentifier});}
  async function recordPermissionDenied({source,actor,action}={}){return record({type:"permission_denied",source,actor,metadata:{action}});}
  async function recordIntegrityFailure({source,component}={}){return record({type:"integrity_failure",source,metadata:{component}});}
  async function listAlerts(limit=50){
    if(!ready)throw new Error("Security event schema is not ready.");
    const safeLimit=Math.max(1,Math.min(100,Math.trunc(Number(limit)||50)));
    const r=await pool.query(
      "SELECT id,alert_code,severity,event_count,status,window_started_at,created_at FROM irhcf_security_alerts ORDER BY created_at DESC LIMIT $1",
      [safeLimit]
    );
    return r.rows;
  }
  async function updateAlertStatus(alertId,status){
    if(!ready)throw new Error("Security event schema is not ready.");
    if(!["acknowledged","resolved"].includes(status))throw new Error("Security alert status is invalid.");
    const r=await pool.query(
      "UPDATE irhcf_security_alerts SET status=$2 WHERE id=$1 RETURNING id,alert_code,severity,event_count,status,window_started_at,created_at",
      [Number(alertId),status]
    );
    return r.rows[0]||null;
  }
  function getRuntimeState(){return {ready,hasHmacSecret:Boolean(key&&key.length>=32),lastEventAt,lastAlertAt,lastError};}
  return {ensureSchema,record,recordAuthFailure,recordPermissionDenied,recordIntegrityFailure,listAlerts,updateAlertStatus,getRuntimeState,hashIdentifier};
}
module.exports={createSecurityMonitor};
