"use strict";

const USER_ID=/^[1-9][0-9]{0,9}$/;
function userId(value,field){
 const normalized=String(value||"");
 if(!USER_ID.test(normalized))throw new TypeError(field+" must be a positive IRHCF user ID");
 return normalized;
}
function createPostgresVerifierRegistry(pool,options={}){
 if(!pool||typeof pool.connect!=="function"||typeof pool.query!=="function")throw new TypeError("A PostgreSQL pool is required");
 const ownerId=userId(options.ownerId,"ownerId");
 const now=typeof options.now==="function"?options.now:()=>new Date();
 const maxDurationMs=Number.isSafeInteger(options.maxDurationMs)?options.maxDurationMs:365*86400000;
 let schemaPromise=null;
 async function ensureSchema(){
  if(!schemaPromise){
   schemaPromise=(async()=>{
    const client=await pool.connect();
    try{
     await client.query("BEGIN");
     await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",["hand_of_god_verifier_registry_schema_v1"]);
     await client.query(`
      CREATE TABLE IF NOT EXISTS hand_of_god_verifiers(
       principal_id INTEGER PRIMARY KEY REFERENCES users(id),
       added_by INTEGER NOT NULL REFERENCES users(id),
       added_at TIMESTAMPTZ NOT NULL,
       expires_at TIMESTAMPTZ NOT NULL,
       revoked_at TIMESTAMPTZ,
       revoked_by INTEGER REFERENCES users(id)
      )
     `);
     await client.query("CREATE INDEX IF NOT EXISTS idx_hog_verifiers_active ON hand_of_god_verifiers(expires_at) WHERE revoked_at IS NULL");
     await client.query(`
      CREATE TABLE IF NOT EXISTS hand_of_god_verifier_events(
       event_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
       principal_id INTEGER NOT NULL,
       actor_id INTEGER NOT NULL,
       event_type TEXT NOT NULL,
       occurred_at TIMESTAMPTZ NOT NULL,
       details JSONB NOT NULL DEFAULT '{}'::jsonb
      )
     `);
     await client.query("COMMIT");
    }catch(error){try{await client.query("ROLLBACK");}catch{}throw error;}
    finally{client.release();}
   })().catch(error=>{schemaPromise=null;throw error;});
  }
  return schemaPromise;
 }
 async function add(principalIdValue,authenticatedActorId){
  const actorId=userId(authenticatedActorId,"authenticatedActorId");
  if(actorId!==ownerId)throw new Error("Only the authenticated owner may register independent verifiers");
  const principalId=userId(principalIdValue,"principalId");
  if(principalId===ownerId)throw new Error("The platform owner is not eligible as an independent verifier");
  const createdAt=now(),expiresAt=new Date(createdAt.getTime()+maxDurationMs);
  await ensureSchema();
  const client=await pool.connect();
  try{
   await client.query("BEGIN");
   const user=await client.query("SELECT id FROM users WHERE id=$1 LIMIT 1",[principalId]);
   if(!user.rows?.length)throw new Error("Verifier principal does not exist");
   await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",["hand_of_god_verifier:"+principalId]);
   await client.query(
    `INSERT INTO hand_of_god_verifiers(principal_id,added_by,added_at,expires_at,revoked_at,revoked_by)
     VALUES($1,$2,$3,$4,NULL,NULL)
     ON CONFLICT(principal_id) DO UPDATE SET added_by=EXCLUDED.added_by,added_at=EXCLUDED.added_at,expires_at=EXCLUDED.expires_at,revoked_at=NULL,revoked_by=NULL`,
    [principalId,ownerId,createdAt.toISOString(),expiresAt.toISOString()]
   );
   await client.query(
    "INSERT INTO hand_of_god_verifier_events(principal_id,actor_id,event_type,occurred_at,details) VALUES($1,$2,$3,$4,$5::jsonb)",
    [principalId,ownerId,"verifier_registered",createdAt.toISOString(),JSON.stringify({expiresAt:expiresAt.toISOString()})]
   );
   await client.query("COMMIT");
   return {principalId,addedBy:ownerId,addedAt:createdAt.toISOString(),expiresAt:expiresAt.toISOString()};
  }catch(error){try{await client.query("ROLLBACK");}catch{}throw error;}
  finally{client.release();}
 }
 async function revoke(principalIdValue,authenticatedActorId){
  const actorId=userId(authenticatedActorId,"authenticatedActorId");
  if(actorId!==ownerId)throw new Error("Only the authenticated owner may revoke independent verifiers");
  const principalId=userId(principalIdValue,"principalId");
  await ensureSchema();
  const client=await pool.connect();
  try{
   await client.query("BEGIN");
   const at=now().toISOString();
   const result=await client.query("UPDATE hand_of_god_verifiers SET revoked_at=$2,revoked_by=$3 WHERE principal_id=$1 AND revoked_at IS NULL RETURNING principal_id",[principalId,at,ownerId]);
   if(result.rows?.length)await client.query(
    "INSERT INTO hand_of_god_verifier_events(principal_id,actor_id,event_type,occurred_at,details) VALUES($1,$2,$3,$4,$5::jsonb)",
    [principalId,ownerId,"verifier_revoked",at,"{}"]
   );
   await client.query("COMMIT");
   return Boolean(result.rows?.length);
  }catch(error){try{await client.query("ROLLBACK");}catch{}throw error;}
  finally{client.release();}
 }
 async function isAuthorizedVerifier(input={}){
  const principalId=userId(input.verifierId,"verifierId");
  if(principalId===String(input.assigneeId||"")||principalId===String(input.taskCreatorId||""))return false;
  await ensureSchema();
  const result=await pool.query(
   "SELECT 1 FROM hand_of_god_verifiers WHERE principal_id=$1 AND revoked_at IS NULL AND expires_at>$2 LIMIT 1",
   [principalId,now().toISOString()]
  );
  return Boolean(result.rows?.length);
 }
 async function listActive(){
  await ensureSchema();
  const result=await pool.query(
   "SELECT principal_id,added_by,added_at,expires_at FROM hand_of_god_verifiers WHERE revoked_at IS NULL AND expires_at>$1 ORDER BY added_at DESC LIMIT 500",
   [now().toISOString()]
  );
  return result.rows||[];
 }
 return Object.freeze({ensureSchema,add,revoke,isAuthorizedVerifier,listActive});
}
module.exports={createPostgresVerifierRegistry};
