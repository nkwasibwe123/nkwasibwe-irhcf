"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createGitHubControlProvider,createRenderControlProvider}=require("./sovereign-control-providers");
function response(payload,status=200,headers={}){return {ok:status>=200&&status<300,status,headers:{get:name=>headers[name.toLowerCase()]||null},json:async()=>payload};}
test("GitHub connector verifies identity and lists only repositories visible to the token",async()=>{
  const calls=[];
  const provider=createGitHubControlProvider({token:"ghp-test",fetchImpl:async(url,options)=>{calls.push({url,options});return url.endsWith("/user")?response({id:12,login:"owner"},200,{"x-oauth-scopes":"repo"}):response([{full_name:"owner/repo",name:"repo",owner:{login:"owner"},private:true,default_branch:"main",updated_at:"2026-12-27"}]);}});
  const identity=await provider.verify();
  assert.equal(identity.login,"owner");
  const repos=await provider.execute({operation:"list_repositories",scope:"repo:read"});
  assert.equal(repos[0].fullName,"owner/repo");
  assert.equal(calls[0].options.headers.authorization,"Bearer ghp-test");
});
test("GitHub connector refuses repositories without admin permission and unsafe branch names",async()=>{
  const provider=createGitHubControlProvider({token:"token",fetchImpl:async()=>response({id:1,login:"user",permissions:{admin:false}})});
  await assert.rejects(()=>provider.execute({operation:"get_repository",scope:"repo:read",input:{owner:"someone",repo:"repo"}}),e=>e.code==="RESOURCE_OWNERSHIP_NOT_VERIFIED");
  const ownerProvider=createGitHubControlProvider({token:"token",fetchImpl:async(url)=>url.endsWith("/user")?response({id:1,login:"user"}):response({permissions:{admin:true},object:{sha:"a".repeat(40)},ref:"refs/heads/x"})});
  await assert.rejects(()=>ownerProvider.execute({operation:"create_branch",scope:"repo:write",input:{owner:"user",repo:"repo",branchName:"../../main"}}));
});
test("GitHub connector opens draft pull requests only and requires exact write scope",async()=>{
  let body;
  const provider=createGitHubControlProvider({token:"token",fetchImpl:async(url,options)=>{body=options.body?JSON.parse(options.body):null;return response({permissions:{admin:true},number:3,html_url:"https://github.com/u/r/pull/3",state:"open",draft:true});}});
  const result=await provider.execute({operation:"create_pull_request",scope:"pull_request:write",input:{owner:"u",repo:"r",title:"Safe change",headBranch:"feature",baseBranch:"main"}});
  assert.equal(result.draft,true);
  assert.equal(body.draft,true);
  await assert.rejects(()=>provider.execute({operation:"create_pull_request",scope:"repo:read",input:{owner:"u",repo:"r",title:"x",headBranch:"a"}}),e=>e.code==="CONTROL_SCOPE_MISMATCH");
});
test("Render connector lists only services returned by the connected account and gates deploy scope",async()=>{
  const calls=[];
  const provider=createRenderControlProvider({token:"rnd_test",fetchImpl:async(url,options)=>{calls.push({url,options});if(url.endsWith("/v1/services?limit=100"))return response([{service:{id:"srv_123",name:"IRHCF",type:"web_service"}}]);if(url.includes("/deploys?limit=20"))return response([{id:"dep_old",status:"live"}]);if(url.includes("/deploys"))return response({id:"dep_1",status:"created"});return response({id:"srv_123",name:"IRHCF"});}});
  const identity=await provider.verify();
  assert.equal(identity.serviceCount,1);
  const services=await provider.execute({operation:"list_services",scope:"render:read"});
  assert.equal(services[0].id,"srv_123");
  await assert.rejects(()=>provider.execute({operation:"trigger_deploy",scope:"render:read",input:{serviceId:"srv_123"}}),e=>e.code==="CONTROL_SCOPE_MISMATCH");
  const deploy=await provider.execute({operation:"trigger_deploy",scope:"render:deploy",input:{serviceId:"srv_123"}});
  assert.equal(deploy.id,"dep_1");
  assert.equal(calls.at(-1).options.method,"POST");
});
test("Render connector refuses services not listed for the connected token",async()=>{
  const provider=createRenderControlProvider({token:"token",fetchImpl:async()=>response([])});
  await assert.rejects(()=>provider.execute({operation:"get_service",scope:"render:read",input:{serviceId:"srv_other"}}),e=>e.code==="RESOURCE_OWNERSHIP_NOT_VERIFIED");
});

test("Render service and deployment reads omit environment secrets and raw provider payloads",async()=>{
  const provider=createRenderControlProvider({token:"token",fetchImpl:async(url)=>{
    if(url.endsWith("/v1/services?limit=100"))return response([{service:{id:"srv_safe",name:"IRHCF",type:"web_service"}}]);
    if(url.endsWith("/v1/services/srv_safe"))return response({service:{id:"srv_safe",name:"IRHCF",envVars:[{key:"SECRET",value:"never-return"}],repo:"https://github.com/o/r"}});
    if(url.includes("/deploys?limit=20"))return response([{id:"dep_safe",status:"live",commit:{id:"abc",message:"release"},secret:"do-not-return"}]);
    return response({});
  }});
  const service=await provider.execute({operation:"get_service",scope:"render:read",input:{serviceId:"srv_safe"}});
  assert.equal(service.repo,"https://github.com/o/r");
  assert.equal(Object.hasOwn(service,"envVars"),false);
  const deploys=await provider.execute({operation:"list_deploys",scope:"render:read",input:{serviceId:"srv_safe"}});
  assert.equal(deploys[0].commitId,"abc");
  assert.equal(Object.hasOwn(deploys[0],"secret"),false);
});
