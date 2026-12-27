"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {validateCandidateFiles,parseCandidate,safeWriteCandidate,assertLocalModelEndpoint,buildLocalContext}=require("./termux-self-builder-core");
test("candidate parser accepts only bounded allowlisted source and docs paths",()=>{
  const candidate=parseCandidate(JSON.stringify({summary:"Add capability",files:[{path:"backend/core/new-capability.js",content:"module.exports = true;"}]}));
  assert.equal(candidate.files.length,1);
  assert.equal(candidate.summary,"Add capability");
});
test("candidate parser rejects traversal, protected files, duplicates and oversized payloads",()=>{
  assert.throws(()=>validateCandidateFiles([{path:"../../.env",content:"x"}]));
  assert.throws(()=>validateCandidateFiles([{path:"backend/server.js",content:"x"}]));
  assert.throws(()=>validateCandidateFiles([{path:"docs/private-key.pem",content:"x"}]));
  assert.throws(()=>validateCandidateFiles([{path:"backend/core/secrets.js",content:"x"}]));
  assert.throws(()=>validateCandidateFiles([{path:"backend/core/a.js",content:"x"},{path:"backend/core/a.js",content:"y"}]));
  assert.throws(()=>validateCandidateFiles([{path:"docs/a.md",content:"x".repeat(50001)}]));
  assert.throws(()=>validateCandidateFiles([{path:"docs/a.md",content:"<<<<<<< HEAD\\nconflict"}]));
  assert.throws(()=>validateCandidateFiles([{path:"docs/a.md",content:"trailing space "} ]));
  assert.throws(()=>parseCandidate("not json"));
});
test("safe writer refuses symlink traversal and writes only under repository root",()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"irhcf-builder-"));
  try{
    const outside=fs.mkdtempSync(path.join(os.tmpdir(),"irhcf-outside-"));
    fs.symlinkSync(outside,path.join(root,"backend"),"dir");
    assert.throws(()=>safeWriteCandidate(root,{path:"backend/core/pwn.js",content:"bad"}));
    fs.unlinkSync(path.join(root,"backend"));
    const target=safeWriteCandidate(root,{path:"docs/candidate.md",content:"safe"});
    assert.equal(fs.readFileSync(target,"utf8"),"safe");
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test("self-builder rejects remote model endpoints and accepts loopback only",()=>{
  assert.equal(assertLocalModelEndpoint("http://127.0.0.1:8080/v1/chat/completions"),"http://127.0.0.1:8080/v1/chat/completions");
  assert.throws(()=>assertLocalModelEndpoint("https://api.example.com/v1/chat/completions"));
  assert.throws(()=>assertLocalModelEndpoint("http://192.0.2.1:8080/v1/chat/completions"));
});
test("local context builder selects bounded source files and redacts credential assignments",()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"irhcf-context-"));
  try{
    fs.mkdirSync(path.join(root,"backend/core"),{recursive:true});
    fs.writeFileSync(path.join(root,"backend/core/local-agent.js"),"const apiKey = \"do-not-share\";\nmodule.exports = true;");
    const context=buildLocalContext(root,"local agent",["backend/core/local-agent.js"]);
    assert.equal(context.length,1);
    assert.equal(context[0].content.includes("do-not-share"),false);
    assert.equal(context[0].content.includes("module.exports"),true);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test("local context builder refuses symlinked source directories",()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"irhcf-context-link-"));
  const outside=fs.mkdtempSync(path.join(os.tmpdir(),"irhcf-context-outside-"));
  try{
    fs.writeFileSync(path.join(outside,"hidden.js"),"const secret = \"private\";");
    fs.symlinkSync(outside,path.join(root,"backend"),"dir");
    const context=buildLocalContext(root,"hidden",["backend/hidden.js"]);
    assert.equal(context.length,0);
  }finally{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(outside,{recursive:true,force:true});}
});
