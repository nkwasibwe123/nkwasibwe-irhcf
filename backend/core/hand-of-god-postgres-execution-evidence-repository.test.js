"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createPostgresExecutionEvidenceRepository}=require("./hand-of-god-postgres-execution-evidence-repository");

function fakePool(){
 const rows=new Map();
 const accessRows=[];
 return {
  rows,accessRows,
  async query(sql,values=[]){
   if(sql.includes("INSERT INTO hand_of_god_execution_evidence")){
    const row={evidence_id:values[0],evidence_ref:values[1],task_id:values[2],part_id:values[3],worker_id:values[4],grant_id:values[5],runner_id:values[6],isolation:values[7],exit_code:values[8],output_digest:values[9],review_output:JSON.parse(values[10]),duration_ms:values[11],created_at:values[12]};
    rows.set(values[1],row);return {rows:[row]};
   }
   if(sql.includes("INSERT INTO hand_of_god_execution_evidence_access")){
    const row=rows.get(values[1]);
    if(!row||row.task_id!==values[2]||!row.review_output)return {rows:[]};
    const access={access_id:values[0],evidence_ref:values[1],task_id:values[2],reviewer_id:values[3],accessed_at:values[4]};
    accessRows.push(access);return {rows:[access]};
   }
   if(sql.includes("FROM hand_of_god_execution_evidence WHERE evidence_ref=$1")){
    const row=rows.get(values[0]);return {rows:row?[row]:[]};
   }
   return {rows:[]};
  },
  async connect(){
   return {async query(){return {rows:[]};},release(){}};
  }
 };
}

test("records only successful hardened sandbox output and verifies exact task and assignee",async()=>{
 const pool=fakePool(),repo=createPostgresExecutionEvidenceRepository(pool);
 const record=await repo.recordSandboxResult({
  taskId:"task-1",partId:"part-1",workerId:"agent-1",grantId:"grant-1",
  runnerId:"123e4567-e89b-12d3-a456-426614174000",passed:true,exitCode:0,
  isolation:"hardened_container",stdout:"tests passed",stderr:"",durationMs:42
 });
 assert.equal(record.evidence_ref,"sandbox-runner:123e4567-e89b-12d3-a456-426614174000");
 const verified=await repo.verifyTaskEvidence({
  taskId:"task-1",partId:"part-1",assigneeId:"agent-1",verifierId:"reviewer-1",grantId:"grant-1",
  evidenceRef:record.evidence_ref,isIndependentVerifier:async()=>true
 });
 assert.equal(verified.verified,true);
 assert.equal(verified.grantId,"grant-1");
 await assert.rejects(repo.verifyTaskEvidence({
  taskId:"other-task",partId:"part-1",assigneeId:"agent-1",verifierId:"reviewer-1",grantId:"grant-1",
  evidenceRef:record.evidence_ref,isIndependentVerifier:async()=>true
 }),/No matching successful sandbox evidence/);
});

test("stores redacted review output and returns it only with a matching integrity digest",async()=>{
 const pool=fakePool(),repo=createPostgresExecutionEvidenceRepository(pool);
 const record=await repo.recordSandboxResult({
  taskId:"task-review",partId:"part-review",workerId:"agent-review",grantId:"grant-review",
  runnerId:"123e4567-e89b-12d3-a456-426614174055",passed:true,exitCode:0,
  isolation:"hardened_container",stdout:"tests passed\\nAPI_KEY=sk-abcdefghijklmnopqrstu\\nAuthorization: Bearer abcdefghijklmnop",
  stderr:"password=hunter2",durationMs:18
 });
 const review=await repo.getReviewPackage(record.evidence_ref);
 assert.equal(review.taskId,"task-review");
 assert.equal(review.partId,"part-review");
 assert.match(review.output.stdout,/\[REDACTED\]/);
 assert.doesNotMatch(review.output.stdout,/sk-abcdefghijklmnopqrstu|abcdefghijklmnop/);
 assert.match(review.output.stderr,/\[REDACTED\]/);
 assert.equal(review.outputDigest,record.output_digest);
});

test("persists reviewer access as an append-only audit event bound to exact task",async()=>{
 const pool=fakePool(),repo=createPostgresExecutionEvidenceRepository(pool);
 const record=await repo.recordSandboxResult({
  taskId:"task-access",partId:"part-access",workerId:"agent-access",grantId:"grant-access",
  runnerId:"123e4567-e89b-12d3-a456-426614174057",passed:true,exitCode:0,
  isolation:"hardened_container",stdout:"review me",stderr:"",durationMs:3
 });
 const access=await repo.recordReviewAccess({taskId:"task-access",reviewerId:"reviewer-9",evidenceRef:record.evidence_ref});
 assert.equal(access.reviewer_id,"reviewer-9");
 assert.equal(pool.accessRows.length,1);
 await assert.rejects(repo.recordReviewAccess({taskId:"another-task",reviewerId:"reviewer-9",evidenceRef:record.evidence_ref}),/could not be persisted/);
 assert.equal(pool.accessRows.length,1);
});

test("rejects modified persisted review output",async()=>{
 const pool=fakePool(),repo=createPostgresExecutionEvidenceRepository(pool);
 const record=await repo.recordSandboxResult({
  taskId:"task-tamper",partId:"part-tamper",workerId:"agent-tamper",grantId:"grant-tamper",
  runnerId:"123e4567-e89b-12d3-a456-426614174056",passed:true,exitCode:0,
  isolation:"microvm",stdout:"original output",stderr:"",durationMs:1
 });
 pool.rows.get(record.evidence_ref).review_output.stdout="changed output";
 await assert.rejects(repo.getReviewPackage(record.evidence_ref),/integrity check/);
});

test("rejects self-verification, unauthorized reviewers and failed or unisolated runs",async()=>{
 const repo=createPostgresExecutionEvidenceRepository(fakePool());
 await assert.rejects(repo.recordSandboxResult({
  taskId:"task-2",partId:"part-2",workerId:"agent-2",grantId:"grant-2",
  runnerId:"123e4567-e89b-12d3-a456-426614174001",passed:false,exitCode:1,isolation:"hardened_container"
 }),/Only successful sandbox runs/);
 await assert.rejects(repo.recordSandboxResult({
  taskId:"task-2",partId:"part-2",workerId:"agent-2",grantId:"grant-2",
  runnerId:"123e4567-e89b-12d3-a456-426614174001",passed:true,exitCode:0,isolation:"unverified"
 }),/Verified sandbox isolation/);
 await assert.rejects(repo.verifyTaskEvidence({
  taskId:"task-2",partId:"part-2",assigneeId:"agent-2",verifierId:"agent-2",grantId:"grant-2",
  evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174001",
  isIndependentVerifier:async()=>true
 }),/cannot verify their own/);
 await assert.rejects(repo.verifyTaskEvidence({
  taskId:"task-2",partId:"part-2",assigneeId:"agent-2",verifierId:"reviewer-2",grantId:"grant-2",
  evidenceRef:"sandbox-runner:123e4567-e89b-12d3-a456-426614174001",
  isIndependentVerifier:async()=>false
 }),/independent verifier authorization/);
});


test("rejects valid evidence when reviewer supplies a different owner-consent grant",async()=>{
 const pool=fakePool(),repo=createPostgresExecutionEvidenceRepository(pool);
 const record=await repo.recordSandboxResult({
  taskId:"task-grant",partId:"part-grant",workerId:"agent-grant",grantId:"grant-original",
  runnerId:"123e4567-e89b-12d3-a456-426614174099",passed:true,exitCode:0,
  isolation:"microvm",stdout:"ok",stderr:"",durationMs:5
 });
 await assert.rejects(repo.verifyTaskEvidence({
  taskId:"task-grant",partId:"part-grant",assigneeId:"agent-grant",verifierId:"reviewer-grant",
  grantId:"grant-other",evidenceRef:record.evidence_ref,isIndependentVerifier:async()=>true
 }),/No matching successful sandbox evidence/);
});


test("rejects evidence from another part of the same task even when worker and grant match",async()=>{
 const pool=fakePool(),repo=createPostgresExecutionEvidenceRepository(pool);
 const record=await repo.recordSandboxResult({
  taskId:"task-parts",partId:"part-a",workerId:"agent-parts",grantId:"grant-parts",
  runnerId:"123e4567-e89b-12d3-a456-426614174098",passed:true,exitCode:0,
  isolation:"hardened_container",stdout:"part A passed",stderr:"",durationMs:8
 });
 await assert.rejects(repo.verifyTaskEvidence({
  taskId:"task-parts",partId:"part-b",assigneeId:"agent-parts",verifierId:"reviewer-parts",
  grantId:"grant-parts",evidenceRef:record.evidence_ref,isIndependentVerifier:async()=>true
 }),/No matching successful sandbox evidence/);
});
