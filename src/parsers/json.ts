import type { Inspection } from "../types"
import { fieldRuleForKey } from "../scanners/patterns"
import { REDACTED, BLOCKED } from "./markers"
import { detectFormat } from "./detect"
import { inspectTableCells } from "./table"
import { inspectShellText } from "./text"
import {
  fieldRuleDecision,
  pathDecision,
  observe,
  scanContent,
  accountBytes,
  accountWork,
  checkDeadline,
  recordDetection,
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
  try {
    const seen = new WeakSet<object>()
    const result = walkJson(value, undefined, [], 0, findings, ctx, seen)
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
      return {
        decision: "BLOCK",
        value: BLOCKED,
        findings: 0,
        boundary: "tool",
        observedNames: [...ctx.observed],
        failureReason: error.message,
      }
    }
    throw error
  }
}

function walkJson(
  value: unknown,
  key: string | undefined,
  path: string[],
  depth: number,
  findings: { count: number },
  ctx: InspectContext,
  seen: WeakSet<object>,
): unknown {
  if (depth > ctx.maxDepth) throw new InspectionBlocked("max_depth_exceeded")
  checkDeadline(ctx)
  accountWork(ctx, 16)

  if (key !== undefined) {
    const decision = surfaceDecision(key, path, ctx)
    if (decision === "BLOCK") throw new InspectionBlocked(`field_rule_block:${key}`)
    if (decision === "REDACT" && value !== null && value !== undefined && value !== "") {
      findings.count++
      recordDetection(ctx, { category: "field-rule", ruleId: `field:${key}` })
      return REDACTED
    }
  }

  if (typeof value === "string") return inspectStringLeaf(value, depth, findings, ctx)

  if (Array.isArray(value)) {
    if (value.length === 0) return value
    if (seen.has(value)) throw new InspectionBlocked("cycle_detected")
    seen.add(value)
    const out: unknown[] = []
    for (const item of value) {
      out.push(walkJson(item, key, path, depth + 1, findings, ctx, seen))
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
      out[name] = walkJson(item, name, [...path, name], depth + 1, findings, ctx, seen)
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
  if (format === "json" || format === "mcp") {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      // Heuristically detected JSON that does not parse is ambiguous: fail closed.
      throw new InspectionBlocked("nested_json_parse_failed")
    }
    return JSON.stringify(walkJsonParsed(parsed, depth, findings, ctx) ?? null)
  }
  if (format === "jsonl") {
    const lines = text.split(/\r?\n/)
    const output: string[] = []
    for (const line of lines) {
      checkDeadline(ctx)
      if (!line.trim()) {
        output.push(line)
        continue
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        throw new InspectionBlocked("nested_jsonl_parse_failed")
      }
      output.push(JSON.stringify(walkJsonParsed(parsed, depth, findings, ctx) ?? null))
    }
    return output.join("\n")
  }
  if (format === "csv" || format === "sql-table") {
    return inspectTableCells(text, format === "csv" ? "," : "|", ctx, findings)
  }
  return inspectShellText(text, ctx, findings)
}

function walkJsonParsed(parsed: unknown, depth: number, findings: { count: number }, ctx: InspectContext): unknown {
  const nested = new WeakSet<object>()
  return walkJson(parsed, undefined, [], depth + 1, findings, ctx, nested)
}
