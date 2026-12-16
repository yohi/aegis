import type { PolicyEngine } from "../policies/engine"
import type { Audit } from "../audit/audit"
import { recordEvidence } from "../utils/evidence"
import { Decision } from "../types"
import type { Detection } from "../types"
import { createAndPublishGuardEvent, type GuardEventSink } from "../guard-event"

const BLOCKED_OUTPUT = { aegis: "BLOCKED" }
const BLOCKED_CONTENT = [{ type: "text", text: "[AEGIS BLOCKED: sensitive data removed]" }]
const BLOCKED_METADATA = { aegis: "BLOCKED" }
const BLOCKED_ERROR = { message: "[AEGIS BLOCKED: sensitive data removed]" }
type ToolExecuteAfterEvent = {
  status: "completed" | "error"
  tool: string
  sessionID?: string
  agent?: string
  result?: {
    output?: unknown
    content?: unknown
    metadata?: unknown
  }
  error?: {
    message?: string
    details?: unknown
  }
}

function blockedResult() {
  return { output: BLOCKED_OUTPUT, content: BLOCKED_CONTENT, metadata: BLOCKED_METADATA }
}

/**
 * Replaces every exposed surface of the tool execution with the BLOCK marker.
 * Used for BLOCK decisions and for any internal failure so sensitive data
 * cannot leak through an uninspected surface (F-006). Surfaces that resist
 * in-place assignment (getter-only properties, frozen objects) cause a full
 * result replacement so no stale value survives.
 */
function blockResultSurfaces(event: ToolExecuteAfterEvent): boolean {
  try {
    if (event.result) {
      const target = event.result as Record<string, unknown>
      try {
        target.output = BLOCKED_OUTPUT
        target.content = BLOCKED_CONTENT
        target.metadata = BLOCKED_METADATA
        if (target.output !== BLOCKED_OUTPUT || target.content !== BLOCKED_CONTENT || target.metadata !== BLOCKED_METADATA) {
          throw new Error("result surface did not accept block markers")
        }
      } catch {
        event.result = blockedResult()
        if (event.result?.output !== BLOCKED_OUTPUT ||
          event.result?.content !== BLOCKED_CONTENT ||
          event.result?.metadata !== BLOCKED_METADATA) return false
      }
    }
    if (event.error) {
      const current = event.error
      const blockedError = { ...current, ...BLOCKED_ERROR, details: undefined }
      try {
        event.error = blockedError
      } catch {
        // Fall back to sanitizing the mutable error surfaces in place.
      }
      if (event.error?.message !== BLOCKED_ERROR.message || event.error?.details !== undefined) {
        current.message = BLOCKED_ERROR.message
        current.details = undefined
      }
      if (event.error?.message !== BLOCKED_ERROR.message || event.error?.details !== undefined) return false
    }
    return true
  } catch {
    return false
  }
}

type SurfaceOutcome =
  | { readonly kind: "allow" }
  | { readonly kind: "redact"; value: unknown; detections: readonly Detection[]; reason?: import("../types").InspectionReason; category?: string; inspectionFailed?: boolean }
  | { readonly kind: "block"; detections: readonly Detection[]; reason?: import("../types").InspectionReason; category?: string; inspectionFailed?: boolean }

interface SurfaceAggregate {
  readonly decision: Decision
  readonly inspectionFailed: boolean
  readonly reason?: import("../types").InspectionReason
  readonly category?: string
  readonly findings: number
}

/**
 * Evaluates one structured surface via the policy engine. Reading the surface
 * and inspecting its value both happen inside the guarded try: any exception
 * thrown while reading (throwing getters) or inspecting (serialization issues,
 * circular references, scanner/parser crashes) fails closed as BLOCK (F-006).
 */
function inspectSurface<T>(engine: PolicyEngine, read: () => T, sourceId: string): SurfaceOutcome {
  try {
    const value = read()
    if (value === undefined) return { kind: "allow" }
    const result = engine.evaluateValue(value, { boundary: "tool", sourceId })
    if (result.decision === Decision.BLOCK) {
      return {
        kind: "block",
        detections: result.findings,
        reason: result.reason,
        category: result.findings[0]?.category,
        inspectionFailed: result.inspectionFailed,
      }
    }
    if (result.decision === Decision.REDACT) {
      return {
        kind: "redact",
        value: result.value,
        detections: result.findings,
        reason: result.reason,
        category: result.findings[0]?.category,
        inspectionFailed: result.inspectionFailed,
      }
    }
    return { kind: "allow" }
  } catch {
    return {
      kind: "block",
      detections: [],
      reason: "INTERNAL_ERROR",
      category: "inspection-failure",
      inspectionFailed: true,
    }
  }
}

export function createToolGuard(engine: PolicyEngine, audit: Audit, notify?: GuardEventSink) {
  return function toolGuard(event: ToolExecuteAfterEvent): void {
    const sourceId = event.tool
    const boundary = "tool"

    try {
      if (event.status === "error") {
        // Error surfaces carry secrets just like results (F-006): message and
        // details are both inspected; BLOCK replaces the whole payload.
        const messageOutcome = inspectSurface(engine, () => event.error?.message, sourceId)
        const detailsOutcome = inspectSurface(engine, () => event.error?.details, sourceId)
        const aggregate = aggregateOutcomes([messageOutcome, detailsOutcome])
        const action = applyErrorOutcomes(event, messageOutcome, detailsOutcome, aggregate.decision)
        if (!action) return
        recordToolOutcome(audit, notify, event, sourceId, aggregate, action)
        recordEvidence("tool.execute.after.error", action)
        return
      }

      if (!event.result) return

      const outcomes = {
        output: inspectSurface(engine, () => event.result!.output, sourceId),
        content: inspectSurface(engine, () => event.result!.content, sourceId),
        metadata: inspectSurface(engine, () => event.result!.metadata, sourceId),
      }
      const aggregate = aggregateOutcomes(Object.values(outcomes))
      const action = applyResultOutcomes(event, outcomes, aggregate.decision)
      if (!action) return
      recordToolOutcome(audit, notify, event, sourceId, aggregate, action)
      recordEvidence("tool.execute.after", action)
    } catch {
      // Absolute fail-closed: an unexpected exception in the guard itself must
      // never leave the original surfaces intact (F-006).
      if (!blockResultSurfaces(event)) return
      try {
        audit.record({
          boundary,
          sourceId,
          decision: Decision.BLOCK,
          action: "block",
          category: "internal",
          ruleId: "guard-internal-error",
          count: 1,
        })
      } catch {
        // Audit is independent of the fail-closed replacement.
      }
      createAndPublishGuardEvent({
        boundary,
        decision: Decision.BLOCK,
        action: "block",
        reason: "INTERNAL_ERROR",
        inspectionFailed: true,
        category: "inspection-failure",
        findings: 1,
      }, notify)
    }
  }
}

function aggregateOutcomes(outcomes: readonly SurfaceOutcome[]): SurfaceAggregate {
  const applicable = outcomes.filter((outcome) => outcome.kind !== "allow")
  const decision = applicable.some((outcome) => outcome.kind === "block")
    ? Decision.BLOCK
    : applicable.some((outcome) => outcome.kind === "redact")
      ? Decision.REDACT
      : Decision.ALLOW
  const failed = applicable.filter((outcome) => outcome.inspectionFailed === true)
  const decisionOutcomes = applicable.filter((outcome) => outcome.kind === decision.toLowerCase())
  const candidates = (failed.length > 0 ? failed : decisionOutcomes).sort((left, right) => {
    const leftKey = `${left.reason ?? ""}\0${left.category ?? ""}`
    const rightKey = `${right.reason ?? ""}\0${right.category ?? ""}`
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0
  })
  const representative = candidates[0]
  return {
    decision,
    inspectionFailed: failed.length > 0,
    ...(representative?.reason ? { reason: representative.reason } : {}),
    ...(representative?.category ? { category: representative.category } : {}),
    findings: applicable.reduce((total, outcome) =>
      total + outcome.detections.filter((detection) => detection.category !== "inspection-failure").length, 0),
  }
}

function applyErrorOutcomes(
  event: ToolExecuteAfterEvent,
  message: SurfaceOutcome,
  details: SurfaceOutcome,
  decision: Decision,
): "allow" | "redact" | "block" | undefined {
  if (decision === Decision.BLOCK) return blockResultSurfaces(event) ? "block" : undefined
  if (decision === Decision.ALLOW) return "allow"
  try {
    const current = event.error
    const redactedError = {
      ...current,
      message: message.kind === "redact" && typeof message.value === "string"
        ? message.value
        : current?.message,
      ...(details.kind === "redact" ? { details: details.value } : {}),
    }
    event.error = redactedError
    if (message.kind === "redact" && event.error?.message !== redactedError.message) throw new Error("error message did not accept redaction")
    if (details.kind === "redact" && event.error?.details !== redactedError.details) throw new Error("error details did not accept redaction")
    return "redact"
  } catch {
    return blockResultSurfaces(event) ? "block" : undefined
  }
}

function applyResultOutcomes(
  event: ToolExecuteAfterEvent,
  outcomes: Readonly<Record<string, SurfaceOutcome>>,
  decision: Decision,
): "allow" | "redact" | "block" | undefined {
  if (decision === Decision.BLOCK) return blockResultSurfaces(event) ? "block" : undefined
  if (decision === Decision.ALLOW) return "allow"
  try {
    const target = event.result as Record<string, unknown>
    if (outcomes.output.kind === "redact") target.output = outcomes.output.value
    if (outcomes.content.kind === "redact") target.content = outcomes.content.value
    if (outcomes.metadata.kind === "redact") target.metadata = outcomes.metadata.value
    if (outcomes.output.kind === "redact" && target.output !== outcomes.output.value) throw new Error("output did not accept redaction")
    if (outcomes.content.kind === "redact" && target.content !== outcomes.content.value) throw new Error("content did not accept redaction")
    if (outcomes.metadata.kind === "redact" && target.metadata !== outcomes.metadata.value) throw new Error("metadata did not accept redaction")
    return "redact"
  } catch {
    return blockResultSurfaces(event) ? "block" : undefined
  }
}

function recordToolOutcome(
  audit: Audit,
  notify: GuardEventSink | undefined,
  event: ToolExecuteAfterEvent,
  sourceId: string,
  aggregate: SurfaceAggregate,
  action: "allow" | "redact" | "block",
): void {
  try {
    audit.record({ boundary: "tool", decision: aggregate.decision, action, count: aggregate.findings })
  } catch {
    // Audit is independent of enforcement and user notification.
  }
  try {
    createAndPublishGuardEvent({
      boundary: "tool",
      decision: aggregate.decision,
      action,
      reason: aggregate.reason,
      inspectionFailed: aggregate.inspectionFailed,
      category: aggregate.category,
      findings: aggregate.findings,
      sessionID: (event as ToolExecuteAfterEvent & { sessionID?: string }).sessionID,
      tool: sourceId,
      agent: (event as ToolExecuteAfterEvent & { agent?: string }).agent,
    }, notify)
  } catch {
    // Event construction and delivery are best-effort after protection applies.
  }
}
