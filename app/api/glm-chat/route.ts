import type { NextRequest } from "next/server"
const jeffSession = require("../../../lib/jeff-session.cjs") as {COOKIE:string;verifySession:(session:string|undefined,secret:string|undefined)=>boolean;sameOrigin:(request:Request)=>boolean}

const core = require("../../../lib/glm-chat-core.cjs") as {
  MODEL: string
  checkAccess: (header: string | null, secret: string | undefined) => boolean
  makeCompletion: (payload: unknown, env?: NodeJS.ProcessEnv) => Completion
}

type Completion = { model: string; max_tokens: number; messages: { role: string; content: string }[] }
type Candidate = { provider: string; model: string; config: { base: string }; key?: string }

const { jevRoute, fallbackWorkflow } = require("../../../lib/cockpit-runtime.cjs")
const { chooseModels, estimateInput, canFallback } = require("../../../lib/jeff-routing.cjs")
const catalog = require("../../../lib/model-catalog.cjs")

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 90

const headers = { "Cache-Control": "no-store" }

export async function POST(request: NextRequest) {
  const secret = process.env.JEFF_CHAT_ACCESS_TOKEN
  if (!secret || secret.length < 16) {
    return Response.json({ error: "Czat wyłączony: administrator musi skonfigurować JEFF_CHAT_ACCESS_TOKEN." }, { status: 503, headers })
  }
  const bearer = core.checkAccess(request.headers.get("authorization"), secret)
  const found = (request.headers.get("cookie") || "").split(";").map(s => s.trim())
    .find(v => v.startsWith(jeffSession.COOKIE + "="))
  const cookie = found ? found.slice(jeffSession.COOKIE.length + 1) : undefined
  const cookieSession = jeffSession.verifySession(cookie, secret) && jeffSession.sameOrigin(request)
  if (!bearer && !cookieSession) {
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
  let routeSource = "manual"
  const blockedProviders = new Set<string>()
  if (automatic) {
    const message = completion.messages.at(-1)!.content
    const route = await jevRoute(message, "chat", "OSA", [], signal)
      .catch((err: { status?: number; name?: string }) => {
        const status = Number.isInteger(err?.status) ? err.status : undefined
        if (status === 401) blockedProviders.add("openrouter")
        console.warn("jeff_route_failed", { provider: "openrouter", status, kind: err?.name === "AbortError" || err?.name === "TimeoutError" ? "timeout" : "upstream" })
        return { workflow: fallbackWorkflow(message), source: "fallback" }
      })
    routeSource = route.source
    candidates = chooseModels(route.workflow).filter((candidate: Candidate) => !blockedProviders.has(candidate.provider))
    if (!candidates.length && blockedProviders.size) {
      return Response.json({ error: "Dostawca odrzucił klucz API. Brak alternatywnego dostawcy." }, { status: 502, headers })
    }
  }
  if (!candidates.some(candidate => candidate.key)) {
    return Response.json({ error: "Brak klucza API wybranego dostawcy na serwerze." }, { status: 503, headers })
  }
  for (const [index, candidate] of candidates.entries()) {
    if (blockedProviders.has(candidate.provider)) continue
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
        return Response.json({ error: messages[upstream.status] || `Błąd dostawcy (HTTP ${upstream.status}).` }, { status: upstream.status === 429 ? 429 : 502, headers })
      }
      if (!upstream.body || !upstream.headers.get("content-type")?.includes("text/event-stream")) {
        await upstream.body?.cancel().catch(() => {})
        console.warn("jeff_invalid_stream", { provider: candidate.provider, model: candidate.model })
        if (hasAlternative()) continue
        return Response.json({ error: "Dostawca nie zwrócił strumienia SSE." }, { status: 502, headers })
      }
      return new Response(upstream.body, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "X-Content-Type-Options": "nosniff",
          "X-OSA-Model": candidate.model,
          "X-OSA-Provider": candidate.provider,
          "X-OSA-Routing": routeSource,
          "X-OSA-Fallback": String(index > 0),
        },
      })
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")
      console.warn("jeff_upstream_connection_failed", { provider: candidate.provider, model: candidate.model, kind: timedOut ? "timeout" : "connection" })
      if (hasAlternative() && !signal.aborted) continue
      return Response.json({ error: timedOut ? "Połączenie zostało przerwane lub przekroczono czas." : "Błąd połączenia z dostawcą modelu." }, { status: timedOut ? 504 : 502, headers })
    }
  }
  return Response.json({ error: "Brak dostępnego modelu." }, { status: 503, headers })
}

export async function GET() {
  return Response.json({ ok: true, configured: Boolean(process.env.EXPLABS_API_KEY && process.env.JEFF_CHAT_ACCESS_TOKEN), model: process.env.EXPLABS_MODEL || core.MODEL }, { headers })
}