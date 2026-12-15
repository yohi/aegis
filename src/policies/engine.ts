import type { AegisConfig, SensitiveSourceConfig } from "../config/schema"
import type { Boundary, Decision, DecisionResult, Detection } from "../types"
import { detectFormat, inspectPayloadWith, type Format } from "../parsers/format"
import { inspectJson } from "../parsers/json"
import { makePathRule, type ConfiguredRule, type InspectContext, type PathRule, type ScanRules } from "../parsers/context"
import { REDACTED, BLOCKED } from "../parsers/markers"
import { compilePattern } from "../utils/regex"

export interface EvaluationContext {
  readonly sourceId?: string
  readonly format?: Format
  readonly boundary?: Boundary
}

interface ResolvedSource {
  readonly key: string
  readonly config: SensitiveSourceConfig
}

/**
 * Deterministic policy engine.
 *
 * Decision precedence (F-003):
 * 1. Inspection failures (parse, size, depth, deadline, cycles, ambiguous
 *    tables) use failure.defaultDecision — the validated config only accepts
 *    REDACT or BLOCK there; for database sources failures always BLOCK because
 *    the allowlist cannot be verified.
 * 2. Database allowlist enforcement compares the fields/columns actually
 *    observed in the input (F-001); violations BLOCK and cannot be overridden
 *    by ALLOW rules. Sources are resolved only from the host-provided source
 *    id, never from payload content.
 * 3. Configured path rules win over field rules; BLOCK wins over REDACT;
 *    content patterns (built-in and custom) are always applied, including
 *    inside nested structured text.
 * 4. ALLOW is returned only when nothing above applies.
 */
export class PolicyEngine {
  readonly limits: Readonly<{ maxBytes: number; maxDepth: number; maxDurationMs: number }>

  constructor(private readonly config: AegisConfig) {
    this.limits = config.limits
  }

  /** Inspects a raw text payload (HTTP boundary and other text bodies). */
  evaluate(payload: string, evalCtx: EvaluationContext = {}): DecisionResult {
    if (!this.config.enabled) return { decision: "ALLOW", value: payload, findings: [] }

    if (payload.trim() === "") return { decision: "ALLOW", value: payload, findings: [] }

    const source = this.resolveSource(evalCtx.sourceId)

    if (source && source.config.type === "unknown" && evalCtx.format === undefined) {
      return this.failDecision(source, [{ category: "policy", ruleId: "unknown-source" }])
    }

    const formatExplicit = evalCtx.format !== undefined && evalCtx.format !== "unknown"
    const format = formatExplicit ? (evalCtx.format as Format) : undefined

    const inspectCtx = this.makeInspectContext(this.buildRules(source), formatExplicit)
    const inspection = inspectPayloadWith(payload, format, inspectCtx, evalCtx.boundary ?? "http")

    return this.decide(source, inspection, inspectCtx.detections)
  }

  /** Inspects a structured value, preserving its shape (tool result surfaces). */
  evaluateValue(value: unknown, evalCtx: EvaluationContext = {}): DecisionResult {
    if (!this.config.enabled) return { decision: "ALLOW", value, findings: [] }

    const source = this.resolveSource(evalCtx.sourceId)

    if (this.isEmptyValue(value)) {
      if (source && source.config.type === "database") {
        // Nothing observable in an empty payload; nothing to protect.
        return { decision: "ALLOW", value, findings: [] }
      }
      return { decision: "ALLOW", value, findings: [] }
    }

    const inspectCtx = this.makeInspectContext(this.buildRules(source), false)

    let inspection
    try {
      inspection = inspectJson(value, inspectCtx)
    } catch {
      inspection = {
        decision: "BLOCK" as Decision,
        value: BLOCKED,
        findings: 0,
        boundary: "tool" as Boundary,
        observedNames: [...inspectCtx.observed],
        failureReason: "internal_inspection_error",
      }
    }

    return this.decide(source, inspection, inspectCtx.detections)
  }

  private decide(
    source: ResolvedSource | undefined,
    inspection: {
      decision: Decision
      value: unknown
      findings: number
      observedNames?: readonly string[]
      failureReason?: string
    },
    detections: readonly Detection[],
  ): DecisionResult {
    // 1. Inspection failures fail closed (database sources always BLOCK here:
    //    their allowlist cannot be verified on uninspectable input).
    if (inspection.failureReason !== undefined && inspection.decision === "BLOCK") {
      return this.failDecision(source, inspectionsDetections(detections, inspection.failureReason))
    }

    // 2. Database allowlist enforcement on the fields actually observed.
    const violation = this.databaseAllowlistViolation(source, inspection.observedNames ?? [])
    if (violation) {
      return {
        decision: "BLOCK",
        value: BLOCKED,
        findings: [{ category: "allowlist", ruleId: violation }],
      }
    }

    // 3. Inspection outcome: rules were applied and matched content was removed.
    if (inspection.decision === "BLOCK") {
      return { decision: "BLOCK", value: BLOCKED, findings: detections.length > 0 ? [...detections] : [{ category: "policy", ruleId: "structured-block" }] }
    }
    if (inspection.decision === "REDACT") {
      return { decision: "REDACT", value: inspection.value, findings: detections.length > 0 ? [...detections] : [{ category: "secret", ruleId: "policy-engine" }] }
    }
    return { decision: "ALLOW", value: inspection.value, findings: [] }
  }

  /**
   * Returns an allowlist violation reason for a database source, or undefined.
   * An allowlist that is missing, empty, or unverifiable from the observed
   * fields blocks instead of allowing.
   */
  private databaseAllowlistViolation(
    source: ResolvedSource | undefined,
    observed: readonly string[],
  ): string | undefined {
    if (!source || source.config.type !== "database") return undefined
    const allowlist = source.config.allowlist ?? this.config.allowlist[source.key]
    if (!allowlist || allowlist.length === 0) return "database_without_allowlist"
    if (observed.length === 0) return "database_observation_unavailable"
    const allowed = new Set(allowlist.map((name) => name.toLowerCase()))
    if (observed.some((name) => !allowed.has(name))) return "database_allowlist_violation"
    return undefined
  }

  private failDecision(source: ResolvedSource | undefined, findings: readonly Detection[]): DecisionResult {
    // Failure decisions deliberately exclude ALLOW: a validated config can
    // only choose REDACT or BLOCK, so inspection failures never fail open.
    const fail = source?.config.type === "database" ? "BLOCK" : this.config.failure.defaultDecision
    if (fail === "REDACT") return { decision: "REDACT", value: REDACTED, findings: [...findings] }
    return { decision: "BLOCK", value: BLOCKED, findings: [...findings] }
  }

  private isEmptyValue(value: unknown): boolean {
    if (value === null || value === undefined) return true
    if (value === "") return true
    if (Array.isArray(value)) return value.length === 0
    if (typeof value === "object") return Object.keys(value).length === 0
    return false
  }

  /** Source Authority: the host-provided source id only, never payload content. */
  private resolveSource(sourceId: string | undefined): ResolvedSource | undefined {
    if (!sourceId) return undefined
    const config = this.config.sensitiveSources[sourceId]
    if (!config) return undefined
    return { key: sourceId, config }
  }

  private buildRules(source: ResolvedSource | undefined): ScanRules {
    const pathRules: PathRule[] = Object.entries(this.config.pathRules).map(([pattern, decision]) =>
      makePathRule(pattern, decision),
    )
    const sensitivePaths: PathRule[] = source?.config.sensitivePaths
      ? source.config.sensitivePaths.map((pattern) => makePathRule(pattern, "REDACT"))
      : []

    // Source-specific sensitive fields/columns gap-fill behind explicit rules.
    const sensitiveFields = new Set<string>((source?.config.sensitiveFields ?? []).map((name) => name.toLowerCase()))
    const sensitiveColumns = new Set<string>((source?.config.sensitiveColumns ?? []).map((name) => name.toLowerCase()))

    const contentRules: ConfiguredRule[] = []
    for (const [name, item] of Object.entries(this.config.customPatterns)) {
      const compiled = compilePattern(item.pattern)
      if (compiled) {
        contentRules.push({ id: `custom:${name}`, category: item.category, pattern: compiled })
      }
    }

    return {
      fieldRules: lowerCaseKeys(this.config.fieldRules),
      pathRules,
      columnRules: lowerCaseKeys(this.config.columnRules),
      contentRules,
      sensitiveFields,
      sensitivePaths,
      sensitiveColumns,
    }
  }

  private makeInspectContext(rules: ScanRules, formatExplicit: boolean): InspectContext {
    return {
      maxBytes: this.config.limits.maxBytes,
      maxDepth: this.config.limits.maxDepth,
      deadline: Date.now() + this.config.limits.maxDurationMs,
      formatExplicit,
      rules,
      observed: new Set<string>(),
      detections: [],
      bytesUsed: 0,
    }
  }
}

function inspectionsDetections(detections: readonly Detection[], failureReason: string): Detection[] {
  return detections.length > 0
    ? [...detections]
    : [{ category: "inspection-failure", ruleId: `failure:${failureReason}` }]
}

function lowerCaseKeys(record: Readonly<Record<string, Decision>>): Readonly<Record<string, Decision>> {
  const out: Record<string, Decision> = {}
  for (const [key, value] of Object.entries(record)) {
    out[key.toLowerCase()] = value
  }
  return out
}
