import { fieldRuleForKey } from "../scanners/patterns"
import { REDACTED } from "./markers"
import {
  columnRuleDecision,
  fieldRuleDecision,
  observe,
  scanContent,
  checkDeadline,
  accountWork,
  utf8ByteLength,
  recordDetection,
  InspectionBlocked,
  type InspectContext,
} from "./context"

interface Cell {
  /** Inclusive start offset in the original input. */
  readonly start: number
  /** Exclusive end offset in the original input. */
  readonly end: number
  /** Raw cell text, including any surrounding quotes. */
  readonly raw: string
}

interface ParsedTable {
  readonly header: readonly Cell[]
  readonly rows: readonly Cell[][]
  readonly invalidQuote: boolean
}

/**
 * Quote-aware delimited text parser (RFC 4180 style for CSV; for pipe-delimited
 * SQL tables quotes are ordinary data). Returns offset spans so redaction can
 * replace cells in place without restructuring the rest of the input.
 */
function parseDelimited(input: string, delimiter: string, respectQuotes: boolean, ctx: InspectContext): ParsedTable {
  const rows: Cell[][] = []
  let row: Cell[] = []
  let cellStart = 0
  let inQuotes = false
  let invalidQuote = false

  const endCell = (end: number) => {
    // Bound per-cell bookkeeping even for extremely dense delimiter input.
    accountWork(ctx, 64)
    row.push({ start: cellStart, end, raw: input.slice(cellStart, end) })
  }
  const endRow = () => {
    rows.push(row)
    row = []
  }

  let i = 0
  while (i < input.length) {
    if ((i & 4095) === 0) checkDeadline(ctx)
    const ch = input[i]
    if (inQuotes) {
      if (ch === '"') {
        if (respectQuotes && input[i + 1] === '"') {
          i += 2
          continue
        }
        inQuotes = false
        i++
        continue
      }
      if (i + 1 >= input.length) {
        invalidQuote = true
        break
      }
      i++
      continue
    }
    if (ch === '"' && respectQuotes) {
      if (i === cellStart) {
        inQuotes = true
        i++
        continue
      }
      // A quote inside an unquoted cell makes the column layout ambiguous.
      invalidQuote = true
      i++
      continue
    }
    if (ch === delimiter) {
      endCell(i)
      i++
      cellStart = i
      continue
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") i++
      endCell(i)
      i++
      cellStart = i
      endRow()
      continue
    }
    i++
  }
  if (invalidQuote) {
    return { header: [], rows: [], invalidQuote }
  }
  endCell(input.length)
  endRow()
  return { header: rows[0] ?? [], rows: rows.slice(1), invalidQuote }
}

function headerName(cell: Cell): string {
  return cell.raw.trim().replace(/^"(.*)"$/s, "$1").trim()
}

/** Decision for a column name. Column and field rules both apply: BLOCK wins
 * over REDACT. Built-in sensitive names apply when neither decided and no column
 * rule allows the name; a field ALLOW does not remove their protection.
 */
function tableColumnDecision(name: string, ctx: InspectContext): "REDACT" | "BLOCK" | undefined {
  const column = columnRuleDecision(name, ctx)
  const field = fieldRuleDecision(name, ctx)
  if (column === "BLOCK" || field === "BLOCK") return "BLOCK"
  if (column === "REDACT" || field === "REDACT") return "REDACT"
  return column === undefined && fieldRuleForKey(name) ? "REDACT" : undefined
}

/** True when any cell names a column to protect. A layout that does not parse
 * gives no header row to rely on.
 */
export function hasSensitiveColumnName(text: string, delimiter: "," | "|", ctx: InspectContext): boolean {
  return text.split(/\r\n|\r|\n/).some((line) => {
    checkDeadline(ctx)
    return line.split(delimiter).some((cell) => {
      const name = cell.trim().replace(/^["']+|["']+$/g, "").trim()
      // These characters mark a command or a pattern, not a column label.
      if (name === "" || /[\^\\;&<>]/.test(name)) return false
      return tableColumnDecision(name, ctx) !== undefined
    })
  })
}

/** A header cell in prose is one word, or a name that a rule configures. */
function isColumnLabel(name: string, ctx: InspectContext): boolean {
  return /^[\p{L}\p{N}_.-]{1,64}$/u.test(name) ||
    columnRuleDecision(name, ctx) !== undefined || fieldRuleDecision(name, ctx) !== undefined
}

function cellCount(line: string, delimiter: "," | "|"): number {
  // A delimiter inside quotes is data.
  return (delimiter === "," ? line.replace(/"[^"]*"/g, "") : line).split(delimiter).length
}

/** The delimiter of a table that starts at this header line. The header must
 * name a column to protect, and the next line must have as many cells.
 */
function proseTableDelimiter(header: string, next: string, ctx: InspectContext): "," | "|" | undefined {
  for (const delimiter of [",", "|"] as const) {
    if (!header.includes(delimiter)) continue
    const names = header.split(delimiter).map((cell) => cell.trim().replace(/^"(.*)"$/, "$1").trim())
    if (!names.every((name) => isColumnLabel(name, ctx))) continue
    if (!names.some((name) => tableColumnDecision(name, ctx) !== undefined)) continue
    if (cellCount(next, delimiter) === names.length) return delimiter
  }
  return undefined
}

/**
 * Inspects the tables that follow prose, where the text as a whole is not a
 * table. A table ends at a blank line or a line without its delimiter, so a row
 * with another column count fails closed. Column names in prose are no
 * allowlist proof for a database source.
 */
export function inspectProseTables(text: string, ctx: InspectContext, findings: { count: number }): string {
  checkDeadline(ctx)
  // Odd entries are the line breaks, so joining restores the text.
  const parts = text.split(/(\r\n|\r|\n)/)
  let output = ""
  let copied = 0
  for (let i = 0; i + 2 < parts.length; i += 2) {
    if ((i & 1023) === 0) checkDeadline(ctx)
    const delimiter = proseTableDelimiter(parts[i], parts[i + 2], ctx)
    if (!delimiter) continue
    if (ctx.databaseSource) throw new InspectionBlocked("database_mixed_content_unverifiable")
    let last = i + 2
    while (last + 2 < parts.length && parts[last + 2].includes(delimiter)) last += 2
    output += parts.slice(copied, i).join("") +
      inspectTableCells(parts.slice(i, last + 1).join(""), delimiter, ctx, findings)
    copied = last + 1
    i = last
  }
  return copied === 0 ? text : output + parts.slice(copied).join("")
}

/**
 * Strict-by-default delimited table inspection. Returns the inspected text;
 * findings are recorded into the shared counter and the decision is derived by
 * the caller.
 *
 * - Sensitive columns (configured columnRules and fieldRules, source
 *   sensitiveColumns and sensitiveFields, and built-in sensitive names) are
 *   redacted in place or block the input.
 * - Every data cell is content-scanned for credential and custom patterns.
 * - Invalid quoting, header/data column count mismatch, duplicate header
 *   names, and unnamed columns make the layout ambiguous: both declared
 *   and heuristically detected tables fail closed.
 */
export function inspectTableCells(
  text: string,
  delimiter: "," | "|",
  ctx: InspectContext,
  findings: { count: number },
): string {
  checkDeadline(ctx)
  const parsed = parseDelimited(text, delimiter, delimiter === ",", ctx)

  const ambiguous = (reason: string): string => {
    // F-008: structural ambiguity means the layout cannot be interpreted
    // reliably, so column-based redaction cannot be guaranteed. Fail closed
    // regardless of whether the format was heuristically detected or declared.
    throw new InspectionBlocked(reason)
  }

  if (parsed.invalidQuote) return ambiguous("invalid_table_quoting")

  const dataRows = parsed.rows.filter((row) => !(row.length === 1 && row[0].raw.trim() === ""))
  const headerNames = parsed.header.map(headerName)

  if (headerNames.some((name) => name === "")) {
    if (dataRows.length > 0) return ambiguous("unnamed_table_columns")
    return text
  }

  const seen = new Set<string>()
  for (const name of headerNames) {
    const lc = name.toLowerCase()
    if (seen.has(lc)) return ambiguous("duplicate_table_headers")
    seen.add(lc)
  }

  for (const row of dataRows) {
    checkDeadline(ctx)
    if (row.length !== parsed.header.length) return ambiguous("table_column_count_mismatch")
  }

  for (const name of headerNames) observe(ctx, name)

  const replaced = new Set<number>()
  const replacements: Array<{ start: number; end: number; text: string }> = []

  for (let col = 0; col < headerNames.length; col++) {
    checkDeadline(ctx)
    const name = headerNames[col]
    const decision = tableColumnDecision(name, ctx)
    if (decision === "BLOCK") throw new InspectionBlocked(`column_rule_block:${name}`)
    if (decision === undefined) continue
    for (const row of dataRows) {
      const cell = row[col]
      // A fenced table is already redacted when the joined text is read again.
      if (!cell || cell.raw.trim() === "" || cell.raw.trim() === REDACTED) continue
      replacements.push({ start: cell.start, end: cell.end, text: REDACTED })
      replaced.add(cell.start)
      findings.count++
      recordDetection(ctx, { category: "column-rule", ruleId: `column:${name}` })
    }
  }

  for (const row of dataRows) {
    checkDeadline(ctx)
    for (const cell of row) {
      if (replaced.has(cell.start)) continue
      const scanned = scanContent(cell.raw, ctx)
      if (scanned.findings > 0) {
        replacements.push({ start: cell.start, end: cell.end, text: scanned.value })
        findings.count += scanned.findings
      }
    }
  }

  if (replacements.length === 0) return text

  replacements.sort((a, b) => a.start - b.start)
  let measuredCursor = 0
  let outputBytes = 0
  const inputBytes = utf8ByteLength(text)
  const maxOutputBytes = inputBytes + (ctx.maxWorkBytes - ctx.bytesUsed)
  for (const replacement of replacements) {
    outputBytes += utf8ByteLength(text, measuredCursor, replacement.start)
    outputBytes += utf8ByteLength(replacement.text)
    if (!Number.isSafeInteger(outputBytes) || outputBytes > maxOutputBytes) {
      throw new InspectionBlocked("work_budget_exceeded")
    }
    measuredCursor = replacement.end
  }
  outputBytes += utf8ByteLength(text, measuredCursor, text.length)
  if (!Number.isSafeInteger(outputBytes) || outputBytes > maxOutputBytes) {
    throw new InspectionBlocked("work_budget_exceeded")
  }
  if (outputBytes > inputBytes) accountWork(ctx, outputBytes - inputBytes)

  let output = ""
  let cursor = 0
  for (const replacement of replacements) {
    output += text.slice(cursor, replacement.start) + replacement.text
    cursor = replacement.end
  }
  output += text.slice(cursor)
  checkDeadline(ctx)
  return output
}
