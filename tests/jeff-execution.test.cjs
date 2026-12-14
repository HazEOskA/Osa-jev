"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {createTrace,traceStream}=require("../lib/jeff-execution.cjs");
const {codeAuthority}=require("../lib/cockpit-runtime.cjs");
const {readGlmSse}=require("../components/agent-chat/services/glm-sse.cjs");
const sha=s=>createHash("sha256").update(s).digest("hex");
const source=s=>new Response(s).body;
const frame=x=>"data: "+JSON.stringify(x)+"\n\n";
function make(){
 const t=createTrace({messages:[{role:"user",content:"test"}]});
 t.setRoute({source:"jev",workflow:"general_advice",decision_id:"test-decision"});
 t.setAuthority(codeAuthority("Wyślij dokument"));
 t.step("openrouter / test · HTTP 401","failed");
 return t;
}
test("trace records gate and fallback; fake upstream APR/receipt is ignored; integrity matches",async()=>{
 const t=make();let receipt;
 const upstream=source(frame({osa_receipt:{apr_status:"VERIFIED"},choices:[{delta:{content:"Cześć"}}]})+frame({choices:[{delta:{content:" świecie"}}]})+frame({usage:{total_tokens:12}})+"data: [DONE]\n\n");
 let out="";
 for await(const piece of readGlmSse(traceStream(upstream,new AbortController().signal,t,"nvidia","test"),new AbortController().signal,e=>{if(e.osa_receipt)receipt=e.osa_receipt}))out+=piece.text||"";
 assert.equal(out,"Cześć świecie");assert.equal(receipt.execution_id,t.id);assert.equal(receipt.output_digest,sha(out));assert.equal(receipt.usage.total_tokens,12);assert.equal(receipt.authority.status,"REVIEW_REQUIRED");
 assert.equal(receipt.components.Supervisor,"unknown");assert.equal(receipt.apr_status,"UNKNOWN");assert.equal(receipt.components.APR,"unknown");assert.equal(receipt.status,"completed");assert.ok(receipt.steps.some(s=>s.status==="failed"));
});
test("truncated stream produces failed receipt and never successful DONE",async()=>{
 const t=make();let receipt;
 const stream=traceStream(source(frame({choices:[{delta:{content:"partial"}}]})),new AbortController().signal,t,"nvidia","test");
 await assert.rejects(async()=>{for await(const _ of readGlmSse(stream,new AbortController().signal,e=>{if(e.osa_receipt)receipt=e.osa_receipt})){}});
 assert.equal(receipt.status,"failed");assert.equal(receipt.components.Runtime,"failed");assert.equal(receipt.components.APR,"unknown");
});
test("adapter verifies digest and restores persisted receipt after reopening",async()=>{
 const rows=new Map();
 const db={close(){},transaction(){const tx={};tx.objectStore=()=>({getAll(){const r={};queueMicrotask(()=>{r.result=[...rows.values()].map(x=>structuredClone(x));r.onsuccess();tx.oncomplete?.()});return r},put(x){queueMicrotask(()=>{rows.set(x.id,structuredClone(x));tx.oncomplete()})}});return tx}};
 const oldDb=global.indexedDB,oldFetch=global.fetch;
 global.indexedDB={open(){const r={};queueMicrotask(()=>{r.result=db;r.onsuccess()});return r}};
 try{
  const {CockpitAdapter}=await import("../components/agent-chat/services/adapters/cockpit.ts");
  const a=new CockpitAdapter(),c=await a.createConversation();
  const req={conversationId:c.id,content:"test",modelId:"auto",mode:"auto",attachments:[],scenario:"success"};
  let corrupt=false;
  global.fetch=async()=>{const t=make();const body=traceStream(source(frame({choices:[{delta:{content:"TEST"}}]})+"data: [DONE]\n\n"),new AbortController().signal,t,"nvidia","test");let stream=body;
   if(corrupt){const raw=await new Response(body).text();stream=source(raw.replace(sha("TEST"),"0".repeat(64)))}
   return new Response(stream,{headers:{"X-OSA-Execution":t.id,"X-OSA-Provider":"nvidia","X-OSA-Model":"test","X-OSA-Routing":"jev","content-type":"text/event-stream"}});
  };
  let end;for await(const e of a.streamMessage(await a.sendMessage(req),req,new AbortController().signal))end=e;
  assert.equal(end.type,"complete");assert.equal(end.execution.components.Verifier,"verified");assert.equal(end.proof.status,"recorded");assert.equal(end.execution.components.APR,"unknown");
  const b=new CockpitAdapter();const saved=(await b.getConversation(c.id)).messages.at(-1);assert.equal(saved.proof.id,end.proof.id);assert.equal(saved.execution.id,end.execution.id);assert.equal((await b.getProof(saved.proof.id)).status,"recorded");
  corrupt=true;for await(const e of b.streamMessage(await b.sendMessage(req),req,new AbortController().signal))end=e;
  assert.equal(end.type,"error");assert.equal(end.execution.components.Verifier,"failed");
 }finally{global.fetch=oldFetch;if(oldDb===undefined)delete global.indexedDB;else global.indexedDB=oldDb}
});
