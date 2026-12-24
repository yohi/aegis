import type { SessionHttpRequest } from "@opencode/plugin/promise/session"
import type { PolicyEngine } from "../policies/engine"
import type { Audit } from "../audit/audit"
import { recordEvidence } from "../utils/evidence"
import type { Format } from "../parsers/format"
import { Decision, type InspectionAccountingSink, type InspectionObservation, type InspectionReason, type ParserDiagnostic, type ParserEvidence } from "../types"
import { createGuardEvent, type GuardEventSink } from "../guard-event"
import { auditTrace } from "../audit/trace"
import type { SafeLocation } from "../parsers/location"

const BLOCKED_BODY = "[AEGIS BLOCKED: inspection failed]"

class BodyReadError extends Error {
  constructor(readonly reason: InspectionReason, readonly observedBytes?: number) {
    super(reason)
  }
}

/** Fixed codes only. The offset is relative to the string that contained the
 * candidate, never to the request body or its observed bytes.
 */
function parserDetails(diagnostic?: ParserDiagnostic, evidence?: ParserEvidence) {
  if (!diagnostic) return undefined
  return {
    boundary: "http",
    format: diagnostic.format,
    stage: diagnostic.stage,
    failure: diagnostic.failure,
    candidate_offset: diagnostic.offset,
    ...(evidence ? { candidate: evidence === "inline" ? "heuristic" : "strict", evidence } : {}),
  }
}

/** Fresh response per event; only fixed codes and numeric limits are exposed. */
function makeBlockedResponse(
  reason: InspectionReason, observedBytes?: number, limitBytes?: number, eventID?: string,
  parserDiagnostic?: ParserDiagnostic, parserEvidence?: ParserEvidence, location?: SafeLocation,
): Response {
  const parser = parserDetails(parserDiagnostic, parserEvidence)
  const detail = observedBytes === undefined ? "" :
    ` (observed bytes read so far: ${observedBytes}${limitBytes === undefined ? "" : `, limit: ${limitBytes}`})`
  const parserDetail = parser === undefined ? "" :
    `; http parser: ${parser.format} / ${parser.stage} / ${parser.failure}` +
    `${parser.candidate ? ` / ${parser.candidate} ${parser.evidence}` : ""}` +
    ` / offset ${parser.candidate_offset} in containing string`
  const locationDetail = location === undefined ? "" :
    `; location: ${location.path}` +
    `${location.items === undefined ? "" : `; items: ${location.items}`}` +
    `${location.role ? `; role: ${location.role}` : ""}` +
    `${location.type ? `; type: ${location.type}` : ""}` +
    `${location.tool ? `; tool: ${location.tool}` : ""}`
  // The transcript keeps only the message, so the Event ID ends it.
  const eventDetail = eventID ? `; event: ${eventID}` : ""
  return Response.json({
    error: {
      message: `Request blocked by Aegis inspection: ${reason}${detail}${parserDetail}${locationDetail}${eventDetail}`,
      type: "aegis_blocked",
      code: reason,
      observed_bytes: observedBytes,
      limit_bytes: limitBytes,
      ...(eventID ? { event_id: eventID } : {}),
      ...(parser ? { parser } : {}),
      ...(location ? { location } : {}),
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

export function createHttpGuard(
  engine: PolicyEngine,
  audit: Audit,
  notify?: GuardEventSink,
  account?: InspectionAccountingSink,
) {
  return async function httpGuard(event: SessionHttpRequest): Promise<void> {
    let original: Request | undefined
    const maxBytes = engine.limits.maxBytes
    let observedBytes: number | undefined
    let observation: InspectionObservation = { status: "unknown", evaluation: "unknown" }
    let evaluationAttempted = false
    const block = (
      reason: InspectionReason,
      limitBytes?: number,
      inspectionFailed = true,
      category?: string,
      findings = 0,
      decision?: Decision,
      requestedApplicationReason?: "REDACT_APPLY_FAILED" | "REQUEST_APPLY_FAILED" | "OUTPUT_SIZE_LIMIT",
      parserDiagnostic?: ParserDiagnostic,
      parserEvidence?: ParserEvidence,
      location?: SafeLocation,
    ): void => {
      // Install the authoritative BLOCK response before diagnostics. An audit
      // or evidence failure must not permit the original body to escape.
      const eventID = crypto.randomUUID()
      let responseStatus: "applied" | "failed" | "unknown" = "unknown"
      let requestStatus: "applied" | "failed" | "unknown" = "unknown"
      try {
        const response = makeBlockedResponse(reason, observedBytes, limitBytes, eventID, parserDiagnostic, parserEvidence, location)
        try {
          event.response = response
        } catch {
          // A setter can throw after storing; the read-back below is authoritative.
        }
        try {
          responseStatus = event.response === response ? "applied" : "failed"
        } catch {
          responseStatus = "unknown"
        }
      } catch {
        responseStatus = "failed"
      }
      try {
        if (!original) {
          requestStatus = "failed"
        } else {
          const blockedRequest = rebuildRequest(original, BLOCKED_BODY)
          try {
            event.request = blockedRequest
          } catch {
            // A setter can throw after storing; the read-back below is authoritative.
          }
          try {
            requestStatus = event.request === blockedRequest ? "applied" : "failed"
          } catch {
            requestStatus = "unknown"
          }
        }
      } catch {
        requestStatus = "failed"
      }
      const protectedRequest = responseStatus === "applied" || requestStatus === "applied"
      const applicationStatus = protectedRequest
        ? requestedApplicationReason === "REDACT_APPLY_FAILED" ||
          requestedApplicationReason === "REQUEST_APPLY_FAILED" ||
          (decision === Decision.REDACT && reason === "AUDIT_WRITE_FAILED") ||
          decision === Decision.ALLOW
          ? "fallback_applied" as const
          : "applied" as const
        : responseStatus === "failed" && requestStatus === "failed"
          ? "failed" as const
          : "unknown" as const
      const applicationReason = protectedRequest
        ? requestedApplicationReason ??
          ((decision === Decision.REDACT || decision === Decision.ALLOW) && reason === "AUDIT_WRITE_FAILED"
            ? "AUDIT_WRITE_FAILED"
            : undefined)
        : applicationStatus === "failed" ? "BLOCK_APPLY_FAILED" as const : "FINAL_STATE_UNVERIFIED" as const
      let guardEvent: ReturnType<typeof createGuardEvent>
      try {
        guardEvent = createGuardEvent({
          eventID,
          boundary: "http",
          inspectionStatus: inspectionFailed ? "failed" : observation.status,
          ...(decision ? { decision } : {}),
          applicationStatus,
          ...(protectedRequest ? { action: "block" as const } : {}),
          reason,
          ...(applicationReason ? { applicationReason } : {}),
          category: category ?? (reason === "DATABASE_ALLOWLIST" ? "allowlist" : reason === "POLICY_BLOCK" ? "policy" : "inspection-failure"),
          ...(decision ? { findings } : {}),
          observedBytes,
          limitBytes,
          sessionID: safeSessionID(event),
          agent: safeAgent(event),
          executionKind: safeExecutionKind(event),
        })
      } catch {
        // Event construction is independent of the HTTP protection action.
        guardEvent = undefined
      }
      try {
        audit.record({
          ...auditTrace(guardEvent),
          // The applied response already carries this ID even when event
          // construction failed. Keep that correlation independently.
          ...(responseStatus === "applied" ? { eventID } : {}),
          boundary: "http",
          ...(decision ? { decision } : {}),
          inspectionStatus: observation.status,
          evaluation: observation.evaluation,
          ...(protectedRequest ? { action: "block" } : {}),
          failure: reason,
          reason,
          ...(applicationReason ? { applicationReason } : {}),
          count: findings,
          observedBytes,
          limitBytes,
          ...(location ? {
            location: location.path,
            locationItems: location.items,
            locationRole: location.role,
            locationType: location.type,
            locationTool: location.tool,
          } : {}),
          ...(parserDiagnostic ? {
            parserFormat: parserDiagnostic.format,
            parserStage: parserDiagnostic.stage,
            parserFailure: parserDiagnostic.failure,
            parserOffset: parserDiagnostic.offset,
          } : {}),
        })
      } catch {
        // Diagnostics cannot undo the short-circuit.
      }
      if (guardEvent) {
        try {
          notify?.(guardEvent)
        } catch {
          // Event creation and delivery cannot affect the HTTP protection action.
        }
      }
      recordEvidence("session.http.request", protectedRequest ? "blocked" : "hold")
    }

    const recordSuccessfulTransfer = (decision?: Decision, findings = 0, parserDiagnostic?: ParserDiagnostic): boolean => {
      try {
        audit.record({
          boundary: "http",
          ...(decision ? {
            decision,
            action: decision.toLowerCase() as "allow" | "redact",
            count: findings,
          } : {}),
          inspectionStatus: observation.status,
          evaluation: observation.evaluation,
          ...(parserDiagnostic ? {
            parserFormat: parserDiagnostic.format,
            parserStage: parserDiagnostic.stage,
            parserFailure: parserDiagnostic.failure,
            parserOffset: parserDiagnostic.offset,
          } : {}),
        })
        return true
      } catch {
        block("AUDIT_WRITE_FAILED", undefined, false, undefined, findings, decision, undefined, parserDiagnostic)
        return false
      }
    }

    try {
      original = event.request
      if (!original) throw new Error("HTTP request unavailable")
      if (!original.body) {
        observation = { status: "not_inspected", evaluation: "not_performed" }
        if (!recordSuccessfulTransfer()) return
        return
      }
      const read = await readBodyWithLimit(original, maxBytes, engine.limits.maxDurationMs)
      observedBytes = read.bytes
      const body = read.text
      if (body.length === 0) {
        observation = { status: "not_inspected", evaluation: "not_performed" }
        try {
          const emptyRequest = rebuildRequest(original, body)
          event.request = emptyRequest
          if (event.request !== emptyRequest) throw new Error("Host did not accept empty request")
        } catch {
          block("INTERNAL_ERROR", undefined, false, undefined, 0, undefined, "REQUEST_APPLY_FAILED")
          return
        }
        if (!recordSuccessfulTransfer()) return
        return
      }
      const contentType = original.headers.get("content-type") ?? ""
      const format = formatFromContentType(contentType)
      evaluationAttempted = true
      const result = engine.evaluate(body, { boundary: "http", format, sourceId: event.agent })
      observation = result.inspectionObservation ?? { status: "unknown", evaluation: "unknown" }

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
          undefined,
          result.parserDiagnostic,
          result.parserEvidence,
          result.location,
        )
        return
      }

      const bodyOut = result.decision === Decision.REDACT ? (result.value as string) : body
      const outputBytes = new TextEncoder().encode(bodyOut).byteLength
      if (outputBytes > maxBytes) {
        observedBytes = outputBytes
        block("HTTP_OUTPUT_SIZE_LIMIT", maxBytes, false, result.findings[0]?.category, result.findings.length, result.decision, "OUTPUT_SIZE_LIMIT")
        return
      }
      try {
        const inspectedRequest = rebuildRequest(original, bodyOut)
        event.request = inspectedRequest
        if (event.request !== inspectedRequest) throw new Error("Host did not accept inspected request")
      } catch {
        block("INTERNAL_ERROR", undefined, false, result.findings[0]?.category, result.findings.length, result.decision, "REQUEST_APPLY_FAILED")
        return
      }
      if (!recordSuccessfulTransfer(result.decision, result.findings.length, result.parserDiagnostic)) return
      try {
        const guardEvent = createGuardEvent({
          boundary: "http",
          inspectionStatus: observation.status,
          decision: result.decision,
          applicationStatus: "applied",
          action: result.decision.toLowerCase() as "allow" | "redact",
          reason: result.reason,
          category: result.findings[0]?.category,
          findings: result.findings.length,
          observedBytes,
          sessionID: safeSessionID(event),
          agent: safeAgent(event),
          executionKind: safeExecutionKind(event),
        })
        if (guardEvent) notify?.(guardEvent)
      } catch {
        // Event construction and delivery cannot alter the inspected request.
      }
      recordEvidence("session.http.request", result.decision.toLowerCase())
    } catch (error) {
      if (error instanceof BodyReadError) {
        observation = { status: "failed", evaluation: "not_performed" }
        observedBytes = error.observedBytes
        block(error.reason, error.reason === "HTTP_BODY_SIZE_LIMIT" ? maxBytes : undefined)
      } else {
        if (observation.evaluation === "unknown") {
          observation = evaluationAttempted
            ? { status: "unknown", evaluation: "unknown" }
            : { status: "failed", evaluation: "not_performed" }
        }
        block("INTERNAL_ERROR", undefined, observation.status === "failed")
      }
    } finally {
      try {
        const sessionID = safeSessionID(event)
        account?.({
          boundary: "http",
          ...(sessionID ? { sessionID } : {}),
          ...observation,
        })
      } catch {
        // Accounting is independent of enforcement and publication.
      }
    }
  }
}

function safeSessionID(event: SessionHttpRequest): string | undefined {
  try {
    return typeof event.sessionID === "string" && /^ses_[A-Za-z0-9]{8,64}$/.test(event.sessionID)
      ? event.sessionID
      : undefined
  } catch {
    return undefined
  }
}

function safeAgent(event: SessionHttpRequest): string | undefined {
  try {
    return event.agent
  } catch {
    return undefined
  }
}

function safeExecutionKind(event: SessionHttpRequest): string | undefined {
  try {
    return event.kind
  } catch {
    return undefined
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
