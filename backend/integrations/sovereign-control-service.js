"use strict";
const crypto=require("node:crypto");
const {encryptJson,decryptJson}=require("../core/secure-credentials");
const {getActiveAccount}=require("./connected-account-service");
const {createConnectionDescriptor,executeConnectedAction,buildApprovalRequest}=require("./account-controller");
const {createGitHubControlProvider,createRenderControlProvider}=require("./sovereign-control-providers");
const PLATFORM_SCOPES={
  github:new Set(["repo:read","repo:write","workflow:read","pull_request:write"]),
  render:new Set(["render:read","render:deploy"])
};
const READ_OPERATIONS=new Set(["list_repositories","get_repository","list_workflows","list_workflow_runs","list_services","get_service","list_deploys"]);
const WRITE_OPERATIONS=new Set(["create_branch","create_pull_request","trigger_deploy"]);
function clean(v,max=500){return String(v??"").replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,max);}
function providerFor(platform,token,fetchImpl){
  if(platform==="github")return createGitHubControlProvider({token,fetchImpl});
  if(platform==="render")return createRenderControlProvider({token,fetchImpl});
  throw Object.assign(new Error("Control provider is not supported."),{code:"CONTROL_PLATFORM_NOT_SUPPORTED"});
}
function riskOperation(operation){
  if(operation==="create_branch")return "create_branch";
  if(operation==="create_pull_request"||operation==="trigger_deploy")return "publish";
  return "read";
}
async function ensureSovereignControlSchema(pool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS irhcf_control_action_receipts(
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform TEXT NOT NULL CHECK(platform IN ('github','render')),
      idempotency_key TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL CHECK(length(request_fingerprint)=64),
      operation TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','succeeded','failed')),
      result JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMPTZ,
      UNIQUE(user_id,platform,idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS idx_irhcf_control_receipts_user ON irhcf_control_action_receipts(user_id,created_at DESC);
  `);
}
function createSovereignControlService({pool,fetchImpl=globalThis.fetch}={}){
  if(!pool?.query||!pool?.connect)throw new Error("Sovereign control service requires PostgreSQL.");
  async function connectAccount({userId,platform,token,scopes}={}){
    const name=clean(platform,30).toLowerCase(),secret=String(token||"");
    if(!PLATFORM_SCOPES[name])throw Object.assign(new Error("Only GitHub and Render connections are currently supported."),{code:"CONTROL_PLATFORM_NOT_SUPPORTED"});
    if(secret.length<12||secret.length>8000||/[\u0000-\u001f\u007f]/.test(secret))throw Object.assign(new Error("Provider token is invalid."),{code:"CONTROL_TOKEN_INVALID"});
    const requested=Array.isArray(scopes)?[...new Set(scopes.map(x=>clean(x,80)).filter(Boolean))]:[];
    if(!requested.length||requested.some(scope=>!PLATFORM_SCOPES[name].has(scope)))throw Object.assign(new Error("Choose one or more supported least-privilege scopes."),{code:"CONTROL_SCOPES_INVALID"});
    const provider=providerFor(name,secret,fetchImpl);
    const identity=await provider.verify();
    const credentials=encryptJson({access_token:secret});
    const result=await pool.query(
      `INSERT INTO connected_accounts(user_id,platform,provider_type,external_account_id,display_name,scopes,status,encrypted_credentials,metadata)
       VALUES($1,$2,'personal_access_token',$3,$4,$5::jsonb,'active',$6,$7::jsonb)
       ON CONFLICT(user_id,platform,external_account_id) DO UPDATE SET
         provider_type='personal_access_token',display_name=EXCLUDED.display_name,scopes=EXCLUDED.scopes,
         status='active',encrypted_credentials=EXCLUDED.encrypted_credentials,metadata=EXCLUDED.metadata,updated_at=CURRENT_TIMESTAMP
       RETURNING id,platform,external_account_id,display_name,scopes,status,created_at,updated_at`,
      [Number(userId),name,String(identity.externalAccountId),clean(identity.displayName,150),JSON.stringify(requested),credentials,JSON.stringify({verifiedAt:new Date().toISOString()})]
    );
    return result.rows[0];
  }
  async function listConnections(userId){
    const r=await pool.query(
      "SELECT id,platform,provider_type,external_account_id,display_name,scopes,status,created_at,updated_at FROM connected_accounts WHERE user_id=$1 AND platform IN ('github','render') ORDER BY updated_at DESC",
      [Number(userId)]
    );
    return r.rows;
  }
  async function revokeConnection(userId,platform){
    const r=await pool.query(
      "UPDATE connected_accounts SET status='revoked',encrypted_credentials=NULL,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND platform=$2 AND status='active' RETURNING id,platform,status,updated_at",
      [Number(userId),clean(platform,30).toLowerCase()]
    );
    return r.rows[0]||null;
  }
  async function loadConnection(userId,platform){
    const account=await getActiveAccount(pool,Number(userId),clean(platform,30).toLowerCase());
    if(!account)throw Object.assign(new Error("Connect the provider account before using its controls."),{code:"ACCOUNT_CONNECTION_REQUIRED"});
    const credentials=decryptJson(account.encrypted_credentials);
    const token=credentials.access_token||credentials.token;
    if(!token)throw Object.assign(new Error("The connected account has no usable credential."),{code:"ACCOUNT_CREDENTIAL_INVALID"});
    return {account,token,connection:createConnectionDescriptor({
      id:account.id,userId:Number(userId),platform:account.platform,scopes:Array.isArray(account.scopes)?account.scopes:[],status:account.status,providerType:account.provider_type
    })};
  }
  async function listResources({userId,platform}={}){
    const {token,connection}=await loadConnection(userId,platform);
    const provider=providerFor(connection.platform,token,fetchImpl);
    const operation=connection.platform==="github"?"list_repositories":"list_services";
    const scope=connection.platform==="github"?"repo:read":"render:read";
    const result=await executeConnectedAction({connection,operation:"read",scope,input:{},provider:{execute:()=>provider.execute({operation,scope,input:{}})}});
    return result.result;
  }
  async function executeAction({userId,platform,operation,scope,input={},approved=false,idempotencyKey=""}={}){
    const name=clean(platform,30).toLowerCase(),op=clean(operation,80).toLowerCase();
    if(!READ_OPERATIONS.has(op)&&!WRITE_OPERATIONS.has(op))throw Object.assign(new Error("Control operation is not allowed."),{code:"CONTROL_OPERATION_NOT_ALLOWED"});
    const {token,connection}=await loadConnection(userId,name);
    const provider=providerFor(name,token,fetchImpl);
    const safeInput=input&&typeof input==="object"&&!Array.isArray(input)?input:{};
    if(Buffer.byteLength(JSON.stringify(safeInput),"utf8")>20000)throw Object.assign(new Error("Control action input exceeds the allowed size."),{code:"CONTROL_INPUT_TOO_LARGE"});
    const mappedOperation=riskOperation(op);
    const approval=buildApprovalRequest({connection,operation:mappedOperation,target:safeInput.target||safeInput.serviceId||((safeInput.owner&&safeInput.repo)?safeInput.owner+"/"+safeInput.repo:null),reason:"Owner-requested "+op+" action."});
    if(approval.required&&!approved){
      const error=new Error("Explicit owner approval is required before this operation.");
      error.code="ACCOUNT_APPROVAL_REQUIRED";error.approval={...approval,providerOperation:op};throw error;
    }
    if(!connection.scopes.includes(scope))throw Object.assign(new Error("Connected account lacks the requested scope."),{code:"ACCOUNT_SCOPE_REQUIRED",scope});
    const isWrite=WRITE_OPERATIONS.has(op),key=clean(idempotencyKey,120);
    if(isWrite&&(!/^[A-Za-z0-9._:-]{12,120}$/.test(key)))throw Object.assign(new Error("Write actions require a stable Idempotency-Key header."),{code:"CONTROL_IDEMPOTENCY_KEY_REQUIRED"});
    const fingerprint=crypto.createHash("sha256").update(JSON.stringify({operation:op,scope,input:safeInput})).digest("hex");
    let receiptId=null;
    if(isWrite){
      const client=await pool.connect();
      try{
        await client.query("BEGIN");
        const inserted=await client.query(
          "INSERT INTO irhcf_control_action_receipts(user_id,platform,idempotency_key,request_fingerprint,operation,status) VALUES($1,$2,$3,$4,$5,'pending') ON CONFLICT(user_id,platform,idempotency_key) DO NOTHING RETURNING id",
          [Number(userId),name,key,fingerprint,op]
        );
        if(!inserted.rows.length){
          const existing=await client.query(
            "SELECT request_fingerprint,status,result FROM irhcf_control_action_receipts WHERE user_id=$1 AND platform=$2 AND idempotency_key=$3 FOR UPDATE",
            [Number(userId),name,key]
          );
          await client.query("COMMIT");
          const row=existing.rows[0];
          if(!row||row.request_fingerprint!==fingerprint)throw Object.assign(new Error("Idempotency key was already used for a different request."),{code:"CONTROL_IDEMPOTENCY_CONFLICT"});
          if(row.status==="succeeded")return {duplicate:true,result:row.result};
          throw Object.assign(new Error("This write action is already processing or previously failed. Use a new key after reviewing its status."),{code:"CONTROL_ACTION_NOT_REPLAYED"});
        }
        receiptId=inserted.rows[0].id;
        await client.query("COMMIT");
      }catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;}
      finally{client.release();}
    }
    const resource=clean(safeInput.serviceId||safeInput.target||((safeInput.owner&&safeInput.repo)?safeInput.owner+"/"+safeInput.repo:""),500);
    const audit=async(status,risk,metadata={})=>pool.query(
      "INSERT INTO audit_events(user_id,action,platform,resource,status,risk,metadata) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)",
      [Number(userId),"sovereign_control:"+op,name,resource,status,risk,JSON.stringify(metadata)]
    );
    try{
      await audit("requested",approval.risk,{scope,idempotencyKey:isWrite?key:null});
      const result=await executeConnectedAction({
        connection,operation:mappedOperation,scope,input:safeInput,authorized:approved,
        provider:{execute:()=>provider.execute({operation:op,scope,input:safeInput})}
      });
      if(receiptId)await pool.query("UPDATE irhcf_control_action_receipts SET status='succeeded',result=$2::jsonb,completed_at=CURRENT_TIMESTAMP WHERE id=$1",[receiptId,JSON.stringify(result.result)]);
      await audit("succeeded",approval.risk,{scope,idempotencyKey:isWrite?key:null});
      return {duplicate:false,operation:op,platform:name,approval:result.approval,result:result.result};
    }catch(error){
      if(receiptId)await pool.query("UPDATE irhcf_control_action_receipts SET status='failed',completed_at=CURRENT_TIMESTAMP WHERE id=$1",[receiptId]).catch(()=>{});
      await audit("failed",approval.risk,{scope,errorCode:clean(error?.code||"CONTROL_ACTION_FAILED",100)}).catch(()=>{});
      throw error;
    }
  }
  return {connectAccount,listConnections,revokeConnection,listResources,executeAction,loadConnection};
}
module.exports={PLATFORM_SCOPES,ensureSovereignControlSchema,createSovereignControlService};
