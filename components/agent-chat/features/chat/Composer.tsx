import {useRef,useState,useEffect} from 'react';
import {ArrowUp,Square,Plus,X,Paperclip} from 'lucide-react';
import type {Attachment} from '../../types';
import type {Preferences} from '../../state/settings';
import {ModelSelector} from '../../components/ModelSelector';
import {t} from '../../i18n';

export function Composer({
  busy,
  onSend,
  onStop,
  preferences,
  onChange,
  draft,
  setDraft,
}:{busy:boolean;onSend:(text:string,attachments:Attachment[])=>Promise<boolean|undefined>;onStop:()=>void;preferences:Preferences;onChange:(p:Partial<Preferences>)=>void;draft:string;setDraft:(s:string)=>void}){
  const textarea=useRef<HTMLTextAreaElement>(null);
  const fileRef=useRef<HTMLInputElement>(null);
  const [attachments,setAttachments]=useState<Attachment[]>([]);
  const [notice,setNotice]=useState('');

  useEffect(()=>{
    const e=textarea.current;
    if(e){
      e.style.height='auto';
      e.style.height=`${Math.min(e.scrollHeight,220)}px`;
    }
  },[draft]);

  const addFiles=async(files:FileList|File[])=>{
    let next=draft;
    for(const file of Array.from(files)){
      const id=crypto.randomUUID();
      if(file.type.startsWith('text/')||/\.(txt|md|json|csv|log)$/i.test(file.name)){
        const text=await file.text();
        next=next+(next?'\n\n':'')+`--- plik: ${file.name} ---\n${text}\n--- koniec pliku ---`;
        setAttachments(as=>[...as,{id,name:file.name,size:file.size,mimeType:file.type,status:'ready'}]);
      }else if(file.type.startsWith('image/')){
        const data=await new Promise<string>(res=>{
          const r=new FileReader();
          r.onload=()=>res(String(r.result));
          r.readAsDataURL(file);
        });
        next=next+(next?'\n\n':'')+`[obraz: ${file.name}] ${data.slice(0,80)}... (obraz wklejony)`;
        setAttachments(as=>[...as,{id,name:file.name,size:file.size,mimeType:file.type,status:'ready'}]);
      }else{
        setNotice(`Typ pliku ${file.type||'nieznany'} nie jest jeszcze w pełni obsługiwany. Dodaj .txt/.md/.json lub obraz.`);
      }
    }
    setDraft(next);
  };

  const submit=async()=>{
    const content=draft;
    const files=attachments;
    const accepted=await onSend(content,files);
    if(accepted){
      setDraft('');
      setAttachments([]);
      textarea.current?.focus();
    }
  };

  return (
    <div className="composer-area">
      <div className="composer">
        {attachments.length>0&&(
          <div className="attachments">
            {attachments.map(a=>(
              <span key={a.id} className="attachment-chip">
                <Paperclip size={14}/>
                <span>{a.name}</span>
                <button className="icon-button" aria-label={`Usuń załącznik ${a.name}`} onClick={()=>setAttachments(as=>as.filter(x=>x.id!==a.id))}>
                  <X size={14}/>
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={textarea}
          value={draft}
          onChange={e=>setDraft(e.target.value)}
          rows={1}
          placeholder={t.placeholder}
          aria-label="Treść wiadomości"
          onPaste={e=>{
            const items=e.clipboardData?.items;
            if(!items)return;
            const files:File[]=[];
            for(const it of Array.from(items)){
              if(it.kind==='file'){
                const f=it.getAsFile();
                if(f)files.push(f);
              }
            }
            if(files.length){
              e.preventDefault();
              void addFiles(files);
            }
          }}
          onKeyDown={e=>{
            if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){
              e.preventDefault();
              if(!busy&&(draft.trim()||attachments.length))void submit();
            }
          }}
        />
        <div className="composer-toolbar">
          <input
            type="file"
            ref={fileRef}
            hidden
            multiple
            accept="text/*,.txt,.md,.json,.csv,image/*"
            onChange={e=>{
              if(e.target.files)void addFiles(e.target.files);
              e.target.value='';
            }}
          />
          <button className="icon-button" title="Dodaj plik lub obraz" aria-label="Dodaj załącznik" onClick={()=>fileRef.current?.click()}>
            <Plus size={20}/>
          </button>
          <ModelSelector value={preferences.modelId} onChange={modelId=>onChange({modelId})} busy={busy}/>
          <span className="toolbar-spacer"/>
          {busy?(
            <button className="send-button stopping" aria-label={t.stop} title={t.stop} onClick={onStop}>
              <Square size={15} fill="currentColor"/>
            </button>
          ):(
            <button className="send-button" aria-label={t.send} title={t.send} disabled={!draft.trim()&&!attachments.length} onClick={()=>void submit()}>
              <ArrowUp size={20}/>
            </button>
          )}
        </div>
      </div>
      {notice&&(
        <div className="composer-notice" role="status">
          {notice}
          <button className="icon-button" aria-label="Zamknij informację" onClick={()=>setNotice('')}>
            <X size={13}/>
          </button>
        </div>
      )}
      <p className="composer-footnote">OSA Jeff · historia lokalna.<span> Enter — wyślij · Shift + Enter — nowy wiersz · Ctrl+V obrazu</span></p>
    </div>
  );
}
