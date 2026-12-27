"use strict";
const path=require("node:path");
const fs=require("node:fs");
const ALLOWED_PREFIXES=["backend/core/","backend/routes/","backend/capabilities/","backend/agents/","docs/"];
const BLOCKED_BASENAMES=new Set(["server.js","config.js","package.json","package-lock.json",".env",".env.local",".npmrc"]);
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
    if(BLOCKED_BASENAMES.has(basename)||/(^|\/)\.git(\/|$)/.test(normalized)||/(^|\/)node_modules(\/|$)/.test(normalized))throw new Error("Candidate may not change protected project or dependency files.");
    if(seen.has(normalized))throw new Error("Candidate contains duplicate file paths.");
    if(!content.trim()||Buffer.byteLength(content,"utf8")>MAX_FILE_BYTES)throw new Error("Candidate file content is empty or too large.");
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
module.exports={ALLOWED_PREFIXES,validateCandidateFiles,parseCandidate,safeWriteCandidate};
