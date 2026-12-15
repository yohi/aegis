import type { SessionHttpRequestEvent } from "@opencode/plugin"
import type { PolicyEngine } from "../policies/engine"
import type { Audit } from "../audit/audit"
import { recordEvidence } from "../utils/evidence"
import { detectFormat } from "../parsers/format"
import { Decision } from "../types"

const BLOCKED_BODY = "[AEGIS BLOCKED: inspection failed]"

class SizeLimitError extends Error {}

/**
 * Builds a fresh Response per event (F-005): a shared Response instance would
 * have its body consumed by the first blocked request and fail afterwards.
 */
function makeBlockedResponse(): Response {
  return Response.json(
    { error: { message: "Request blocked by Aegis inspection", type: "aegis_blocked" } },
    { status: 400 },
  )
}

/**
 * Rebuilds the outgoing request around a (possibly replaced) body while
 * preserving method, URL, headers and the abort signal (F-005).
 *
 * The body stream of the original request is always fully consumed here, so
 * the event always carries a request whose body can still be read exactly
 * once downstream. Content-Length is recomputed from the actual body bytes
 * so the declared length stays consistent.
 */
function rebuildRequest(original: Request, body: string): Request {
  const headers = new Headers(original.headers)
  headers.delete("content-length")
  const byteLength = new TextEncoder().encode(body).byteLength
  headers.set("content-length", String(byteLength))
  return new Request(original.url, {
    method: original.method,
    headers,
    body,
    signal: original.signal,
  })
}

export function createHttpGuard(engine: PolicyEngine, audit: Audit) {
  return async function httpGuard(event: SessionHttpRequestEvent): Promise<void> {
    const sourceId = event.agent
    const boundary = "http"
    const maxBytes = 256 * 1024

    let original: Request = event.request

    try {
      const body = await readBodyWithLimit(original, maxBytes)
      if (body.length === 0) {
        // Nothing to inspect; the original request is left untouched.
        return
      }
      const contentType = original.headers.get("content-type") ?? ""
      const format = formatFromContentType(contentType) ?? detectFormat(body)
      const result = engine.evaluate(body, { boundary, format, sourceId })

      audit.record({
        boundary,
        sourceId,
        decision: result.decision,
        category: result.findings[0]?.category,
        ruleId: result.findings[0]?.ruleId,
        count: result.findings.length,
      })
      recordEvidence("session.http.request", result.decision.toLowerCase())

      if (result.decision === Decision.BLOCK) {
        // Replace the request body as well so the original payload cannot be
        // sent by any path.
        event.request = rebuildRequest(original, BLOCKED_BODY)
        event.response = makeBlockedResponse()
        return
      }

      // ALLOW and REDACT both hand downstream a fresh request with a readable
      // body (REDACT carries the redacted one; ALLOW carries the original
      // bytes unchanged).
      const bodyOut = result.decision === Decision.REDACT ? (result.value as string) : body
      event.request = rebuildRequest(original, bodyOut)
    } catch (error) {
      audit.record({
        boundary,
        sourceId,
        decision: Decision.BLOCK,
        failure: error instanceof SizeLimitError ? "size_limit" : "internal_error",
      })
      recordEvidence("session.http.request", "blocked")
      try {
        event.request = rebuildRequest(original, BLOCKED_BODY)
      } catch {
        // Original request may be unreadable; the blocked response below is
        // the authoritative outcome.
      }
      event.response = makeBlockedResponse()
    }
  }
}

async function readBodyWithLimit(request: Request, maxBytes: number): Promise<string> {
  if (!request.body) return ""
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new SizeLimitError()
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return new TextDecoder().decode(concat(chunks))
}

function concat(chunks: Uint8Array[]): Uint8Array {
  let length = 0
  for (const chunk of chunks) length += chunk.byteLength
  const result = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

function formatFromContentType(contentType: string): ReturnType<typeof detectFormat> | undefined {
  if (contentType.includes("application/json")) return "json"
  if (contentType.includes("text/plain")) return "text"
  if (contentType.includes("text/csv")) return "csv"
  return undefined
}
