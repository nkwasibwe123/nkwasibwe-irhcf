"use strict";

/**
 * Durable wrapper for a deterministic HAND OF GOD runtime.
 * Mutations are serialized and acknowledged only after their snapshot commits.
 * If persistence fails after an in-memory mutation, the instance is quarantined
 * and rebuilt from the last committed snapshot before another operation runs.
 */
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
function validId(value,field){
 if(typeof value!=="string"||!ID.test(value.trim()))throw new TypeError(field+" must be a valid identifier");
 return value.trim();
}
function createDurableRuntime(options={}){
 const {repository,runtimeFactory,serialize,restore}=options;
 if(!repository||typeof repository.load!=="function"||typeof repository.save!=="function")throw new TypeError("A durable state repository is required");
 if(typeof runtimeFactory!=="function"||typeof serialize!=="function"||typeof restore!=="function")throw new TypeError("runtimeFactory, serialize and restore callbacks are required");
 const aggregateType=options.aggregateType,aggregateId=validId(options.aggregateId,"aggregateId");
 const actorIdProvider=options.actorIdProvider;
 if(typeof actorIdProvider!=="function")throw new TypeError("A trusted authenticated actorIdProvider is required");
 const mutatingMethods=[...new Set(options.mutatingMethods||[])];
 const exposedMethods=options.exposedMethods===undefined?null:new Set(options.exposedMethods);
 if(exposedMethods&&[...mutatingMethods].some(name=>!exposedMethods.has(name)))throw new Error("Every mutating method must be explicitly exposed");
 if(!mutatingMethods.length||mutatingMethods.some(name=>typeof name!=="string"||!/^([a-z][A-Za-z0-9]*)$/.test(name)))throw new TypeError("Explicit mutatingMethods are required");
 const eventTypePrefix=options.eventTypePrefix||"runtime";
 let runtime=null,revision=0,quarantined=false,closed=false,queue=Promise.resolve(),lastError=null;
 let committedSnapshot=null;

 function assertAvailable(){
  if(closed)throw new Error("Durable runtime is closed");
  if(quarantined)throw new Error("Durable runtime is quarantined; recovery is required");
  if(!runtime)throw new Error("Durable runtime has not been initialized");
 }
 function enqueue(operation){
  const result=queue.then(operation);
  queue=result.catch(()=>{});
  return result;
 }
 async function recoverInternal(){
  const stored=await repository.load(aggregateType,aggregateId);
  const candidate=stored?await restore(stored.snapshot):await runtimeFactory(null);
  if(!candidate||typeof candidate!=="object")throw new Error("Runtime recovery did not return a runtime instance");
  runtime=candidate;
  revision=stored?stored.revision:0;
  committedSnapshot=stored?stored.snapshot:null;
  quarantined=false;
  lastError=null;
  return Object.freeze({recovered:true,revision,hasSnapshot:!!stored});
 }
 async function initialize(){
  return enqueue(async()=>{
   if(runtime) return Object.freeze({initialized:true,revision});
   const stored=await repository.load(aggregateType,aggregateId);
   const candidate=stored?await restore(stored.snapshot):await runtimeFactory(null);
   if(!candidate||typeof candidate!=="object")throw new Error("Runtime factory did not return an instance");
   runtime=candidate;revision=stored?stored.revision:0;committedSnapshot=stored?stored.snapshot:null;
   return Object.freeze({initialized:true,revision,restored:!!stored});
  });
 }
 async function invokeMutation(method,args){
  return enqueue(async()=>{
   assertAvailable();
   const actorId=validId(await actorIdProvider(),"authenticatedActorId");
   const fn=runtime[method];
   if(typeof fn!=="function")throw new Error("Configured mutating method does not exist: "+method);
   const result=await fn.apply(runtime,args);
   let snapshot;
   try{
    snapshot=await serialize(runtime);
    const saved=await repository.save({
     aggregateType,aggregateId,expectedRevision:revision,
     eventType:eventTypePrefix+"_"+method,
     snapshot,
     details:{method}
    },actorId);
    revision=saved.revision;
    committedSnapshot=snapshot;
    return result;
   }catch(error){
    lastError=error;
    quarantined=true;
    try{
     const stored=await repository.load(aggregateType,aggregateId);
     const restored=stored?await restore(stored.snapshot):await runtimeFactory(null);
     if(!restored||typeof restored!=="object")throw new Error("Recovery factory returned no runtime");
     runtime=restored;revision=stored?stored.revision:0;committedSnapshot=stored?stored.snapshot:null;
     quarantined=false;
    }catch(recoveryError){
     lastError=recoveryError;
     runtime=null;
    }
    throw error;
   }
  });
 }
 const facade={
  initialize,
  recover:()=>enqueue(recoverInternal),
  getStatus:()=>Object.freeze({initialized:!!runtime,quarantined,closed,revision,lastError:lastError?String(lastError.message||lastError):null}),
  getCommittedSnapshot:()=>committedSnapshot,
  close:()=>enqueue(async()=>{closed=true;runtime=null;return true;})
 };
 return new Proxy(Object.freeze(facade),{
  get(target,property,receiver){
   if(Reflect.has(target,property))return Reflect.get(target,property,receiver);
   if(typeof property!=="string")return undefined;
   if(mutatingMethods.includes(property))return (...args)=>invokeMutation(property,args);
   if(exposedMethods&&!exposedMethods.has(property))return undefined;
   if(!runtime||quarantined||closed)return undefined;
   const value=runtime[property];
   // Reads also enter the same queue, so callers never observe an uncommitted mutation.
   return typeof value==="function"
    ?(...args)=>enqueue(async()=>{assertAvailable();return runtime[property].apply(runtime,args);})
    :undefined;
  },
  set(){throw new TypeError("Durable runtime facade is read-only");},
  defineProperty(){throw new TypeError("Durable runtime facade is immutable");},
  deleteProperty(){throw new TypeError("Durable runtime facade is immutable");}
 });
}
module.exports={createDurableRuntime};
