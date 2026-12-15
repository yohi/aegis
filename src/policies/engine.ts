import type { AegisConfig } from "../config/schema"
import type { Boundary, Decision, DecisionResult, Inspection } from "../types"
import { inspectPayload } from "../parsers/format"
import { compilePattern } from "../utils/regex"

export interface EvaluationContext {
  readonly sourceId?: string
  readonly format?: "json" | "jsonl" | "csv" | "sql-table" | "text" | "shell" | "mcp" | "unknown"
  readonly boundary?: Boundary
}

const REDACTED = "[AEGIS_REDACTED]"
const BLOCKED = "[AEGIS BLOCKED: inspection failed]"

export class PolicyEngine {
  private readonly customRules: ReadonlyArray<{ readonly id: string; readonly category: string; readonly pattern: RegExp }>

  constructor(private readonly config: AegisConfig) {
    const rules: Array<{ id: string; category: string; pattern: RegExp }> = []
    for (const [name, item] of Object.entries(config.customPatterns)) {
      const compiled = compilePattern(item.pattern)
      if (compiled) {
        rules.push({ id: `custom:${name}`, category: item.category, pattern: compiled })
      }
    }
    this.customRules = rules
  }

  evaluate(payload: string, ctx: EvaluationContext = {}): DecisionResult {
    if (!this.config.enabled) {
      return { decision: "ALLOW", value: payload, findings: [] }
    }

    const boundary = ctx.boundary ?? "http"
    const sourceConfig = this.resolveSource(ctx.sourceId)

    // If the source is explicitly sensitive and unparseable, block.
    if (sourceConfig && sourceConfig.type === "unknown" && ctx.format === undefined) {
      return { decision: "BLOCK", value: BLOCKED, findings: [] }
    }

    const format = ctx.format
    const inspection = inspectPayload(payload, format, {
      maxBytes: this.config.limits.maxBytes,
      maxDepth: this.config.limits.maxDepth,
    }, boundary)

    let decision: Decision = inspection.decision
    const findings = inspection.findings

    // Run custom patterns on the raw payload as well.
    const customFindings = this.scanCustom(payload)

    if (sourceConfig) {
      const sourceDecision = this.applySourcePolicy(payload, sourceConfig, inspection)
      if (sourceDecision === "BLOCK") decision = "BLOCK"
      else if (sourceDecision === "REDACT" && decision !== "BLOCK") decision = "REDACT"
    }

    if (customFindings > 0 && decision !== "BLOCK") {
      decision = "REDACT"
    }

    if (decision === "BLOCK") {
      return { decision: "BLOCK", value: BLOCKED, findings: [] }
    }

    return {
      decision,
      value: inspection.value,
      findings: findings > 0 || customFindings > 0 ? [{ category: "secret", ruleId: "policy-engine" }] : [],
    }
  }

  private resolveSource(sourceId: string | undefined) {
    if (!sourceId) return undefined
    return this.config.sensitiveSources[sourceId]
  }

  private applySourcePolicy(
    payload: string,
    source: NonNullable<ReturnType<typeof this.resolveSource>>,
    inspection: Inspection<string>,
  ): Decision {
    if (source.type === "database") {
      // Database: allowlist is mandatory for sensitive sources.
      if (!source.allowlist || source.allowlist.length === 0) {
        return "BLOCK"
      }
      // If parser could not determine fields, block because allowlist cannot be verified.
      if (inspection.decision === "BLOCK") return "BLOCK"
      // If any sensitive column is not in the allowlist, block.
      const sensitive = source.sensitiveColumns ?? []
      const disallowed = sensitive.filter((col) => !source.allowlist!.includes(col))
      if (disallowed.length > 0) return "BLOCK"
    }
    return inspection.decision
  }

  private scanCustom(payload: string): number {
    let count = 0
    for (const rule of this.customRules) {
      count += Array.from(payload.matchAll(rule.pattern)).length
    }
    return count
  }
}
