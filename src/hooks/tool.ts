import type { PolicyEngine } from "../policies/engine"
import type { Audit } from "../audit/audit"
import { recordEvidence } from "../utils/evidence"
import { Decision } from "../types"
import type { ApplicationFailureReason, ApplicationStatus } from "../types"
import type { Detection, InspectionAccountingSink, InspectionObservation } from "../types"
import {
  createGuardEvent,
  formatInlineBlock,
  validateGuardEvent,
  type GuardAction,
  type GuardEventSink,
} from "../guard-event"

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

function blockedResult(message = BLOCKED_CONTENT[0]!.text) {
  return {
    output: BLOCKED_OUTPUT,
    content: message === BLOCKED_CONTENT[0]!.text ? BLOCKED_CONTENT : [{ type: "text", text: message }],
    metadata: BLOCKED_METADATA,
  }
}

interface ApplicationOutcome {
  readonly action?: GuardAction
  readonly status: ApplicationStatus
  readonly reason?: ApplicationFailureReason
}

/**
 * Replaces every exposed surface of the tool execution with the BLOCK marker.
 * Used for BLOCK decisions and for any internal failure so sensitive data
 * cannot leak through an uninspected surface (F-006). Surfaces that resist
 * in-place assignment (getter-only properties, frozen objects) cause a full
 * result replacement so no stale value survives.
 */
function blockResultSurfaces(event: ToolExecuteAfterEvent): "applied" | "failed" | "unknown" {
  try {
    let hasSurface = false
    if (event.result) {
      hasSurface = true
      const target = event.result as Record<string, unknown>
      try {
        target.output = BLOCKED_OUTPUT
        target.content = BLOCKED_CONTENT
        target.metadata = BLOCKED_METADATA
        if (target.output !== BLOCKED_OUTPUT || target.content !== BLOCKED_CONTENT || target.metadata !== BLOCKED_METADATA) {
          throw new Error("result surface did not accept block markers")
        }
      } catch {
        try {
          event.result = blockedResult()
        } catch {
          return "failed"
        }
        try {
          if (event.result?.output !== BLOCKED_OUTPUT ||
            event.result?.content !== BLOCKED_CONTENT ||
            event.result?.metadata !== BLOCKED_METADATA) return "failed"
        } catch {
          return "unknown"
        }
      }
    }
    if (event.error) {
      hasSurface = true
      const current = event.error
      const blockedError = { message: BLOCKED_ERROR.message, details: undefined }
      try {
        event.error = blockedError
      } catch {
        try {
          current.message = BLOCKED_ERROR.message
          current.details = undefined
        } catch {
          return "failed"
        }
      }
      try {
        if (event.error?.message !== BLOCKED_ERROR.message || event.error?.details !== undefined) return "failed"
      } catch {
        return "unknown"
      }
    }
    return hasSurface ? "applied" : "unknown"
  } catch {
    return "unknown"
  }
}

type SurfaceOutcome =
  | { readonly kind: "allow"; readonly observation: InspectionObservation; readonly value: unknown }
  | { readonly kind: "redact"; readonly observation: InspectionObservation; value: unknown; detections: readonly Detection[]; reason?: import("../types").InspectionReason; category?: string; inspectionFailed?: boolean }
  | { readonly kind: "block"; readonly observation: InspectionObservation; readonly value: unknown; detections: readonly Detection[]; reason?: import("../types").InspectionReason; category?: string; inspectionFailed?: boolean }

interface SurfaceAggregate {
  readonly decision: Decision
  readonly inspectionFailed: boolean
  readonly reason?: import("../types").InspectionReason
  readonly category?: string
  readonly findings: number
  readonly observation: InspectionObservation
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
    if (value === undefined) {
      return {
        kind: "allow",
        value,
        observation: { status: "not_inspected", evaluation: "not_performed" },
      }
    }
    const result = engine.evaluateValue(value, { boundary: "tool", sourceId })
    const observation = result.inspectionObservation ?? { status: "unknown", evaluation: "unknown" }
    if (result.decision === Decision.BLOCK) {
      return {
        kind: "block",
        observation,
        value: result.value,
        detections: result.findings,
        reason: result.reason,
        category: result.findings[0]?.category,
        inspectionFailed: result.inspectionFailed,
      }
    }
    if (result.decision === Decision.REDACT) {
      return {
        kind: "redact",
        observation,
        value: result.value,
        detections: result.findings,
        reason: result.reason,
        category: result.findings[0]?.category,
        inspectionFailed: result.inspectionFailed,
      }
    }
    return { kind: "allow", value, observation }
  } catch {
    return {
      kind: "block",
      observation: { status: "failed", evaluation: "not_performed" },
      value: undefined,
      detections: [],
      reason: "INTERNAL_ERROR",
      category: "inspection-failure",
      inspectionFailed: true,
    }
  }
}

export function createToolGuard(
  engine: PolicyEngine,
  audit: Audit,
  notify?: GuardEventSink,
  account?: InspectionAccountingSink,
) {
  return function toolGuard(event: ToolExecuteAfterEvent): void {
    const sourceId = event.tool
    const boundary = "tool"
    let observation: InspectionObservation = { status: "unknown", evaluation: "unknown" }

    try {
      if (event.status === "error") {
        // Error surfaces carry secrets just like results (F-006): message and
        // details are both inspected; BLOCK replaces the whole payload.
        const messageOutcome = inspectSurface(engine, () => event.error?.message, sourceId)
        const detailsOutcome = inspectSurface(engine, () => event.error?.details, sourceId)
        const aggregate = aggregateOutcomes([messageOutcome, detailsOutcome])
        observation = aggregate.observation
        const application = applyErrorOutcomes(event, messageOutcome, detailsOutcome, aggregate.decision)
        recordToolOutcome(engine, audit, notify, event, sourceId, aggregate, application)
        if (application.action) recordEvidence("tool.execute.after.error", application.action)
        return
      }

      if (!event.result) {
        observation = { status: "not_inspected", evaluation: "not_performed" }
        return
      }

      const outcomes = {
        output: inspectSurface(engine, () => event.result!.output, sourceId),
        content: inspectSurface(engine, () => event.result!.content, sourceId),
        metadata: inspectSurface(engine, () => event.result!.metadata, sourceId),
      }
      const aggregate = aggregateOutcomes(Object.values(outcomes))
      observation = aggregate.observation
      const application = applyResultOutcomes(event, outcomes, aggregate.decision)
      recordToolOutcome(engine, audit, notify, event, sourceId, aggregate, application)
      if (application.action) recordEvidence("tool.execute.after", application.action)
    } catch {
      // Absolute fail-closed: an unexpected exception in the guard itself must
      // never leave the original surfaces intact (F-006).
      observation = { status: "failed", evaluation: "not_performed" }
      const application = blockApplication(blockResultSurfaces(event))
      try {
        audit.record({
          boundary,
          sourceId,
          decision: Decision.BLOCK,
          ...(application.action ? { action: application.action } : {}),
          ...(application.reason ? { failure: application.reason } : {}),
          category: "internal",
          ruleId: "guard-internal-error",
          count: 1,
        })
      } catch {
        // Audit is independent of the fail-closed replacement.
      }
      let guardEvent = createGuardEvent({
        boundary,
        inspectionStatus: observation.status,
        decision: Decision.BLOCK,
        applicationStatus: application.status,
        ...(application.action ? { action: application.action } : {}),
        reason: "INTERNAL_ERROR",
        ...(application.reason ? { applicationReason: application.reason } : {}),
        category: "inspection-failure",
        findings: 1,
        sessionID: safeSessionID(event),
        tool: sourceId,
      })
      if (guardEvent?.action === "block" && guardEvent.applicationStatus === "applied") {
        guardEvent = enrichBlockedToolResult(engine, event, sourceId, guardEvent).event
      }
      try {
        if (guardEvent) notify?.(guardEvent)
      } catch {
        // Failed diagnostics never undo the safe result or change the decision.
      }
    } finally {
      try {
        const sessionID = safeSessionID(event)
        account?.({
          boundary,
          ...(sessionID ? { sessionID } : {}),
          ...observation,
        })
      } catch {
        // Accounting is independent of enforcement and publication.
      }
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
  const observation = combineObservations(outcomes.map((outcome) => outcome.observation))
  return {
    decision,
    inspectionFailed: failed.length > 0,
    ...(representative?.reason ? { reason: representative.reason } : {}),
    ...(representative?.category ? { category: representative.category } : {}),
    findings: applicable.reduce((total, outcome) =>
      total + outcome.detections.filter((detection) => detection.category !== "inspection-failure").length, 0),
    observation,
  }
}

function combineObservations(observations: readonly InspectionObservation[]): InspectionObservation {
  if (observations.length === 0) return { status: "not_inspected", evaluation: "not_performed" }
  const status = observations.some((item) => item.status === "failed") ? "failed"
    : observations.some((item) => item.status === "unknown") ? "unknown"
      : observations.some((item) => item.status === "complete") ? "complete"
        : observations.every((item) => item.status === "not_inspected") ? "not_inspected" : "unknown"
  const evaluation = observations.some((item) => item.evaluation === "performed") ? "performed"
    : observations.some((item) => item.evaluation === "unknown") ? "unknown" : "not_performed"
  return { status, evaluation }
}

function safeSessionID(event: ToolExecuteAfterEvent): string | undefined {
  try {
    return typeof event.sessionID === "string" && /^ses_[A-Za-z0-9]{8,64}$/.test(event.sessionID)
      ? event.sessionID
      : undefined
  } catch {
    return undefined
  }
}

function applyErrorOutcomes(
  event: ToolExecuteAfterEvent,
  message: SurfaceOutcome,
  details: SurfaceOutcome,
  decision: Decision,
): ApplicationOutcome {
  if (decision === Decision.BLOCK) {
    return blockApplication(blockResultSurfaces(event))
  }
  if (decision === Decision.ALLOW) {
    try {
      if (event.error?.message !== message.value || event.error?.details !== details.value) {
        return blockApplication(blockResultSurfaces(event))
      }
      return { action: "allow", status: "applied" }
    } catch {
      return blockApplication(blockResultSurfaces(event))
    }
  }
  try {
    const current = event.error
    const redactedError = {
      message: message.kind === "redact" && typeof message.value === "string"
        ? message.value
        : current?.message,
      details: details.kind === "redact" ? details.value : undefined,
    }
    event.error = redactedError
    if (message.kind === "redact" && event.error?.message !== redactedError.message) throw new Error("error message did not accept redaction")
    if (details.kind === "redact" && event.error?.details !== redactedError.details) throw new Error("error details did not accept redaction")
    return { action: "redact", status: "applied" }
  } catch {
    return fallbackApplication(blockResultSurfaces(event))
  }
}

function applyResultOutcomes(
  event: ToolExecuteAfterEvent,
  outcomes: Readonly<Record<string, SurfaceOutcome>>,
  decision: Decision,
): ApplicationOutcome {
  if (decision === Decision.BLOCK) {
    return blockApplication(blockResultSurfaces(event))
  }
  if (decision === Decision.ALLOW) {
    try {
      const target = event.result as Record<string, unknown>
      if (target.output !== outcomes.output.value ||
        target.content !== outcomes.content.value ||
        target.metadata !== outcomes.metadata.value) {
        return blockApplication(blockResultSurfaces(event))
      }
      return { action: "allow", status: "applied" }
    } catch {
      return blockApplication(blockResultSurfaces(event))
    }
  }
  try {
    const target = event.result as Record<string, unknown>
    if (outcomes.output.kind === "redact") target.output = outcomes.output.value
    if (outcomes.content.kind === "redact") target.content = outcomes.content.value
    if (outcomes.metadata.kind === "redact") target.metadata = outcomes.metadata.value
    if (outcomes.output.kind === "redact" && target.output !== outcomes.output.value) throw new Error("output did not accept redaction")
    if (outcomes.content.kind === "redact" && target.content !== outcomes.content.value) throw new Error("content did not accept redaction")
    if (outcomes.metadata.kind === "redact" && target.metadata !== outcomes.metadata.value) throw new Error("metadata did not accept redaction")
    return { action: "redact", status: "applied" }
  } catch {
    return fallbackApplication(blockResultSurfaces(event))
  }
}

function blockApplication(result: "applied" | "failed" | "unknown"): ApplicationOutcome {
  if (result === "applied") return { action: "block", status: "applied" }
  if (result === "failed") return { status: "failed", reason: "BLOCK_APPLY_FAILED" }
  return { status: "unknown", reason: "FINAL_STATE_UNVERIFIED" }
}

function fallbackApplication(result: "applied" | "failed" | "unknown"): ApplicationOutcome {
  if (result === "applied") return { action: "block", status: "fallback_applied", reason: "REDACT_APPLY_FAILED" }
  if (result === "failed") return { status: "failed", reason: "BLOCK_APPLY_FAILED" }
  return { status: "unknown", reason: "FINAL_STATE_UNVERIFIED" }
}

function recordToolOutcome(
  engine: PolicyEngine,
  audit: Audit,
  notify: GuardEventSink | undefined,
  event: ToolExecuteAfterEvent,
  sourceId: string,
  aggregate: SurfaceAggregate,
  application: ApplicationOutcome,
): void {
  try {
    audit.record({
      boundary: "tool",
      decision: aggregate.decision,
      ...(application.action ? { action: application.action } : {}),
      ...(application.reason ? { failure: application.reason } : {}),
      count: aggregate.findings,
    })
  } catch {
    // Audit is independent of enforcement and user notification.
  }
  try {
    let guardEvent = createGuardEvent({
      boundary: "tool",
      inspectionStatus: aggregate.observation.status,
      decision: aggregate.decision,
      applicationStatus: application.status,
      ...(application.action ? { action: application.action } : {}),
      reason: aggregate.reason,
      ...(application.reason ? { applicationReason: application.reason } : {}),
      category: aggregate.category,
      findings: aggregate.findings,
      sessionID: (event as ToolExecuteAfterEvent & { sessionID?: string }).sessionID,
      tool: sourceId,
      agent: (event as ToolExecuteAfterEvent & { agent?: string }).agent,
    })
    if (guardEvent?.action === "block" &&
      (guardEvent.applicationStatus === "applied" || guardEvent.applicationStatus === "fallback_applied")) {
      const enriched = enrichBlockedToolResult(engine, event, sourceId, guardEvent)
      guardEvent = enriched.event
    }
    if (guardEvent) {
      try {
        notify?.(guardEvent)
      } catch {
        // Event creation and delivery are best-effort after protection applies.
      }
    }
  } catch {
    // Event construction and delivery are best-effort after protection applies.
  }
}

function enrichBlockedToolResult(
  engine: PolicyEngine,
  event: ToolExecuteAfterEvent,
  sourceId: string,
  guardEvent: NonNullable<ReturnType<typeof createGuardEvent>>,
): { event: NonNullable<ReturnType<typeof createGuardEvent>> } {
  const unverified = () => validateGuardEvent({
    ...guardEvent,
    applicationStatus: "unknown",
    action: undefined,
    applicationReason: "FINAL_STATE_UNVERIFIED",
  })!
  const fallback = () => validateGuardEvent({
    ...guardEvent,
    applicationStatus: "fallback_applied",
    action: "block",
    applicationReason: "DIAGNOSTIC_APPLY_FAILED",
  })!
  try {
    const message = formatInlineBlock(guardEvent)
    const checked = engine.evaluateValue(message, { boundary: "tool", sourceId })
    if (checked.decision !== Decision.ALLOW || checked.inspectionFailed) return { event: fallback() }

    if (event.status === "error") {
      event.error = { message, details: undefined }
      if (event.error?.message !== message || event.error?.details !== undefined) throw new Error("blocked error diagnostic was not retained")
      return { event: guardEvent }
    }
    event.result = blockedResult(message)
    const result = event.result as { output?: unknown; metadata?: unknown; content?: Array<{ text?: unknown }> } | undefined
    if (result?.output !== BLOCKED_OUTPUT ||
      result?.metadata !== BLOCKED_METADATA ||
      result?.content?.[0]?.text !== message) throw new Error("blocked result diagnostic was not retained")
    return { event: guardEvent }
  } catch {
    try {
      if (blockResultSurfaces(event) === "applied") return { event: fallback() }
    } catch {
      // The result could not be safely restored or verified.
    }
    return { event: unverified() }
  }
}
