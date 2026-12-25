import { fieldRuleForKey } from "../scanners/patterns"
import { REDACTED } from "./markers"
import { scanCsvLine } from "./detect"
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
  let cellStart = 0
  let cellsScanned = 0

  const isSensitiveCell = (end: number): boolean => {
    accountWork(ctx, 64)
    if ((cellsScanned++ & 63) === 0) checkDeadline(ctx)

    let start = cellStart
    while (start < end && /\s/.test(text[start]!)) start++
    while (end > start && /\s/.test(text[end - 1]!)) end--

    while (start < end && (text[start] === '"' || text[start] === "'")) start++
    while (end > start && (text[end - 1] === '"' || text[end - 1] === "'")) end--

    while (start < end && /\s/.test(text[start]!)) start++
    while (end > start && /\s/.test(text[end - 1]!)) end--
    if (start === end) return false

    const name = text.slice(start, end)
    // These characters mark a command or a pattern, not a column label.
    if (/[\^\\;&<>]/.test(name)) return false
    return tableColumnDecision(name, ctx) !== undefined
  }

  for (let index = 0; index < text.length; index++) {
    if ((index & 4095) === 0) checkDeadline(ctx)
    const ch = text[index]
    if (ch !== delimiter && ch !== "\r" && ch !== "\n") continue
    if (isSensitiveCell(index)) return true
    if (ch === "\r" && text[index + 1] === "\n") index++
    cellStart = index + 1
  }
  return isSensitiveCell(text.length)
}

/** A header cell in prose is one word, a quoted CSV cell, or a name that a
 * rule configures.
 */
function isColumnLabel(name: string, quoted: boolean, ctx: InspectContext): boolean {
  return (quoted ? name.length > 0 && name.length <= 64 : /^[\p{L}\p{N}_.-]{1,64}$/u.test(name)) ||
    columnRuleDecision(name, ctx) !== undefined || fieldRuleDecision(name, ctx) !== undefined
}

function isSeparatorRow(row: readonly Cell[]): boolean {
  return row.every((cell) => SEPARATOR_CELL.test(cell.raw))
}

/** True for a row that names a column to protect and reads as a header: a
 * separator row follows it, or each cell is a column label.
 */
function isLaterHeader(
  row: readonly Cell[],
  next: readonly Cell[] | undefined,
  delimiter: "," | "|",
  ctx: InspectContext,
): boolean {
  if (!row.some((cell) => tableColumnDecision(headerName(cell), ctx) !== undefined)) return false
  if (delimiter === "|" && next && isSeparatorRow(next)) return true
  return row.every((cell) =>
    isColumnLabel(headerName(cell), delimiter === "," && /^".*"$/s.test(cell.raw.trim()), ctx))
}

function cellCount(line: string, delimiter: "," | "|"): number {
  // A delimiter inside quotes is data.
  return (delimiter === "," ? line.replace(/"[^"]*"/g, "") : line).split(delimiter).length
}

const SEPARATOR_CELL = /^\s*:?-+:?\s*$/
/** Takes the place of an escaped pipe, which is data. */
const ESCAPED_PIPE = "\\\u0000"

/** A Markdown row split into the outer pipes and the cells between them. */
function splitFrame(line: string): [string, string, string] {
  const first = line.length - line.trimStart().length
  const start = line[first] === "|" ? first + 1 : 0
  let end = line.trimEnd().length
  end = end > start && line[end - 1] === "|" && line[end - 2] !== "\\" ? end - 1 : line.length
  return [line.slice(0, start), line.slice(start, end), line.slice(end)]
}

interface ProseTable {
  readonly delimiter: "," | "|"
  /** True for a Markdown table with outer pipes on either side. */
  readonly framed: boolean
}

/** A table in prose, and the index of its first line after the header. */
interface FoundTable extends ProseTable {
  readonly first: number
}

/** The outer pipes of a Markdown header line. */
function outerPipes(line: string): { leading: boolean; trailing: boolean } {
  const end = line.trimEnd()
  return { leading: line.trimStart().startsWith("|"), trailing: end.endsWith("|") && !end.endsWith("\\|") }
}

/** One table row: a line, or the lines of a CSV row with a quoted line break. */
interface Row {
  /** Index of the last line of the row. */
  readonly end: number
  readonly counts: readonly number[]
  readonly hasDelimiter: boolean
  /** True when a quoted cell does not close. */
  readonly unclosed: boolean
}

/** What each line does to a quoted cell, read once for the whole text. */
interface CsvIndex {
  /** The first line at or after this one that closes an open cell. */
  readonly close: Int32Array
  /** Commas outside quotes, summed over the lines before this one, for lines
   * that start inside a cell.
   */
  readonly commas: Int32Array
  /** Lines with a comma before this one. */
  readonly commaLines: Int32Array
}

interface Source {
  readonly parts: readonly string[]
  csv?: CsvIndex
}

function indexCsv(parts: readonly string[], ctx: InspectContext): CsvIndex {
  const lines = (parts.length + 1) >> 1
  const close = new Int32Array(lines + 1).fill(-1)
  const commas = new Int32Array(lines + 1)
  const commaLines = new Int32Array(lines + 1)
  accountWork(ctx, 12 * (lines + 1))
  for (let line = lines - 1; line >= 0; line--) {
    if ((line & 1023) === 0) checkDeadline(ctx)
    close[line] = scanCsvLine(parts[2 * line], true).open ? close[line + 1] : line
  }
  for (let line = 0; line < lines; line++) {
    if ((line & 1023) === 0) checkDeadline(ctx)
    const text = parts[2 * line]
    commas[line + 1] = commas[line] + scanCsvLine(text, true).cells.length - 1
    commaLines[line + 1] = commaLines[line] + (text.includes(",") ? 1 : 0)
  }
  return { close, commas, commaLines }
}

/** The rows with the delimiter from one line to the end of their block, and
 * the last row that has each cell count.
 */
interface Block {
  readonly starts: ReadonlySet<number>
  readonly lastLine: ReadonlyMap<number, number>
  readonly unclosed: boolean
}

/** An escaped pipe is data, so the first count leaves it out. The second takes
 * it as a delimiter: a row that matches only that way is still a table row, and
 * the inspection then fails closed.
 */
function rowCellCounts(line: string, { delimiter, framed }: ProseTable): [number, number] {
  const body = framed ? splitFrame(line)[1] : line
  if (delimiter === ",") {
    const count = cellCount(body, delimiter)
    return [count, count]
  }
  const masked = line.replaceAll("\\|", ESCAPED_PIPE)
  return [(framed ? splitFrame(masked)[1] : masked).split("|").length, cellCount(body, delimiter)]
}

/** True for a row that reads as values, not as a sentence or a spaced list: no
 * cell has whitespace outside quotes, and commas have none around them.
 */
function isValueRow(row: string, { delimiter, framed }: ProseTable): boolean {
  if (delimiter === ",") return !/\s/.test(row.trim().replace(/"[^"]*"/g, ""))
  const masked = row.replaceAll("\\|", ESCAPED_PIPE)
  return (framed ? splitFrame(masked)[1] : masked).split("|").every((cell) => !/\s/.test(cell.trim()))
}

/** The row that starts at the line `parts[index]`. */
function rowAt(source: Source, index: number, table: ProseTable, ctx: InspectContext): Row {
  const line = source.parts[index]
  const single = (): Row => ({
    end: index,
    counts: rowCellCounts(line, table),
    hasDelimiter: line.includes(table.delimiter),
    unclosed: false,
  })
  if (table.delimiter !== "," || !line.includes('"')) return single()
  const first = scanCsvLine(line, false)
  if (!first.open) return single()
  const csv = source.csv ??= indexCsv(source.parts, ctx)
  const from = (index >> 1) + 1
  const close = from < csv.close.length ? csv.close[from] : -1
  const last = close < 0 ? (source.parts.length - 1) >> 1 : close
  return {
    end: 2 * last,
    counts: [first.cells.length + csv.commas[last + 1] - csv.commas[from]],
    hasDelimiter: line.includes(",") || csv.commaLines[last + 1] > csv.commaLines[from],
    unclosed: close < 0,
  }
}

/** True when a row at or after `from` in the same block has this many cells, or
 * does not close. A block is read once for each layout, so many header
 * candidates stay linear.
 */
function hasLaterRow(
  source: Source,
  from: number,
  count: number,
  table: ProseTable,
  blocks: Map<string, Block>,
  ctx: InspectContext,
): boolean {
  const layout = `${table.delimiter}${table.framed}`
  let block = blocks.get(layout)
  if (!block?.starts.has(from)) {
    const starts = new Set<number>()
    const lastLine = new Map<number, number>()
    let unclosed = false
    for (let index = from; index < source.parts.length;) {
      if ((starts.size & 1023) === 0) checkDeadline(ctx)
      const row = rowAt(source, index, table, ctx)
      unclosed ||= row.unclosed
      if (!row.hasDelimiter) break
      starts.add(index)
      for (const cells of row.counts) lastLine.set(cells, index)
      index = row.end + 2
    }
    block = { starts, lastLine, unclosed }
    blocks.set(layout, block)
  }
  return block.unclosed || (block.lastLine.get(count) ?? -1) >= from
}

/** The table that starts at the header line `parts[index]`. The header must name
 * a column to protect, and the next row must have as many cells or a quoted
 * cell that does not close. Without that, outer pipes on both lines, a later
 * row with as many cells or a next row of values shows a table. A Markdown separator row proves a table,
 * so its header cells need not look like column labels. A CSV header goes on
 * over the next lines while a quoted cell is open.
 */
function proseTable(
  source: Source,
  index: number,
  blocks: Map<string, Block>,
  ctx: InspectContext,
): FoundTable | undefined {
  for (const delimiter of [",", "|"] as const) {
    let header = source.parts[index]
    let headerEnd = index
    if (delimiter === "," && header.includes('"') && scanCsvLine(header, false).open) {
      const row = rowAt(source, index, { delimiter, framed: false }, ctx)
      if (row.unclosed) continue
      headerEnd = row.end
      header = source.parts.slice(index, headerEnd + 1).join("")
      accountWork(ctx, header.length)
    }
    const first = headerEnd + 2
    if (first >= source.parts.length || !header.includes(delimiter)) continue
    const next = source.parts[first]
    const pipes = outerPipes(header)
    const leading = delimiter === "|" && pipes.leading
    const trailing = delimiter === "|" && pipes.trailing
    const framed = leading || trailing
    const cells = (line: string) => {
      if (delimiter === ",") return scanCsvLine(line, false).cells
      const masked = line.replaceAll("\\|", ESCAPED_PIPE)
      return (framed ? splitFrame(masked)[1] : masked).split(delimiter)
    }
    const columns = cells(header).map((cell) => {
      const raw = cell.trim()
      const name = raw.replace(/^"(.*)"$/s, "$1").trim()
      return { name, quoted: delimiter === "," && /^".*"$/s.test(raw) }
    })
    if (columns.length < 2) continue
    const separator = delimiter === "|" && cells(next).every((cell) => SEPARATOR_CELL.test(cell))
    if (!separator && !columns.every(({ name, quoted }) => isColumnLabel(name, quoted, ctx))) continue
    if (!columns.some(({ name }) => tableColumnDecision(name, ctx) !== undefined)) continue
    const table = { delimiter, framed, first }
    const row = rowAt(source, first, table, ctx)
    if (row.unclosed || row.counts.includes(columns.length)) return table
    if ((leading && next.trimStart().startsWith("|")) || (trailing && next.trimEnd().endsWith("|"))) return table
    if (!row.hasDelimiter) continue
    if (hasLaterRow(source, row.end + 2, columns.length, table, blocks, ctx)) return table
    const values = source.parts.slice(first, row.end + 1).join("")
    accountWork(ctx, values.length)
    if (isValueRow(values, table)) return table
  }
  return undefined
}

/** Inspects the lines of one table. Even entries of parts are lines. */
function inspectProseTable(
  parts: readonly string[],
  { delimiter, framed }: ProseTable,
  ctx: InspectContext,
  findings: { count: number },
): string {
  if (delimiter === ",") return inspectCells(parts.join(""), delimiter, ctx, findings)
  return inspectPipeLines(parts, framed, ctx, findings)
}

/** Inspects pipe table lines without their outer pipes and escaped pipes. */
function inspectPipeLines(
  parts: readonly string[],
  framed: boolean,
  ctx: InspectContext,
  findings: { count: number },
): string {
  const frames = parts.map((part, index) => {
    if (index % 2 === 1) return ["", part, ""] as const
    const masked = part.replaceAll("\\|", ESCAPED_PIPE)
    return framed ? splitFrame(masked) : ["", masked, ""] as const
  })
  // Redaction keeps the line breaks, so the lines can be framed again.
  const inspected = inspectCells(frames.map((frame) => frame[1]).join(""), "|", ctx, findings)
    .split(/(\r\n|\r|\n)/)
  return inspected.map((body, index) => frames[index][0] + body + frames[index][2]).join("")
    .replaceAll(ESCAPED_PIPE, "\\|")
}

/**
 * Inspects the tables that follow prose, where the text as a whole is not a
 * table. A table ends at a blank line or a line without its delimiter outside a
 * quoted cell, so a row with another column count fails closed. Column names in
 * prose are no allowlist proof for a database source.
 */
export function inspectProseTables(text: string, ctx: InspectContext, findings: { count: number }): string {
  checkDeadline(ctx)
  // Odd entries are the line breaks, so joining restores the text.
  const parts = text.split(/(\r\n|\r|\n)/)
  let output = ""
  let copied = 0
  const blocks = new Map<string, Block>()
  const source: Source = { parts }
  for (let i = 0; i + 2 < parts.length; i += 2) {
    if ((i & 1023) === 0) checkDeadline(ctx)
    const table = proseTable(source, i, blocks, ctx)
    if (!table) continue
    if (ctx.databaseSource) throw new InspectionBlocked("database_mixed_content_unverifiable")
    let last = rowAt(source, table.first, table, ctx).end
    while (last + 2 < parts.length) {
      const row = rowAt(source, last + 2, table, ctx)
      if (!row.hasDelimiter && !row.unclosed) break
      last = row.end
    }
    output += parts.slice(copied, i).join("") + inspectProseTable(parts.slice(i, last + 1), table, ctx, findings)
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
 * - The outer pipes of a Markdown table are its frame, not empty cells. Tables
 *   after blank lines are read one by one, each by its own header.
 * - A header after a blank line also protects its columns in the rows below it.
 */
export function inspectTableCells(
  text: string,
  delimiter: "," | "|",
  ctx: InspectContext,
  findings: { count: number },
): string {
  if (delimiter === "|") {
    const header = text.slice(0, text.search(/[\r\n]|$/))
    const { leading, trailing } = outerPipes(header)
    if (leading || trailing) {
      const parts = text.split(/(\r\n|\r|\n)/)
      const tables = markdownTables(parts)
      // Another layout keeps the outer pipes, so its empty names fail closed.
      if (tables) {
        let output = ""
        let copied = 0
        for (const [from, to] of tables) {
          output += parts.slice(copied, from).join("") + inspectPipeLines(parts.slice(from, to), true, ctx, findings)
          copied = to
        }
        return output + parts.slice(copied).join("")
      }
    }
  }
  return inspectCells(text, delimiter, ctx, findings)
}

/** The part ranges of the blocks between blank lines, when each block is one
 * table: a separator row under its header, or none for a text of one block.
 * Any other layout could hide a second header among the rows.
 */
function markdownTables(parts: readonly string[]): Array<[number, number]> | undefined {
  const tables: Array<[number, number]> = []
  let from = -1
  let separators = 0
  let unseparated = false
  for (let i = 0; i <= parts.length + 1; i += 2) {
    const line = parts[i]?.trim()
    if (line) {
      if (from < 0) from = i
      const cells = splitFrame(line.replaceAll("\\|", ESCAPED_PIPE))[1].split("|")
      if (!cells.every((cell) => SEPARATOR_CELL.test(cell))) continue
      if (i !== from + 2) return undefined
      separators++
    } else if (from >= 0) {
      tables.push([from, i - 1])
      unseparated ||= separators < tables.length
      from = -1
    }
  }
  return unseparated && tables.length > 1 ? undefined : tables
}

function inspectCells(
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

  // The row under a Markdown header holds no values.
  const separatorRow = delimiter === "|" && dataRows[0] && isSeparatorRow(dataRows[0])
    ? dataRows[0]
    : undefined

  const replaced = new Set<number>()
  const replacements: Array<{ start: number; end: number; text: string }> = []

  const redactCell = (cell: Cell | undefined, name: string): void => {
    // A fenced table is already redacted when the joined text is read again.
    if (!cell || cell.raw.trim() === "" || cell.raw.trim() === REDACTED || replaced.has(cell.start)) return
    replacements.push({ start: cell.start, end: cell.end, text: REDACTED })
    replaced.add(cell.start)
    findings.count++
    recordDetection(ctx, { category: "column-rule", ruleId: `column:${name}` })
  }

  for (let col = 0; col < headerNames.length; col++) {
    checkDeadline(ctx)
    const name = headerNames[col]
    const decision = tableColumnDecision(name, ctx)
    if (decision === "BLOCK") throw new InspectionBlocked(`column_rule_block:${name}`)
    if (decision === undefined) continue
    for (const row of dataRows) {
      if (row !== separatorRow) redactCell(row[col], name)
    }
  }

  // Another table may start after a blank line. Its header adds protection and
  // never removes any, because a data row can read as a header.
  const later = new Map<number, string>()
  let afterBlank = false
  for (let index = 0; index < parsed.rows.length; index++) {
    if ((index & 1023) === 0) checkDeadline(ctx)
    const row = parsed.rows[index]
    if (row.length === 1 && row[0].raw.trim() === "") {
      afterBlank = true
      continue
    }
    if (delimiter === "|" && isSeparatorRow(row)) continue
    for (const [col, name] of later) redactCell(row[col], name)
    if (afterBlank && isLaterHeader(row, parsed.rows[index + 1], delimiter, ctx)) {
      for (const [col, cell] of row.entries()) {
        const name = headerName(cell)
        observe(ctx, name)
        const decision = tableColumnDecision(name, ctx)
        if (decision === "BLOCK") throw new InspectionBlocked(`column_rule_block:${name}`)
        if (decision === "REDACT") later.set(col, name)
      }
    }
    afterBlank = false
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
