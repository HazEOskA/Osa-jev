import type {ChatAPI} from '../api';
import {loadHistory,storeConversation,removeConversation} from '../history-store.ts';
import type {Conversation,Execution,Message,ProofRecord,SendRequest,SendResult,StreamEvent,SystemStatus} from '../../types';
import sse from '../glm-sse.cjs';
const {readGlmSse}:{readGlmSse:(body:ReadableStream<Uint8Array>,signal:AbortSignal,onMetadata?:(event:{osa_trace?:unknown;osa_receipt?:unknown;model?:unknown;usage?:{prompt_tokens?:unknown;completion_tokens?:unknown}})=>void)=>AsyncIterable<{kind:'content'|'reasoning';text:string}>}=sse;
type ServerReceipt={version:string;execution_id:string;created_at:string;timestamp:string;status:Execution['status'];steps:Execution['steps'];components:Execution['components'];output_digest:string|null;apr_status:string};
function receiptOf(value:unknown):ServerReceipt|undefined{
 if(!value||typeof value!=='object')return;
 const r=value as ServerReceipt;
 if(r.version!=='OSA_EXECUTION_V1'||typeof r.execution_id!=='string'||!r.execution_id.startsWith('osa_')||!Array.isArray(r.steps)||!r.components||!['running','completed','failed'].includes(r.status)||r.apr_status!=='UNKNOWN')return;
 return r;
}
function asExecution(r:ServerReceipt,cid:string):Execution{return {id:r.execution_id,conversationId:cid,createdAt:r.created_at,status:r.status,steps:r.steps,components:{...r.components,APR:'unknown'}};}
function asProof(r:ServerReceipt):ProofRecord{return {id:'receipt_'+r.execution_id,executionId:r.execution_id,status:'recorded',timestamp:r.timestamp,simulated:false,evidence:[{type:'execution_receipt',description:JSON.stringify(r,null,2),source:'/api/glm-chat'}]};}
async function verifyOutput(r:ServerReceipt,answer:string){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(answer));
 return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')===r.output_digest;
}
export class CockpitAdapter implements ChatAPI {
 private conversations=new Map<string,Conversation>();
 private executions=new Map<string,Execution>();
 private proofs=new Map<string,ProofRecord>();
 private hydrated=false;
 private async hydrate(){
  if(this.hydrated)return;
  const saved=await loadHistory();
  for(const conversation of saved){this.conversations.set(conversation.id,conversation);for(const m of conversation.messages){if(m.execution)this.executions.set(m.execution.id,m.execution);if(m.proof)this.proofs.set(m.proof.id,m.proof);}}
  this.hydrated=true;
 }
 async getConversations(){await this.hydrate();return structuredClone([...this.conversations.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)));}
 async getConversation(id:string){await this.hydrate();const c=this.conversations.get(id);if(!c)throw Error('Nie znaleziono rozmowy');return structuredClone(c);}
 async createConversation(){await this.hydrate();const now=new Date().toISOString();const c:Conversation={id:crypto.randomUUID(),title:'Nowa rozmowa',createdAt:now,updatedAt:now,messages:[]};this.conversations.set(c.id,c);await storeConversation(c);return structuredClone(c);}
 async renameConversation(id:string,title:string){await this.hydrate();const c=this.conversations.get(id);if(!c)throw Error('Brak rozmowy');c.title=title.trim()||'Nowa rozmowa';c.updatedAt=new Date().toISOString();await storeConversation(c);}
 async deleteConversation(id:string){await this.hydrate();await removeConversation(id);this.conversations.delete(id);}
 async sendMessage(r:SendRequest):Promise<SendResult>{
  const c=await this.getConversation(r.conversationId),now=new Date().toISOString(),id=crypto.randomUUID();
  const execution:Execution={id,conversationId:c.id,status:'running',createdAt:now,steps:[],components:{Hermes:'unknown',Jeverson:'pending',Runtime:'running',APR:'unknown',Monitoring:'unknown'}};
  this.executions.set(id,execution);
  const userContent=r.content.trim()||(r.attachments.length?`[załączniki: ${r.attachments.map(a=>a.name).join(', ')}]`:'');
  return {user:{id:crypto.randomUUID(),conversationId:c.id,role:'user',content:userContent,createdAt:now,status:'completed',attachments:r.attachments},assistant:{id:crypto.randomUUID(),conversationId:c.id,role:'assistant',content:'',createdAt:now,status:'streaming',executionId:id},execution};
 }
 async *streamMessage(result:SendResult,r:SendRequest,signal:AbortSignal):AsyncIterable<StreamEvent>{
  const c=this.conversations.get(r.conversationId);if(!c)throw Error('Brak rozmowy');c.messages.push(result.user,result.assistant);c.updatedAt=result.user.createdAt;if(c.messages.length===2)c.title=r.content.slice(0,46)||'Załącznik';await storeConversation(c);
  let serverReceipt:ServerReceipt|undefined;let serverId:string|null=null;
  const controller=new AbortController();const cancel=()=>controller.abort();signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();const timer=setTimeout(cancel,95000);
  try{
   if(r.modelId==='auto'||r.modelId==='glm'||r.modelId.includes('|')){
    const history=c.messages.filter(m=>(m.role==='user'||m.role==='assistant')&&m.status==='completed'&&m.content.trim()).slice(-40).map(m=>({role:m.role,content:m.content}));
    const response=await fetch('/api/glm-chat',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},signal:controller.signal,body:JSON.stringify({messages:history,...(r.modelId==='glm'?{}:{selection:r.modelId})})});
    serverId=response.headers.get('X-OSA-Execution');
    if(!response.ok){const data=await response.json().catch(()=>null);serverReceipt=receiptOf(data?.osa_receipt);throw Error(typeof data?.error==='string'?data.error:'GLM HTTP '+response.status);}if(!response.body)throw Error('GLM: brak odpowiedzi.');
    const generation: NonNullable<Message['generation']> = {
     provider: response.headers.get('X-OSA-Provider') ?? '',
     model: response.headers.get('X-OSA-Model') ?? '',
     routing: response.headers.get('X-OSA-Routing') ?? 'manual',
     fallback: response.headers.get('X-OSA-Fallback') === 'true',
    };
    let answer='',reasoning='';let progress:ServerReceipt|undefined;
    for await(const piece of readGlmSse(response.body,controller.signal,event=>{
     if(event.osa_trace){const p=receiptOf(event.osa_trace);if(p?.execution_id===serverId)progress=p;}
     if(event.osa_receipt){const p=receiptOf(event.osa_receipt);if(p?.execution_id===serverId)serverReceipt=p;}
     if(typeof event.model==='string' && event.model) generation.model=event.model;
     const prompt=event.usage?.prompt_tokens, completion=event.usage?.completion_tokens;
     if(typeof prompt==='number' && Number.isSafeInteger(prompt) && prompt>=0) generation.promptTokens=prompt;
     if(typeof completion==='number' && Number.isSafeInteger(completion) && completion>=0) generation.completionTokens=completion;
    })){
     if(progress){const snapshot=asExecution(progress,c.id);yield {type:'execution',execution:{...snapshot,id:result.execution.id}};progress=undefined;}
     if(piece.kind==='reasoning'){reasoning+=piece.text;result.assistant.reasoning=reasoning;yield {type:'reasoning',text:piece.text};}
     else{answer+=piece.text;result.assistant.content=answer;yield {type:'delta',text:piece.text};}
    }
    if(!answer.trim())throw Error('GLM_EMPTY_RESPONSE');
    const verifyStarted=Date.now();
    if(!serverReceipt||serverReceipt.status!=='completed'||!await verifyOutput(serverReceipt,answer))throw Error('Brak zgodnego receipt wykonania lub niezgodność skrótu SHA-256.');
    const execution=asExecution(serverReceipt,c.id);execution.components.Verifier='verified';
    execution.steps=[...execution.steps,{id:'client-integrity',name:'Zgodność treści z SHA-256 receipt (bez podpisu APR)',status:'verified',timestamp:new Date().toISOString(),durationMs:Date.now()-verifyStarted}];
    const proof=asProof(serverReceipt);
    const message={...result.assistant,content:answer,reasoning,generation,status:'completed' as const,executionId:execution.id,proofId:proof.id,execution,proof};Object.assign(result.assistant,message);this.executions.set(execution.id,execution);this.proofs.set(proof.id,proof);await storeConversation(c);
    yield {type:'complete',message,execution,proof};
    return;
   }
   const response=await fetch('/api/cockpit',{method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,body:JSON.stringify({message:r.content,mode:r.mode==='agent'?'agent':'chat',provider:['nvidia','openrouter'].includes(r.modelId)?r.modelId:'auto',workspace:'OSA',memory:c.messages.filter(m=>m.role==='user'&&m.id!==result.user.id).slice(-6).map(m=>m.content)})});
   const d=await response.json();if((!response.ok&&response.status!==503)||typeof d.answer!=='string'||typeof d.receipt?.execution_id!=='string')throw Error('Nieprawidłowa odpowiedź runtime');
   const success=d.receipt.generation_status==='SUCCEEDED';const now=new Date().toISOString();
   const execution:Execution={...result.execution,id:d.receipt.execution_id,status:success?'completed':'failed',steps:[{id:'runtime',name:'Odpowiedź runtime · '+String(d.receipt.provider),status:success?'completed':'failed',timestamp:now,durationMs:Number(d.receipt.latency_ms)||0}],components:{Hermes:'unknown',Jeverson:d.route?.source==='jev'?'completed':'unknown',Runtime:success?'completed':'failed',APR:'unknown',Monitoring:'unknown'}};
   const proof:ProofRecord={id:'receipt_'+execution.id,executionId:execution.id,status:'recorded',timestamp:now,simulated:false,evidence:[{type:'execution_receipt',description:JSON.stringify(d.receipt,null,2),source:'/api/cockpit'}]};
   const message={...result.assistant,content:d.answer,status:success?'completed' as const:'error' as const,error:success?undefined:'runtime' as const,executionId:execution.id,proofId:proof.id,execution,proof};Object.assign(result.assistant,message);this.executions.set(execution.id,execution);this.proofs.set(proof.id,proof);await storeConversation(c);
   yield {type:'complete',message,execution,proof};
  }catch(err){
   const code=signal.aborted?'interrupted':(r.modelId==='auto'||r.modelId==='glm'||r.modelId.includes('|'))?'runtime':'network';const execution:Execution=serverReceipt?asExecution(serverReceipt,c.id):{...result.execution,status:signal.aborted?'cancelled':'failed',components:{...result.execution.components,Jeverson:'unknown',Runtime:'unknown'}};execution.status=signal.aborted?'cancelled':'failed';if(serverReceipt?.status==='completed')execution.components.Verifier='failed';const proof=serverReceipt?asProof(serverReceipt):undefined;if(proof)this.proofs.set(proof.id,proof);Object.assign(result.assistant,{executionId:execution.id,execution,proofId:proof?.id,proof,status:signal.aborted?'interrupted':'error',error:code,errorDetail:(r.modelId==='auto'||r.modelId==='glm'||r.modelId.includes('|'))&&!signal.aborted&&err instanceof Error?err.message:undefined});this.executions.set(execution.id,execution);await storeConversation(c);yield {type:'error',code,execution,detail:result.assistant.errorDetail,message:{...result.assistant},proof};
  }finally{clearTimeout(timer);signal.removeEventListener('abort',cancel);}
 }
 async getExecution(id:string){const e=this.executions.get(id);if(!e)throw Error('Brak wykonania');return e;}
 async getProof(id:string){const p=this.proofs.get(id);if(!p)throw Error('Brak receipt');return p;}
 async getSystemStatus():Promise<SystemStatus>{const r=await fetch('/api/cockpit');if(!r.ok)throw Error('Status niedostępny');const d=await r.json();return {status:d.runtime?.ready?'degraded':'offline',checkedAt:new Date().toISOString(),simulated:false,services:[{name:'Runtime · konfiguracja providera',status:d.runtime?.ready?'degraded':'offline'},{name:'Jeverson · konfiguracja klucza',status:d.runtime?.jev?'degraded':'offline'},{name:'Hermes',status:'unknown'},{name:'APR',status:'unknown'},{name:'Monitoring',status:'unknown'}]};}
}
