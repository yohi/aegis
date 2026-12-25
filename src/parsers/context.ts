import type { Boundary, Decision, Detection, Inspection, ParserDiagnostic, ParserEvidence } from "../types"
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

/** Text of a string value or member name inside a strict fragment. */
export interface EmbeddedText {
  readonly original: string
  /** A string value after content scanning; undefined for a member name. */
  readonly inspected?: string
  /** True when the JSON source that contains a name has character escapes. */
  readonly escaped?: boolean
}

export interface InspectContext {
  readonly maxBytes: number
  readonly maxWorkBytes: number
  readonly maxDepth: number
  /** Monotonic wall-clock deadline; exceeding it fails closed. */
  readonly deadline: number
  /** True when the caller named the format explicitly (content type, API contract). */
  readonly formatExplicit: boolean
  /** Authoritative database sources must not infer allowlist proof from mixed prose. */
  readonly databaseSource: boolean
  readonly rules: ScanRules
  /** Collector for lowercased field/column names observed in the actual input (F-001). */
  readonly observed: Set<string>
  /** Collector for detection metadata (capped). */
  readonly detections: Detection[]
  /** Cumulative UTF-8 input/leaf/key bytes plus traversal units; not wire size. */
  bytesUsed: number
  /** True when the input is an HTTP request body, so tool call positions are known. */
  requestEnvelope?: boolean
  /** True only while the walk is inside the arguments of a tool call. */
  toolArguments?: boolean
  /** True while inspecting a value that a path rule then drops as a whole. */
  discardedValue?: boolean
  /** Collector for strings and names, set only while mixed text inspects a fragment. */
  embeddedText?: EmbeddedText[]
}

export class InspectionBlocked extends Error {
  readonly parserDiagnostic?: ParserDiagnostic
  readonly parserEvidence?: ParserEvidence

  constructor(reason: string, parserDiagnostic?: ParserDiagnostic, parserEvidence?: ParserEvidence) {
    super(reason)
    this.name = "InspectionBlocked"
    this.parserDiagnostic = parserDiagnostic
    this.parserEvidence = parserEvidence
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
  if (!Number.isSafeInteger(units) || units < 0 || units > ctx.maxWorkBytes - ctx.bytesUsed) {
    throw new InspectionBlocked("work_budget_exceeded")
  }
  ctx.bytesUsed += units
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
    const replacement = rule.category === "email" || rule.category === "synthetic-canary"
      ? REDACTED
      : `${rule.category}=${REDACTED}`
    out = replaceWithBudget(out, rule.pattern, () => replacement, ctx, () => {
      findings++
      recordDetection(ctx, { category: rule.category, ruleId: rule.id })
    })
  }
  for (const rule of ctx.rules.contentRules) {
    checkDeadline(ctx)
    out = replaceWithBudget(out, rule.pattern, () => REDACTED, ctx, () => {
      findings++
      recordDetection(ctx, { category: rule.category, ruleId: rule.id })
    })
  }
  checkDeadline(ctx)
  return { value: out, findings }
}

/**
 * Computes the exact UTF-8 size of the result before String.replace can
 * allocate it. Each generated stage is charged to the shared work budget,
 * including intermediate results from successive patterns.
 */
export function replaceWithBudget(
  text: string,
  pattern: RegExp,
  replacement: (match: string, captures: readonly string[]) => string,
  ctx: InspectContext,
  onMatch?: () => void,
): string {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`
  const matcher = new RegExp(pattern.source, flags)
  let cursor = 0
  let outputBytes = 0
  const inputBytes = utf8ByteLength(text)
  const maxOutputBytes = inputBytes + (ctx.maxWorkBytes - ctx.bytesUsed)
  let matched = false
  let captureCount = 0
  let match: RegExpExecArray | null
  while ((match = matcher.exec(text)) !== null) {
    if ((match.index & 1023) === 0) checkDeadline(ctx)
    matched = true
    captureCount = match.length - 1
    outputBytes = addOutputBytes(outputBytes, utf8ByteLength(text, cursor, match.index), maxOutputBytes)
    const replacementText = replacement(match[0], match.slice(1))
    outputBytes = addOutputBytes(outputBytes,
      utf8ByteLength(replacementText, 0, replacementText.length), maxOutputBytes)
    cursor = match.index + match[0].length
    if (match[0].length === 0) {
      matcher.lastIndex = advanceStringIndex(text, matcher.lastIndex, matcher.unicode)
    }
  }
  if (!matched) return text
  outputBytes = addOutputBytes(outputBytes, utf8ByteLength(text, cursor, text.length), maxOutputBytes)
  if (outputBytes > inputBytes) accountWork(ctx, outputBytes - inputBytes)

  matcher.lastIndex = 0
  return text.replace(matcher, (fullMatch, ...args: (string | number | Record<string, string>)[]) => {
    onMatch?.()
    const captures = args.slice(0, captureCount) as string[]
    return replacement(fullMatch, captures)
  })
}

function addOutputBytes(current: number, added: number, maxOutputBytes: number): number {
  if (!Number.isSafeInteger(added) || added < 0 || current > maxOutputBytes || added > maxOutputBytes - current) {
    throw new InspectionBlocked("work_budget_exceeded")
  }
  return current + added
}

export function utf8ByteLength(text: string, start = 0, end = text.length): number {
  let bytes = 0
  for (let index = start; index < end; index++) {
    const code = text.charCodeAt(index)
    if (code <= 0x7f) bytes++
    else if (code <= 0x7ff) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < end) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index++
      } else bytes += 3
    } else bytes += 3
  }
  return bytes
}

function advanceStringIndex(text: string, index: number, unicode: boolean): number {
  if (!unicode || index + 1 >= text.length) return index + 1
  const first = text.charCodeAt(index)
  const second = text.charCodeAt(index + 1)
  return first >= 0xd800 && first <= 0xdbff && second >= 0xdc00 && second <= 0xdfff
    ? index + 2
    : index + 1
}

export function blockedInspection(boundary: Boundary): Inspection<unknown> {
  return { decision: "BLOCK", value: BLOCKED, findings: 0, boundary }
}
