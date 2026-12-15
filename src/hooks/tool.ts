import type { ToolExecuteAfterEvent } from "@opencode/plugin"
import type { PolicyEngine } from "../policies/engine"
import type { Audit } from "../audit/audit"
import { recordEvidence } from "../utils/evidence"
import { Decision } from "../types"

const BLOCKED_OUTPUT = { aegis: "BLOCKED" }
const BLOCKED_CONTENT = [{ type: "text", text: "[AEGIS BLOCKED: sensitive data removed]" }]
const BLOCKED_METADATA = { aegis: "BLOCKED" }
const BLOCKED_ERROR = { message: "[AEGIS BLOCKED: sensitive data removed]" }

export function createToolGuard(engine: PolicyEngine, audit: Audit) {
  return function toolGuard(event: ToolExecuteAfterEvent): void {
    const sourceId = event.tool
    const boundary = "tool"

    if (event.status === "error") {
      const message = event.error?.message ?? ""
      const result = engine.evaluate(message, { boundary, format: "text", sourceId })
      audit.record({
        boundary,
        sourceId,
        decision: result.decision,
        category: result.findings[0]?.category,
        ruleId: result.findings[0]?.ruleId,
        count: result.findings.length,
      })
      if (result.decision !== Decision.ALLOW) {
        event.error = {
          ...event.error,
          ...BLOCKED_ERROR,
          message: typeof result.value === "string" ? result.value : BLOCKED_ERROR.message,
          details: undefined,
        }
      }
      return
    }

    if (!event.result) return

    const surfaces = {
      output: event.result.output,
      content: event.result.content,
      metadata: event.result.metadata,
    } as const

    let overallDecision: Decision = Decision.ALLOW
    const redacted: { output?: unknown; content?: unknown; metadata?: unknown } = {}

    for (const [name, value] of Object.entries(surfaces)) {
      if (value === undefined) continue
      const payload = JSON.stringify(value)
      const result = engine.evaluate(payload, { boundary, format: "json", sourceId })
      recordEvidence(`tool.execute.after.${name}`, result.decision.toLowerCase())
      if (result.decision === Decision.BLOCK) {
        overallDecision = Decision.BLOCK
      } else if (result.decision === Decision.REDACT && overallDecision !== Decision.BLOCK) {
        overallDecision = Decision.REDACT
        try {
          redacted[name as keyof typeof redacted] = JSON.parse(result.value as string)
        } catch {
          redacted[name as keyof typeof redacted] = BLOCKED_OUTPUT
        }
      }
    }

    audit.record({
      boundary,
      sourceId,
      decision: overallDecision,
      category: "secret",
      ruleId: "tool-guard",
      count: overallDecision === Decision.ALLOW ? 0 : 1,
    })
    recordEvidence("tool.execute.after", overallDecision.toLowerCase())

    if (overallDecision === Decision.BLOCK) {
      event.result.output = BLOCKED_OUTPUT
      event.result.content = BLOCKED_CONTENT
      event.result.metadata = BLOCKED_METADATA
      return
    }

    if (overallDecision === Decision.REDACT) {
      if (redacted.output !== undefined) event.result.output = redacted.output
      if (redacted.content !== undefined) event.result.content = redacted.content
      if (redacted.metadata !== undefined) event.result.metadata = redacted.metadata
    }
  }
}
