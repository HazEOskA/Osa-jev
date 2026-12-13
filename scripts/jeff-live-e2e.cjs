"use strict";
// Production builds must prove live inference. Ordinary local/preview builds stay offline.
const forced = process.env.OSA_JEV_LIVE_CHECK === "1";
const targetEnv = process.env.VERCEL_TARGET_ENV || process.env.VERCEL_ENV;
const remoteBuild = process.env.VERCEL === "1" || process.env.CI === "true";
if (!forced && (targetEnv === "preview" || targetEnv === "development" || (!remoteBuild && targetEnv !== "production"))) process.exit(0);
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const source = path.join(__dirname, "../app/api/glm-chat/route.ts");
const target = path.join(path.dirname(source), ".live-e2e.cjs");

async function main() {
  const token = process.env.JEFF_CHAT_ACCESS_TOKEN;
  if (!token || token.length < 16) throw Error("LIVE_E2E_NO_SERVER_ACCESS_CONFIGURATION");
  process.env.EXPLABS_MAX_OUTPUT_TOKENS = "512";
  fs.writeFileSync(target, ts.transpileModule(fs.readFileSync(source, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText);
  try {
    const { POST } = require(target);
    const response = await POST(new Request("https://osa-jev.vercel.app/api/glm-chat", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ selection: "auto", messages: [{ role: "user", content: "Odpowiedz jednym słowem: TEST." }] }),
    }));
    if (response.status !== 200 || !response.headers.get("content-type")?.includes("text/event-stream")) {
      await response.body?.cancel();
      throw Error("LIVE_E2E_HTTP_" + response.status);
    }
    const raw = await response.text();
    let content = false, done = false, tokens = null, answer = "", receipt = null;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") { done = true; continue; }
      try {
        const d = JSON.parse(data);
        if (d.error) throw Error("SSE_ERROR");
        if (d.osa_receipt) receipt = d.osa_receipt;
        const delta = d.choices?.[0]?.delta || {};
        const piece = (typeof delta.content === "string" ? delta.content : "") || (typeof delta.reasoning_content === "string" ? delta.reasoning_content : "") || (typeof delta.reasoning === "string" ? delta.reasoning : "");
        if (piece) answer += piece;
        if (piece && piece.trim()) content = true;
        const u = d.usage;
        if (Number.isFinite(u?.total_tokens)) tokens = u.total_tokens;
        else if (Number.isFinite(u?.prompt_tokens) && Number.isFinite(u?.completion_tokens)) tokens = u.prompt_tokens + u.completion_tokens;
      } catch (e) { if (e.message === "SSE_ERROR") throw e; }
    }
    if (!content || !done || !(tokens > 0)) throw Error("LIVE_E2E_SSE_CHECK_FAILED content=" + content + " done=" + done + " usage=" + (tokens > 0));
    const digest = require("node:crypto").createHash("sha256").update(answer, "utf8").digest("hex");
    if (!receipt || receipt.status !== "completed" || receipt.execution_id !== response.headers.get("X-OSA-Execution") || receipt.output_digest !== digest || receipt.apr_status !== "UNKNOWN" || !receipt.authority?.status || !receipt.steps?.length || receipt.components?.Runtime !== "completed") {
      console.error("LIVE_E2E_RECEIPT_DEBUG", JSON.stringify({ receiptStatus: receipt?.status, digestMatch: receipt?.output_digest === digest, runtime: receipt?.components?.Runtime, answerLen: answer.length, expectedDigest: digest, gotDigest: receipt?.output_digest }));
      throw Error("LIVE_E2E_RECEIPT_CHECK_FAILED");
    }
    console.log("LIVE_EXECUTION_PANEL_PASS", JSON.stringify({ execution_id: receipt.execution_id, steps: receipt.steps.length, authority: receipt.authority.status, route: receipt.route.source, integrity: true, apr: receipt.apr_status }));
    console.log("LIVE_E2E_PASS", JSON.stringify({ provider: response.headers.get("X-OSA-Provider"), model: response.headers.get("X-OSA-Model"), route: response.headers.get("X-OSA-Routing"), content, done, tokens }));
  } finally { fs.rmSync(target, { force: true }); }
}
main().catch(e => { console.error(/^LIVE_E2E_|^SSE_ERROR$/.test(e.message) ? e.message : "LIVE_E2E_UNEXPECTED_FAILURE"); process.exitCode = 1; });
