"use strict";
const express=require("express");
const {buildCapabilityMatrix}=require("../core/autonomy-governance");
const defaultMeshStore=require("../core/private-mesh-store");
const {listDepartments}=require("../core/department-governance");

function createSovereignRouter({pool,authenticateToken,statusProvider,meshStore=defaultMeshStore,securityMonitor=null,securityAdminUserIds=[],controlService=null}={}) {
  if(typeof authenticateToken!=="function" || typeof statusProvider!=="function") {
    throw new Error("Sovereign router requires authentication and a runtime status provider.");
  }
  if(!pool?.query || !pool?.connect)throw new Error("Sovereign router requires PostgreSQL for private node enrollment.");
  const adminIds=new Set((Array.isArray(securityAdminUserIds)?securityAdminUserIds:[]).map(Number).filter(id=>Number.isSafeInteger(id)&&id>0));
  const router=express.Router();
  const recordSecuritySignal=(method,args)=>{
    if(typeof securityMonitor?.[method]!=="function")return;
    Promise.resolve(securityMonitor[method](args)).catch(error=>console.error("[SOVEREIGN_CONTROL] Security signal failed:",String(error?.message||error).slice(0,160)));
  };
  const requireSecurityAdmin=(req,res)=>{
    if(!adminIds.has(Number(req.user?.id))){
      res.status(403).json({success:false,code:"SECURITY_ADMIN_REQUIRED",error:"Security administrator permission is required."});
      return false;
    }
    if(typeof securityMonitor?.listAlerts!=="function"||typeof securityMonitor?.updateAlertStatus!=="function"){
      res.status(503).json({success:false,code:"SECURITY_MONITOR_UNAVAILABLE",error:"Security alert review is not available."});
      return false;
    }
    return true;
  };
  router.get("/security/alerts",authenticateToken,async(req,res)=>{
    if(!requireSecurityAdmin(req,res))return;
    try{
      const alerts=await securityMonitor.listAlerts(req.query.limit);
      return res.json({success:true,alerts});
    }catch(error){
      console.error("[SOVEREIGN_CONTROL] Security alert list failed:",String(error?.message||error).slice(0,200));
      return res.status(503).json({success:false,code:"SECURITY_ALERT_LIST_FAILED",error:"Could not load security alerts."});
    }
  });
  router.patch("/security/alerts/:alertId",authenticateToken,async(req,res)=>{
    if(!requireSecurityAdmin(req,res))return;
    const alertId=Number(req.params.alertId),status=String(req.body?.status||"");
    if(!Number.isSafeInteger(alertId)||alertId<=0||!["acknowledged","resolved"].includes(status)){
      return res.status(400).json({success:false,code:"SECURITY_ALERT_UPDATE_INVALID",error:"A valid alert ID and status are required."});
    }
    try{
      const alert=await securityMonitor.updateAlertStatus(alertId,status);
      if(!alert)return res.status(404).json({success:false,code:"SECURITY_ALERT_NOT_FOUND",error:"Security alert was not found."});
      return res.json({success:true,alert});
    }catch(error){
      console.error("[SOVEREIGN_CONTROL] Security alert update failed:",String(error?.message||error).slice(0,200));
      return res.status(503).json({success:false,code:"SECURITY_ALERT_UPDATE_FAILED",error:"Could not update the security alert."});
    }
  });
  router.get("/connections",authenticateToken,async(req,res)=>{
    if(typeof controlService?.listConnections!=="function")return res.status(503).json({success:false,code:"CONTROL_SERVICE_UNAVAILABLE",error:"External control connections are unavailable."});
    try{return res.json({success:true,connections:await controlService.listConnections(req.user.id)});}
    catch(error){console.error("[SOVEREIGN_CONTROL] Connection list failed:",String(error?.message||error).slice(0,200));return res.status(503).json({success:false,code:"CONTROL_CONNECTION_LIST_FAILED",error:"Could not load connected providers."});}
  });
  router.post("/connections/:platform",authenticateToken,async(req,res)=>{
    if(typeof controlService?.connectAccount!=="function")return res.status(503).json({success:false,code:"CONTROL_SERVICE_UNAVAILABLE",error:"External control connections are unavailable."});
    try{
      const connection=await controlService.connectAccount({userId:req.user.id,platform:req.params.platform,token:req.body?.token,scopes:req.body?.scopes});
      return res.status(201).json({success:true,connection});
    }catch(error){
      const status=error?.code==="CONTROL_PLATFORM_NOT_SUPPORTED"||error?.code==="CONTROL_SCOPES_INVALID"||error?.code==="CONTROL_TOKEN_INVALID"?400: error?.code==="CONNECTED_PROVIDER_REQUEST_FAILED"?401:error?.code==="CONNECTED_PROVIDER_PERMISSION_DENIED"?403:503;
      const message=error?.code==="CREDENTIAL_KEY_MISSING"?"Server-side credential encryption is not configured; no provider token was stored.":"Provider connection could not be verified. Check the token and requested scopes.";
      return res.status(status).json({success:false,code:error?.code||"CONTROL_CONNECTION_FAILED",error:message});
    }
  });
  router.delete("/connections/:platform",authenticateToken,async(req,res)=>{
    if(typeof controlService?.revokeConnection!=="function")return res.status(503).json({success:false,code:"CONTROL_SERVICE_UNAVAILABLE",error:"External control connections are unavailable."});
    try{
      const connection=await controlService.revokeConnection(req.user.id,req.params.platform);
      if(!connection)return res.status(404).json({success:false,code:"CONTROL_CONNECTION_NOT_FOUND",error:"Active provider connection was not found."});
      return res.json({success:true,connection});
    }catch(error){console.error("[SOVEREIGN_CONTROL] Connection revoke failed:",String(error?.message||error).slice(0,200));return res.status(503).json({success:false,code:"CONTROL_CONNECTION_REVOKE_FAILED",error:"Could not revoke the provider connection."});}
  });
  router.get("/connections/:platform/resources",authenticateToken,async(req,res)=>{
    if(typeof controlService?.listResources!=="function")return res.status(503).json({success:false,code:"CONTROL_SERVICE_UNAVAILABLE",error:"External control connections are unavailable."});
    try{return res.json({success:true,resources:await controlService.listResources({userId:req.user.id,platform:req.params.platform})});}
    catch(error){return res.status(error?.code==="ACCOUNT_CONNECTION_REQUIRED"?404:403).json({success:false,code:error?.code||"CONTROL_RESOURCE_LIST_FAILED",error:"Could not list resources from the connected provider."});}
  });
  router.post("/connections/:platform/actions",authenticateToken,async(req,res)=>{
    if(typeof controlService?.executeAction!=="function")return res.status(503).json({success:false,code:"CONTROL_SERVICE_UNAVAILABLE",error:"External control connections are unavailable."});
    try{
      const result=await controlService.executeAction({
        userId:req.user.id,platform:req.params.platform,operation:req.body?.operation,
        scope:req.body?.scope,input:req.body?.input,approved:req.body?.approved===true,
        idempotencyKey:req.get("Idempotency-Key")||""
      });
      return res.json({success:true,...result});
    }catch(error){
      if(["ACCOUNT_SCOPE_REQUIRED","RESOURCE_OWNERSHIP_NOT_VERIFIED","CONNECTED_PROVIDER_PERMISSION_DENIED"].includes(error?.code))recordSecuritySignal("recordPermissionDenied",{source:req.ip,actor:req.user.id,action:"connected_control:"+String(req.body?.operation||"unknown")});
      if(error?.code==="ACCOUNT_APPROVAL_REQUIRED")return res.status(428).json({success:false,code:error.code,approval:error.approval,error:"Confirm this action explicitly before it is executed."});
      const status=error?.code==="ACCOUNT_CONNECTION_REQUIRED"?404:
        ["ACCOUNT_SCOPE_REQUIRED","CONTROL_SCOPE_MISMATCH","RESOURCE_OWNERSHIP_NOT_VERIFIED","CONNECTED_PROVIDER_PERMISSION_DENIED"].includes(error?.code)?403:
        ["CONTROL_IDEMPOTENCY_KEY_REQUIRED","CONTROL_IDEMPOTENCY_CONFLICT","CONTROL_ACTION_NOT_REPLAYED"].includes(error?.code)?409:
        ["CONTROL_OPERATION_NOT_ALLOWED","CONTROL_PLATFORM_NOT_SUPPORTED"].includes(error?.code)?400:502;
      return res.status(status).json({success:false,code:error?.code||"CONTROL_ACTION_FAILED",error:"The connected-system action was not completed."});
    }
  });
  router.get("/departments",authenticateToken,(_req,res)=>{
    return res.json({success:true,departments:listDepartments(),competition:{status:"NOT_YET_RUN",requires:"independently verified evidence for every department"}});
  });
  router.get("/status",authenticateToken,async(req,res)=>{
    try {
      const snapshot=await statusProvider(req.user.id);
      return res.json({success:true,capabilities:buildCapabilityMatrix(snapshot||{})});
    } catch(error) {
      console.error("[SOVEREIGN_CONTROL] Status unavailable:",String(error?.message||error).slice(0,300));
      return res.status(503).json({success:false,code:"SOVEREIGN_STATUS_UNAVAILABLE",error:"Capability status is temporarily unavailable."});
    }
  });
  router.post("/nodes/challenge",authenticateToken,async(req,res)=>{
    const nodeLabel=String(req.body?.nodeLabel||"").trim().slice(0,80);
    if(!nodeLabel)return res.status(400).json({success:false,code:"MESH_NODE_LABEL_REQUIRED",error:"A node label is required."});
    try{
      const challenge=await meshStore.createNodeChallenge(pool,{ownerUserId:req.user.id,nodeLabel});
      return res.status(201).json({success:true,challenge});
    }catch(error){
      const limited=error?.code==="MESH_CHALLENGE_RATE_LIMIT";
      return res.status(limited?429:503).json({success:false,code:error?.code||"MESH_CHALLENGE_FAILED",error:limited?"Too many active node enrollment challenges. Try again later.":"Could not create a private node enrollment challenge."});
    }
  });
  router.post("/nodes/enroll",authenticateToken,async(req,res)=>{
    const challengeId=String(req.body?.challengeId||"").trim();
    const publicKeyPem=String(req.body?.publicKeyPem||"");
    const signature=String(req.body?.signature||"");
    if(!/^[0-9a-f-]{36}$/i.test(challengeId)||publicKeyPem.length>5000||signature.length>1000||!publicKeyPem||!signature){
      return res.status(400).json({success:false,code:"MESH_ENROLLMENT_INPUT_INVALID",error:"A valid challenge ID, Ed25519 public key and signature are required."});
    }
    try{
      const node=await meshStore.enrollNode(pool,{ownerUserId:req.user.id,challengeId,publicKeyPem,signature});
      return res.status(201).json({success:true,node});
    }catch(error){
      const status=error?.code==="MESH_CHALLENGE_NOT_FOUND"?404:
        error?.code==="MESH_NODE_ALREADY_ENROLLED"||error?.code==="MESH_CHALLENGE_ALREADY_USED"?409:400;
      return res.status(status).json({success:false,code:error?.code||"MESH_ENROLLMENT_FAILED",error:"Private node enrollment was rejected. Create a new challenge and verify the node key."});
    }
  });
  router.get("/nodes",authenticateToken,async(req,res)=>{
    try{
      const nodes=await meshStore.listOwnedNodes(pool,req.user.id);
      return res.json({success:true,nodes});
    }catch(error){
      console.error("[SOVEREIGN_CONTROL] Node list failed:",String(error?.message||error).slice(0,200));
      return res.status(503).json({success:false,code:"MESH_NODE_LIST_FAILED",error:"Could not load enrolled private nodes."});
    }
  });
  router.post("/nodes/:nodeId/heartbeat",async(req,res)=>{
    if(typeof meshStore.recordNodeHeartbeat!=="function")return res.status(503).json({success:false,code:"MESH_HEARTBEAT_UNAVAILABLE",error:"Private mesh heartbeat is unavailable."});
    try{
      const result=await meshStore.recordNodeHeartbeat(pool,{
        nodeId:req.params.nodeId,timestamp:req.body?.timestamp,nonce:req.body?.nonce,signature:req.body?.signature
      });
      return res.json({success:true,heartbeat:result});
    }catch(error){
      if(["MESH_HEARTBEAT_SIGNATURE_INVALID","MESH_HEARTBEAT_REPLAY"].includes(error?.code))recordSecuritySignal("recordIntegrityFailure",{source:req.ip,component:"mesh_heartbeat"});
      const status=error?.code==="MESH_NODE_NOT_FOUND"?404:
        ["MESH_NODE_NOT_ACTIVE","MESH_NODE_LEASE_EXPIRED"].includes(error?.code)?403:
        error?.code==="MESH_HEARTBEAT_SIGNATURE_INVALID"?401:
        error?.code==="MESH_HEARTBEAT_REPLAY"?409:
        String(error?.code||"").startsWith("MESH_HEARTBEAT_")||error?.code==="MESH_NODE_ID_INVALID"?400:503;
      return res.status(status).json({success:false,code:error?.code||"MESH_HEARTBEAT_FAILED",error:"Private mesh heartbeat was rejected."});
    }
  });
  router.post("/nodes/:nodeId/revoke",authenticateToken,async(req,res)=>{
    const nodeId=String(req.params.nodeId||"");
    if(!/^[a-f0-9]{64}$/i.test(nodeId))return res.status(400).json({success:false,code:"MESH_NODE_ID_INVALID",error:"Invalid private node ID."});
    try{
      const node=await meshStore.revokeOwnedNode(pool,{ownerUserId:req.user.id,nodeId});
      if(!node)return res.status(404).json({success:false,code:"MESH_NODE_NOT_FOUND",error:"Active node was not found for this account."});
      return res.json({success:true,node});
    }catch(error){
      console.error("[SOVEREIGN_CONTROL] Node revoke failed:",String(error?.message||error).slice(0,200));
      return res.status(503).json({success:false,code:"MESH_NODE_REVOKE_FAILED",error:"Could not revoke the private node."});
    }
  });
  return router;
}
module.exports={createSovereignRouter};
