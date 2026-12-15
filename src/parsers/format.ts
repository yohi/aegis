import type { Boundary, Decision, Inspection } from "../types"
import { inspectJson } from "./json"
import { inspectTable } from "./table"
import { inspectText } from "./text"

export type Format = "json" | "jsonl" | "csv" | "sql-table" | "text" | "shell" | "mcp" | "unknown"

export interface InspectOptions {
  readonly maxBytes?: number
  readonly maxDepth?: number
}

const REDACTED = "[AEGIS_REDACTED]"
const BLOCKED = "[AEGIS BLOCKED: inspection failed]"

export function detectFormat(text: string): Format {
  const trimmed = text.trim()
  if (!trimmed) return "text"

  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim())
  const firstLine = lines[0] ?? ""

  if (lines.length > 1 && lines.every((line) => line.trimStart().startsWith("{"))) {
    return "jsonl"
  }

  if (firstLine.startsWith("{")) {
    return "json"
  }

  if (firstLine.startsWith("[")) {
    return "json"
  }

  // MCP structured result: JSON object with a known MCP shape.
  if (firstLine.startsWith("{") && /"content"\s*:\s*\[/.test(trimmed)) {
    try {
      JSON.parse(trimmed)
      return "mcp"
    } catch {
      // fall through
    }
  }

  if (firstLine.includes("|")) return "sql-table"
  if (lines.length >= 2 && firstLine.includes(",")) return "csv"

  if (/\b(stdout|stderr|password|secret|token|api_key)\b/i.test(trimmed) && /=/.test(trimmed)) {
    return "shell"
  }

  return "text"
}

export function inspectPayload(
  input: string,
  format?: Format,
  options: InspectOptions = {},
  boundary: Boundary = "http",
): Inspection<string> {
  const maxBytes = options.maxBytes ?? 256 * 1024
  const maxDepth = options.maxDepth ?? 64

  const bytes = new TextEncoder().encode(input).byteLength
  if (bytes > maxBytes) {
    return { decision: "BLOCK", value: BLOCKED, findings: 0, boundary }
  }

  const target = format ?? detectFormat(input)

  try {
    switch (target) {
      case "json":
      case "mcp": {
        const parsed = JSON.parse(input)
        const result = inspectJson(parsed, { maxDepth })
        const value = result.decision === "BLOCK" ? BLOCKED : JSON.stringify(result.value)
        return { ...result, value, boundary }
      }
      case "jsonl": {
        const lines = input.split(/\r?\n/)
        let findings = 0
        const output: string[] = []
        for (const line of lines) {
          if (!line.trim()) {
            output.push(line)
            continue
          }
          const parsed = JSON.parse(line)
          const result = inspectJson(parsed, { maxDepth })
          if (result.decision === "BLOCK") {
            return { decision: "BLOCK", value: BLOCKED, findings: 0, boundary }
          }
          findings += result.findings
          output.push(JSON.stringify(result.value))
        }
        const value = output.join("\n")
        return { decision: findings > 0 ? "REDACT" : "ALLOW", value, findings, boundary }
      }
      case "csv":
      case "sql-table":
        return { ...inspectTable(input, { delimiter: target === "csv" ? "," : "|" }), boundary }
      case "shell":
      case "text":
        return { ...inspectText(input), boundary }
      case "unknown":
        return { ...inspectText(input), boundary }
    }
  } catch {
    return { decision: "BLOCK", value: BLOCKED, findings: 0, boundary }
  }
}

export { REDACTED, BLOCKED }
