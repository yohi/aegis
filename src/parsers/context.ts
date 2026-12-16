import type { Boundary, Decision, Detection, Inspection } from "../types"
import { CONTENT_RULES } from "../scanners/patterns"
import { REDACTED, BLOCKED } from "./format"

/**
 * Shared inspection context used by every parser.
 *
 * Carries the configured rules (F-003), the resource budget (F-002/F-003 limits),
 * and mutable collectors for observed field/column names (F-001) and detections.
 */
export interface PathRule {
  readonly segments: readonly string[]
  readonly decision: Decision
}

export interface ConfiguredRule {
  readonly id: string
  readonly category: string
  readonly pattern: RegExp
}

export interface ScanRules {
  /** Key: lowercased field name. Value: explicit decision; ALLOW suppresses name-based defaults. */
  readonly fieldRules: Readonly<Record<string, Decision>>
  readonly pathRules: readonly PathRule[]
  /** Key: lowercased column name. Value: explicit decision; ALLOW suppresses name-based defaults. */
  readonly columnRules: Readonly<Record<string, Decision>>
  /** Custom patterns, compiled with the global flag (content scanning always applies). */
  readonly contentRules: readonly ConfiguredRule[]
  /** Gap-filled REDACT decisions from the source definition. */
  readonly sensitiveFields: ReadonlySet<string>
  readonly sensitivePaths: readonly PathRule[]
  readonly sensitiveColumns: ReadonlySet<string>
}

export interface InspectContext {
  readonly maxBytes: number
  readonly maxWorkBytes: number
  readonly maxDepth: number
  /** Monotonic wall-clock deadline; exceeding it fails closed. */
  readonly deadline: number
  /** True when the caller named the format explicitly (content type, API contract). */
  readonly formatExplicit: boolean
  readonly rules: ScanRules
  /** Collector for lowercased field/column names observed in the actual input (F-001). */
  readonly observed: Set<string>
  /** Collector for detection metadata (capped). */
  readonly detections: Detection[]
  /** Cumulative UTF-8 input/leaf/key bytes plus traversal units; not wire size. */
  bytesUsed: number
}

export class InspectionBlocked extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = "InspectionBlocked"
  }
}

export function makePathRule(pattern: string, decision: Decision): PathRule {
  // Array elements share the path of their containing field, so no index segments
  // appear in paths; "*" matches exactly one segment, "**" one or more.
  return { segments: pattern.split("."), decision }
}

export function matchPath(segments: readonly string[], pattern: readonly string[]): boolean {
  let s = 0
  for (let p = 0; p < pattern.length; p++) {
    const seg = pattern[p]
    if (seg === "**") {
      return p === pattern.length - 1 && s < segments.length
    }
    if (s >= segments.length) return false
    if (seg !== "*" && seg.toLowerCase() !== segments[s].toLowerCase()) return false
    s++
  }
  return s === segments.length
}

const DETECTION_CAP = 8

export function recordDetection(ctx: InspectContext, detection: Detection) {
  if (ctx.detections.length < DETECTION_CAP) ctx.detections.push(detection)
}

/**
 * Strongest decision among path-level rules. Path rules are the most specific
 * layer: their decision (including ALLOW) wins over field-name rules.
 */
export function pathDecision(
  pathSegments: readonly string[],
  ctx: InspectContext,
): Decision | undefined {
  let decision: Decision | undefined
  for (const rule of [...ctx.rules.pathRules, ...ctx.rules.sensitivePaths]) {
    if (!matchPath(pathSegments, rule.segments)) continue
    if (rule.decision === "BLOCK") return "BLOCK"
    if (rule.decision === "REDACT") decision = "REDACT"
    else if (decision === undefined) decision = "ALLOW"
  }
  return decision
}

/**
 * Field-name-level decision. Configured fieldRules are authoritative for the
 * exact field name; sensitiveFields gap-fill; ALLOW suppresses name-based
 * defaults. Content scanning is never suppressed by these rules.
 */
export function fieldRuleDecision(key: string, ctx: InspectContext): Decision | undefined {
  const lc = key.toLowerCase()
  const configured = ctx.rules.fieldRules[lc]
  if (configured !== undefined) return configured
  if (ctx.rules.sensitiveFields.has(lc)) return "REDACT"
  return undefined
}

/** Column-name-level decision for table parsers. */
export function columnRuleDecision(header: string, ctx: InspectContext): Decision | undefined {
  const lc = header.toLowerCase()
  const configured = ctx.rules.columnRules[lc]
  if (configured !== undefined) return configured
  if (ctx.rules.sensitiveColumns.has(lc)) return "REDACT"
  return undefined
}

export function observe(ctx: InspectContext, name: string) {
  ctx.observed.add(name.toLowerCase())
}

export function accountWork(ctx: InspectContext, units: number) {
  ctx.bytesUsed += units
  if (ctx.bytesUsed > ctx.maxWorkBytes) {
    throw new InspectionBlocked("work_budget_exceeded")
  }
}

export function accountBytes(ctx: InspectContext, text: string) {
  // UTF-8 bytes cannot be fewer than UTF-16 code units; reject obviously
  // over-budget strings before allocating an encoded copy.
  if (text.length > ctx.maxWorkBytes - ctx.bytesUsed) throw new InspectionBlocked("work_budget_exceeded")
  accountWork(ctx, new TextEncoder().encode(text).byteLength)
}

export function accountInput(ctx: InspectContext, text: string) {
  if (text.length > ctx.maxBytes) throw new InspectionBlocked("size_limit_exceeded")
  const bytes = new TextEncoder().encode(text).byteLength
  if (bytes > ctx.maxBytes) throw new InspectionBlocked("size_limit_exceeded")
  accountWork(ctx, bytes)
}

export function checkDeadline(ctx: InspectContext) {
  if (performance.now() > ctx.deadline) {
    throw new InspectionBlocked("inspection_deadline_exceeded")
  }
}

export interface ContentScanResult {
  readonly value: string
  readonly findings: number
}

/**
 * Scans a string value with built-in credential patterns and configured custom
 * patterns, replacing matches in place. This never returns a decision by
 * itself; callers record the findings as REDACT contributions so the original
 * secret is never kept while the value is only flagged (F-003).
 */
export function scanContent(text: string, ctx: InspectContext): ContentScanResult {
  checkDeadline(ctx)
  let out = text
  let findings = 0
  for (const rule of CONTENT_RULES) {
    checkDeadline(ctx)
    out = out.replace(rule.pattern, (match) => {
      findings++
      recordDetection(ctx, { category: rule.category, ruleId: rule.id })
      return rule.category === "email" || rule.category === "synthetic-canary"
        ? REDACTED
        : `${rule.category}=${REDACTED}`
    })
  }
  for (const rule of ctx.rules.contentRules) {
    checkDeadline(ctx)
    out = out.replace(rule.pattern, () => {
      findings++
      recordDetection(ctx, { category: rule.category, ruleId: rule.id })
      return REDACTED
    })
  }
  checkDeadline(ctx)
  return { value: out, findings }
}

export function blockedInspection(boundary: Boundary): Inspection<unknown> {
  return { decision: "BLOCK", value: BLOCKED, findings: 0, boundary }
}
