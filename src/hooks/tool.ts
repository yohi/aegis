import type { ToolExecuteAfterEvent } from "@opencode/plugin"
import type { PolicyEngine } from "../policies/engine"
import type { Audit } from "../audit/audit"
import { recordEvidence } from "../utils/evidence"
import { Decision } from "../types"
import type { Detection } from "../types"
import { createGuardEvent, publishGuardEvent, type GuardEventSink } from "../guard-event"

const BLOCKED_OUTPUT = { aegis: "BLOCKED" }
const BLOCKED_CONTENT = [{ type: "text", text: "[AEGIS BLOCKED: sensitive data removed]" }]
const BLOCKED_METADATA = { aegis: "BLOCKED" }
const BLOCKED_ERROR = { message: "[AEGIS BLOCKED: sensitive data removed]" }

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
function blockResultSurfaces(event: ToolExecuteAfterEvent): void {
  if (event.result) {
    const target = event.result as Record<string, unknown>
    try {
      target.output = BLOCKED_OUTPUT
      target.content = BLOCKED_CONTENT
      target.metadata = BLOCKED_METADATA
    } catch {
      event.result = blockedResult()
    }
  }
  if (event.error) {
    try {
      event.error = { ...event.error, ...BLOCKED_ERROR, details: undefined }
    } catch {
      // If even spreading the error fails, nothing readable remains to leak.
    }
  }
}

type SurfaceOutcome =
  | { readonly kind: "allow" }
  | { readonly kind: "redact"; value: unknown; detections: readonly Detection[]; reason?: import("../types").InspectionReason; category?: string; inspectionFailed?: boolean }
  | { readonly kind: "block"; detections: readonly Detection[]; reason?: import("../types").InspectionReason; category?: string; inspectionFailed?: boolean }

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
        const blocked = messageOutcome.kind === "block" || detailsOutcome.kind === "block"
        const redacted = messageOutcome.kind === "redact" || detailsOutcome.kind === "redact"
        const outcome = messageOutcome.kind !== "allow" ? messageOutcome : detailsOutcome
        const findings = countFindings(messageOutcome, detailsOutcome)

        audit.record({
          boundary,
          decision: blocked ? Decision.BLOCK : redacted ? Decision.REDACT : Decision.ALLOW,
          count: findings,
        })
        publishGuardEvent(createGuardEvent({
          boundary,
          decision: blocked ? Decision.BLOCK : redacted ? Decision.REDACT : Decision.ALLOW,
          action: blocked ? "block" : redacted ? "redact" : "allow",
          reason: outcome.kind === "allow" ? undefined : outcome.reason,
          inspectionFailed: outcome.kind === "allow" ? undefined : outcome.inspectionFailed,
          category: outcome.kind === "allow" ? undefined : outcome.category,
          findings,
          sessionID: (event as ToolExecuteAfterEvent & { sessionID?: string }).sessionID,
          tool: sourceId,
          agent: (event as ToolExecuteAfterEvent & { agent?: string }).agent,
        }), notify)
        recordEvidence("tool.execute.after.error", blocked ? "block" : "redact")

        if (blocked) {
          blockResultSurfaces(event)
          return
        }
        if (messageOutcome.kind === "redact" && typeof messageOutcome.value === "string") {
          event.error = { ...event.error, message: messageOutcome.value }
        }
        if (detailsOutcome.kind === "redact") {
          event.error = { ...event.error, details: detailsOutcome.value }
        }
        return
      }

      if (!event.result) return

      const outcomes = {
        output: inspectSurface(engine, () => event.result!.output, sourceId),
        content: inspectSurface(engine, () => event.result!.content, sourceId),
        metadata: inspectSurface(engine, () => event.result!.metadata, sourceId),
      }

      const blocked =
        outcomes.output.kind === "block" ||
        outcomes.content.kind === "block" ||
        outcomes.metadata.kind === "block"
      const redacted = Object.values(outcomes).some((o) => o.kind === "redact")
      const outcome = Object.values(outcomes).find((o) => o.kind === "block") ??
        Object.values(outcomes).find((o) => o.kind === "redact") ?? { kind: "allow" as const }
      const decision = blocked ? Decision.BLOCK : redacted ? Decision.REDACT : Decision.ALLOW
      const findings = countFindings(...Object.values(outcomes))

      audit.record({
        boundary,
        decision,
        count: findings,
      })
      publishGuardEvent(createGuardEvent({
        boundary,
        decision,
        action: blocked ? "block" : redacted ? "redact" : "allow",
        reason: outcome.kind === "allow" ? undefined : outcome.reason,
        inspectionFailed: outcome.kind === "allow" ? undefined : outcome.inspectionFailed,
        category: outcome.kind === "allow" ? undefined : outcome.category,
        findings,
        sessionID: (event as ToolExecuteAfterEvent & { sessionID?: string }).sessionID,
        tool: sourceId,
        agent: (event as ToolExecuteAfterEvent & { agent?: string }).agent,
      }), notify)
      recordEvidence("tool.execute.after", (blocked ? "block" : redacted ? "redact" : "allow") as string)

      if (blocked) {
        blockResultSurfaces(event)
        return
      }
      if (redacted) {
        const target = event.result as Record<string, unknown>
        try {
          if (outcomes.output.kind === "redact") target.output = outcomes.output.value
          if (outcomes.content.kind === "redact") target.content = outcomes.content.value
          if (outcomes.metadata.kind === "redact") target.metadata = outcomes.metadata.value
        } catch {
          event.result = blockedResult()
        }
      }
    } catch {
      // Absolute fail-closed: an unexpected exception in the guard itself must
      // never leave the original surfaces intact (F-006).
      try {
        blockResultSurfaces(event)
        audit.record({
          boundary,
          sourceId,
          decision: Decision.BLOCK,
          category: "internal",
          ruleId: "guard-internal-error",
          count: 1,
        })
        publishGuardEvent(createGuardEvent({
          boundary,
          decision: Decision.BLOCK,
          action: "block",
          reason: "INTERNAL_ERROR",
          inspectionFailed: true,
          category: "inspection-failure",
          findings: 1,
        }), notify)
      } catch {
        // The surfaces were already replaced unless event access itself failed.
      }
    }
  }
}

function countFindings(...outcomes: readonly SurfaceOutcome[]): number {
  const detections = outcomes.flatMap((outcome) => outcome.kind === "allow" ? [] : outcome.detections)
  if (detections.length === 0) return outcomes.some((outcome) => outcome.kind !== "allow") ? 1 : 0
  return new Set(detections.map(({ category, ruleId, position }) => JSON.stringify([category, ruleId, position]))).size
}
