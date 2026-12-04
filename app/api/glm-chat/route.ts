import type { NextRequest } from "next/server"
const jeffSession = require("../../../lib/jeff-session.cjs") as {COOKIE:string;verifySession:(session:string|undefined,secret:string|undefined)=>boolean;sameOrigin:(request:Request)=>boolean}

const { verifyKillerChaos } = require("../../../lib/killer-chaos-oidc.cjs") as {verifyKillerChaos:(header:string|null)=>Promise<boolean>}

const core = require("../../../lib/glm-chat-core.cjs") as {
  MODEL: string
  checkAccess: (header: string | null, secret: string | undefined) => boolean
  makeCompletion: (payload: unknown, env?: NodeJS.ProcessEnv) => Completion
}

type Completion = { model: string; max_tokens: number; messages: { role: string; content: string }[] }
type Candidate = { provider: string; model: string; config: { base: string }; key?: string }

const { jevRoute, fallbackWorkflow, codeAuthority } = require("../../../lib/cockpit-runtime.cjs")
const { chooseModels, estimateInput, canFallback } = require("../../../lib/jeff-routing.cjs")
const catalog = require("../../../lib/model-catalog.cjs")
const { createTrace, traceStream } = require("../../../lib/jeff-execution.cjs")

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 90

const headers = { "Cache-Control": "no-store" }

export async function POST(request: NextRequest) {
  const started = Date.now()
  const secret = process.env.JEFF_CHAT_ACCESS_TOKEN
  if (!secret || secret.length < 16) {
    return Response.json({ error: "Czat wyłączony: administrator musi skonfigurować JEFF_CHAT_ACCESS_TOKEN." }, { status: 503, headers })
  }
  const bearer = core.checkAccess(request.headers.get("authorization"), secret)
  const found = (request.headers.get("cookie") || "").split(";").map(s => s.trim())
    .find(v => v.startsWith(jeffSession.COOKIE + "="))
  const cookie = found ? found.slice(jeffSession.COOKIE.length + 1) : undefined
  const cookieSession = jeffSession.verifySession(cookie, secret) && jeffSession.sameOrigin(request)
  const service = !bearer && !cookieSession && await verifyKillerChaos(request.headers.get("authorization"))
  if (!bearer && !cookieSession && !service) {
    return Response.json({ error: "Odmowa dostępu do czatu." }, { status: 401, headers })
  }
  if (Number(request.headers.get("content-length") || 0) > 300_000) {
    return Response.json({ error: "Żądanie jest zbyt duże." }, { status: 413, headers })
  }
  let completion: Completion
  let automatic: boolean
  let candidates: Candidate[]
  try {
    const raw = await request.text()
    if (raw.length > 300_000) return Response.json({ error: "Żądanie jest zbyt duże." }, { status: 413, headers })
    const payload = JSON.parse(raw)
    automatic = payload?.selection === "auto"
    completion = core.makeCompletion(payload)
    candidates = automatic ? [] : payload?.selection !== undefined ? [catalog.selection(payload.selection)] : [{
      provider: "explabs", model: completion.model, config: catalog.providers.explabs, key: process.env.EXPLABS_API_KEY,
    }]
  } catch (err) {
    return Response.json({ error: err instanceof Error && err instanceof SyntaxError ? "Nieprawidłowy JSON." : err instanceof Error ? err.message : "Błędne dane." }, { status: 400, headers })
  }
  const estimatedInput = estimateInput(completion.messages)
  if (estimatedInput + completion.max_tokens > 16_384) {
    return Response.json({ error: "Szacowany koszt historii i odpowiedzi przekracza budżet 16 384 tokenów. Skróć historię rozmowy." }, { status: 413, headers })
  }
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(80_000)])
  const trace = createTrace(completion, started)
  const message = completion.messages.at(-1)!.content
  const gate = codeAuthority(message)
  const fail = (error: string, status: number) => {
    trace.components.Runtime = "failed"
    trace.step("Żądanie nie zostało wykonane", "failed")
    return Response.json({ error, osa_receipt: trace.snapshot("failed") }, { status, headers })
  }
  let routeSource = "manual"
  const blockedProviders = new Set<string>()
  if (automatic) {
    const routeStarted = Date.now()
    const route = await jevRoute(message, "chat", "OSA", [], signal)
      .catch((err: { status?: number; name?: string }) => {
        const status = Number.isInteger(err?.status) ? err.status : undefined
        if (status === 401) blockedProviders.add("openrouter")
        trace.step("Jeverson · błąd routingu" + (status ? " HTTP " + status : ""), "failed", routeStarted)
        console.warn("jeff_route_failed", { provider: "openrouter", status, kind: err?.name === "AbortError" || err?.name === "TimeoutError" ? "timeout" : "upstream" })
        return { workflow: fallbackWorkflow(message), source: "fallback" }
      })
    routeSource = route.source
    trace.setRoute({ source: route.source, workflow: route.workflow, decision_id: route.decision_id ?? null, model: route.model ?? null, confidence: route.confidence ?? null })
    trace.step("Routing · " + route.source + " · " + route.workflow, "completed", routeStarted)
    if (route.external_action_probability != null && route.external_action_probability >= 0.65) { gate.status = "REVIEW_REQUIRED"; gate.reason = "jev_external_side_effect" }
    trace.setAuthority(gate)
    trace.step("Authority Gate · " + gate.status + " · " + gate.reason, "completed")
    candidates = chooseModels(route.workflow).filter((candidate: Candidate) => !blockedProviders.has(candidate.provider))
    if (!candidates.length && blockedProviders.size) {
      return fail("Dostawca odrzucił klucz API. Brak alternatywnego dostawcy.", 502)
    }
  }
  if (!automatic) { trace.setRoute({ source: "manual", workflow: null }); trace.setAuthority(gate); trace.step("Authority Gate · " + gate.status + " · " + gate.reason, "completed") }
  if (!candidates.some(candidate => candidate.key)) {
    return fail("Brak klucza API wybranego dostawcy na serwerze.", 503)
  }
  for (const [index, candidate] of candidates.entries()) {
    if (blockedProviders.has(candidate.provider)) continue
    const attemptStarted = Date.now()
    const hasAlternative = () => candidates.slice(index + 1).some(next => !blockedProviders.has(next.provider))
    try {
      const attempt = new AbortController()
      const timer = setTimeout(() => attempt.abort(), 16_000)
      const upstream = await fetch(candidate.config.base + "/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${candidate.key}`,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          ...completion,
          model: candidate.model,
          ...(["openrouter", "nvidia"].includes(candidate.provider) ? { stream_options: { include_usage: true } } : {}),
        }),
        signal: AbortSignal.any([signal, attempt.signal]),
        cache: "no-store",
      }).finally(() => clearTimeout(timer))
      if (!upstream.ok) {
        trace.step(candidate.provider + " / " + candidate.model + " · HTTP " + upstream.status, "failed", attemptStarted)
        console.warn("jeff_upstream_rejected", { provider: candidate.provider, model: candidate.model, status: upstream.status })
        if (upstream.status === 401) blockedProviders.add(candidate.provider)
        if (hasAlternative() && canFallback(upstream.status)) {
          await upstream.body?.cancel().catch(() => {})
          continue
        }
        const messages: Record<number, string> = {
          400: "Dostawca odrzucił parametry zapytania.",
          401: "Dostawca odrzucił klucz API.",
          402: "Brak środków lub wymagane potwierdzenie płatności u dostawcy.",
          403: "Model niedostępny dla tego konta.",
          404: "Model nie został znaleziony. Sprawdź EXPLABS_MODEL.",
          410: `Dostawca ${candidate.provider} wycofał model ${candidate.model} lub jego endpoint.`,
          429: "Limit zapytań lub środków u dostawcy został osiągnięty.",
        }
        await upstream.body?.cancel().catch(() => {})
        return fail(messages[upstream.status] || `Błąd dostawcy (HTTP ${upstream.status}).`, upstream.status === 429 ? 429 : 502)
      }
      if (!upstream.body || !upstream.headers.get("content-type")?.includes("text/event-stream")) {
        await upstream.body?.cancel().catch(() => {})
        trace.step(candidate.provider + " / " + candidate.model + " · brak SSE", "failed", attemptStarted)
        console.warn("jeff_invalid_stream", { provider: candidate.provider, model: candidate.model })
        if (hasAlternative()) continue
        return fail("Dostawca nie zwrócił strumienia SSE.", 502)
      }
      trace.step(candidate.provider + " / " + candidate.model + " · HTTP " + upstream.status, "completed", attemptStarted)
      return new Response(traceStream(upstream.body, signal, trace, candidate.provider, candidate.model), {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "X-Content-Type-Options": "nosniff",
          "X-OSA-Execution": trace.id,
          "X-OSA-Model": candidate.model,
          "X-OSA-Provider": candidate.provider,
          "X-OSA-Routing": routeSource,
          "X-OSA-Fallback": String(index > 0),
        },
      })
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")
      trace.step(candidate.provider + " / " + candidate.model + " · " + (timedOut ? "timeout" : "błąd połączenia"), "failed", attemptStarted)
      console.warn("jeff_upstream_connection_failed", { provider: candidate.provider, model: candidate.model, kind: timedOut ? "timeout" : "connection" })
      if (hasAlternative() && !signal.aborted) continue
      return fail(timedOut ? "Połączenie zostało przerwane lub przekroczono czas." : "Błąd połączenia z dostawcą modelu.", timedOut ? 504 : 502)
    }
  }
  return fail("Brak dostępnego modelu.", 503)
}

export async function GET(request?: NextRequest) {
  if (request?.headers.get("authorization")) {
    const authenticated = await verifyKillerChaos(request.headers.get("authorization"))
    return Response.json({ok:authenticated,serviceAuthenticated:authenticated}, {status:authenticated?200:401,headers})
  }
  return Response.json({ ok: true, configured: Boolean(process.env.EXPLABS_API_KEY && process.env.JEFF_CHAT_ACCESS_TOKEN), model: process.env.EXPLABS_MODEL || core.MODEL }, { headers })
}