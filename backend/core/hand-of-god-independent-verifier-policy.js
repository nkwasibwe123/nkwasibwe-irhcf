"use strict";

/**
 * Prevents a worker from reviewing their own task through a different identity
 * namespace: authenticated user IDs must be resolved to logical agent IDs
 * before comparing reviewer and assignee identities.
 */
function createIndependentVerifierPolicy({identityRepository,isRegistryAuthorized}={}){
 if(!identityRepository||typeof identityRepository.resolveAgentId!=="function"){
  throw new TypeError("A trusted worker identity repository is required");
 }
 if(typeof isRegistryAuthorized!=="function"){
  throw new TypeError("An independent verifier registry policy is required");
 }
 async function isAuthorizedVerifier(details={}){
  const verifierId=String(details.verifierId||"");
  const assigneeId=String(details.assigneeId||"");
  const taskCreatorId=String(details.taskCreatorId||"");
  if(!verifierId||!assigneeId||verifierId===taskCreatorId)return false;
  const mappedAgentId=await identityRepository.resolveAgentId(verifierId);
  if(mappedAgentId&&mappedAgentId===assigneeId)return false;
  return (await isRegistryAuthorized(details))===true;
 }
 return Object.freeze({isAuthorizedVerifier});
}
module.exports={createIndependentVerifierPolicy};
