import type { ToolExecuteAfterEvent } from "@opencode/plugin"
import type { PolicyEngine } from "../policies/engine"
import type { Audit } from "../audit/audit"
import { recordEvidence } from "../utils/evidence"
import { Decision } from "../types"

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

type SurfaceOutcome = { readonly kind: "allow" } | { readonly kind: "redact"; value: unknown } | { readonly kind: "block" }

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
    if (result.decision === Decision.BLOCK) return { kind: "block" }
    if (result.decision === Decision.REDACT) return { kind: "redact", value: result.value }
    return { kind: "allow" }
  } catch {
    return { kind: "block" }
  }
}

export function createToolGuard(engine: PolicyEngine, audit: Audit) {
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

        audit.record({
          boundary,
          sourceId,
          decision: blocked ? Decision.BLOCK : Decision.REDACT,
          category: "secret",
          ruleId: "tool-guard-error",
          count: 1,
        })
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

      audit.record({
        boundary,
        sourceId,
        decision: blocked ? Decision.BLOCK : redacted ? Decision.REDACT : Decision.ALLOW,
        category: "secret",
        ruleId: "tool-guard",
        count: blocked || redacted ? 1 : 0,
      })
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
      } catch {
        // The surfaces were already replaced unless event access itself failed.
      }
    }
  }
}
