import type { SessionHttpRequest } from "@opencode/plugin/promise/session"
import type { PolicyEngine } from "../policies/engine"
import type { Audit } from "../audit/audit"
import { recordEvidence } from "../utils/evidence"
import type { Format } from "../parsers/format"
import { Decision, type InspectionReason } from "../types"
import { createAndPublishGuardEvent, type GuardEventSink } from "../guard-event"

const BLOCKED_BODY = "[AEGIS BLOCKED: inspection failed]"

class BodyReadError extends Error {
  constructor(readonly reason: InspectionReason, readonly observedBytes?: number) {
    super(reason)
  }
}

/** Fresh response per event; only fixed codes and numeric limits are exposed. */
function makeBlockedResponse(reason: InspectionReason, observedBytes?: number, limitBytes?: number): Response {
  const detail = observedBytes === undefined ? "" :
    ` (observed bytes read so far: ${observedBytes}${limitBytes === undefined ? "" : `, limit: ${limitBytes}`})`
  return Response.json({
    error: {
      message: `Request blocked by Aegis inspection: ${reason}${detail}`,
      type: "aegis_blocked",
      code: reason,
      observed_bytes: observedBytes,
      limit_bytes: limitBytes,
    },
  }, { status: 400 })
}

function rebuildRequest(original: Request, body: string): Request {
  const headers = new Headers(original.headers)
  headers.delete("content-length")
  headers.set("content-length", String(new TextEncoder().encode(body).byteLength))
  return new Request(original.url, {
    method: original.method,
    headers,
    body,
    signal: original.signal,
  })
}

export function createHttpGuard(engine: PolicyEngine, audit: Audit, notify?: GuardEventSink) {
  return async function httpGuard(event: SessionHttpRequest): Promise<void> {
    const original = event.request
    const maxBytes = engine.limits.maxBytes
    let observedBytes: number | undefined
    const block = (
      reason: InspectionReason,
      limitBytes?: number,
      inspectionFailed = true,
      category?: string,
      findings = 0,
      decision: Decision = Decision.BLOCK,
    ): boolean => {
      // Install the authoritative BLOCK response before diagnostics. An audit
      // or evidence failure must not permit the original body to escape.
      let protectedRequest = false
      try {
        const response = makeBlockedResponse(reason, observedBytes, limitBytes)
        event.response = response
        protectedRequest = event.response === response
      } catch {
        // Fall back to replacing the request body if the Host rejects response assignment.
      }
      try {
        const blockedRequest = rebuildRequest(original, BLOCKED_BODY)
        event.request = blockedRequest
        protectedRequest = protectedRequest || event.request === blockedRequest
      } catch {
        // Bodyless methods and aborted streams may resist replacement.
      }
      if (!protectedRequest) return false
      try {
        audit.record({
          boundary: "http",
          decision,
          action: "block",
          failure: reason,
          count: findings,
          observedBytes,
          limitBytes,
        })
      } catch {
        // Diagnostics cannot undo the short-circuit.
      }
      createAndPublishGuardEvent({
        boundary: "http",
        decision,
        action: "block",
        reason,
        inspectionFailed,
        category: category ?? (reason === "DATABASE_ALLOWLIST" ? "allowlist" : reason === "POLICY_BLOCK" ? "policy" : "inspection-failure"),
        findings,
        observedBytes,
        limitBytes,
        sessionID: event.sessionID,
        agent: event.agent,
        executionKind: event.kind,
      }, notify)
      recordEvidence("session.http.request", "blocked")
      return true
    }

    try {
      if (!original.body) return
      const read = await readBodyWithLimit(original, maxBytes, engine.limits.maxDurationMs)
      observedBytes = read.bytes
      const body = read.text
      if (body.length === 0) {
        event.request = rebuildRequest(original, body)
        return
      }
      const contentType = original.headers.get("content-type") ?? ""
      const format = formatFromContentType(contentType)
      const result = engine.evaluate(body, { boundary: "http", format, sourceId: event.agent })

      // A whole-payload REDACT after an inspection failure is not a valid
      // provider envelope. Block that HTTP request rather than send it.
      if (result.decision === Decision.BLOCK || result.reason) {
        const reason = result.reason ?? "POLICY_BLOCK"
        block(
          reason,
          reason === "INPUT_SIZE_LIMIT" ? maxBytes : undefined,
          result.inspectionFailed ?? false,
          result.findings[0]?.category,
          result.findings.length,
          result.decision,
        )
        return
      }

      const bodyOut = result.decision === Decision.REDACT ? (result.value as string) : body
      const outputBytes = new TextEncoder().encode(bodyOut).byteLength
      if (outputBytes > maxBytes) {
        observedBytes = outputBytes
        block("HTTP_OUTPUT_SIZE_LIMIT", maxBytes, false, result.findings[0]?.category, result.findings.length, result.decision)
        return
      }
      try {
        const inspectedRequest = rebuildRequest(original, bodyOut)
        event.request = inspectedRequest
        if (event.request !== inspectedRequest) throw new Error("Host did not accept inspected request")
      } catch {
        block("INTERNAL_ERROR", undefined, false, result.findings[0]?.category, result.findings.length, result.decision)
        return
      }
      try {
        audit.record({
          boundary: "http",
          decision: result.decision,
          action: result.decision.toLowerCase() as "allow" | "redact",
          count: result.findings.length,
        })
      } catch {
        // Audit is independent of the completed request protection action.
      }
      createAndPublishGuardEvent({
        boundary: "http",
        decision: result.decision,
        action: result.decision.toLowerCase() as "allow" | "redact",
        reason: result.reason,
        inspectionFailed: result.inspectionFailed,
        category: result.findings[0]?.category,
        findings: result.findings.length,
        observedBytes,
        sessionID: event.sessionID,
        agent: event.agent,
        executionKind: event.kind,
      }, notify)
      recordEvidence("session.http.request", result.decision.toLowerCase())
    } catch (error) {
      if (error instanceof BodyReadError) {
        observedBytes = error.observedBytes
        block(error.reason, error.reason === "HTTP_BODY_SIZE_LIMIT" ? maxBytes : undefined)
      } else {
        block("INTERNAL_ERROR")
      }
    }
  }
}

async function readBodyWithLimit(request: Request, maxBytes: number, durationMs: number): Promise<{ text: string; bytes: number }> {
  if (!request.body) return { text: "", bytes: 0 }
  const reader = request.body.getReader()
  let bytes = new Uint8Array(Math.min(maxBytes, 64 * 1024))
  let total = 0
  const deadline = performance.now() + durationMs
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BodyReadError("HTTP_BODY_READ_TIMEOUT", total)), durationMs)
  })
  const consume = async () => {
    while (true) {
      if (performance.now() > deadline) throw new BodyReadError("HTTP_BODY_READ_TIMEOUT", total)
      const { done, value } = await reader.read()
      if (done) return
      if (total + value.byteLength > maxBytes) {
        throw new BodyReadError("HTTP_BODY_SIZE_LIMIT", total + value.byteLength)
      }
      // Bounded growing buffer: do not retain one object per stream chunk.
      const required = total + value.byteLength
      if (required > bytes.length) {
        const grown = new Uint8Array(Math.min(maxBytes, Math.max(required, bytes.length * 2)))
        grown.set(bytes.subarray(0, total))
        bytes = grown
      }
      bytes.set(value, total)
      total = required
    }
  }
  try {
    // One race for the entire stream avoids accumulating a timeout listener
    // for every chunk. The in-loop deadline also covers rapid tiny chunks.
    await Promise.race([consume(), timeout])
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, total)), bytes: total }
    } catch {
      throw new BodyReadError("INVALID_UTF8", total)
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    reader.releaseLock()
  }
}

function formatFromContentType(contentType: string): Format | undefined {
  const mime = contentType.split(";")[0].trim().toLowerCase()
  if (mime === "application/json" || mime.endsWith("+json")) return "json"
  if (mime === "text/plain") return "text"
  if (mime === "text/csv") return "csv"
  return undefined
}
