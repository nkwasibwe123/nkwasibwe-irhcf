"use strict";

const DEPARTMENTS = Object.freeze([
  { id:"intelligence", name:"Intelligence & Planning", charter:"Reasoning, knowledge retrieval, planning and decision support.", roles:["strategist","planner","knowledge-curator"] },
  { id:"research", name:"Research & Discovery", charter:"Evidence-led research, experiments, reproducibility and publications.", roles:["researcher","methodologist","reviewer"] },
  { id:"software", name:"Software Creation", charter:"Requirements, architecture, coding, review, testing and releases.", roles:["architect","developer","tester","release-engineer"] },
  { id:"infrastructure", name:"Infrastructure & Cloud", charter:"Hosting, databases, storage, networking, observability and recovery.", roles:["cloud-engineer","database-engineer","sre"] },
  { id:"security", name:"Cybersecurity & Safety", charter:"Defensive security, vulnerability management, incident response and privacy.", roles:["defender","auditor","incident-responder"] },
  { id:"media", name:"Media & Creative Production", charter:"Image, audio, video, animation, editing and asset management.", roles:["designer","audio-engineer","video-producer"] },
  { id:"community", name:"Communication & Community", charter:"Messaging, social experiences, moderation, identity and support.", roles:["community-manager","moderator","support-specialist"] },
  { id:"commerce", name:"Marketplace & Commerce", charter:"Catalogs, orders, payments, refunds, accounting and disputes.", roles:["merchant-ops","payments-specialist","support-agent"] },
  { id:"finance", name:"Finance & Resource Planning", charter:"Budgets, usage metering, forecasts and auditable allocation.", roles:["controller","cost-analyst","planner"] },
  { id:"education", name:"Education & Skills", charter:"Learning paths, tutoring, assessment and skills verification.", roles:["teacher","assessor","curriculum-designer"] },
  { id:"robotics", name:"Robotics & Physical Systems", charter:"Simulation, device enrollment and supervised hardware control.", roles:["robotics-engineer","hardware-engineer","safety-operator"] },
  { id:"connectivity", name:"Connectivity & Edge", charter:"Offline-first operation, enrolled private mesh and synchronization.", roles:["network-engineer","edge-operator","connectivity-researcher"] },
  { id:"governance", name:"Governance & Quality", charter:"Policy, acceptance standards, audits and compliance evidence.", roles:["governance-officer","quality-auditor","risk-analyst"] },
  { id:"growth", name:"Ecosystem Growth", charter:"Partnerships, integrations, product discovery and user research.", roles:["partnership-manager","product-researcher","growth-analyst"] }
]);

const METRICS = Object.freeze([
  { id:"security", label:"Security and privacy", weight:20 },
  { id:"reliability", label:"Reliability and uptime", weight:15 },
  { id:"correctness", label:"Correctness and verified quality", weight:15 },
  { id:"user_outcomes", label:"User outcomes", weight:15 },
  { id:"cost_efficiency", label:"Cost efficiency", weight:10 },
  { id:"innovation", label:"Useful innovation", weight:10 },
  { id:"latency", label:"Performance and latency", weight:5 },
  { id:"accessibility", label:"Accessibility", weight:5 },
  { id:"maintainability", label:"Maintainability", weight:5 }
]);

function normalizeScore(value) {
  const score=Number(value);
  if(!Number.isFinite(score)||score<0||score>100)throw new Error("Each department metric must be a number from 0 to 100.");
  return score;
}

function listDepartments() {
  return DEPARTMENTS.map(department=>({
    ...department,
    roles:[...department.roles],
    competitionMetrics:METRICS.map(metric=>({...metric}))
  }));
}

async function evaluateDepartmentCompetition({year,submissions,evidenceVerifier}={}) {
  const competitionYear=Number(year);
  if(!Number.isInteger(competitionYear)||competitionYear<2020||competitionYear>2200)throw new Error("A valid competition year is required.");
  if(typeof evidenceVerifier!=="function")throw new Error("An independent evidence verifier is required.");
  if(!Array.isArray(submissions)||submissions.length!==DEPARTMENTS.length)throw new Error("Every registered department must submit evidence before an annual result can be calculated.");
  const byId=new Map(submissions.map(item=>[String(item?.departmentId||""),item]));
  if(byId.size!==DEPARTMENTS.length||DEPARTMENTS.some(item=>!byId.has(item.id)))throw new Error("Competition submissions must contain each department exactly once.");
  const results=[];
  for(const department of DEPARTMENTS){
    const submission=byId.get(department.id);
    const evidence=Array.isArray(submission.evidence)?submission.evidence:[];
    const verified=await evidenceVerifier({department,year:competitionYear,evidence});
    if(verified!==true)throw new Error("Evidence verification failed for department: "+department.id);
    const metricScores={};
    let weighted=0;
    for(const metric of METRICS){
      const score=normalizeScore(submission.metrics?.[metric.id]);
      metricScores[metric.id]=score;
      weighted+=score*metric.weight/100;
    }
    results.push({
      departmentId:department.id,
      departmentName:department.name,
      score:Number(weighted.toFixed(2)),
      metrics:metricScores,
      evidenceCount:evidence.length,
      evidenceVerified:true
    });
  }
  results.sort((a,b)=>
    b.score-a.score||
    b.metrics.security-a.metrics.security||
    b.metrics.reliability-a.metrics.reliability||
    b.metrics.correctness-a.metrics.correctness||
    a.departmentId.localeCompare(b.departmentId)
  );
  return {
    year:competitionYear,
    status:"EVIDENCE_VERIFIED",
    methodology:"Weighted verified evidence; security and reliability break ties.",
    weights:METRICS.map(metric=>({...metric})),
    winner:results[0],
    ranking:results,
    authorityEffect:"DEPARTMENT_LEADERSHIP_ONLY",
    platformOwnerAuthorityUnaffected:true,
    completedAt:new Date().toISOString()
  };
}

module.exports={DEPARTMENTS,METRICS,listDepartments,evaluateDepartmentCompetition};
