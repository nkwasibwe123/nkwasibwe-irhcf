"use strict";
const crypto=require("node:crypto");

/**
 * Capacity adapter backed by the durable collaboration service. Reservations
 * are committed before sandbox dispatch and released in a second committed
 * mutation after the worker returns or fails.
 */
function createDurableWorkforceWorkerAdapter({collaborationService,workerAdapter}={}){
 if(!collaborationService||typeof collaborationService.reserveAgentTask!=="function"||
    typeof collaborationService.releaseAgentTask!=="function"||
    typeof collaborationService.listAgents!=="function"){
  throw new TypeError("A durable collaboration service with workforce reservation methods is required");
 }
 if(!workerAdapter||typeof workerAdapter.runPart!=="function"){
  throw new TypeError("A trusted sandbox worker adapter is required");
 }
 async function runPart(input={}){
  const {planId,part,workerId}=input;
  if(typeof planId!=="string"||!planId.trim()||!part||typeof part!=="object"||
     typeof part.partId!=="string"||typeof workerId!=="string"||!workerId.trim()){
   throw new TypeError("Plan, part and assigned worker identities are required");
  }
  if(typeof part.departmentId!=="string"||!part.departmentId.trim()||
     !Array.isArray(part.requiredCapabilities)||part.requiredCapabilities.length<1){
   throw new Error("Work part must declare its department and required capabilities");
  }
  const agent=(await collaborationService.listAgents()).find(item=>item.agentId===workerId);
  if(!agent)throw new Error("Assigned worker is not a registered HAND OF GOD specialist");
  if(agent.departmentId!==part.departmentId)throw new Error("Registered specialist belongs to a different department");
  const missing=part.requiredCapabilities.filter(cap=>!agent.capabilities.includes(cap));
  if(missing.length)throw new Error("Registered specialist lacks required capabilities: "+missing.join(", "));
  const reservationId="hogpart-"+crypto.createHash("sha256").update(planId+"\n"+part.partId).digest("hex").slice(0,40);
  await collaborationService.reserveAgentTask({
   reservationId,agentId:workerId,departmentId:part.departmentId,
   capabilities:part.requiredCapabilities
  });
  let result,error;
  try{result=await workerAdapter.runPart(input);}
  catch(caught){error=caught;}
  try{await collaborationService.releaseAgentTask(reservationId);}
  catch(releaseError){
   if(error)throw new AggregateError([error,releaseError],"Sandbox execution failed and workforce capacity release also failed");
   throw new Error("Sandbox returned but durable workforce capacity could not be released: "+String(releaseError.message||releaseError));
  }
  if(error)throw error;
  return result;
 }
 return Object.freeze({runPart});
}
module.exports={createDurableWorkforceWorkerAdapter};
