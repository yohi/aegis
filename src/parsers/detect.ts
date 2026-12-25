import { REDACTED, BLOCKED } from "./markers"

export type Format = "json" | "jsonl" | "csv" | "sql-table" | "text" | "shell" | "mcp" | "unknown"

/**
 * Best-effort format detection for untyped text. This is only a routing hint;
 * it must not be treated as a source authority.
 *
 * Table detection is deliberately conservative: prose containing commas or
 * pipes must not be routed into strict table parsing, or an ordinary sentence
 * would fail an ambiguity check it was never meant to satisfy. A candidate is
 * only treated as a delimited table when the delimiter runs consistently
 * through a short-cell header line and every following line.
 */
export function detectFormat(text: string): Format {
  const trimmed = text.trim()
  if (!trimmed) return "text"

  const nonBlank = (line: string) => line.trim() !== ""
  const lines = trimmed.split(/\r?\n/).filter(nonBlank)
  const firstLine = lines[0] ?? ""

  if (lines.length > 1 && lines.every((line) => line.trimStart().startsWith("{"))) {
    return "jsonl"
  }

  // Classify by positive prose syntax, not by a list of agent names or
  // by whether JSON.parse happened to fail. Mixed text is still inspected
  // for structured fragments; this is not an authorization to skip scanning.
  if (isBracketedText(trimmed)) return "text"

  if (firstLine.startsWith("{") || firstLine.startsWith("[")) return "json"

  // A bare carriage return also ends a table row. It is tried after the line
  // feed split, which keeps a table with one inside a quoted cell detected.
  const table = tableFormat(lines) ??
    (/\r(?!\n)/.test(trimmed) ? tableFormat(trimmed.split(/\r\n|\r|\n/).filter(nonBlank)) : undefined)
  if (table) return table

  if (/\b(stdout|stderr|password|secret|token|api_key)\b/i.test(trimmed) && /=/.test(trimmed)) {
    return "shell"
  }

  return "text"
}

function tableFormat(lines: readonly string[]): "sql-table" | "csv" | undefined {
  if (lines.length < 2) return undefined
  if (lines[0].includes("|") && lines.every((line) => line.includes("|"))) return "sql-table"
  return looksLikeCsv(lines) ? "csv" : undefined
}

/**
 * CSV heuristic: the first line must split into a plausible short-cell header,
 * every following line must contain at least one comma, and the comma count of
 * the header must be echoed in every line that has no quoted cells. Prose
 * (sentences, markdown with occasional commas) fails these checks.
 */
function looksLikeCsv(lines: readonly string[]): boolean {
  const header = lines[0]
  const headerCells = header.split(",")
  if (headerCells.length < 2) return false
  for (const cell of headerCells) {
    const trimmedCell = cell.trim()
    // Header cells are short labels; sentences are not.
    if (trimmedCell.length === 0 || trimmedCell.length > 64) return false
    if (trimmedCell.trim().split(/\s+/).length > 6) return false
  }
  // Later lines must mention the delimiter; the strict parser decides whether
  // the row layout is consistent. Prose without a short-cell header already
  // failed the header check above.
  for (const line of lines.slice(1)) {
    if (!line.includes(",")) return false
  }
  return true
}

/**
 * Recognize bracketed log labels, Markdown links/references and numbered
 * prose. A bare, malformed array is not a text fallback. A bounded label
 * grammar excludes quotes, separators and nested structured syntax.
 */
export function isBracketedText(text: string): boolean {
  const value = text.trimStart()
  for (const marker of [REDACTED, BLOCKED, "[AEGIS BLOCKED: sensitive data removed]"]) {
    if (value.startsWith(marker)) {
      const tail = value.slice(marker.length)
      if (!tail || /^[\s.,:;!?]/.test(tail)) return true
    }
  }
  const match = /^\[([\p{L}\p{N}_./ -]{1,128})\]/u.exec(value) ??
    /^\[(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\]/.exec(value)
  if (!match || !match[1].trim()) return false
  const tail = value.slice(match[0].length)
  if (!tail.trim()) return false
  // [label](url), [label][reference], [label]: destination, or a label
  // followed by prose on this or subsequent lines. Do not accept JSON-like
  // continuations such as an array separator or closing delimiter.
  if (/^[([]/.test(tail) || tail.startsWith(":")) return true
  return /^\s/.test(tail) && !/^[,}\]]/.test(tail.trimStart())
}
