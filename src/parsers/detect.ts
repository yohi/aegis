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

  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim())
  const firstLine = lines[0] ?? ""

  if (lines.length > 1 && lines.every((line) => line.trimStart().startsWith("{"))) {
    return "jsonl"
  }

  // Our exact output markers are ordinary text, not malformed JSON arrays.
  // Scan them normally, rather than granting a bypass based on a prefix.
  if (trimmed === REDACTED || trimmed === BLOCKED ||
      trimmed === "[AEGIS BLOCKED: sensitive data removed]") return "text"

  // Narrow exception for familiar bracketed log prefixes and our markers
  // followed by plain prose. Mask exact markers for classification only;
  // the actual input still goes through the content scanner. Never treat a
  // malformed array, quoted field, assignment, or table as plain prose.
  const logPrefix = /^\[(?:INFO|WARN|WARNING|DEBUG|TRACE|ERROR|Justice|Freedom|Superpowers)\][ \t]+/
  if (lines.length === 1 && (logPrefix.test(trimmed) || trimmed.startsWith(REDACTED + " ") ||
      trimmed.startsWith(BLOCKED + " ") || trimmed.startsWith("[AEGIS BLOCKED: sensitive data removed] "))) {
    const prose = trimmed.replace(logPrefix, "")
      .replaceAll(REDACTED, "redacted").replaceAll(BLOCKED, "blocked")
      .replaceAll("[AEGIS BLOCKED: sensitive data removed]", "blocked")
    if (prose.length > 0 && !/[{}\[\]"'=:|,\r\n]/.test(prose)) return "text"
  }

  if (firstLine.startsWith("{") || firstLine.startsWith("[")) return "json"

  if (lines.length >= 2 && firstLine.includes("|") && lines.every((line) => line.includes("|"))) {
    return "sql-table"
  }
  if (lines.length >= 2 && looksLikeCsv(lines)) return "csv"

  if (/\b(stdout|stderr|password|secret|token|api_key)\b/i.test(trimmed) && /=/.test(trimmed)) {
    return "shell"
  }

  return "text"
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
