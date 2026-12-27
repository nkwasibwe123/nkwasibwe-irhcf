"use strict";
const express = require("express");
const { buildImprovementProposal, evaluatePromotion, buildFailureImprovementProposal } = require("../core/self-improvement");
const { listCapabilities } = require("../core/capability-engine");
const { buildCapabilityAudit } = require("../core/capability-audit");
const { authorizeCandidateBuild } = require("../core/autonomy-control-enforcement");
const { capabilityName } = require("../core/self-improvement-build-worker");

function createSelfImprovementRouter({ pool, authenticateToken, taskEngine, selfImprovementWorker, selfImprovementBuildWorker, zeroCostMode = true, emergencyStop = false } = {}) {
  if (!pool?.query || typeof authenticateToken !== "function" || !taskEngine?.getRuntimeState) throw new Error("Self-improvement routes require pool, authentication and task engine.");
  const router = express.Router();
  const emergencyStopActive = () => {
    try { return typeof emergencyStop === "function" ? emergencyStop() === true : emergencyStop === true; }
    catch { return true; }
  };

  router.get("/status", authenticateToken, async (req,res) => {
    try {
      const [counts, recent, proposals] = await Promise.all([
        pool.query("SELECT status, COUNT(*)::int AS count FROM tasks WHERE user_id=$1 GROUP BY status",[req.user.id]),
        pool.query("SELECT id,status,progress,progress_message,updated_at FROM tasks WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 5",[req.user.id]),
        pool.query("SELECT status,COUNT(*)::int AS count FROM self_improvement_proposals WHERE user_id=$1 GROUP BY status",[req.user.id])
      ]);
      return res.json({
        success:true, generatedAt:new Date().toISOString(), worker:taskEngine.getRuntimeState(),
        tasks:{counts:Object.fromEntries(counts.rows.map(r=>[r.status,r.count])),recent:recent.rows},
        selfImprovement:{
          enabled:true,mode:"guarded_failure_analysis_and_proposals",
          automaticFailureScanning:Boolean(selfImprovementWorker?.running),automaticProductionCodeChanges:false,
          automaticProductionDeployment:false,requiresReviewedPatchAndPassingCI:true,worker:selfImprovementWorker?.getRuntimeState?.() || {running:false},
          candidateBuild:selfImprovementBuildWorker?.getRuntimeState?.() || {running:false,enabled:false,authorized:false},
          proposalCounts:Object.fromEntries(proposals.rows.map(r=>[r.status,r.count]))
        }
      });
    } catch(error) {
      console.error("[SELF_IMPROVEMENT] Status failed:",String(error?.message||error).slice(0,300));
      return res.status(500).json({success:false,code:"SELF_IMPROVEMENT_STATUS_FAILED",error:"Could not load self-improvement status."});
    }
  });

  router.get("/proposals", authenticateToken, async (req,res) => {
    try {
      const limit=Math.min(100,Math.max(1,Math.trunc(Number(req.query.limit)||30)));
      const r=await pool.query("SELECT id,fingerprint,target,reason,changes,evidence,status,baseline,candidate,evaluation,build_status,build_task_id,build_lifecycle_id,build_requested_at,build_error,build_approval,created_at,updated_at FROM self_improvement_proposals WHERE user_id=$1 ORDER BY updated_at DESC LIMIT $2",[req.user.id,limit]);
      return res.json({success:true,proposals:r.rows});
    } catch(error) {
      console.error("[SELF_IMPROVEMENT] List failed:",String(error?.message||error).slice(0,300));
      return res.status(500).json({success:false,code:"SELF_IMPROVEMENT_LIST_FAILED",error:"Could not load improvement proposals."});
    }
  });

  router.get("/proposals/:id/build", authenticateToken, async (req,res) => {
    const id=String(req.params.id||"").slice(0,120);
    try {
      const found=await pool.query(
        "SELECT id,build_status,build_lifecycle_id,build_requested_at,build_error FROM self_improvement_proposals WHERE id=$1 AND user_id=$2 LIMIT 1",
        [id,req.user.id]
      );
      if(!found.rows.length) return res.status(404).json({success:false,code:"IMPROVEMENT_PROPOSAL_NOT_FOUND",error:"Improvement proposal not found."});
      const build=found.rows[0];
      if(!build.build_lifecycle_id) return res.json({success:true,build,lifecycle:null});
      const store=selfImprovementBuildWorker?.lifecycleRuntime?.store;
      if(typeof store?.get!=="function") return res.status(503).json({success:false,code:"LIFECYCLE_STORE_UNAVAILABLE",error:"Candidate lifecycle details are temporarily unavailable."});
      const lifecycle=await store.get(build.build_lifecycle_id);
      if(!lifecycle || Number(lifecycle.ownerUserId)!==Number(req.user.id)) {
        return res.status(404).json({success:false,code:"CANDIDATE_LIFECYCLE_NOT_FOUND",error:"Candidate lifecycle record not found."});
      }
      return res.json({success:true,build,lifecycle});
    } catch(error) {
      console.error("[SELF_IMPROVEMENT] Candidate build read failed:",String(error?.message||error).slice(0,300));
      return res.status(500).json({success:false,code:"CANDIDATE_BUILD_READ_FAILED",error:"Could not load candidate build details."});
    }
  });

  router.post("/proposals", authenticateToken, async (req,res) => {
    const p=buildImprovementProposal({target:req.body?.target,reason:req.body?.reason,changes:req.body?.changes,evidence:req.body?.evidence});
    if(!p.reason) return res.status(400).json({success:false,code:"IMPROVEMENT_REASON_REQUIRED",error:"A reason based on observed evidence is required."});
    try {
      const r=await pool.query("INSERT INTO self_improvement_proposals (id,user_id,fingerprint,target,reason,changes,evidence,status) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8) ON CONFLICT (user_id,fingerprint) DO UPDATE SET evidence=EXCLUDED.evidence,updated_at=CURRENT_TIMESTAMP WHERE self_improvement_proposals.status IN ('PROPOSED','BLOCKED') RETURNING id,target,reason,changes,evidence,status,created_at,updated_at",[p.id,req.user.id,p.fingerprint,p.target,p.reason,JSON.stringify(p.changes),JSON.stringify(p.evidence),p.status]);
      if(!r.rows.length) return res.status(409).json({success:false,code:"IMPROVEMENT_ALREADY_CLOSED",error:"A proposal with the same fingerprint already exists and is no longer editable."});
      return res.status(201).json({success:true,proposal:r.rows[0]});
    } catch(error) {
      console.error("[SELF_IMPROVEMENT] Create failed:",String(error?.message||error).slice(0,300));
      return res.status(500).json({success:false,code:"SELF_IMPROVEMENT_CREATE_FAILED",error:"Could not save the improvement proposal."});
    }
  });

  router.post("/scan", authenticateToken, async (req,res) => {
    try {
      const failed=await pool.query("SELECT id,task,status,error,attempts,created_at FROM tasks WHERE user_id=$1 AND status='FAILED' AND error IS NOT NULL ORDER BY updated_at DESC LIMIT 100",[req.user.id]);
      const candidates=buildFailureImprovementProposal(failed.rows), saved=[];
      for(const p of candidates) {
        const r=await pool.query("INSERT INTO self_improvement_proposals (id,user_id,fingerprint,target,reason,changes,evidence,status) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8) ON CONFLICT (user_id,fingerprint) DO UPDATE SET evidence=EXCLUDED.evidence,updated_at=CURRENT_TIMESTAMP WHERE self_improvement_proposals.status IN ('PROPOSED','BLOCKED') RETURNING id,target,reason,changes,evidence,status,created_at,updated_at",[p.id,req.user.id,p.fingerprint,p.target,p.reason,JSON.stringify(p.changes),JSON.stringify(p.evidence),p.status]);
        if(r.rows[0]) saved.push(r.rows[0]);
      }
      return res.json({success:true,scannedFailures:failed.rows.length,created:saved.length,proposals:saved,productionChanged:false,message:candidates.length?"Failure patterns were analyzed; proposals are not production code changes.":"No failed tasks with recorded errors were found for this account."});
    } catch(error) {
      console.error("[SELF_IMPROVEMENT] Scan failed:",String(error?.message||error).slice(0,300));
      return res.status(500).json({success:false,code:"SELF_IMPROVEMENT_SCAN_FAILED",error:"Could not scan task failures."});
    }
  });

  router.post("/proposals/:id/approve-build", authenticateToken, async (req,res) => {
    const id=String(req.params.id||"").slice(0,120);
    if(req.body?.confirmCandidateBuild !== true) {
      return res.status(428).json({success:false,code:"EXPLICIT_CONFIRMATION_REQUIRED",error:"Confirm this exact proposal build before authorizing it.",buildStarted:false});
    }
    try {
      const found=await pool.query(
        "SELECT id,user_id,target,build_status FROM self_improvement_proposals WHERE id=$1 AND user_id=$2 LIMIT 1",
        [id,req.user.id]
      );
      if(!found.rows.length) return res.status(404).json({success:false,code:"IMPROVEMENT_PROPOSAL_NOT_FOUND",error:"Improvement proposal not found."});
      const proposal=found.rows[0];
      if(String(proposal.build_status||"").toUpperCase()==="CANDIDATE_READY_FOR_REVIEW") {
        return res.status(409).json({success:false,code:"PROPOSAL_BUILD_ALREADY_ACTIVE",error:"This proposal already has an active or reviewable candidate."});
      }
      const decision=authorizeCandidateBuild({
        actorId:req.user.id,
        capability:capabilityName(proposal.target),
        confirmed:true,
        adapterAvailable:typeof selfImprovementBuildWorker?.lifecycleRuntime?.start==="function",
        emergencyStop:emergencyStopActive(),
        zeroCostMode,
        approvalTtlMs:60*60*1000
      });
      if(!decision.allowed) {
        return res.status(decision.code==="ADAPTER_UNAVAILABLE"?503:403).json({
          success:false,code:decision.code,error:decision.reason,buildStarted:false
        });
      }
      const approval={
        status:"approved",
        controlId:decision.controlId,
        action:decision.action,
        resource:decision.resource,
        ownerId:String(req.user.id),
        approvedBy:String(req.user.id),
        scopes:decision.scopes,
        expiresAt:decision.expiresAt,
        approvedAt:new Date().toISOString()
      };
      const updated=await pool.query(
        "UPDATE self_improvement_proposals SET build_approval=$3::jsonb,build_status=CASE WHEN build_status='RUNNING' THEN 'RUNNING' ELSE 'NOT_REQUESTED' END,build_error=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND user_id=$2 AND build_status <> 'CANDIDATE_READY_FOR_REVIEW' RETURNING id,target,build_status,build_approval,updated_at",
        [id,req.user.id,JSON.stringify(approval)]
      );
      if(!updated.rows.length) return res.status(409).json({success:false,code:"PROPOSAL_BUILD_STATE_CHANGED",error:"The proposal changed while approval was being recorded."});
      return res.json({
        success:true,
        proposal:updated.rows[0],
        buildStarted:false,
        productionChanged:false,
        message:"A short-lived approval was recorded for this proposal's unpublished candidate only. The guarded worker may process it when its provider, sandbox and cost checks permit."
      });
    } catch(error) {
      console.error("[SELF_IMPROVEMENT] Build approval failed:",String(error?.message||error).slice(0,300));
      return res.status(500).json({success:false,code:"PROPOSAL_BUILD_APPROVAL_FAILED",error:"Could not record proposal build approval."});
    }
  });

  router.post("/proposals/:id/evaluate", authenticateToken, async (req,res) => {
    const id=String(req.params.id||"").slice(0,80);
    try {
      const found=await pool.query("SELECT id,target,reason,status FROM self_improvement_proposals WHERE id=$1 AND user_id=$2 LIMIT 1",[id,req.user.id]);
      if(!found.rows.length) return res.status(404).json({success:false,code:"IMPROVEMENT_PROPOSAL_NOT_FOUND",error:"Improvement proposal not found."});
      const evaluation=evaluatePromotion({
        proposal:found.rows[0],baseline:req.body?.baseline,candidate:req.body?.candidate,
        securityPassed:req.body?.securityPassed===true,regressionPassed:req.body?.regressionPassed===true,
        explicitPromotion:req.body?.explicitPromotion===true
      });
      const status=evaluation.promotable?"APPROVED_FOR_REVIEW":"BLOCKED";
      const updated=await pool.query("UPDATE self_improvement_proposals SET baseline=$3::jsonb,candidate=$4::jsonb,evaluation=$5::jsonb,status=$6,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND user_id=$2 RETURNING id,target,reason,status,baseline,candidate,evaluation,updated_at",[id,req.user.id,JSON.stringify(req.body?.baseline||{}),JSON.stringify(req.body?.candidate||{}),JSON.stringify(evaluation),status]);
      return res.json({success:true,proposal:updated.rows[0],productionChanged:false,message:evaluation.promotable?"Gate checks recorded; this approves the proposal for human review only and does not change or deploy production code.":"Promotion is blocked until every required gate passes."});
    } catch(error) {
      console.error("[SELF_IMPROVEMENT] Evaluate failed:",String(error?.message||error).slice(0,300));
      return res.status(500).json({success:false,code:"SELF_IMPROVEMENT_EVALUATION_FAILED",error:"Could not evaluate the improvement proposal."});
    }
  });

  router.get("/capability-gaps", authenticateToken, async (req,res) => {
    try {
      const registered = await pool.query(
        "SELECT name,enabled,version,category FROM capabilities ORDER BY name ASC"
      );
      const audit = buildCapabilityAudit({
        desired: listCapabilities().map(capability => ({
          ...capability,
          userValue: capability.category === "core" ? 5 : 3,
          frequency: capability.category === "core" ? 5 : 3,
          confidence: 0.8
        })),
        registry: registered.rows
      });
      return res.json({ success:true, audit });
    } catch(error) {
      console.error("[SELF_IMPROVEMENT] Capability audit failed:",String(error?.message||error).slice(0,300));
      return res.status(500).json({
        success:false,
        code:"CAPABILITY_AUDIT_FAILED",
        error:"Could not compare the built-in capability contract with the persisted registry."
      });
    }
  });
  return router;
}
module.exports={createSelfImprovementRouter};
