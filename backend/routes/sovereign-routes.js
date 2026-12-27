"use strict";
const express=require("express");
const {buildCapabilityMatrix}=require("../core/autonomy-governance");

function createSovereignRouter({authenticateToken,statusProvider}={}) {
  if(typeof authenticateToken!=="function" || typeof statusProvider!=="function") {
    throw new Error("Sovereign router requires authentication and a runtime status provider.");
  }
  const router=express.Router();
  router.get("/status",authenticateToken,async(_req,res)=>{
    try {
      const snapshot=await statusProvider();
      return res.json({success:true,capabilities:buildCapabilityMatrix(snapshot||{})});
    } catch(error) {
      console.error("[SOVEREIGN_CONTROL] Status unavailable:",String(error?.message||error).slice(0,300));
      return res.status(503).json({success:false,code:"SOVEREIGN_STATUS_UNAVAILABLE",error:"Capability status is temporarily unavailable."});
    }
  });
  return router;
}
module.exports={createSovereignRouter};
