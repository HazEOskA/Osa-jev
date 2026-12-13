"use strict";
const {randomUUID,createHash}=require("node:crypto");
const {readGlmSse}=require("../components/agent-chat/services/glm-sse.cjs");
const sha=s=>createHash("sha256").update(s,"utf8").digest("hex");
function createTrace(completion,started=Date.now()){
 const id="osa_"+randomUUID(),steps=[];
 const components={Hermes:"unknown",Jeverson:"unknown","Authority Gate":"unknown",Supervisor:"unknown",Runtime:"running",Verifier:"unknown",APR:"unknown",Monitoring:"unknown"};
 let authority=null,route=null,selected=null;
 function step(name,status,at=Date.now()){
  steps.push({id:String(steps.length+1),name,status,timestamp:new Date().toISOString(),durationMs:Math.max(0,Date.now()-at)});
 }
 step("Autoryzacja sesji i walidacja żądania","completed",started);
 return {id,components,step,select(provider,model){selected={provider,model};},setRoute(r){route=r;components.Jeverson=r.source==="jev"?"completed":"unknown";},setAuthority(g){authority=g;components["Authority Gate"]="completed";},snapshot(status,output=null,usage=null){
  return {version:"OSA_EXECUTION_V1",execution_id:id,created_at:new Date(started).toISOString(),timestamp:new Date().toISOString(),status,steps:steps.slice(),components:{...components},route,authority,provider:selected?.provider??null,model:selected?.model??null,usage,input_digest:sha(JSON.stringify(completion.messages)),output_digest:output===null?null:sha(output),latency_ms:Date.now()-started,apr_status:"UNKNOWN",verified:status==="running"?"EXECUTION_IN_PROGRESS":"EXECUTION_RECORDED"};
 }};
}
function traceStream(body,signal,trace,provider,model){
 trace.select(provider,model);
 const encoder=new TextEncoder();let output="",usage=null,iterator;
 const at=Date.now();
 return new ReadableStream({
  async start(controller){
   const emit=x=>controller.enqueue(encoder.encode("data: "+JSON.stringify(x)+"\n\n"));
   try{
    emit({osa_trace:trace.snapshot("running")});
    iterator=readGlmSse(body,signal,event=>{
     const {osa_trace,osa_receipt,...safe}=event;
     if(safe.usage){usage={};for(const k of ["prompt_tokens","completion_tokens","total_tokens"])if(Number.isSafeInteger(safe.usage[k])&&safe.usage[k]>=0)usage[k]=safe.usage[k];}
     emit(safe);
    });
    for await(const piece of iterator){
     const text=typeof piece==="string"?piece:(piece?.text||"");
     if(typeof piece==="object"&&piece.kind==="reasoning")continue;
     output+=text;
    }
    const ok=Boolean(output.trim());
    trace.step(provider+" / "+model+" · SSE [DONE]",ok?"completed":"failed",at);
    trace.components.Runtime=ok?"completed":"failed";
    trace.components.Verifier=ok?"completed":"failed";
    trace.step(ok?"Walidacja SSE i niepustej odpowiedzi":"Pusta odpowiedź",ok?"completed":"failed");
    emit({osa_receipt:trace.snapshot(ok?"completed":"failed",output,usage)});
    controller.enqueue(encoder.encode("data: [DONE]\n\n"));controller.close();
   }catch{
    trace.components.Runtime="failed";trace.components.Verifier="failed";trace.step("Strumień przerwany lub niekompletny","failed",at);
    try{emit({osa_receipt:trace.snapshot("failed",output,usage)});emit({error:{message:"Niekompletny strumień"}});controller.close()}catch{}
   }
  },
  async cancel(){await iterator?.return?.().catch(()=>{});}
 });
}
module.exports={createTrace,traceStream};
