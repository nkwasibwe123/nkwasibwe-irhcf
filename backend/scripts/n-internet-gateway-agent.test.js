"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createGatewayAgent, validateConfig, readLinuxInterfaceCounters } = require("./n-internet-gateway-agent");

const config = {
  apiBase:"https://nkwasibwe-irhcf.onrender.com",
  nodeId:"123e4567-e89b-42d3-a456-426614174000",
  token:Buffer.alloc(32,7).toString("base64url"),
  interfaceName:"eth0",
  intervalMs:5000
};

test("validates secure agent configuration and rejects unsafe origins or interface names",()=>{
  assert.equal(validateConfig(config).intervalMs,5000);
  assert.throws(()=>validateConfig({...config,apiBase:"http://example.com"}),/HTTPS/);
  assert.throws(()=>validateConfig({...config,apiBase:"https://user:secret@example.com"}),/HTTPS/);
  assert.throws(()=>validateConfig({...config,interfaceName:"../../etc"}),/interface/);
  assert.throws(()=>validateConfig({...config,token:"short"}),/credential/);
});

test("sends heartbeat and cumulative session counters without activating forwarding",async()=>{
  const requests=[];
  let counters={rxBytes:1000,txBytes:2000};
  const agent=createGatewayAgent(config,{
    sessionId:"session-test",
    now:()=>new Date("2026-12-30T21:30:00.000Z"),
    readCounters:async()=>({...counters}),
    fetchImpl:async(url,options)=>{
      requests.push({url,options});
      return {ok:true,status:200,json:async()=>({success:true,providerReconciled:false,quotaGrantActivated:false,networkForwardingActive:false})};
    }
  });
  const first=await agent.runOnce();
  assert.equal(first.sequence,1);
  assert.equal(first.totalBytes,0);
  counters={rxBytes:1100,txBytes:2250};
  const second=await agent.runOnce();
  assert.equal(second.sequence,2);
  assert.equal(second.totalBytes,350);
  assert.equal(requests.length,4);
  const meter=JSON.parse(requests[3].options.body);
  assert.equal(meter.rxBytes,100);
  assert.equal(meter.txBytes,250);
  assert.equal(meter.sessionId,"session-test");
  assert.equal(requests[0].url.endsWith("/nodes/"+config.nodeId+"/heartbeat"),true);
  assert.equal(requests[3].url.endsWith("/gateway-agents/"+config.nodeId+"/meters"),true);
  assert.equal(second.providerReconciled,false);
  assert.equal(agent.getState().sequence,2);
});

test("does not advance the sequence when the API rejects a meter",async()=>{
  let meterRequests=0;
  const agent=createGatewayAgent(config,{
    readCounters:async()=>({rxBytes:10,txBytes:20}),
    fetchImpl:async(url)=>{
      if(url.includes("/meters")){meterRequests++;return{ok:false,status:503};}
      return{ok:true,status:200,json:async()=>({success:true})};
    }
  });
  await assert.rejects(agent.runOnce(),/HTTP 503/);
  assert.equal(agent.getState().sequence,0);
  assert.equal(meterRequests,1);
});

test("fails closed if interface counters reset mid-session",async()=>{
  let counters={rxBytes:100,txBytes:200};
  const agent=createGatewayAgent(config,{
    readCounters:async()=>({...counters}),
    fetchImpl:async()=>({ok:true,status:200,json:async()=>({success:true})})
  });
  await agent.runOnce();
  counters={rxBytes:1,txBytes:200};
  await assert.rejects(agent.runOnce(),error=>error.code==="N_INTERNET_COUNTER_RESET");
});

test("reads Linux sysfs counters and rejects path traversal",async()=>{
  const fs=require("node:fs/promises");
  const os=require("node:os");
  const path=require("node:path");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"n-internet-agent-"));
  try{
    const stats=path.join(root,"eth0","statistics");
    await fs.mkdir(stats,{recursive:true});
    await fs.writeFile(path.join(stats,"rx_bytes"),"123\n");
    await fs.writeFile(path.join(stats,"tx_bytes"),"456\n");
    assert.deepEqual(await readLinuxInterfaceCounters("eth0",root),{rxBytes:123,txBytes:456});
    await assert.rejects(readLinuxInterfaceCounters("../etc",root),/interface/);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
