"use strict";
(() => {
  // This page is hosted on a separate Render Static Site. Use the backend origin,\n  // not the page origin, so API requests do not hit the static-site 404 handler.\n  const API_BASE=String(window.IRHCF_API_BASE_URL||"https://nkwasibwe-irhcf.onrender.com").replace(/\\/+$/,"");\n  const API=API_BASE+"/api/n-internet";
  const token=(()=>{try{return localStorage.getItem("nkwasibwe_auth_token")||"";}catch(_){return "";}})();
  const $=id=>document.getElementById(id);
  let refreshInProgress=false;

  async function api(path,options={}){
    const headers={Accept:"application/json",...(options.headers||{})};
    if(token)headers.Authorization="Bearer "+token;
    if(options.body!==undefined)headers["Content-Type"]="application/json";
    const response=await fetch(API+path,{...options,headers});
    const body=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(body.error||"Request failed ("+response.status+").");
    return body;
  }

  function setBadge(state,label){
    const badge=$("connectionBadge");
    badge.dataset.state=state;
    badge.textContent=label;
    $("footerStatus").textContent=label;
  }

  function showNode(node){
    const card=document.createElement("article");
    card.className="ni-node-card";
    const header=document.createElement("header");
    const name=document.createElement("strong");
    name.textContent=String(node.node_name||"Unnamed node");
    const state=document.createElement("span");
    state.className="nr-badge";
    state.textContent=String(node.state||"unknown").toUpperCase();
    header.append(name,state);
    const id=document.createElement("p");
    id.textContent="Node ID: "+String(node.node_id||"");
    const key=document.createElement("small");
    const publicKey=String(node.wireguard_public_key||"");
    key.textContent="WireGuard public key: "+(publicKey.length>16?publicKey.slice(0,8)+"…"+publicKey.slice(-8):publicKey);
    const capabilities=document.createElement("small");
    capabilities.textContent="Capabilities: "+(Array.isArray(node.capabilities)?node.capabilities.join(", "):"none");
    const created=document.createElement("small");
    created.textContent="Created: "+String(node.created_at||"unknown");
    const overlay=document.createElement("small");
    overlay.textContent="Overlay address: "+String(node.overlay_ip||"not assigned");
    const lastSeen=document.createElement("small");
    const livenessLabel=node.livenessState==="recent_api_heartbeat"?"recent API heartbeat":
      node.livenessState==="stale_api_heartbeat"?"stale API heartbeat":"no API heartbeat yet";
    lastSeen.textContent="Last API heartbeat: "+String(node.last_seen_at||"not yet seen")+" · "+livenessLabel+" (not tunnel verification)";
    card.append(header,id,key,capabilities,created,overlay,lastSeen);
    const actions=document.createElement("div");
    actions.className="ni-node-actions";
    if(node.state==="active"&&!node.overlay_ip){
      const assign=document.createElement("button");
      assign.type="button";assign.textContent="Assign overlay address";
      assign.addEventListener("click",()=>assignOverlayAddress(node));
      actions.append(assign);
    }
    if(node.state==="pending"){
      const approve=document.createElement("button");
      approve.type="button";approve.textContent="Approve node";
      approve.addEventListener("click",()=>changeNodeState(node,"approve"));
      actions.append(approve);
    }
    if(node.state==="pending"||node.state==="active"){
      const revoke=document.createElement("button");
      revoke.type="button";revoke.className="danger";revoke.textContent="Revoke node";
      revoke.addEventListener("click",()=>changeNodeState(node,"revoke"));
      actions.append(revoke);
    }
    if(actions.childElementCount)card.append(actions);
    return card;
  }

  function renderAuditEvents(events){
    const list=$("nodeAuditList");
    list.replaceChildren();
    if(!Array.isArray(events)||!events.length){
      const empty=document.createElement("p");empty.className="nr-empty";empty.textContent="No node audit events recorded yet.";list.append(empty);return;
    }
    for(const event of events){
      const card=document.createElement("article");card.className="ni-node-card";
      const header=document.createElement("header");
      const type=document.createElement("strong");type.textContent=String(event.event_type||"event");
      const id=document.createElement("span");id.className="nr-badge";id.textContent="#"+String(event.event_id||"?");
      header.append(type,id);
      const node=document.createElement("p");node.textContent="Node: "+String(event.node_id||"token issuance");
      const time=document.createElement("small");time.textContent="At: "+String(event.created_at||"unknown");
      card.append(header,node,time);list.append(card);
    }
  }

  function renderNodes(nodes){
    const list=$("nodeList");
    list.replaceChildren();
    if(!Array.isArray(nodes)||!nodes.length){
      const empty=document.createElement("p");empty.className="nr-empty";empty.textContent="No nodes have been enrolled.";list.append(empty);
      $("nodeCount").textContent="0";
      return;
    }
    $("nodeCount").textContent=String(nodes.length);
    for(const node of nodes)list.append(showNode(node));
  }

  async function assignOverlayAddress(node){
    const nodeId=String(node.node_id||"");
    const phrase="ASSIGN N-INTERNET OVERLAY ADDRESS "+nodeId;
    const entered=window.prompt("Type exactly to confirm: "+phrase);
    if(entered!==phrase)return;
    try{
      const result=await api("/nodes/"+encodeURIComponent(nodeId)+"/assign-address",{
        method:"POST",body:JSON.stringify({confirmation:entered})
      });
      $("statusMessage").textContent="Overlay address "+String(result.node?.overlay_ip||"assigned")+" reserved. No WireGuard configuration has been applied.";
      await refresh();
    }catch(error){
      $("statusMessage").textContent="Overlay address assignment failed: "+String(error.message||error).slice(0,220);
    }
  }

  async function changeNodeState(node,action){
    const nodeId=String(node.node_id||"");
    const phrase=(action==="approve"?"APPROVE":"REVOKE")+" N-INTERNET NODE "+nodeId;
    const entered=window.prompt("Type exactly to confirm: "+phrase);
    if(entered!==phrase)return;
    try{
      const result=await api("/nodes/"+encodeURIComponent(nodeId)+"/"+action,{
        method:"POST",body:JSON.stringify({confirmation:entered})
      });
      if(action==="approve"&&result.nodeAuthToken){
        $("nodeAuthTokenOutput").textContent="ONE-TIME NODE HEARTBEAT TOKEN\\n"+result.nodeAuthToken+
          "\\n\\nStore this token securely on the approved node. It authenticates heartbeat requests only; it does not configure a tunnel or enable forwarding.";
        $("nodeAuthTokenOutput").hidden=false;
      }
      $("statusMessage").textContent="Node "+String(result.node?.node_name||node.node_name)+" is now "+String(result.node?.state||action)+". Forwarding remains disabled.";
      await refresh();
    }catch(error){
      $("statusMessage").textContent="Node action failed: "+String(error.message||error).slice(0,220);
    }
  }

  async function loadWireGuardPlan(){
    const output=$("wireGuardPlanOutput");
    const button=$("loadWireGuardPlanButton");
    if(button)button.disabled=true;
    try{
      const result=await api("/wireguard/plan");
      const plan=result.plan||{};
      output.textContent=JSON.stringify(plan,null,2);
      $("statusMessage").textContent=plan.ready===true
        ?"WireGuard peer preview is ready. No configuration has been applied and forwarding remains disabled."
        :"WireGuard preview is not ready: "+(Array.isArray(plan.reasons)?plan.reasons.join(", "):"configuration incomplete");
    }catch(error){
      output.textContent="WireGuard plan unavailable: "+String(error.message||error).slice(0,220);
    }finally{
      if(button)button.disabled=false;
    }
  }

  async function loadCacheDiagnostics(){
    const button=$("refreshCacheDiagnosticsButton");
    if(button)button.disabled=true;
    $("cacheDiagnosticsMessage").textContent="Checking local edge cache integrity and capacity…";
    try{
      const [healthResult,statsResult]=await Promise.all([
        api("/cache/health"),api("/cache/stats")
      ]);
      const report=healthResult.report||{};
      const stats=statsResult.stats||{};
      const issueCount=["corruptMetadata","missingBlobs","sizeMismatches","hashMismatches","orphanBlobs"].reduce(
        (sum,key)=>sum+(Number(report[key])||0),0
      );
      $("cacheState").textContent=issueCount===0?"HEALTHY":"ISSUES";
      $("cacheObjects").textContent=String(Number(stats.objects)||0);
      $("cacheBytes").textContent=String(Number(stats.bytes)||0);
      $("cacheIssues").textContent=String(issueCount);
      $("cacheDiagnosticsOutput").textContent=JSON.stringify({
        health:report,stats,
        note:"Read-only diagnostics. No files were deleted or repaired."
      },null,2);
      $("cacheDiagnosticsMessage").textContent=issueCount===0
        ?"Integrity check completed. No reported corruption or missing objects."
        :"Integrity check found issues. Automatic destructive repair was not attempted.";
    }catch(error){
      $("cacheState").textContent="UNAVAILABLE";
      $("cacheObjects").textContent="—";
      $("cacheBytes").textContent="—";
      $("cacheIssues").textContent="—";
      $("cacheDiagnosticsOutput").textContent="Cache diagnostics unavailable: "+String(error.message||error).slice(0,220);
      $("cacheDiagnosticsMessage").textContent="The cache may be unconfigured or unavailable. Network access is not affected by this read-only check.";
    }finally{
      if(button)button.disabled=false;
    }
  }


  async function loadSatelliteStatus(){
    const button=$("refreshSatelliteButton");
    if(button)button.disabled=true;
    $("satelliteMessage").textContent="Loading authenticated satellite detector and connector status…";
    try{
      const result=await api("/satellite/status");
      const detector=result.detector||{};
      const connector=result.connector||{};
      const detected=Array.isArray(detector.detectedSatellites)?detector.detectedSatellites:[];
      $("satDetectorState").textContent=String(detector.state||"unknown");
      $("satDetectedCount").textContent=String(detected.length);
      $("satConnectorState").textContent=String(connector.state||"unknown");
      $("satUplinkState").textContent=connector.uplinkHealthy===true?"VERIFIED HEALTHY":"NOT VERIFIED";
      $("satelliteOutput").textContent=JSON.stringify(result,null,2);
      $("satelliteMessage").textContent=detector.signalLock===true&&connector.uplinkHealthy===true
        ?"Receiver lock and connector health reported. Gateway traffic still requires independent reconciliation."
        :"No verified satellite internet is active. Configuration and orbital visibility alone do not prove receiver lock or internet service.";
    }catch(error){
      $("satDetectorState").textContent="UNAVAILABLE";
      $("satDetectedCount").textContent="0";
      $("satConnectorState").textContent="UNAVAILABLE";
      $("satUplinkState").textContent="NOT VERIFIED";
      $("satelliteOutput").textContent="Satellite status unavailable: "+String(error.message||error).slice(0,220);
      $("satelliteMessage").textContent="Sign in and ensure the backend satellite status route is available.";
    }finally{
      if(button)button.disabled=false;
    }
  }

  async function loadGatewayReadiness(){
    const button=$("refreshGatewayReadinessButton");
    if(button)button.disabled=true;
    $("gatewayReadinessMessage").textContent="Checking owner-only gateway evidence…";
    try{
      const result=await api("/gateway/readiness");
      const report=result.gatewayReadiness||{};
      const blockers=Array.isArray(report.blockers)?report.blockers:[];
      $("gatewayReadinessState").textContent=String(report.state||"UNKNOWN");
      $("gatewayReadinessBlockers").textContent=String(blockers.length);
      $("gatewayReadinessOutput").textContent=JSON.stringify(result,null,2);
      $("gatewayReadinessMessage").textContent=report.readinessEvidenceComplete===true
        ?"Evidence gate complete. This is not a live-service or forwarding activation."
        :"Gateway remains blocked. Missing, stale or unverified evidence must be resolved before any separately authorized field acceptance.";
    }catch(error){
      $("gatewayReadinessState").textContent="UNAVAILABLE";
      $("gatewayReadinessBlockers").textContent="—";
      $("gatewayReadinessOutput").textContent="Gateway readiness unavailable: "+String(error.message||error).slice(0,220);
      $("gatewayReadinessMessage").textContent="Owner access or trusted server-side gateway evidence is unavailable.";
    }finally{
      if(button)button.disabled=false;
    }
  }

  async function predictSatellitePasses(){
    const button=$("predictSatellitePassesButton");
    if(button)button.disabled=true;
    $("satellitePredictionMessage").textContent="Requesting owner-only orbital prediction from fresh ephemeris data…";
    $("satellitePredictionOutput").textContent="Loading prediction…";
    try{
      const result=await api("/satellite/ephemeris/predict",{method:"POST",body:JSON.stringify({})});
      $("satellitePredictionOutput").textContent=JSON.stringify(result,null,2);
      $("satellitePredictionMessage").textContent="Orbital geometry prediction returned. This is not RF lock, terminal connectivity or live internet.";
    }catch(error){
      $("satellitePredictionOutput").textContent="Prediction unavailable: "+String(error.message||error).slice(0,220);
      $("satellitePredictionMessage").textContent="No orbital prediction is available. Check owner access and the configured ephemeris source/observer settings.";
    }finally{
      if(button)button.disabled=false;
    }
  }

  async function refresh(){
    if(refreshInProgress)return;
    refreshInProgress=true;
    $("refreshButton").disabled=true;
    $("statusMessage").textContent="Loading network status and registered nodes…";
    try{
      if(!token)throw new Error("Sign in to Nkwasibwe IRHCF before managing N-Internet.");
      $("satellitePanel").hidden=false;\n      await loadSatelliteStatus();
      $("gatewayReadinessPanel").hidden=false;
      await loadGatewayReadiness();\n      const status=await api("/status");
      $("overallState").textContent=String(status.overallState||"unknown");
      $("forwardingState").textContent=status.networkForwardingActive===true?"ACTIVE":"DISABLED";
      $("wireguardState").textContent=String(status.transports?.wireguard?.state||"unknown");
      $("diagnosticsOutput").textContent=JSON.stringify(status,null,2);
      const data=await api("/nodes");
      if(data.success!==true)throw new Error("Node registry did not return a valid response.");
      $("cacheDiagnosticsPanel").hidden=false;
      $("labSimulationPanel").hidden=false;
      await loadCacheDiagnostics();
      $("ownerControls").hidden=false;
      $("enrollNodePanel").hidden=false;
      $("nodesPanel").hidden=false;
      renderNodes(data.nodes||[]);
      $("nodeAuditPanel").hidden=false;
      $("wireGuardPlanPanel").hidden=false;
      await loadWireGuardPlan();
      try{
        const audit=await api("/node-events?limit=50");
        renderAuditEvents(audit.events||[]);
      }catch(auditError){
        const list=$("nodeAuditList");list.replaceChildren();
        const message=document.createElement("p");message.className="nr-empty";
        message.textContent="Node audit history unavailable: "+String(auditError.message||auditError).slice(0,180);
        list.append(message);
      }
      $("statusMessage").textContent="Authenticated owner access verified. Node registration is available; network forwarding remains disabled.";
      setBadge("connected","Owner verified");
    }catch(error){
      $("cacheDiagnosticsPanel").hidden=true;
      $("labSimulationPanel").hidden=true;
      $("ownerControls").hidden=true;
      $("enrollNodePanel").hidden=true;
      $("nodesPanel").hidden=true;
      $("nodeCount").textContent="—";
      $("statusMessage").textContent=String(error.message||error).slice(0,240);
      setBadge("error",token?"Owner access unavailable":"Sign in required");
    }finally{
      refreshInProgress=false;
      $("refreshButton").disabled=false;
    }
  }


  function checked(id){return $(id).checked===true;}
  $("labSimulationForm").addEventListener("submit",async event=>{
    event.preventDefault();
    const button=$("labSimulationForm").querySelector('button[type="submit"]');
    const message=$("labSimulationMessage");
    if(button)button.disabled=true;
    message.textContent="Running software-only topology simulation…";
    $("labSimulationOutput").textContent="Waiting for simulation result…";
    try{
      const requestedQuotaBytes=Number($("simQuota").value);
      const payload={
        uplink:{present:checked("simUplinkPresent"),authenticated:checked("simUplinkAuth"),healthy:checked("simUplinkHealthy")},
        core:{healthy:checked("simCoreHealthy")},
        ran:{healthy:checked("simRanHealthy"),siteAuthorized:checked("simSiteAuthorized"),spectrumAuthorized:checked("simSpectrumAuthorized")},
        safety:{costApproved:checked("simCostApproved"),regulatoryApproved:checked("simRegulatoryApproved"),securityApproved:checked("simSecurityApproved")},
        requestedQuotaBytes:Number.isSafeInteger(requestedQuotaBytes)&&requestedQuotaBytes>=0?requestedQuotaBytes:0
      };
      const result=await api("/lab/simulation",{method:"POST",body:JSON.stringify(payload)});
      $("labSimulationOutput").textContent=JSON.stringify(result,null,2);
      message.textContent="Simulation complete. Synthetic only: internet live = false; forwarding = false; granted quota = 0 bytes.";
    }catch(error){
      $("labSimulationOutput").textContent="Simulation unavailable: "+String(error.message||error).slice(0,220);
      message.textContent="The lab simulation could not be completed.";
    }finally{
      if(button)button.disabled=false;
    }
  });

  $("refreshButton").addEventListener("click",()=>void refresh());\n  $("refreshSatelliteButton").addEventListener("click",()=>void loadSatelliteStatus());
  $("refreshGatewayReadinessButton").addEventListener("click",()=>void loadGatewayReadiness());
  $("predictSatellitePassesButton").addEventListener("click",()=>void predictSatellitePasses());
  $("refreshCacheDiagnosticsButton").addEventListener("click",()=>void loadCacheDiagnostics());
  $("loadWireGuardPlanButton").addEventListener("click",()=>void loadWireGuardPlan());

  $("tokenForm").addEventListener("submit",async event=>{
    event.preventDefault();
    const status=$("tokenStatus");
    const button=$("tokenForm").querySelector("button[type=submit]");
    if(button)button.disabled=true;
    $("tokenOutput").hidden=true;
    try{
      const result=await api("/enrollment-tokens",{
        method:"POST",
        body:JSON.stringify({
          ttlMinutes:Number($("tokenLifetime").value),
          confirmation:String($("tokenConfirmation").value||"").trim()
        })
      });
      $("tokenOutput").textContent="ONE-TIME ENROLLMENT TOKEN\n"+result.token+"\nExpires: "+result.expiresAt+"\n\nThis token is shown once. Store it securely and share only with the device you control.";
      $("tokenOutput").hidden=false;
      $("tokenConfirmation").value="";
      status.textContent="Token created. It can enroll one node and expires automatically.";
    }catch(error){
      status.textContent="Token creation failed: "+String(error.message||error).slice(0,220);
    }finally{
      if(button)button.disabled=false;
    }
  });

  $("enrollForm").addEventListener("submit",async event=>{
    event.preventDefault();
    const status=$("enrollStatus");
    const button=$("enrollForm").querySelector("button[type=submit]");
    if(button)button.disabled=true;
    try{
      const capabilities=Array.from(document.querySelectorAll('input[name="capability"]:checked')).map(input=>input.value);
      const result=await api("/nodes/enroll",{
        method:"POST",
        body:JSON.stringify({
          token:String($("enrollmentToken").value||"").trim(),
          nodeName:String($("nodeName").value||"").trim(),
          publicKey:String($("nodePublicKey").value||"").trim(),
          capabilities
        })
      });
      status.textContent="Node "+String(result.node?.node_name||"") +" enrolled as pending. Owner approval is required before any network integration.";
      $("enrollmentToken").value="";
      $("nodePublicKey").value="";
      await refresh();
    }catch(error){
      status.textContent="Node enrollment failed: "+String(error.message||error).slice(0,220);
    }finally{
      if(button)button.disabled=false;
    }
  });

  refresh().catch(error=>{
    $("statusMessage").textContent=String(error.message||error);
    setBadge("error","Connection issue");
  });
})();
