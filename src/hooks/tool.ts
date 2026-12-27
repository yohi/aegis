import type { PolicyEngine } from "../policies/engine"
import type { Audit } from "../audit/audit"
import { pathCheck } from "../audit/target"
import { auditTrace } from "../audit/trace"
import { recordEvidence } from "../utils/evidence"
import { Decision } from "../types"
import type { ApplicationFailureReason, ApplicationStatus } from "../types"
import type { Detection, InspectionAccountingSink, InspectionObservation, ParserDiagnostic, ParserEvidence } from "../types"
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
      try {
        if (event.result?.output !== BLOCKED_OUTPUT ||
          event.result?.content !== BLOCKED_CONTENT ||
          event.result?.metadata !== BLOCKED_METADATA) return "failed"
      } catch {
        return "unknown"
      }
    }
    if (event.error) {
      hasSurface = true
      const current = event.error
      const blockedError = { message: BLOCKED_ERROR.message, details: undefined }
      try {
        event.error = blockedError
      } catch {
        // Replacement can fail either by throwing or by a setter ignoring it.
      }
      let replacementVerified = false
      try {
        replacementVerified = event.error?.message === BLOCKED_ERROR.message &&
          event.error?.details === undefined &&
          Object.keys(event.error).every((key) => key === "message" || key === "details")
      } catch {
        return "unknown"
      }
      if (!replacementVerified) {
        try {
          current.message = BLOCKED_ERROR.message
          current.details = undefined
          for (const key of Object.keys(current)) {
            if (key !== "message" && key !== "details") delete (current as Record<string, unknown>)[key]
          }
        } catch {
          return "failed"
        }
      }
      try {
        if (event.error?.message !== BLOCKED_ERROR.message || event.error?.details !== undefined ||
          Object.keys(event.error).some((key) => key !== "message" && key !== "details")) return "failed"
      } catch {
        return "unknown"
      }
    }
    return hasSurface ? "applied" : "unknown"
  } catch {
    return "unknown"
  }
}

type SurfaceOutcome = (
  | { readonly kind: "allow"; readonly observation: InspectionObservation; readonly value: unknown }
  | { readonly kind: "redact"; readonly observation: InspectionObservation; value: unknown; detections: readonly Detection[]; reason?: import("../types").InspectionReason; category?: string; inspectionFailed?: boolean }
  | { readonly kind: "block"; readonly observation: InspectionObservation; readonly value: unknown; detections: readonly Detection[]; reason?: import("../types").InspectionReason; category?: string; inspectionFailed?: boolean }
) & { readonly parserDiagnostic?: ParserDiagnostic; readonly parserEvidence?: ParserEvidence }

interface SurfaceAggregate {
  readonly decision: Decision
  readonly inspectionFailed: boolean
  readonly reason?: import("../types").InspectionReason
  readonly category?: string
  readonly findings: number
  readonly observation: InspectionObservation
  readonly parserDiagnostic?: ParserDiagnostic
  readonly inlineParserDiagnostic?: ParserDiagnostic
  readonly inlineParserEvidence?: ParserEvidence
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
        parserDiagnostic: result.inspectionFailed ? result.parserDiagnostic : undefined,
        parserEvidence: result.inspectionFailed ? result.parserEvidence : undefined,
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
        parserDiagnostic: result.inspectionFailed ? result.parserDiagnostic : undefined,
        parserEvidence: result.inspectionFailed ? result.parserEvidence : undefined,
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
    let sourceId = "unknown"
    const boundary = "tool"
    let observation: InspectionObservation = { status: "unknown", evaluation: "unknown" }

    try {
      sourceId = event.tool
      if (event.status === "error") {
        // Error surfaces carry secrets just like results (F-006): message and
        // details are both inspected; BLOCK replaces the whole payload.
        const messageOutcome = inspectSurface(engine, () => event.error?.message, sourceId)
        const detailsOutcome = inspectSurface(engine, () => event.error?.details, sourceId)
        const aggregate = aggregateOutcomes([messageOutcome, detailsOutcome])
        observation = aggregate.observation
        const application = applyErrorOutcomes(event, messageOutcome, detailsOutcome, aggregate.decision)
        const finalApplication = recordToolOutcome(engine, audit, notify, event, sourceId, aggregate, application)
        recordEvidence("tool.execute.after.error", finalApplication.action ?? "hold")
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
      const finalApplication = recordToolOutcome(engine, audit, notify, event, sourceId, aggregate, application)
      recordEvidence("tool.execute.after", finalApplication.action ?? "hold")
    } catch {
      // Absolute fail-closed: an unexpected exception in the guard itself must
      // never leave the original surfaces intact (F-006).
      observation = { status: "failed", evaluation: "not_performed" }
      const application = blockApplication(blockResultSurfaces(event))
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
      let finalApplication = application
      if (guardEvent?.action === "block" && guardEvent.applicationStatus === "applied") {
        try {
          guardEvent = enrichBlockedToolResult(engine, event, sourceId, guardEvent).event
          finalApplication = applicationFromGuardEvent(guardEvent)
        } catch {
          const fallback = validateGuardEvent({
            ...guardEvent,
            applicationStatus: "fallback_applied",
            action: "block",
            applicationReason: "DIAGNOSTIC_APPLY_FAILED",
          })
          if (fallback) {
            guardEvent = fallback
            finalApplication = applicationFromGuardEvent(fallback)
          }
        }
      }
      try {
        audit.record({
          ...auditTrace(guardEvent, event, pathCheck(engine)),
          boundary,
          sourceId,
          decision: Decision.BLOCK,
          ...(finalApplication.action ? { action: finalApplication.action } : {}),
          reason: "INTERNAL_ERROR",
          ...(finalApplication.reason ? {
            failure: finalApplication.reason,
            applicationReason: finalApplication.reason,
          } : {}),
          category: "internal",
          ruleId: "guard-internal-error",
          count: 1,
        })
      } catch {
        // Audit is independent of the fail-closed replacement.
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
  const parserDiagnostic = failed.find((outcome) => outcome.parserDiagnostic)?.parserDiagnostic
  const inlineParserOutcome = failed.find((outcome) =>
    outcome.reason === representative?.reason && outcome.parserDiagnostic)
  const observation = combineObservations(outcomes.map((outcome) => outcome.observation))
  return {
    decision,
    inspectionFailed: failed.length > 0,
    ...(representative?.reason ? { reason: representative.reason } : {}),
    ...(representative?.category ? { category: representative.category } : {}),
    ...(parserDiagnostic ? { parserDiagnostic } : {}),
    ...(inlineParserOutcome?.parserDiagnostic ? { inlineParserDiagnostic: inlineParserOutcome.parserDiagnostic } : {}),
    ...(inlineParserOutcome?.parserEvidence ? { inlineParserEvidence: inlineParserOutcome.parserEvidence } : {}),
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

/**
 * Verifies the blocked result carries only the three inspected surfaces.
 * Auxiliary top-level fields are uninspected surfaces (F-006) and cannot be
 * certified as removed; reads that throw keep the value uncertified.
 */
function hasOnlyResultSurfaces(result: ToolExecuteAfterEvent["result"]): boolean {
  try {
    const keys = Object.keys(result as Record<string, unknown>)
    return keys.length === 3 &&
      keys.every((key) => key === "output" || key === "content" || key === "metadata")
  } catch {
    return false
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
        return requestFallbackApplication(blockResultSurfaces(event))
      }
      return { action: "allow", status: "applied" }
    } catch {
      return requestFallbackApplication(blockResultSurfaces(event))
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
        return requestFallbackApplication(blockResultSurfaces(event))
      }
      return { action: "allow", status: "applied" }
    } catch {
      return requestFallbackApplication(blockResultSurfaces(event))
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

function requestFallbackApplication(result: "applied" | "failed" | "unknown"): ApplicationOutcome {
  if (result === "applied") return { action: "block", status: "fallback_applied", reason: "REQUEST_APPLY_FAILED" }
  if (result === "failed") return { status: "failed", reason: "BLOCK_APPLY_FAILED" }
  return { status: "unknown", reason: "FINAL_STATE_UNVERIFIED" }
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
): ApplicationOutcome {
  let finalApplication = application
  let finalGuardEvent: ReturnType<typeof createGuardEvent>
  try {
    finalGuardEvent = createGuardEvent({
      boundary: "tool",
      inspectionStatus: aggregate.observation.status,
      decision: aggregate.decision,
      applicationStatus: finalApplication.status,
      ...(finalApplication.action ? { action: finalApplication.action } : {}),
      reason: aggregate.reason,
      ...(finalApplication.reason ? { applicationReason: finalApplication.reason } : {}),
      category: aggregate.category,
      findings: aggregate.findings,
      sessionID: safeSessionID(event),
      tool: sourceId,
      agent: (event as ToolExecuteAfterEvent & { agent?: string }).agent,
    })
    if (finalGuardEvent?.action === "block" &&
      (finalGuardEvent.applicationStatus === "applied" || finalGuardEvent.applicationStatus === "fallback_applied")) {
      const enriched = enrichBlockedToolResult(
        engine, event, sourceId, finalGuardEvent, aggregate.inlineParserDiagnostic, aggregate.inlineParserEvidence,
      )
      finalGuardEvent = enriched.event
      finalApplication = applicationFromGuardEvent(finalGuardEvent)
    }
  } catch {
    // Event construction is independent of audit and protection.
    finalGuardEvent = undefined
  }
  try {
    audit.record({
      ...auditTrace(finalGuardEvent, event, pathCheck(engine)),
      boundary: "tool",
      decision: aggregate.decision,
      ...(finalApplication.action ? { action: finalApplication.action } : {}),
      ...((aggregate.decision === Decision.BLOCK || finalApplication.action === "block" || finalApplication.reason) &&
        aggregate.reason ? { reason: aggregate.reason } : {}),
      ...(finalApplication.reason ? {
        failure: finalApplication.reason,
        applicationReason: finalApplication.reason,
      } : {}),
      ...(aggregate.parserDiagnostic ? {
        parserFormat: aggregate.parserDiagnostic.format,
        parserStage: aggregate.parserDiagnostic.stage,
        parserFailure: aggregate.parserDiagnostic.failure,
        parserOffset: aggregate.parserDiagnostic.offset,
      } : {}),
      count: aggregate.findings,
    })
  } catch {
    // Audit is independent of enforcement and user notification.
  }
  if (finalGuardEvent) {
    try {
      notify?.(finalGuardEvent)
    } catch {
      // Event creation and delivery are best-effort after protection applies.
    }
  }
  return finalApplication
}

function applicationFromGuardEvent(event: NonNullable<ReturnType<typeof createGuardEvent>>): ApplicationOutcome {
  return {
    status: event.applicationStatus,
    ...(event.action ? { action: event.action } : {}),
    ...(event.applicationReason ? { reason: event.applicationReason } : {}),
  }
}

function enrichBlockedToolResult(
  engine: PolicyEngine,
  event: ToolExecuteAfterEvent,
  sourceId: string,
  guardEvent: NonNullable<ReturnType<typeof createGuardEvent>>,
  parserDiagnostic?: ParserDiagnostic,
  parserEvidence?: ParserEvidence,
): { event: NonNullable<ReturnType<typeof createGuardEvent>> } {
  const unverified = () => {
    const event = validateGuardEvent({
      ...guardEvent,
      decision: undefined,
      findings: undefined,
      applicationStatus: "unknown",
      action: undefined,
      applicationReason: "FINAL_STATE_UNVERIFIED",
    })
    if (!event) throw new Error("unverified Guard Event could not be validated")
    return event
  }
  const fallback = () => validateGuardEvent({
    ...guardEvent,
    applicationStatus: "fallback_applied",
    action: "block",
    applicationReason: "DIAGNOSTIC_APPLY_FAILED",
  }) ?? unverified()
  try {
    const message = formatInlineBlock(guardEvent, parserDiagnostic, parserEvidence)
    const checked = engine.evaluateValue(message, { boundary: "tool", sourceId })
    if (checked.decision !== Decision.ALLOW || checked.inspectionFailed) {
      throw new Error("inline diagnostic reinspection failed")
    }

    if (event.status === "error") {
      event.error = { message, details: undefined }
      if (!isSafeErrorDiagnostic(event.error, message)) throw new Error("blocked error diagnostic was not retained")
      return { event: guardEvent }
    }
    event.result = blockedResult(message)
    if (!isSafeResultDiagnostic(event.result, message)) throw new Error("blocked result diagnostic was not retained")
    return { event: guardEvent }
  } catch {
    try {
      let recovery = blockResultSurfaces(event)
      // Unknown top-level fields on the blocked value are uninspected surfaces
      // (F-006). A recovery that leaves any of them behind must not be
      // recorded as a verified application. The status read is defensive: the
      // same event that caused the guard exception may throw here.
      let isResultRecovery = true
      try {
        isResultRecovery = event.status !== "error"
      } catch {
        isResultRecovery = true
      }
      if (recovery === "applied" && isResultRecovery && !hasOnlyResultSurfaces(event.result)) {
        recovery = "unknown"
      }
      if (recovery === "applied") return { event: fallback() }
      const recovered = validateGuardEvent({
        ...guardEvent,
        applicationStatus: recovery,
        action: undefined,
        applicationReason: recovery === "failed" ? "BLOCK_APPLY_FAILED" : "FINAL_STATE_UNVERIFIED",
      })
      return { event: recovered ?? unverified() }
    } catch {
      // The result could not be safely restored or verified.
    }
    return { event: unverified() }
  }
}

function isSafeResultDiagnostic(result: ToolExecuteAfterEvent["result"], message: string): boolean {
  try {
    if (!result) return false
    const content = result?.content
    if (!Array.isArray(content) || content.length !== 1) return false
    const resultKeys = Object.keys(result)
    const entry = content[0]
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return false
    const record = entry as Record<string, unknown>
    return result?.output === BLOCKED_OUTPUT &&
      result?.metadata === BLOCKED_METADATA &&
      resultKeys.length === 3 &&
      resultKeys.every((key) => key === "output" || key === "content" || key === "metadata") &&
      Object.keys(record).length === 2 &&
      record.type === "text" &&
      record.text === message
  } catch {
    return false
  }
}

function isSafeErrorDiagnostic(error: ToolExecuteAfterEvent["error"], message: string): boolean {
  try {
    return error?.message === message &&
      error?.details === undefined &&
      Object.keys(error).every((key) => key === "message" || key === "details")
  } catch {
    return false
  }
}
