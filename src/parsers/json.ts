import type { Inspection, ParserEvidence } from "../types"
import { CONTENT_RULES, fieldRuleForKey } from "../scanners/patterns"
import { REDACTED, BLOCKED } from "./markers"
import { detectFormat, isBracketedText } from "./detect"
import { describeLocation, type SafeLocation, type Trail, isToolArguments } from "./location"
import { hasSensitiveEmbeddedField, inspectMixedText, type StructuredFormat } from "./mixed"
import { inspectTableCells, hasSensitiveColumnName } from "./table"
import {
  fieldRuleDecision,
  pathDecision,
  observe,
  scanContent,
  accountBytes,
  accountWork,
  checkDeadline,
  recordDetection,
  utf8ByteLength,
  InspectionBlocked,
  type InspectContext,
} from "./context"

/**
 * Inspects an already-parsed JSON value (or any structured value).
 *
 * The walk enforces depth / deadline / size budgets with cycle detection and
 * fails closed on any uninspectable input. Field decisions: path rules are the
 * most specific layer, then configured fieldRules, then sensitiveFields, then
 * built-in sensitive field names. Content patterns are always applied to
 * string values, including nested structured text (F-004).
 */
export function inspectJson(value: unknown, ctx: InspectContext): Inspection {
  const findings = { count: 0 }
  // Left at the failing value when the walk throws.
  const trail: Trail = []
  try {
    const seen = new WeakSet<object>()
    const result = walkJson(value, undefined, [], 0, findings, ctx, seen, trail)
    checkDeadline(ctx)
    return {
      decision: findings.count > 0 ? "REDACT" : "ALLOW",
      value: result,
      findings: findings.count,
      boundary: "tool",
      observedNames: [...ctx.observed],
    }
  } catch (error) {
    if (error instanceof InspectionBlocked) {
      const location = locate(value, trail, error.message, ctx)
      return {
        decision: "BLOCK",
        value: BLOCKED,
        findings: 0,
        boundary: "tool",
        observedNames: [...ctx.observed],
        failureReason: error.message,
        ...(error.parserDiagnostic ? { parserDiagnostic: error.parserDiagnostic } : {}),
        ...(error.parserEvidence ? { parserEvidence: error.parserEvidence } : {}),
        ...(location ? { location } : {}),
      }
    }
    throw error
  }
}

/** Running out of a budget says nothing about the value being read at the time. */
const UNLOCATED = new Set([
  "size_limit_exceeded", "work_budget_exceeded", "inspection_deadline_exceeded", "cycle_detected",
  "max_depth_exceeded",
])

function locate(root: unknown, trail: Trail, reason: string, ctx: InspectContext): SafeLocation | undefined {
  if (UNLOCATED.has(reason)) return undefined
  try {
    return describeLocation(root, trail, (name, keys) => !isProtectedAt(keys, ctx) &&
      [...CONTENT_RULES, ...ctx.rules.contentRules].every((rule) => name.search(rule.pattern) < 0))
  } catch {
    return undefined
  }
}

/**
 * True when a field or path rule redacts or blocks the value at these keys, or
 * anything above it. The walk matches a path that repeats its last key, so both
 * that form and the plain path count: a diagnostic may only withhold more.
 */
function isProtectedAt(keys: readonly string[], ctx: InspectContext): boolean {
  return keys.some((key, index) => {
    const parents = keys.slice(0, index)
    return [parents, [...parents, key]].some((path) => {
      const decision = surfaceDecision(key, path, ctx)
      return decision === "BLOCK" || decision === "REDACT"
    })
  })
}

function walkJson(
  value: unknown,
  key: string | undefined,
  path: string[],
  depth: number,
  findings: { count: number },
  ctx: InspectContext,
  seen: WeakSet<object>,
  trail?: Trail,
): unknown {
  if (depth > ctx.maxDepth) throw new InspectionBlocked("max_depth_exceeded")
  checkDeadline(ctx)
  accountWork(ctx, 16)

  if (key !== undefined) {
    const decision = surfaceDecision(key, path, ctx)
    // `path` already ends with `key`: this is the path as documented.
    const documented = pathDecision(path, ctx)
    const repeated = pathDecision([...path, key], ctx)
    if (decision === "BLOCK" || documented === "BLOCK") throw new InspectionBlocked(`field_rule_block:${key}`)
    if (value !== null && value !== undefined && value !== "") {
      if (documented === "REDACT" || repeated === "REDACT") {
        // Inspect first, so that rules below, parse failures and allowlist
        // names still apply. Then drop the whole value as one finding.
        const count = findings.count
        const recorded = ctx.detections.length
        const enclosing = ctx.discardedValue
        ctx.discardedValue = true
        walkContent(value, key, path, depth, findings, ctx, seen, trail)
        ctx.discardedValue = enclosing
        findings.count = count
        ctx.detections.length = recorded
        return redactField(key, findings, ctx)
      }
      if (decision === "REDACT") return redactField(key, findings, ctx)
    }
  }

  return walkContent(value, key, path, depth, findings, ctx, seen, trail)
}

function redactField(key: string, findings: { count: number }, ctx: InspectContext): string {
  findings.count++
  recordDetection(ctx, { category: "field-rule", ruleId: `field:${key}` })
  return REDACTED
}

/** Inspects what a value holds, once the rules for its own name have passed. */
function walkContent(
  value: unknown,
  key: string | undefined,
  path: string[],
  depth: number,
  findings: { count: number },
  ctx: InspectContext,
  seen: WeakSet<object>,
  trail?: Trail,
): unknown {
  if (typeof value === "string") return inspectStringLeaf(value, depth, findings, ctx)

  if (Array.isArray(value)) {
    if (value.length === 0) return value
    if (seen.has(value)) throw new InspectionBlocked("cycle_detected")
    seen.add(value)
    const out: unknown[] = []
    for (const [index, item] of value.entries()) {
      trail?.push(index)
      out.push(walkJson(item, key, path, depth + 1, findings, ctx, seen, trail))
      trail?.pop()
    }
    seen.delete(value)
    return out
  }

  if (value && typeof value === "object") {
    if (seen.has(value)) throw new InspectionBlocked("cycle_detected")
    seen.add(value)
    const out: Record<string, unknown> = {}
    for (const [name, item] of Object.entries(value)) {
      accountBytes(ctx, name)
      observe(ctx, name)
      // A redacted value leaves its name in the output, so keep every name.
      if (ctx.embeddedText && /[:=]/.test(name)) ctx.embeddedText.push({ original: name })
      // Only the outermost walk of a request has a trail, so look-alike
      // shapes inside strings or parsed text cannot claim a call position.
      const enclosing = ctx.toolArguments
      if (ctx.requestEnvelope && trail && isToolArguments(trail, value, name)) ctx.toolArguments = true
      trail?.push(name)
      out[name] = walkJson(item, name, [...path, name], depth + 1, findings, ctx, seen, trail)
      trail?.pop()
      ctx.toolArguments = enclosing
    }
    seen.delete(value)
    return out
  }

  return value
}

/**
 * Decision for a named surface, combining path-level and field-name-level
 * rules deterministically: BLOCK wins over REDACT, REDACT over ALLOW. Both
 * layers contribute, so a configured BLOCK cannot be weakened by a default
 * REDACT elsewhere, and built-in sensitive names apply only when no explicit
 * rule decided the field.
 *
 * Path rules are matched here with the last key repeated, the only form that
 * took effect before #44. It is kept so that nothing loses protection, and it
 * stays the only form in which a path ALLOW applies. The documented path can
 * only add BLOCK or REDACT; the caller applies it.
 */
function surfaceDecision(key: string, path: string[], ctx: InspectContext): "ALLOW" | "REDACT" | "BLOCK" | undefined {
  const fromPath = pathDecision([...path, key], ctx)
  const fromField = fieldRuleDecision(key, ctx)
  if (fromPath === "BLOCK" || fromField === "BLOCK") return "BLOCK"
  if (fromPath === "REDACT" || fromField === "REDACT") return "REDACT"
  if (fromPath === "ALLOW" || fromField === "ALLOW") return "ALLOW"
  return fieldRuleForKey(key) ? "REDACT" : undefined
}

/**
 * A string leaf may itself carry structured content (JSON, JSONL, CSV, SQL
 * table, shell output, plain text). Route it to the matching inspection and
 * replace it with the inspected text so the surrounding JSON structure is
 * preserved (F-004).
 */
function inspectStringLeaf(text: string, depth: number, findings: { count: number }, ctx: InspectContext): string {
  accountBytes(ctx, text)
  checkDeadline(ctx)
  const format = detectFormat(text)
  if (format === "json" || format === "mcp" || format === "jsonl" || format === "csv" || format === "sql-table") {
    if ((format === "csv" || format === "sql-table") && isMistakenTable(text, format === "csv" ? "," : "|", ctx)) {
      return collectEmbedded(text, inspectMixedContent(text, ctx, findings, depth), ctx)
    }
    const inspected = inspectStructuredText(text, format === "mcp" ? "json" : format, depth, findings, ctx)
    // The strings of nested JSON are collected on their own.
    return format === "csv" || format === "sql-table" ? collectEmbedded(text, inspected, ctx) : inspected
  }
  return collectEmbedded(text, inspectMixedContent(text, ctx, findings, depth), ctx)
}

const LAYOUT_FAILURES = new Set([
  "invalid_table_quoting", "unnamed_table_columns", "duplicate_table_headers", "table_column_count_mismatch",
])

/** In tool call arguments, a command with a delimiter on every line looks like a
 * table. It is text when its layout does not parse and no cell names a column
 * that the table inspection protects.
 */
function isMistakenTable(text: string, delimiter: "," | "|", ctx: InspectContext): boolean {
  if (ctx.toolArguments !== true || ctx.databaseSource) return false
  const detections = ctx.detections.length
  try {
    // This pass only asks whether the layout parses, so its findings are dropped.
    inspectTableCells(text, delimiter, ctx, { count: 0 })
    return false
  } catch (error) {
    if (!(error instanceof InspectionBlocked) || !LAYOUT_FAILURES.has(error.message)) throw error
    return !hasSensitiveColumnName(text, delimiter, ctx)
  } finally {
    ctx.detections.length = detections
  }
}

/** Strict parsing proves the string, not the fields its text may describe.
 * Keep the text so the enclosing mixed text can check it if necessary.
 */
function collectEmbedded(text: string, inspected: string, ctx: InspectContext): string {
  if (ctx.embeddedText && /[:=]/.test(text)) ctx.embeddedText.push({ original: text, inspected })
  return inspected
}

/** Inspect actual embedded structures under the same budgets and field rules. */
export function inspectMixedContent(text: string, ctx: InspectContext, findings: { count: number }, depth: number): string {
  // A raw or nested bracketed prose value must not become allowlist proof for
  // an authoritative database source merely because a parser finds a fragment.
  if (ctx.databaseSource && isBracketedText(text)) {
    throw new InspectionBlocked("database_mixed_content_unverifiable")
  }
  return inspectMixedText(text, ctx, findings, depth, (fragment, format, baseOffset, evidence) =>
    inspectStructuredText(fragment, format, depth, findings, ctx, baseOffset, evidence),
  (value) => passesStructuredInspection(value, depth, ctx))
}

/** True when the JSON inspection of an extracted value finds nothing. Failures
 * and explicit BLOCK rules propagate; a finding leaves the strict path to block.
 */
function passesStructuredInspection(value: unknown, depth: number, ctx: InspectContext): boolean {
  const findings = { count: 0 }
  const recorded = ctx.detections.length
  const embedded = ctx.embeddedText ?? []
  const embeddedRecorded = embedded.length
  const outerEmbedded = ctx.embeddedText
  ctx.embeddedText = embedded
  try {
    walkJsonParsed(value, depth, findings, ctx)
  } finally {
    ctx.embeddedText = outerEmbedded
  }
  const sensitiveEmbedded = embedded.slice(embeddedRecorded).some((leaf) => hasSensitiveEmbeddedField(leaf, ctx))
  if (findings.count === 0 && !sensitiveEmbedded) return true
  ctx.detections.length = recorded
  return false
}

function inspectStructuredText(text: string, format: StructuredFormat, depth: number,
  findings: { count: number }, ctx: InspectContext, baseOffset = 0,
  evidence: ParserEvidence = "whole_text"): string {
  if (format === "csv" || format === "sql-table") {
    return inspectTableCells(text, format === "csv" ? "," : "|", ctx, findings)
  }
  const inspectOne = (line: string, reason: string, nestedFormat: "json" | "jsonl", offset: number): string => {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      throw new InspectionBlocked(reason, {
        format: nestedFormat,
        stage: "strict_parse",
        failure: "invalid_json",
        offset: Math.min(offset, baseOffset + text.length),
      }, evidence)
    }
    if (hasDuplicateObjectKeys(line, ctx)) {
      throw new InspectionBlocked(reason, {
        format: nestedFormat,
        stage: "strict_parse",
        failure: "duplicate_keys",
        offset: Math.min(offset, baseOffset + text.length),
      }, evidence)
    }
    const before = findings.count
    const result = walkJsonParsed(parsed, depth, findings, ctx)
    // Preserve the source only after duplicate members are ruled out and the
    // complete parsed value has been walked without any redaction.
    if (before === findings.count) return line
    // Keep surrounding whitespace, including the newline before a closing
    // Markdown fence, when serializing the inspected representation.
    const leading = line.length - line.trimStart().length
    const trailing = line.trimEnd().length
    const output = line.slice(0, leading) + JSON.stringify(result ?? null) + line.slice(trailing)
    accountWork(ctx, Math.max(0, utf8ByteLength(output) - utf8ByteLength(line)))
    return output
  }
  if (format === "json") return inspectOne(text, "nested_json_parse_failed", "json", baseOffset)

  const lines = text.split(/(\r?\n)/)
  let lineOffset = baseOffset
  return lines.map((line, index) => {
    checkDeadline(ctx)
    const offset = lineOffset
    lineOffset += line.length
    return index % 2 || !line.trim() ? line : inspectOne(line, "nested_jsonl_parse_failed", "jsonl", offset)
  }).join("")
}

/** Detect duplicate JSON object members before JSON.parse discards earlier ones. */
function hasDuplicateObjectKeys(text: string, ctx: InspectContext): boolean {
  accountWork(ctx, text.length)
  const containers: Array<{ closing: "}" | "]"; keys?: Set<string> }> = []
  let index = 0
  while (index < text.length) {
    if ((index & 4095) === 0) checkDeadline(ctx)
    const ch = text[index]
    if (ch === '"') {
      const start = index++
      let escaped = false
      while (index < text.length) {
        const current = text[index++]
        if (escaped) escaped = false
        else if (current === "\\") escaped = true
        else if (current === '"') break
      }
      let next = index
      while (/[\t\r\n ]/.test(text[next] ?? "") && next < text.length) next++
      if (text[next] === ":" && containers.at(-1)?.closing === "}") {
        const key = JSON.parse(text.slice(start, index)) as string
        const keys = containers.at(-1)!.keys!
        if (keys.has(key)) return true
        keys.add(key)
      }
      continue
    }
    if (ch === "{") containers.push({ closing: "}", keys: new Set() })
    else if (ch === "[") containers.push({ closing: "]" })
    else if (ch === "}" || ch === "]") containers.pop()
    index++
  }
  return false
}

function walkJsonParsed(parsed: unknown, depth: number, findings: { count: number }, ctx: InspectContext): unknown {
  const nested = new WeakSet<object>()
  return walkJson(parsed, undefined, [], depth + 1, findings, ctx, nested)
}
