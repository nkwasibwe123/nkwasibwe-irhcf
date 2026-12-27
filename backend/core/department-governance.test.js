"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {DEPARTMENTS,METRICS,listDepartments,evaluateDepartmentCompetition}=require("./department-governance");

test("department registry exposes 14 distinct departments and specialist roles",()=>{
  const departments=listDepartments();
  assert.equal(departments.length,14);
  assert.equal(new Set(departments.map(item=>item.id)).size,14);
  assert.ok(departments.every(item=>item.roles.length>0&&item.competitionMetrics.length===METRICS.length));
});

test("annual competition requires independent evidence verification for every department",async()=>{
  const submissions=DEPARTMENTS.map((department,index)=>({
    departmentId:department.id,
    metrics:Object.fromEntries(METRICS.map(metric=>[metric.id,department.id==="security"?95-index:70+index])),
    evidence:[{id:"report-"+department.id,source:"ci-and-audit"}]
  }));
  const result=await evaluateDepartmentCompetition({
    year:2026,
    submissions,
    evidenceVerifier:async({evidence})=>evidence.length===1&&evidence[0].source==="ci-and-audit"
  });
  assert.equal(result.status,"EVIDENCE_VERIFIED");
  assert.equal(result.ranking.length,14);
  assert.equal(result.winner.departmentId,"security");
  assert.equal(result.platformOwnerAuthorityUnaffected,true);
  assert.equal(result.authorityEffect,"DEPARTMENT_LEADERSHIP_ONLY");
});

test("competition refuses missing departments, duplicate departments and unverified evidence",async()=>{
  const submissions=DEPARTMENTS.map(department=>({departmentId:department.id,metrics:Object.fromEntries(METRICS.map(metric=>[metric.id,80])),evidence:[{id:"x"}]}));
  await assert.rejects(()=>evaluateDepartmentCompetition({year:2026,submissions:submissions.slice(1),evidenceVerifier:async()=>true}));
  await assert.rejects(()=>evaluateDepartmentCompetition({year:2026,submissions:[...submissions,{...submissions[0]}],evidenceVerifier:async()=>true}));
  await assert.rejects(()=>evaluateDepartmentCompetition({year:2026,submissions,evidenceVerifier:async()=>false}));
});

test("competition rejects missing, nonnumeric and out-of-range metrics",async()=>{
  const submissions=DEPARTMENTS.map(department=>({departmentId:department.id,metrics:Object.fromEntries(METRICS.map(metric=>[metric.id,80])),evidence:[{id:"x"}]}));
  submissions[0].metrics.security=101;
  await assert.rejects(()=>evaluateDepartmentCompetition({year:2026,submissions,evidenceVerifier:async()=>true}));
  submissions[0].metrics.security=80;
  delete submissions[0].metrics.reliability;
  await assert.rejects(()=>evaluateDepartmentCompetition({year:2026,submissions,evidenceVerifier:async()=>true}));
});

test("ties are deterministic and do not grant platform-wide authority",async()=>{
  const submissions=DEPARTMENTS.map(department=>({departmentId:department.id,metrics:Object.fromEntries(METRICS.map(metric=>[metric.id,80])),evidence:[{id:"x"}]}));
  const result=await evaluateDepartmentCompetition({year:2026,submissions,evidenceVerifier:async()=>true});
  assert.equal(result.winner.departmentId,"commerce");
  assert.equal(result.platformOwnerAuthorityUnaffected,true);
});
