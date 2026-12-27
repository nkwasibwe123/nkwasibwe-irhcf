"use strict";
const path=require("node:path");
const fs=require("node:fs");
const ALLOWED_PREFIXES=["backend/core/","backend/routes/","backend/capabilities/","backend/agents/","docs/"];
const BLOCKED_BASENAMES=new Set(["server.js","config.js","package.json","package-lock.json",".env",".env.local",".npmrc"]);
const BLOCKED_NAME_PATTERN=/(^\.env(?:\.|$)|secret|credential|private[-_]?key|\.(?:pem|key|p12|pfx))/i;
const MAX_FILES=8,MAX_FILE_BYTES=50000,MAX_TOTAL_BYTES=180000;
function validateCandidateFiles(files){
  if(!Array.isArray(files)||files.length<1||files.length>MAX_FILES)throw new Error("Candidate must contain 1 to "+MAX_FILES+" files.");
  let total=0;const seen=new Set();
  return files.map((item,index)=>{
    const name=String(item?.path||"");
    const content=String(item?.content??"");
    if(!name||name.includes("\\")||name.startsWith("/")||name.includes("\0"))throw new Error("Candidate file path is invalid.");
    const normalized=path.posix.normalize(name);
    if(normalized!==name||normalized===".."||normalized.startsWith("../"))throw new Error("Candidate file path traversal is not allowed.");
    if(!ALLOWED_PREFIXES.some(prefix=>normalized.startsWith(prefix)))throw new Error("Candidate path is outside the approved source/documentation areas: "+normalized);
    const basename=path.posix.basename(normalized);
    if(BLOCKED_BASENAMES.has(basename)||BLOCKED_NAME_PATTERN.test(basename)||/(^|\/)\.git(\/|$)/.test(normalized)||/(^|\/)node_modules(\/|$)/.test(normalized))throw new Error("Candidate may not change protected project or dependency files.");
    if(seen.has(normalized))throw new Error("Candidate contains duplicate file paths.");
    if(!content.trim()||Buffer.byteLength(content,"utf8")>MAX_FILE_BYTES)throw new Error("Candidate file content is empty or too large.");
    if(/^(<<<<<<<|=======|>>>>>>>)( |$)/m.test(content)||content.split("\n").some(line=>/[ \t]+$/.test(line)))throw new Error("Candidate contains conflict markers or trailing whitespace.");
    total+=Buffer.byteLength(content,"utf8");
    if(total>MAX_TOTAL_BYTES)throw new Error("Candidate exceeds the total content limit.");
    seen.add(normalized);
    return {path:normalized,content};
  });
}
function parseCandidate(raw){
  let value=String(raw||"").trim();
  value=value.replace(/^\s*```(?:json)?\s*/i,"").replace(/\s*```\s*$/,"");
  const parsed=JSON.parse(value);
  if(!parsed||typeof parsed!=="object"||!Array.isArray(parsed.files))throw new Error("Local model response must be a JSON object with a files array.");
  const summary=String(parsed.summary||"IRHCF local candidate").trim().slice(0,120);
  return {summary,files:validateCandidateFiles(parsed.files)};
}
function safeWriteCandidate(root,file){
  const base=fs.realpathSync(root);
  const parts=file.path.split("/");
  let current=base;
  for(const segment of parts.slice(0,-1)){
    current=path.join(current,segment);
    try{
      const stat=fs.lstatSync(current);
      if(stat.isSymbolicLink()||!stat.isDirectory())throw new Error("Candidate path crosses a non-directory or symbolic link.");
    }catch(error){
      if(error.code!=="ENOENT")throw error;
      fs.mkdirSync(current,{mode:0o700});
    }
  }
  const target=path.join(current,parts.at(-1));
  try{
    const stat=fs.lstatSync(target);
    if(stat.isSymbolicLink()||!stat.isFile())throw new Error("Candidate target is not a regular file.");
  }catch(error){if(error.code!=="ENOENT")throw error;}
  fs.writeFileSync(target,file.content,{encoding:"utf8",mode:0o600});
  return target;
}

function assertLocalModelEndpoint(value){
  const parsed=new URL(String(value||""));
  const host=parsed.hostname.replace(/^\\[|\\]$/g,"").toLowerCase();
  if(parsed.protocol!=="http:"||!["localhost","127.0.0.1","::1"].includes(host)||parsed.username||parsed.password||parsed.search||parsed.hash){
    throw new Error("Local self-builder accepts only an HTTP loopback model endpoint; remote AI endpoints are blocked.");
  }
  return parsed.toString();
}
function buildLocalContext(root,goal,fileList){
  const tokens=String(goal||"").toLowerCase().match(/[a-z0-9_-]{4,}/g)||[];
  const paths=(fileList||[]).filter(name=>ALLOWED_PREFIXES.some(prefix=>name.startsWith(prefix))&&!BLOCKED_BASENAMES.has(path.posix.basename(name))&&!BLOCKED_NAME_PATTERN.test(path.posix.basename(name)));
  paths.sort((a,b)=>{
    const score=name=>tokens.reduce((n,t)=>n+(name.toLowerCase().includes(t)?1:0),0);
    return score(b)-score(a)||a.localeCompare(b);
  });
  let total=0;const selected=[];
  for(const name of paths){
    if(selected.length>=6||total>=30000)break;
    const full=path.resolve(root,name);
    const base=path.resolve(root);
    if(!full.startsWith(base+path.sep))continue;
    const segments=name.split("/");
    let cursor=base,unsafe=false;
    for(const segment of segments){
      cursor=path.join(cursor,segment);
      try{const part=fs.lstatSync(cursor);if(part.isSymbolicLink()){unsafe=true;break;}}
      catch{unsafe=true;break;}
    }
    if(unsafe)continue;
    let stat;try{stat=fs.lstatSync(full);}catch{continue;}
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size>12000)continue;
    let content=fs.readFileSync(full,"utf8");
    content=content.split("\n").filter(line=>!/(api[_-]?key|secret|token|password|private[_ ]key)\s*[:=]/i.test(line)).join("\n").slice(0,8000);
    const size=Buffer.byteLength(content,"utf8");
    if(!content.trim()||total+size>30000)continue;
    selected.push({path:name,content});total+=size;
  }
  return selected;
}
module.exports={ALLOWED_PREFIXES,validateCandidateFiles,parseCandidate,safeWriteCandidate,assertLocalModelEndpoint,buildLocalContext};
