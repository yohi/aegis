import type { Inspection } from "../types"
import { fieldRuleForKey } from "../scanners/patterns"
import { REDACTED } from "./format"

export interface TableInspectOptions {
  readonly delimiter: "," | "|"
}

export function inspectTable(input: string, options: TableInspectOptions): Inspection<string> {
  const delimiter = options.delimiter
  const lines = input.split(/\r?\n/)
  if (lines.length === 0) {
    return { decision: "ALLOW", value: input, findings: 0, boundary: "tool" }
  }

  const headerLine = lines[0] ?? ""
  const headers = headerLine.split(delimiter).map((cell) => cell.trim().replace(/^["']|["']$/g, ""))
  const sensitiveIndexes: number[] = []
  for (let i = 0; i < headers.length; i++) {
    if (fieldRuleForKey(headers[i])) sensitiveIndexes.push(i)
  }

  if (sensitiveIndexes.length === 0) {
    return { decision: "ALLOW", value: input, findings: 0, boundary: "tool" }
  }

  let findings = 0
  const output: string[] = [headerLine]
  for (let rowIndex = 1; rowIndex < lines.length; rowIndex++) {
    const line = lines[rowIndex]
    if (!line.trim()) {
      output.push(line)
      continue
    }
    const cells = line.split(delimiter)
    for (const index of sensitiveIndexes) {
      if (cells[index]?.trim()) {
        cells[index] = REDACTED
        findings++
      }
    }
    output.push(cells.join(delimiter))
  }

  return {
    decision: findings > 0 ? "REDACT" : "ALLOW",
    value: output.join("\n"),
    findings,
    boundary: "tool",
  }
}
