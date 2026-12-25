import type { Boundary, Inspection } from "../types"
import { detectFormat, type Format } from "./detect"
import { inspectJson, inspectMixedContent } from "./json"
import { inspectTableCells } from "./table"
import { accountInput, checkDeadline, InspectionBlocked, type InspectContext, type ScanRules } from "./context"
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_WORK_BYTES } from "../config/schema"
import { BLOCKED, REDACTED } from "./markers"

export { detectFormat, REDACTED, BLOCKED }
export type { Format }

export interface InspectOptions {
  readonly maxBytes?: number
  readonly maxWorkBytes?: number
  readonly maxDepth?: number
  readonly maxDurationMs?: number
}

/**
 * Inspects a raw text payload with a prepared context. The context carries the
 * configured rules and budgets; heuristic format detection applies when the
 * caller did not name the format explicitly.
 */
export function inspectPayloadWith(
  input: string,
  format: Format | undefined,
  ctx: InspectContext,
  boundary: Boundary = "http",
): Inspection<string> {
  try {
    accountInput(ctx, input)
    checkDeadline(ctx)
    const target = format ?? detectFormat(input)
    const findings = { count: 0 }
    switch (target) {
      case "json":
      case "mcp": {
        let parsed: unknown
        try {
          parsed = JSON.parse(input)
        } catch {
          // Malformed declared JSON fails closed; heuristic JSON has a strong
          // delimiter signal, so it fails closed as well.
          return { decision: "BLOCK", value: BLOCKED, findings: 0, boundary, failureReason: "json_parse_failed" }
        }
        checkDeadline(ctx)
        ctx.requestEnvelope = boundary === "http"
        const result = inspectJson(parsed, ctx)
        const value = result.decision === "BLOCK" ? BLOCKED : typeof result.value === "string" ? result.value : JSON.stringify(result.value)
        checkDeadline(ctx)
        return { ...result, value, boundary }
      }
      case "jsonl": {
        const lines = input.split(/\r?\n/)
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
            return { decision: "BLOCK", value: BLOCKED, findings: 0, boundary, failureReason: "jsonl_parse_failed" }
          }
          const result = inspectJson(parsed, ctx)
          if (result.decision === "BLOCK") {
            // A path inside one line would not say which line.
            const { location: _line, ...failure } = result
            return { ...failure, value: BLOCKED, boundary, failureReason: result.failureReason }
          }
          output.push(JSON.stringify(result.value))
          findings.count += result.findings
        }
        return {
          decision: findings.count > 0 ? "REDACT" : "ALLOW",
          value: output.join("\n"),
          findings: findings.count,
          boundary,
          observedNames: [...ctx.observed],
        }
      }
      case "csv":
      case "sql-table": {
        const value = inspectTableCells(input, target === "csv" ? "," : "|", ctx, findings)
        return {
          decision: findings.count > 0 ? "REDACT" : "ALLOW",
          value,
          findings: findings.count,
          boundary,
          observedNames: [...ctx.observed],
        }
      }
      case "shell":
      case "text":
      case "unknown": {
        const value = inspectMixedContent(input, ctx, findings, 0)
        return {
          decision: findings.count > 0 ? "REDACT" : "ALLOW",
          value,
          findings: findings.count,
          boundary,
          observedNames: [...ctx.observed],
        }
      }
    }
  } catch (error) {
    if (error instanceof InspectionBlocked) {
      return {
        decision: "BLOCK",
        value: BLOCKED,
        findings: 0,
        boundary,
        observedNames: [...ctx.observed],
        failureReason: error.message,
        ...(error.parserDiagnostic ? { parserDiagnostic: error.parserDiagnostic } : {}),
        ...(error.parserEvidence ? { parserEvidence: error.parserEvidence } : {}),
      }
    }
    // Unhandled parser error: fail closed.
    return {
      decision: "BLOCK",
      value: BLOCKED,
      findings: 0,
      boundary,
      observedNames: [...ctx.observed],
      failureReason: "parser_internal_error",
    }
  }
}

/**
 * Compatibility entry point with self-contained options (no configured rules).
 * The policy engine uses `inspectPayloadWith` with full rules.
 */
export function inspectPayload(
  input: string,
  format?: Format,
  options: InspectOptions = {},
  boundary: Boundary = "http",
): Inspection<string> {
  const ctx = makeDefaultContext({
    maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
    maxWorkBytes: options.maxWorkBytes ?? DEFAULT_MAX_WORK_BYTES,
    maxDepth: options.maxDepth ?? 64,
    maxDurationMs: options.maxDurationMs ?? 5000,
    formatExplicit: format !== undefined,
  })
  return inspectPayloadWith(input, format, ctx, boundary)
}

interface DefaultContextArgs {
  maxBytes: number
  maxWorkBytes: number
  maxDepth: number
  maxDurationMs: number
  formatExplicit: boolean
}

function makeDefaultContext(args: DefaultContextArgs): InspectContext {
  const rules: ScanRules = {
    fieldRules: {},
    pathRules: [],
    columnRules: {},
    contentRules: [],
    sensitiveFields: new Set<string>(),
    sensitivePaths: [],
    sensitiveColumns: new Set<string>(),
  }
  return {
    maxBytes: args.maxBytes,
    maxWorkBytes: args.maxWorkBytes,
    maxDepth: args.maxDepth,
    deadline: performance.now() + args.maxDurationMs,
    formatExplicit: args.formatExplicit,
    databaseSource: false,
    rules,
    observed: new Set<string>(),
    detections: [],
    bytesUsed: 0,
  }
}
