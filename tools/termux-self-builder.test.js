"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {validateCandidateFiles,parseCandidate,safeWriteCandidate}=require("./termux-self-builder-core");
test("candidate parser accepts only bounded allowlisted source and docs paths",()=>{
  const candidate=parseCandidate(JSON.stringify({summary:"Add capability",files:[{path:"backend/core/new-capability.js",content:"module.exports = true;"}]}));
  assert.equal(candidate.files.length,1);
  assert.equal(candidate.summary,"Add capability");
});
test("candidate parser rejects traversal, protected files, duplicates and oversized payloads",()=>{
  assert.throws(()=>validateCandidateFiles([{path:"../../.env",content:"x"}]));
  assert.throws(()=>validateCandidateFiles([{path:"backend/server.js",content:"x"}]));
  assert.throws(()=>validateCandidateFiles([{path:"backend/core/a.js",content:"x"},{path:"backend/core/a.js",content:"y"}]));
  assert.throws(()=>validateCandidateFiles([{path:"docs/a.md",content:"x".repeat(50001)}]));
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
