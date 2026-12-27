"use strict";
const GITHUB_API="https://api.github.com";
const RENDER_API="https://api.render.com";
function clean(v,max=500){return String(v??"").replace(/[\u0000-\u001f\u007f]/g," ").trim().slice(0,max);}
function safeRepoPart(v){const value=clean(v,100);if(!/^[A-Za-z0-9_.-]+$/.test(value)||value==="."||value==="..")throw new Error("Repository owner/name is invalid.");return value;}
function requireScope(scope,expected){if(scope!==expected)throw Object.assign(new Error("Connected account scope does not match the requested operation."),{code:"CONTROL_SCOPE_MISMATCH"});}
async function requestJson(fetchImpl,url,{token,method="GET",body=null,headers={}}={}){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),15000);
  try{
    const response=await fetchImpl(url,{method,headers:{accept:"application/vnd.github+json",authorization:"Bearer "+token,"x-github-api-version":"2022-11-28",...(body?{"content-type":"application/json"}:{}),...headers},...(body?{body:JSON.stringify(body)}:{}),redirect:"error",signal:controller.signal});
    const payload=await response.json().catch(()=>({}));
    if(!response.ok){const error=new Error("External provider request failed with HTTP "+response.status+".");error.code=response.status===403?"CONNECTED_PROVIDER_PERMISSION_DENIED":"CONNECTED_PROVIDER_REQUEST_FAILED";error.status=response.status;throw error;}
    return {payload,response};
  }finally{clearTimeout(timer);}
}
function createGitHubControlProvider({token,fetchImpl=globalThis.fetch}={}){
  if(!clean(token,8000)||typeof fetchImpl!=="function")throw new Error("GitHub token and fetch implementation are required.");
  const api=(path,options={})=>requestJson(fetchImpl,GITHUB_API+path,{token,...options});
  async function verify(){
    const {payload,response}=await api("/user");
    const login=clean(payload.login,100),id=Number(payload.id);
    if(!login||!Number.isSafeInteger(id))throw new Error("GitHub identity verification failed.");
    return {externalAccountId:String(id),displayName:login,login,scopes:String(response.headers?.get?.("x-oauth-scopes")||"").split(",").map(x=>x.trim()).filter(Boolean)};
  }
  async function ownedAdminRepo(owner,name){
    const safeOwner=safeRepoPart(owner),safeName=safeRepoPart(name);
    const {payload}=await api("/repos/"+encodeURIComponent(safeOwner)+"/"+encodeURIComponent(safeName));
    if(payload?.permissions?.admin!==true)throw Object.assign(new Error("The connected GitHub account does not have administrator permission for this repository."),{code:"RESOURCE_OWNERSHIP_NOT_VERIFIED"});
    return {owner:safeOwner,name:safeName,repo:payload};
  }
  async function execute({operation,scope,input={}}={}){
    const data=input&&typeof input==="object"?input:{};
    if(operation==="list_repositories"){
      requireScope(scope,"repo:read");
      const {payload}=await api("/user/repos?per_page=100&sort=updated");
      return (Array.isArray(payload)?payload:[]).map(r=>({owner:r.owner?.login,name:r.name,fullName:r.full_name,private:Boolean(r.private),defaultBranch:r.default_branch,updatedAt:r.updated_at}));
    }
    const {owner,name}=await ownedAdminRepo(data.owner,data.repo);
    if(operation==="get_repository"){
      requireScope(scope,"repo:read");
      const repo=await api("/repos/"+encodeURIComponent(owner)+"/"+encodeURIComponent(name));
      return {fullName:repo.payload.full_name,private:Boolean(repo.payload.private),defaultBranch:repo.payload.default_branch,permissions:repo.payload.permissions};
    }
    if(operation==="list_workflows"){
      requireScope(scope,"workflow:read");
      const {payload}=await api("/repos/"+owner+"/"+name+"/actions/workflows?per_page=100");
      return (payload.workflows||[]).map(w=>({id:w.id,name:w.name,path:w.path,state:w.state}));
    }
    if(operation==="list_workflow_runs"){
      requireScope(scope,"workflow:read");
      const {payload}=await api("/repos/"+owner+"/"+name+"/actions/runs?per_page=20");
      return (payload.workflow_runs||[]).map(w=>({id:w.id,name:w.name,status:w.status,conclusion:w.conclusion,createdAt:w.created_at,htmlUrl:w.html_url}));
    }
    if(operation==="create_branch"){
      requireScope(scope,"repo:write");
      const base=clean(data.baseRef||"main",100),branch=clean(data.branchName,100);
      if(!/^[A-Za-z0-9._/-]+$/.test(base)||!branch||!/^[A-Za-z0-9._/-]+$/.test(branch)||branch.startsWith("/")||branch.includes("..")||branch.includes("//"))throw new Error("Git branch names are invalid.");
      const baseRef=await api("/repos/"+owner+"/"+name+"/git/ref/heads/"+base.split("/").map(encodeURIComponent).join("/"));
      const created=await api("/repos/"+owner+"/"+name+"/git/refs",{method:"POST",body:{ref:"refs/heads/"+branch,sha:baseRef.payload.object.sha}});
      return {ref:created.payload.ref,sha:created.payload.object.sha};
    }
    if(operation==="create_pull_request"){
      requireScope(scope,"pull_request:write");
      const title=clean(data.title,120),head=clean(data.headBranch,120),base=clean(data.baseBranch||"main",120),body=clean(data.body,5000);
      if(!title||!head||!base)throw new Error("Pull request title and branches are required.");
      const created=await api("/repos/"+owner+"/"+name+"/pulls",{method:"POST",body:{title,head,base,body,draft:true}});
      return {number:created.payload.number,url:created.payload.html_url,state:created.payload.state,draft:created.payload.draft};
    }
    throw Object.assign(new Error("GitHub operation is not supported."),{code:"CONTROL_OPERATION_NOT_ALLOWED"});
  }
  return {verify,execute};
}
function createRenderControlProvider({token,fetchImpl=globalThis.fetch}={}){
  if(!clean(token,8000)||typeof fetchImpl!=="function")throw new Error("Render token and fetch implementation are required.");
  const api=(path,options={})=>requestJson(fetchImpl,RENDER_API+path,{token,...options,headers:{...(options.headers||{}),accept:"application/json"}});
  async function listRawServices(){
    const {payload}=await api("/v1/services?limit=100");
    if(Array.isArray(payload))return payload;
    return Array.isArray(payload.services)?payload.services:[];
  }
  function unwrapService(item){return item?.service||item;}
  async function verify(){
    const services=await listRawServices();
    return {externalAccountId:"render-connected-account",displayName:"Render account",serviceCount:services.length};
  }
  async function findOwnedService(serviceId){
    const id=clean(serviceId,120);
    if(!/^[A-Za-z0-9_-]+$/.test(id))throw new Error("Render service ID is invalid.");
    const services=await listRawServices();
    const found=services.map(unwrapService).find(item=>String(item?.id||"")===id);
    if(!found)throw Object.assign(new Error("The service is not visible to the connected Render account."),{code:"RESOURCE_OWNERSHIP_NOT_VERIFIED"});
    return found;
  }
  async function execute({operation,scope,input={}}={}){
    const data=input&&typeof input==="object"?input:{};
    if(operation==="list_services"){
      requireScope(scope,"render:read");
      return (await listRawServices()).map(unwrapService).map(s=>({id:s.id,name:s.name,type:s.type,region:s.region,suspended:s.suspended,updatedAt:s.updatedAt||s.updated_at||null}));
    }
    const service=await findOwnedService(data.serviceId);
    if(operation==="get_service"){
      requireScope(scope,"render:read");
      const {payload}=await api("/v1/services/"+encodeURIComponent(service.id));
      const item=payload?.service||payload;
      return {id:item.id,name:item.name,type:item.type,region:item.region,repo:item.repo,branch:item.branch,plan:item.plan,suspended:item.suspended,createdAt:item.createdAt||item.created_at,updatedAt:item.updatedAt||item.updated_at};
    }
    if(operation==="list_deploys"){
      requireScope(scope,"render:read");
      const {payload}=await api("/v1/services/"+encodeURIComponent(service.id)+"/deploys?limit=20");
      const rows=Array.isArray(payload)?payload:(payload.deploys||[]);
      return rows.map(item=>({id:item.id,status:item.status,createdAt:item.createdAt||item.created_at,finishedAt:item.finishedAt||item.finished_at,commitId:item.commit?.id||item.commitId,commitMessage:item.commit?.message||item.commitMessage,trigger:item.trigger}));
    }
    if(operation==="trigger_deploy"){
      requireScope(scope,"render:deploy");
      const {payload}=await api("/v1/services/"+encodeURIComponent(service.id)+"/deploys",{method:"POST",body:{clearCache:"do_not_clear"}});
      return {id:payload.id,status:payload.status,createdAt:payload.createdAt};
    }
    throw Object.assign(new Error("Render operation is not supported."),{code:"CONTROL_OPERATION_NOT_ALLOWED"});
  }
  return {verify,execute};
}
module.exports={createGitHubControlProvider,createRenderControlProvider};
