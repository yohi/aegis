import type { SessionHttpRequestEvent } from "@opencode/plugin"
import type { PolicyEngine } from "../policies/engine"
import type { Audit } from "../audit/audit"
import { recordEvidence } from "../utils/evidence"
import { detectFormat } from "../parsers/format"
import { Decision } from "../types"

const BLOCKED_BODY = "[AEGIS BLOCKED: inspection failed]"
const BLOCKED_RESPONSE = Response.json(
  { error: { message: "Request blocked by Aegis inspection", type: "aegis_blocked" } },
  { status: 400 },
)

class SizeLimitError extends Error {}

export function createHttpGuard(engine: PolicyEngine, audit: Audit) {
  return async function httpGuard(event: SessionHttpRequestEvent): Promise<void> {
    const sourceId = event.agent
    const boundary = "http"
    const maxBytes = 256 * 1024

    try {
      const body = await readBodyWithLimit(event.request, maxBytes)
      if (body.length === 0) return
      const contentType = event.request.headers.get("content-type") ?? ""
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
        // Replace the request body as well so the original payload cannot be sent by any path.
        event.request = new Request(event.request, { body: BLOCKED_BODY })
        event.response = BLOCKED_RESPONSE
        return
      }

      if (result.decision === Decision.REDACT) {
        event.request = new Request(event.request, { body: result.value as string })
        return
      }
    } catch (error) {
      audit.record({
        boundary,
        sourceId,
        decision: Decision.BLOCK,
        failure: error instanceof SizeLimitError ? "size_limit" : "internal_error",
      })
      recordEvidence("session.http.request", "blocked")
      event.request = new Request(event.request, { body: BLOCKED_BODY })
      event.response = BLOCKED_RESPONSE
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
