const {test,after}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),ts=require("typescript");
const source=path.join(__dirname,"../app/api/glm-chat/route.ts"),target=path.join(__dirname,"../app/api/glm-chat/.test-model-selection.cjs");
fs.writeFileSync(target,ts.transpileModule(fs.readFileSync(source,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText);
const {POST}=require(target);
after(()=>fs.unlinkSync(target));
test("selected NVIDIA and OpenRouter receive exact model and full context; no fallback",async()=>{
 const oldFetch=global.fetch,token="test-only-session-token-123456";
 const original={...process.env};
 try{process.env.JEFF_CHAT_ACCESS_TOKEN=token;process.env.NVIDIA_API_KEY="fake-nvidia";process.env.OPENROUTER_API_KEY="fake-router";
 const messages=[{role:"user",content:"Moje imię to Jan."},{role:"assistant",content:"Rozumiem."},{role:"user",content:"Jak mam na imię?"}];
 for(const [provider,host,key] of [["nvidia","https://integrate.api.nvidia.com/v1","fake-nvidia"],["openrouter","https://openrouter.ai/api/v1","fake-router"]]){
 global.fetch=async(url,opts)=>{assert.equal(url,host+"/chat/completions");assert.equal(opts.headers.Authorization,"Bearer "+key);const body=JSON.parse(opts.body);assert.equal(body.model,"qwen/test");assert.deepEqual(body.messages.slice(1),messages);return new Response("data: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}})};
 const r=await POST(new Request("https://test.invalid/api/glm-chat",{method:"POST",headers:{Authorization:"Bearer "+token},body:JSON.stringify({selection:provider+"|qwen/test",messages})}));assert.equal(r.status,200);
 }
 }finally{global.fetch=oldFetch;for(const k of ["JEFF_CHAT_ACCESS_TOKEN","NVIDIA_API_KEY","OPENROUTER_API_KEY"]){if(original[k]===undefined)delete process.env[k];else process.env[k]=original[k];}}
});

test("Auto uses Jeverson to prioritize analysis and falls back before streaming", async () => {
  const originalFetch = global.fetch;
  const keys = ["JEFF_CHAT_ACCESS_TOKEN", "OPENROUTER_API_KEY", "NVIDIA_API_KEY"];
  const original = keys.map(key => process.env[key]);
  const calls = [];
  try {
    for (const key of keys) process.env[key] = "test-value-for-routing-only";
    global.fetch = async (url, options) => {
      calls.push(new URL(url).hostname);
      if (calls.length === 1) {
        assert.equal(new URL(url).pathname, "/api/alpha/decisions");
        return Response.json({ answers: { workflow: { choice: "report" } } });
      }
      if (calls.length <= 3) return new Response(null, { status: 410 });
      assert.equal(JSON.parse(options.body).model, "openai/gpt-oss-120b");
      assert.equal(JSON.parse(options.body).stream_options.include_usage, true);
      return new Response('data: {"usage":{"prompt_tokens":17,"completion_tokens":3}}\n\ndata: [DONE]\n\n', {
        headers: { "content-type": "text/event-stream" },
      });
    };
    const response = await POST(new Request("https://test.invalid/api/glm-chat", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.JEFF_CHAT_ACCESS_TOKEN },
      body: JSON.stringify({ selection: "auto", messages: [{ role: "user", content: "Przygotuj raport." }] }),
    }));
    assert.deepEqual(calls, ["openrouter.ai", "integrate.api.nvidia.com", "openrouter.ai", "openrouter.ai"]);
    assert.equal(response.headers.get("X-OSA-Routing"), "jev");
    assert.equal(response.headers.get("X-OSA-Fallback"), "true");
    assert.match(await response.text(), /"prompt_tokens":17/);
  } finally {
    global.fetch = originalFetch;
    keys.forEach((key, index) => {
      if (original[index] === undefined) delete process.env[key];
      else process.env[key] = original[index];
    });
  }
});

test("Auto skips OpenRouter after Jeverson HTTP 401 and uses independent NVIDIA", async () => {
  const savedFetch = global.fetch;
  const keys = ["JEFF_CHAT_ACCESS_TOKEN","OPENROUTER_API_KEY","NVIDIA_API_KEY","EXPLABS_API_KEY","EXPLABS_MODEL"];
  const saved = keys.map(k=>process.env[k]);
  const calls = [];
  try {
    for(const k of keys.slice(0,3)) process.env[k]="test-only-key-123456";
    delete process.env.EXPLABS_API_KEY;
    delete process.env.EXPLABS_MODEL;
    global.fetch=async (url,options)=>{
      const u=new URL(url); calls.push(u.hostname+u.pathname);
      if(u.pathname==="/api/alpha/decisions")return new Response(null,{status:401});
      assert.equal(u.hostname,"integrate.api.nvidia.com");
      return new Response('data: {"choices":[{"delta":{"content":"TEST"}}]}\n\ndata: {"usage":{"total_tokens":12}}\n\ndata: [DONE]\n\n',{headers:{"content-type":"text/event-stream"}});
    };
    const r=await POST(new Request("https://test.invalid/api/glm-chat",{method:"POST",headers:{Authorization:"Bearer "+process.env.JEFF_CHAT_ACCESS_TOKEN},body:JSON.stringify({selection:"auto",messages:[{role:"user",content:"Test."}]})}));
    assert.equal(r.status,200);assert.equal(r.headers.get("X-OSA-Provider"),"nvidia");
    assert.equal(r.headers.get("X-OSA-Routing"),"fallback");
    assert.match(await r.text(),/TEST/);
    assert.deepEqual(calls,["openrouter.ai/api/alpha/decisions","integrate.api.nvidia.com/v1/chat/completions"]);
  }finally{global.fetch=savedFetch;keys.forEach((k,i)=>saved[i]===undefined?delete process.env[k]:process.env[k]=saved[i]);}
});
test("Auto skips rejected completion provider and selects configured standard third provider", async()=>{
  const savedFetch=global.fetch;
  const keys=["JEFF_CHAT_ACCESS_TOKEN","OPENROUTER_API_KEY","NVIDIA_API_KEY","EXPLABS_API_KEY","EXPLABS_MODEL"];
  const saved=keys.map(k=>process.env[k]);const calls=[];
  try {
    for(const k of keys.slice(0,4))process.env[k]="test-only-key-123456";
    process.env.EXPLABS_MODEL="standard/test";
    global.fetch=async(url,options)=>{
      const u=new URL(url);calls.push(u.hostname+u.pathname);
      if(u.pathname==="/api/alpha/decisions")return Response.json({answers:{workflow:{choice:"general_advice"}}});
      if(u.hostname==="openrouter.ai")return new Response(null,{status:401});
      if(u.hostname==="integrate.api.nvidia.com")throw new TypeError("mock network failure");
      assert.equal(u.hostname,"api.experientiallabs.ai");assert.equal(JSON.parse(options.body).model,"standard/test");
      return new Response('data: {"choices":[{"delta":{"content":"TEST"}}]}\n\ndata: [DONE]\n\n',{headers:{"content-type":"text/event-stream"}});
    };
    const r=await POST(new Request("https://test.invalid/api/glm-chat",{method:"POST",headers:{Authorization:"Bearer "+process.env.JEFF_CHAT_ACCESS_TOKEN},body:JSON.stringify({selection:"auto",messages:[{role:"user",content:"Test."}]})}));
    assert.equal(r.status,200);assert.equal(r.headers.get("X-OSA-Provider"),"explabs");assert.match(await r.text(),/TEST/);
    assert.deepEqual(calls,["openrouter.ai/api/alpha/decisions","openrouter.ai/api/v1/chat/completions","integrate.api.nvidia.com/v1/chat/completions","api.experientiallabs.ai/v1/chat/completions"]);
  }finally{global.fetch=savedFetch;keys.forEach((k,i)=>saved[i]===undefined?delete process.env[k]:process.env[k]=saved[i]);}
});
test("Auto routing honors catalog model validation",()=>{
 const {chooseModels}=require("../lib/jeff-routing.cjs");
 assert.equal(chooseModels("general_advice",{EXPLABS_API_KEY:"fake"}).length,0);
 assert.equal(chooseModels("general_advice",{EXPLABS_API_KEY:"fake",EXPLABS_MODEL:"standard/test"})[0].provider,"explabs");
 assert.equal(chooseModels("general_advice",{EXPLABS_API_KEY:"fake",EXPLABS_MODEL:"test-uncensored"}).length,0);
});
