import {memo,useState,useEffect} from 'react';
import {RotateCcw,AlertTriangle,Paperclip,ChevronRight} from 'lucide-react';
import type {Execution,Message,ProofRecord} from '../../types';
import {t} from '../../i18n';
import {Markdown} from './Markdown';
import {CopyButton} from '../../components/CopyButton';
import {ExecutionDetails} from './ExecutionDetails';

function Thinking({reasoning,streaming}:{reasoning?:string;streaming?:boolean}){
 const [open,setOpen]=useState(false);
 const [seconds,setSeconds]=useState(0);
 useEffect(()=>{
  if(!streaming)return;
  const start=Date.now();
  const id=setInterval(()=>setSeconds(Math.floor((Date.now()-start)/1000)),500);
  return ()=>clearInterval(id);
 },[streaming]);
 if(!reasoning)return null;
 const label=streaming?`Myślę... (${seconds}s)`:`Myślałem przez ${seconds||Math.max(1,Math.round(reasoning.length/80))}s`;
 return (
  <div className="thinking-block">
   <button className="thinking-toggle" onClick={()=>setOpen(!open)} aria-expanded={open}>
    <ChevronRight size={14} className={open?'rotated':''}/>
    <span>{label}</span>
   </button>
   {open&&<div className="thinking-content"><pre style={{whiteSpace:'pre-wrap',margin:0,fontSize:'0.85em',opacity:0.85}}>{reasoning}</pre></div>}
  </div>
 );
}

export const MessageView=memo(function MessageView({message,execution,proof,onRetry,busy,showProof}:{message:Message;execution?:Execution;proof?:ProofRecord;onRetry:()=>void;busy:boolean;showProof:boolean}){
 if(message.role==='system'||message.role==='event')return <div className="system-event"><span className="status-dot"/>{message.content}</div>;
 if(message.role==='user')return <article className="user-message" aria-label="Twoja wiadomość"><div>{message.content}{message.attachments?.map(a=><span className="attachment-chip" key={a.id}><Paperclip size={14}/>{a.name}</span>)}</div></article>;
 return <article className="assistant-message" aria-label="Odpowiedź asystenta"><div className="assistant-label"><span className="mini-symbol">✧</span><strong>OSA</strong><span>Osa-jev</span></div><Thinking reasoning={message.reasoning} streaming={message.status==='streaming'}/>{message.content?<Markdown content={message.content}/>:message.status==='streaming'?<div className="thinking" role="status"><span/><span/><span/><small>Przygotowuję odpowiedź…</small></div>:null}{message.status==='streaming'&&message.content&&<span className="stream-caret" aria-label="Generowanie w toku"/>}{message.error&&<div className="message-error" role="alert"><AlertTriangle size={17}/><div>{message.errorDetail||t.errors[message.error]}<button className="text-button" onClick={onRetry} disabled={busy}><RotateCcw size={14}/>Spróbuj ponownie</button></div></div>}{message.status!=='streaming'&&message.content&&<div className="message-actions"><CopyButton text={message.content} label={t.copy}/>{!message.error&&<button className="icon-button" aria-label="Ponów odpowiedź" title="Ponów odpowiedź" disabled={busy} onClick={onRetry}><RotateCcw size={15}/></button>}</div>}{(execution||message.execution)&&<ExecutionDetails execution={(execution||message.execution)!} proof={proof||message.proof} showProof={showProof}/>}{message.generation&&<small>
  {message.generation.provider} · {message.generation.model}
  {message.generation.routing==='jev'?' · Jeverson':message.generation.routing==='fallback'?' · Routing zapasowy':''}
  {message.generation.fallback?' · Model zapasowy':''}
  {' · Tokeny: '}{message.generation.promptTokens??'—'} wejście / {message.generation.completionTokens??'—'} wyjście
 </small>}</article>;
});
