"use strict";
const express=require("express");
const {buildCapabilityMatrix}=require("../core/autonomy-governance");
const defaultMeshStore=require("../core/private-mesh-store");

function createSovereignRouter({pool,authenticateToken,statusProvider,meshStore=defaultMeshStore,securityMonitor=null,securityAdminUserIds=[]}={}) {
  if(typeof authenticateToken!=="function" || typeof statusProvider!=="function") {
    throw new Error("Sovereign router requires authentication and a runtime status provider.");
  }
  if(!pool?.query || !pool?.connect)throw new Error("Sovereign router requires PostgreSQL for private node enrollment.");
  const adminIds=new Set((Array.isArray(securityAdminUserIds)?securityAdminUserIds:[]).map(Number).filter(id=>Number.isSafeInteger(id)&&id>0));
  const router=express.Router();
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
  router.get("/status",authenticateToken,async(_req,res)=>{
    try {
      const snapshot=await statusProvider();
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
