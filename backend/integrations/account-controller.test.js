"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createConnectionDescriptor,executeConnectedAction}=require("./account-controller");
test("connection descriptor preserves each least-privilege scope",()=>{
  const connection=createConnectionDescriptor({id:3,userId:9,platform:"github",scopes:["repo:read","repo:write","pull_request:write"],status:"active"});
  assert.deepEqual(connection.scopes,["repo:read","repo:write","pull_request:write"]);
});
test("connected actions enforce scopes and high-risk explicit approval",async()=>{
  const connection=createConnectionDescriptor({id:3,userId:9,platform:"github",scopes:["repo:read","repo:write","pull_request:write"],status:"active"});
  const provider={execute:async()=>({ok:true})};
  const read=await executeConnectedAction({connection,operation:"read",scope:"repo:read",provider});
  assert.deepEqual(read.result,{ok:true});
  await assert.rejects(()=>executeConnectedAction({connection,operation:"publish",scope:"pull_request:write",provider}),e=>e.code==="ACCOUNT_APPROVAL_REQUIRED");
  await assert.rejects(()=>executeConnectedAction({connection,operation:"create_branch",scope:"repo:write",provider}),e=>e.code==="ACCOUNT_APPROVAL_REQUIRED");
  const write=await executeConnectedAction({connection,operation:"publish",scope:"pull_request:write",authorized:true,provider});
  assert.equal(write.approval.required,true);
  await assert.rejects(()=>executeConnectedAction({connection,operation:"read",scope:"workflow:read",provider}),e=>e.code==="ACCOUNT_SCOPE_REQUIRED");
});
