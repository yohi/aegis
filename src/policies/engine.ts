import type { AegisConfig, SensitiveSourceConfig } from "../config/schema"
import type { Boundary, Decision, DecisionResult, Detection, InspectionObservation, InspectionReason, ParserDiagnostic, ParserEvidence } from "../types"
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
  readonly limits: AegisConfig["limits"]

  constructor(private readonly config: AegisConfig) {
    this.limits = config.limits
  }

  /** Inspects a raw text payload (HTTP boundary and other text bodies). */
  evaluate(payload: string, evalCtx: EvaluationContext = {}): DecisionResult {
    if (!this.config.enabled) return observedSkip(payload)

    if (payload === "" || (payload.trim() === "" && evalCtx.format !== "json" && evalCtx.format !== "jsonl" && evalCtx.format !== "mcp")) {
      return observedSkip(payload)
    }

    const source = this.resolveSource(evalCtx.sourceId)

    if (source && source.config.type === "unknown" && evalCtx.format === undefined) {
      return withObservation(
        this.failDecision(source, [{ category: "policy", ruleId: "unknown-source" }], "UNKNOWN_SOURCE", true),
        { status: "failed", evaluation: "not_performed" },
      )
    }

    const formatExplicit = evalCtx.format !== undefined && evalCtx.format !== "unknown"
    const format = formatExplicit ? (evalCtx.format as Format) : undefined

    const inspectCtx = this.makeInspectContext(this.buildRules(source), formatExplicit, false, source?.config.type === "database")
    const inspection = inspectPayloadWith(payload, format, inspectCtx, evalCtx.boundary ?? "http")

    const result = this.decide(source, inspection, inspectCtx.detections)
    return withObservation(result, {
      status: result.inspectionFailed ? "failed" : "complete",
      evaluation: "performed",
    })
  }

  /** Inspects a structured value, preserving its shape (tool result surfaces). */
  evaluateValue(value: unknown, evalCtx: EvaluationContext = {}): DecisionResult {
    if (!this.config.enabled) return observedSkip(value)

    const source = this.resolveSource(evalCtx.sourceId)

    if (this.isEmptyValue(value)) {
      if (source && source.config.type === "database") {
        // Nothing observable in an empty payload; nothing to protect.
        return observedSkip(value)
      }
      return observedSkip(value)
    }

    const inspectCtx = this.makeInspectContext(this.buildRules(source), false, true, source?.config.type === "database")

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

    const result = this.decide(source, inspection, inspectCtx.detections)
    return withObservation(result, {
      status: result.inspectionFailed ? "failed" : "complete",
      evaluation: "performed",
    })
  }

  private decide(
    source: ResolvedSource | undefined,
    inspection: {
      decision: Decision
      value: unknown
      findings: number
      observedNames?: readonly string[]
      failureReason?: string
      parserDiagnostic?: ParserDiagnostic
      parserEvidence?: ParserEvidence
      location?: DecisionResult["location"]
    },
    detections: readonly Detection[],
  ): DecisionResult {
    // 1. Inspection failures fail closed (database sources always BLOCK here:
    //    their allowlist cannot be verified on uninspectable input).
    if (inspection.failureReason !== undefined && inspection.decision === "BLOCK") {
      const policyBlock = isPolicyBlock(inspection.failureReason)
      const result = this.failDecision(
        source,
        inspectionsDetections(detections, inspection.failureReason),
        reasonFor(inspection.failureReason),
        !policyBlock,
      )
      return {
        ...result,
        ...(inspection.parserDiagnostic ? { parserDiagnostic: inspection.parserDiagnostic } : {}),
        ...(inspection.parserDiagnostic && inspection.parserEvidence ? { parserEvidence: inspection.parserEvidence } : {}),
        ...(inspection.location ? { location: inspection.location } : {}),
      }
    }

    // 2. Database allowlist enforcement on the fields actually observed.
    const violation = this.databaseAllowlistViolation(source, inspection.observedNames ?? [])
    if (violation) {
      return {
        decision: "BLOCK",
        value: BLOCKED,
        findings: [{ category: "allowlist", ruleId: violation }],
        reason: "DATABASE_ALLOWLIST",
        inspectionFailed: false,
      }
    }

    // 3. Inspection outcome: rules were applied and matched content was removed.
    if (inspection.decision === "BLOCK") {
      return { decision: "BLOCK", value: BLOCKED, findings: detections.length > 0 ? [...detections] : [{ category: "policy", ruleId: "structured-block" }], reason: "POLICY_BLOCK", inspectionFailed: false }
    }
    if (inspection.decision === "REDACT") {
      return { decision: "REDACT", value: inspection.value, findings: detections.length > 0 ? [...detections] : [{ category: "secret", ruleId: "policy-engine" }], inspectionFailed: false }
    }
    return { decision: "ALLOW", value: inspection.value, findings: [], inspectionFailed: false }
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

  private failDecision(
    source: ResolvedSource | undefined,
    findings: readonly Detection[],
    reason: InspectionReason,
    inspectionFailed: boolean,
  ): DecisionResult {
    // Failure decisions deliberately exclude ALLOW: a validated config can
    // only choose REDACT or BLOCK, so inspection failures never fail open.
    const fail = source?.config.type === "database" ? "BLOCK" : this.config.failure.defaultDecision
    if (fail === "REDACT") return { decision: "REDACT", value: REDACTED, findings: [...findings], reason, inspectionFailed }
    return { decision: "BLOCK", value: BLOCKED, findings: [...findings], reason, inspectionFailed }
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

  private makeInspectContext(rules: ScanRules, formatExplicit: boolean, structured = false, databaseSource = false): InspectContext {
    return {
      maxBytes: this.config.limits.maxBytes,
      // Structured tool surfaces have no wire length; keep their cumulative
      // budget no larger than maxBytes. HTTP uses the separate work budget.
      maxWorkBytes: structured ? Math.min(this.limits.maxBytes, this.limits.maxWorkBytes) : this.limits.maxWorkBytes,
      maxDepth: this.config.limits.maxDepth,
      deadline: performance.now() + this.config.limits.maxDurationMs,
      formatExplicit,
      databaseSource,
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
    : [{
        category: isPolicyBlock(failureReason) ? "policy" : "inspection-failure",
        ruleId: `${isPolicyBlock(failureReason) ? "policy" : "failure"}:${failureReason}`,
      }]
}

function isPolicyBlock(reason: string): boolean {
  return reason.startsWith("field_rule_block:") || reason.startsWith("column_rule_block:")
}

function lowerCaseKeys(record: Readonly<Record<string, Decision>>): Readonly<Record<string, Decision>> {
  const out: Record<string, Decision> = {}
  for (const [key, value] of Object.entries(record)) {
    out[key.toLowerCase()] = value
  }
  return out
}

function observedSkip(value: unknown): DecisionResult {
  return withObservation(
    { decision: "ALLOW", value, findings: [], inspectionFailed: false },
    { status: "not_inspected", evaluation: "not_performed" },
  )
}

function withObservation(result: DecisionResult, observation: InspectionObservation): DecisionResult {
  return { ...result, inspectionObservation: observation }
}

function reasonFor(reason: string): InspectionReason {
  switch (reason) {
    case "size_limit_exceeded": return "INPUT_SIZE_LIMIT"
    case "work_budget_exceeded": return "WORK_BUDGET_LIMIT"
    case "max_depth_exceeded": return "DEPTH_LIMIT"
    case "inspection_deadline_exceeded": return "DEADLINE"
    case "json_parse_failed": return "HTTP_JSON_PARSE_FAILED"
    case "jsonl_parse_failed": return "HTTP_JSONL_PARSE_FAILED"
    case "nested_json_parse_failed": return "NESTED_JSON_PARSE_FAILED"
    case "nested_jsonl_parse_failed": return "NESTED_JSONL_PARSE_FAILED"
    case "ambiguous_mixed_fields": return "AMBIGUOUS_STRUCTURED_TEXT"
    case "database_mixed_content_unverifiable": return "DATABASE_ALLOWLIST"
    case "invalid_table_quoting":
    case "unnamed_table_columns":
    case "duplicate_table_headers":
    case "table_column_count_mismatch": return "TABLE_PARSE_FAILED"
    default:
      if (reason.startsWith("field_rule_block:") || reason.startsWith("column_rule_block:")) return "POLICY_BLOCK"
      return "INTERNAL_ERROR"
  }
}
