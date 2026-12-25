import { fieldRuleForKey, SENSITIVE_FIELD_RULES } from "../scanners/patterns"
import { isBracketedText } from "./detect"
import { REDACTED } from "./markers"
import { inspectShellText } from "./text"
import { matchNonJson } from "./nonjson"
import {
  accountWork, checkDeadline, columnRuleDecision, fieldRuleDecision,
  InspectionBlocked, utf8ByteLength, type EmbeddedText, type InspectContext,
} from "./context"
import { inspectProseTables } from "./table"
import type { ParserEvidence } from "../types"

export type StructuredFormat = "json" | "jsonl" | "csv" | "sql-table"

interface Fragment {
  start: number
  end: number
  format: StructuredFormat
}

interface SourceFence {
  start: number
  end: number
}

interface FenceScan {
  fragments: Fragment[]
  sourceFences: SourceFence[]
}

interface OpenFence {
  start: number
  offset: number
  delimiter: string
  source: boolean
  format?: StructuredFormat
}

const SOURCE_LANGUAGES = new Set(["typescript", "ts", "javascript", "js", "python", "py"])
const STRUCTURED_FORMATS = new Set<StructuredFormat>(["jsonl", "json", "csv"])

/** Distinguish structural evidence from arbitrary braces in prose/code.
 * Never use failed JSON.parse as permission to scan a candidate as text.
 */
function jsonCandidate(text: string, start: number): boolean {
  const next = skipSpace(text, start + 1)
  const ch = text[next]
  if (text[start] === "{") {
    if (ch === '"' || ch === "'" || ch === "}") return true
    // A non-JSON object literal with a field separator is ambiguous, not
    // plain text; do not allow opaque field values through by skipping it.
    // Identifier escapes are part of the name, valid or not: the grammar or the
    // strict path must decide, rather than the key hiding the whole object.
    return /^(?:[\w$.-]|\\u(?:\{[^{}\r\n]{0,64}\})?){1,128}\s*:/.test(text.slice(next, next + 1024))
  }
  if (ch === '"' || ch === "'" || ch === "{" || ch === "[" || ch === "]") return true
  // Numeric indexes and literal arrays are valid JSON fragments. Numbered
  // log prefixes/timestamps are prose unless a JSON delimiter follows.
  return /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)\s*[,\]]/.test(text.slice(next, next + 256))
}

type SourceMode = { kind: "template" } | { kind: "expression"; depth: number }

interface SourceObjectState {
  depth: number
  quote?: string
  triple: boolean
  escaped: boolean
  modes: SourceMode[]
  lineComment: boolean
  blockComment: boolean
}

function advanceTemplate(text: string, index: number, state: SourceObjectState): number {
  const ch = text[index]
  if (state.escaped) state.escaped = false
  else if (ch === "\\") state.escaped = true
  else if (ch === "\x60") state.modes.pop()
  else if (ch === "$" && text[index + 1] === "{") {
    state.modes.push({ kind: "expression", depth: 0 })
    return index + 2
  }
  return index + 1
}

function advanceComment(text: string, index: number, state: SourceObjectState): number {
  const ch = text[index]
  if (state.lineComment) {
    if (ch === "\n" || ch === "\r") state.lineComment = false
    return index + 1
  }
  if (ch === "*" && text[index + 1] === "/") {
    state.blockComment = false
    return index + 2
  }
  return index + 1
}

function advanceQuoted(text: string, index: number, state: SourceObjectState): number {
  const ch = text[index]
  if (state.escaped) state.escaped = false
  else if (ch === "\\") state.escaped = true
  else if (state.triple
    ? ch === state.quote && text[index + 1] === state.quote && text[index + 2] === state.quote
    : ch === state.quote) {
    const next = index + (state.triple ? 3 : 1)
    state.quote = undefined
    state.triple = false
    return next
  }
  return index + 1
}

function openSourceQuote(text: string, index: number, state: SourceObjectState): number {
  const quote = text[index]
  state.quote = quote
  state.triple = text[index + 1] === quote && text[index + 2] === quote
  return index + (state.triple ? 3 : 1)
}

function advanceExpression(text: string, index: number, state: SourceObjectState, mode: SourceMode): void {
  if (mode.kind !== "expression") return
  if (text[index] === "{") mode.depth++
  else if (text[index] === "}") {
    if (mode.depth === 0) state.modes.pop()
    else mode.depth--
  }
}

function isPrivateBrandCheckStart(text: string, index: number): boolean {
  return /^#[$A-Z_a-z][\w$]*\s+in\b/.test(text.slice(index))
}

function sourceObjectStep(text: string, index: number, state: SourceObjectState): number | undefined {
  const ch = text[index]
  const mode = state.modes.at(-1)
  if (mode?.kind === "template") return advanceTemplate(text, index, state)
  if (state.lineComment || state.blockComment) return advanceComment(text, index, state)
  if (state.quote) return advanceQuoted(text, index, state)
  if (ch === "'" || ch === '"') return openSourceQuote(text, index, state)
  if (ch === "\x60") {
    state.modes.push({ kind: "template" })
    return index + 1
  }
  if (ch === "/" && text[index + 1] === "/") {
    state.lineComment = true
    return index + 2
  }
  if (ch === "/" && text[index + 1] === "*") {
    state.blockComment = true
    return index + 2
  }
  if (ch === "#" && text[index - 1] !== "." && !isPrivateBrandCheckStart(text, index)) {
    state.lineComment = true
    return index + 1
  }
  if (ch === "/") return undefined
  if (mode?.kind === "expression") {
    advanceExpression(text, index, state, mode)
    return index + 1
  }
  if (ch === "{") state.depth++
  else if (ch === "}" && --state.depth === 0) return index + 1
  return index + 1
}

function sourceObjectEnd(
  text: string, start: number, ctx: InspectContext, boundary = text.length,
): number | undefined {
  const state: SourceObjectState = {
    depth: 0, triple: false, escaped: false, modes: [], lineComment: false, blockComment: false,
  }
  let steps = 0
  for (let index = start; index < boundary;) {
    if ((steps++ & 4095) === 0) checkDeadline(ctx)
    const next = sourceObjectStep(text, index, state)
    if (next === undefined) return undefined
    if (!state.depth && next > index && text[index] === "}") return next
    index = next
  }
  return undefined
}

interface ParsedSourceKey {
  name: string
  end: number
  verifiable?: boolean
  literal?: boolean
}

function unverifiableSourceKey(start: number): ParsedSourceKey {
  return { name: "", end: start, verifiable: false }
}

interface SourceKeyContext {
  canStartKey: boolean
  modes: SourceMode[]
  quote?: string
  triple: boolean
  escaped: boolean
  lineComment: boolean
  blockComment: boolean
}

function readQuotedSourceKey(text: string, start: number): ParsedSourceKey | undefined {
  const quote = text[start]
  if (quote !== "'" && quote !== '"') return undefined
  const triple = text[start + 1] === quote && text[start + 2] === quote
  const contentStart = start + (triple ? 3 : 1)
  let end = contentStart
  let escaped = false
  while (end < text.length && end - start <= 129) {
    const ch = text[end]
    if (escaped) {
      escaped = false
      if (ch === "\r" && text[end + 1] === "\n") end++
    } else if (ch === "\\") {
      escaped = true
    } else if (triple
      ? ch === quote && text[end + 1] === quote && text[end + 2] === quote
      : ch === quote) break
    else if (!triple && (ch === "\r" || ch === "\n")) return undefined
    end++
  }
  const closingLength = triple ? 3 : 1
  if (end - contentStart >= 128 || end - start > 129) return unverifiableSourceKey(start)
  if (triple
    ? !(text[end] === quote && text[end + 1] === quote && text[end + 2] === quote)
    : text[end] !== quote) return unverifiableSourceKey(start)
  const name = decodeSourceKey(text.slice(contentStart, end))
  return name === undefined
    ? unverifiableSourceKey(start)
    : { name, end: end + closingLength, literal: true }
}

function decodeSourceKey(raw: string): string | undefined {
  let decoded = ""
  for (let index = 0; index < raw.length; index++) {
    if (raw[index] !== "\\") {
      decoded += raw[index]
      continue
    }
    const escaped = raw[++index]
    if (escaped === undefined) return undefined
    if (escaped === "\r" || escaped === "\n") {
      if (escaped === "\r" && raw[index + 1] === "\n") index++
      continue
    }
    if (escaped === "\\" || escaped === "'" || escaped === '"' || escaped === "\x60") {
      decoded += escaped
      continue
    }
    if (/[0-7]/.test(escaped)) {
      let octal = escaped
      while (octal.length < 3 && /[0-7]/.test(raw[index + 1] ?? "")) octal += raw[++index]
      decoded += String.fromCodePoint(Number.parseInt(octal, 8))
      continue
    }
    if (escaped === "N") return undefined
    const fixedLength = escaped === "x" ? 2 : escaped === "u" ? 4 : escaped === "U" ? 8 : 0
    if (escaped === "u" && raw[index + 1] === "{") {
      const close = raw.indexOf("}", index + 2)
      const hex = close < 0 ? "" : raw.slice(index + 2, close)
      const value = Number.parseInt(hex, 16)
      if (!hex || !/^[0-9a-fA-F]+$/.test(hex) || value > 0x10ffff) return undefined
      decoded += String.fromCodePoint(value)
      index = close
      continue
    }
    if (fixedLength) {
      const hex = raw.slice(index + 1, index + 1 + fixedLength)
      if (hex.length !== fixedLength || !/^[0-9a-fA-F]+$/.test(hex)) return undefined
      const value = Number.parseInt(hex, 16)
      if (value > 0x10ffff) return undefined
      decoded += String.fromCodePoint(value)
      index += fixedLength
      continue
    }
    const controls: Record<string, string> = {
      n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0",
    }
    if (controls[escaped] !== undefined) {
      decoded += controls[escaped]
      continue
    }
    // JavaScript identity escapes are supported only for the existing underscore case.
    if (escaped === "_") {
      decoded += escaped
      continue
    }
    return undefined
  }
  return decoded
}

function sourceStringPrefixLength(text: string, start: number): number {
  const match = /^(?:b|r|u|f|br|rb|fr|rf)(?=["'])/i.exec(text.slice(start, start + 3))
  return match?.[0].length ?? 0
}

function readStaticTemplateSourceKey(text: string, start: number): ParsedSourceKey | undefined {
  if (text[start] !== "\x60") return undefined
  let index = start + 1
  let escaped = false
  while (index < text.length && index - start <= 129) {
    const ch = text[index]
    if (escaped) {
      escaped = false
      if (ch === "\r" && text[index + 1] === "\n") index++
    } else if (ch === "\\") {
      escaped = true
    } else if (ch === "$" && text[index + 1] === "{") return undefined
    else if (ch === "\x60") {
      if (index - (start + 1) >= 128) return unverifiableSourceKey(start)
      const name = decodeSourceKey(text.slice(start + 1, index))
      return name === undefined ? unverifiableSourceKey(start) : { name, end: index + 1, literal: true }
    } else if (ch === "\r" || ch === "\n") return undefined
    index++
  }
  return unverifiableSourceKey(start)
}

function isSourceKeyCharacter(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$.-]/.test(ch)
}

function isSourceKeyDelimiter(ch: string): boolean {
  return /[\s{;,]/.test(ch)
}

function advanceLineCommentContext(ch: string, index: number, state: SourceKeyContext): number {
  if (ch === "\n" || ch === "\r") {
    state.lineComment = false
    state.canStartKey = true
  }
  return index + 1
}

function advanceBlockCommentContext(text: string, index: number, state: SourceKeyContext): number {
  if (text[index] === "*" && text[index + 1] === "/") {
    state.blockComment = false
    state.canStartKey = true
    return index + 2
  }
  return index + 1
}

function advanceQuotedKeyContext(text: string, index: number, state: SourceKeyContext): number {
  const ch = text[index]
  let closed = false
  if (state.escaped) {
    state.escaped = false
  } else if (ch === "\\") {
    state.escaped = true
  } else if (state.triple
    ? ch === state.quote && text[index + 1] === state.quote && text[index + 2] === state.quote
    : ch === state.quote) {
    index += state.triple ? 2 : 0
    state.quote = undefined
    state.triple = false
    closed = true
  }
  if (closed) state.canStartKey = false
  return index + 1
}

function advanceSourceKeyContext(text: string, index: number, state: SourceKeyContext): number {
  const ch = text[index]
  const mode = state.modes.at(-1)
  if (mode?.kind === "template") {
    if (state.escaped) state.escaped = false
    else if (ch === "\\") state.escaped = true
    else if (ch === "\x60") state.modes.pop()
    else if (ch === "$" && text[index + 1] === "{") {
      state.modes.push({ kind: "expression", depth: 0 })
      state.canStartKey = false
      return index + 2
    }
    return index + 1
  }
  if (state.lineComment) return advanceLineCommentContext(ch, index, state)
  if (state.blockComment) return advanceBlockCommentContext(text, index, state)
  if (state.quote) return advanceQuotedKeyContext(text, index, state)
  if (mode?.kind === "expression" && (ch === "{" || ch === "}")) {
    if (ch === "{") mode.depth++
    else if (mode.depth === 0) {
      state.modes.pop()
      state.canStartKey = false
      return index + 1
    } else mode.depth--
  }
  if (ch === "'" || ch === '"') {
    state.quote = ch
    state.triple = text[index + 1] === ch && text[index + 2] === ch
    state.escaped = false
    state.canStartKey = false
    return index + (state.triple ? 3 : 1)
  }
  const prefixLength = state.canStartKey ? sourceStringPrefixLength(text, index) : 0
  if (prefixLength) {
    const quoteIndex = index + prefixLength
    const quote = text[quoteIndex]
    state.quote = quote
    state.triple = text[quoteIndex + 1] === quote && text[quoteIndex + 2] === quote
    state.escaped = false
    state.canStartKey = false
    return quoteIndex + (state.triple ? 3 : 1)
  }
  if (ch === "\x60") {
    state.modes.push({ kind: "template" })
    state.canStartKey = false
    state.escaped = false
    return index + 1
  }
  if (ch === "/" && text[index + 1] === "/") {
    state.lineComment = true
    state.canStartKey = false
    return index + 2
  }
  if (ch === "/" && text[index + 1] === "*") {
    state.blockComment = true
    state.canStartKey = false
    return index + 2
  }
  if (ch === "#" && text[index - 1] !== "." && !isPrivateBrandCheckStart(text, index)) {
    state.lineComment = true
    state.canStartKey = false
    return index + 1
  }
  state.canStartKey = isSourceKeyDelimiter(ch)
  return index + 1
}

function skipSourceSpace(text: string, start: number): number {
  let index = start
  while (index < text.length && /\s/.test(text[index])) index++
  return index
}

function sourceLineEnd(text: string, start: number): number {
  let index = start
  while (index < text.length && text[index] !== "\r" && text[index] !== "\n") index++
  return index
}

function skipSourceLineComment(text: string, start: number, markerLength: number): number {
  const end = sourceLineEnd(text, start + markerLength)
  return end === text.length ? text.length : end + 1
}

function skipSourceComment(text: string, index: number): number | undefined {
  if (text[index] === "/" && text[index + 1] === "*") {
    const end = text.indexOf("*/", index + 2)
    return end < 0 ? text.length : end + 2
  }
  if (text[index] === "/" && text[index + 1] === "/") return skipSourceLineComment(text, index, 2)
  if (text[index] === "#") return skipSourceLineComment(text, index, 1)
  return undefined
}

function skipSourceComments(text: string, start: number): number {
  let index = start
  while (index < text.length) {
    index = skipSourceSpace(text, index)
    const afterComment = skipSourceComment(text, index)
    if (afterComment === undefined) return index
    index = afterComment
  }
  return index
}

function sourceKeyAt(text: string, start: number): ParsedSourceKey | undefined {
  const ch = text[start]
  if (ch === "'" || ch === '"') return readQuotedSourceKey(text, start)
  if (ch === "[") {
    let index = skipSourceComments(text, start + 1)
    const key = text[index] === "\x60"
      ? readStaticTemplateSourceKey(text, index)
      : readQuotedSourceKey(text, index)
    if (!key) return undefined
    if (key.verifiable === false) return key
    index = skipSourceComments(text, key.end)
    return text[index] === "]" ? { name: key.name, end: index + 1 } : undefined
  }
  const prefixLength = sourceStringPrefixLength(text, start)
  if (prefixLength) {
    const key = readQuotedSourceKey(text, start + prefixLength)
    return key ? { ...key, end: key.end } : undefined
  }
  let end = start
  let name = ""
  while (end - start < 128) {
    if (text[end] === "\\") {
      if (text[end + 1] !== "u") return unverifiableSourceKey(start)
      let escapeEnd: number
      let hex: string
      if (text[end + 2] === "{") {
        const close = text.indexOf("}", end + 3)
        if (close < 0) return unverifiableSourceKey(start)
        hex = text.slice(end + 3, close)
        escapeEnd = close + 1
      } else {
        hex = text.slice(end + 2, end + 6)
        escapeEnd = end + 6
      }
      if (!/^(?:[0-9a-fA-F]{4}|[0-9a-fA-F]{1,6})$/.test(hex)) return unverifiableSourceKey(start)
      const value = Number.parseInt(hex, 16)
      if (value > 0x10ffff) return unverifiableSourceKey(start)
      const decoded = String.fromCodePoint(value)
      if (!isSourceKeyCharacter(decoded)) return unverifiableSourceKey(start)
      name += decoded
      end = escapeEnd
      continue
    }
    if (!isSourceKeyCharacter(text[end])) break
    name += text[end]
    end++
  }
  if (end - start >= 128) return unverifiableSourceKey(start)
  return end > start ? { name, end } : undefined
}

// A Unicode escape, with the extra backslashes of a script nested in strings.
// Their number is bounded so that a long run of backslashes stays cheap.
const UNICODE_ESCAPE = String.raw`\\{1,64}u(?:[\da-fA-F]{4}|\{[\da-fA-F]+\})`

// Comment, identifier, escape, quote, opener, closer, other. An identifier may
// hold Unicode escapes, so it is tried before a lone escape. The repetition is
// per escape, not per character, to stay cheap on a very long name.
const KEY_TOKEN = new RegExp(String.raw`\/\*[^]*?(?:\*\/|$)|(?:\/\/|(?<!\.)#)[^\r\n]*|` +
  String.raw`((?:[$A-Z_a-z]|${UNICODE_ESCAPE})[\w$]*(?:${UNICODE_ESCAPE}[\w$]*)*)|` +
  String.raw`\\[^]|(['"\x60])|([([{])|([)\]}])|[^]`, "y")

/** The name a script reads after its shell or string removes extra backslashes. */
function unnestedKey(raw: string): string {
  const single = raw.replace(/(?<!\\)\\+$/, "").replace(/(?<!\\)\\+(?=u)/g, "\\")
  return decodeSourceKey(single) ?? raw
}

// `[name:` opens an index signature of a type declaration. It is not a computed
// key in a language that runs.
const INDEX_SIGNATURE = /\s*[$A-Z_a-z][\w$]*\s*:(?!:)/y

// A quoted or numeric literal, possibly prefixed or escaped inside a string.
const LITERAL_VALUE = /(?:[bBrRuUfF]{0,2}\\*['"\x60]|-?\.?\d)/y

/** The offset of the quote that closes the one at `start`, or -1. A loop,
 * because a regular expression gives up on a very long string.
 */
function closingQuote(text: string, start: number): number {
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === "\\") index++
    else if (text[index] === text[start]) return index
  }
  return -1
}

/** The offset of the `:` when the key at `start` is one computed `[...]` or
 * parenthesized `(...)` group, or adjacent strings, that can build a sensitive
 * name: by an identifier inside the group, or by the joined string literals.
 * A single plain name is left to the ordinary field checks, unless it is written
 * with Unicode escapes.
 */
function sensitiveKeyColon(text: string, start: number, ctx: InspectContext): number | undefined {
  let depth = 0
  let groups = 0
  let strings = 0
  let joined = ""
  let sensitive = false
  // A lone name behind repeated backslashes, which the field checks cannot read.
  let escapedName = false
  let steps = 0
  // The scan has no length limit, so padding cannot push a key out of sight.
  // It is repeated for the next opener, so it must use the budget.
  for (let index = start; index < text.length;) {
    if ((steps++ & 4095) === 0) checkDeadline(ctx)
    KEY_TOKEN.lastIndex = index
    const match = KEY_TOKEN.exec(text)!
    const [token, identifier, quote, opener, closer] = match
    const close = quote ? closingQuote(text, index) : -1
    // An unterminated quote was searched to the end of the text.
    let consumed = token.length
    if (quote) consumed = (close < 0 ? text.length : close + 1) - index
    accountWork(ctx, consumed)
    index = close < 0 ? index + token.length : close + 1
    // Spaces, comments, line continuations and escaped quotes or backslashes do
    // not end a key.
    if (/^(?:\s|\\(?:[\r\n'"]|\\$)|\/[/*]|#)/.test(token)) continue
    if (opener) {
      if (depth === 0 && (opener === "{" || groups > 0 || strings > 0 || escapedName)) return undefined
      if (depth === 0) {
        groups++
        INDEX_SIGNATURE.lastIndex = index
        if (opener === "[" && INDEX_SIGNATURE.test(text)) {
          accountWork(ctx, INDEX_SIGNATURE.lastIndex - index)
          return undefined
        }
      }
      depth++
    } else if (closer) {
      if (depth-- === 0) return undefined
    } else if (close >= 0) {
      if (depth === 0 && groups > 0) return undefined
      // A template expression that holds one literal is part of the name.
      const body = text.slice(match.index + 1, close)
      const source = quote === "\x60" ? body.replace(/\$\{\s*(['"])([^'"]*)\1\s*\}/g, "$2") : body
      const literal = decodeSourceKey(source)
      if (literal === undefined) continue
      strings++
      joined += literal
      sensitive ||= depth > 0 && isSensitiveName(literal, ctx)
      if (source.includes(String.raw`\\u`) && isSensitiveName(unnestedKey(source), ctx)) {
        if (depth > 0) sensitive = true
        else escapedName = true
      }
    } else if (identifier) {
      if (depth > 0) sensitive ||= isSensitiveName(unnestedKey(identifier), ctx)
      else if (identifier.includes("\\")) {
        if (groups > 0 || strings > 0 || !isSensitiveName(unnestedKey(identifier), ctx)) return undefined
        escapedName = true
      } else if (sourceStringPrefixLength(text, match.index) !== identifier.length) return undefined
    } else if (depth === 0) {
      // Strings joined without parentheses build one name as well.
      if (token === "+" && groups === 0 && strings > 0) continue
      if (token !== ":" || (!escapedName && groups === 0 && strings < 2)) return undefined
      return escapedName || sensitive || isSensitiveName(joined, ctx) ? match.index : undefined
    }
  }
  return undefined
}

/** Reads a key after every `{` or `,`, without regard to the surrounding
 * quoting, so that a script inside a string cannot hide it. With `literalOnly`,
 * the key counts only when a literal value follows it: that is where a secret is
 * written out, while destructuring and type declarations are ordinary code.
 * A script nested in strings carries extra backslashes, so the text is also read
 * with each level of them removed. Every pass at least halves a run of them.
 */
function hasSensitiveKeyExpression(text: string, ctx: InspectContext, literalOnly = false): boolean {
  for (let current = text; ;) {
    if (scanKeyExpressions(current, ctx, literalOnly)) return true
    if (!current.includes("\\")) return false
    accountWork(ctx, current.length)
    checkDeadline(ctx)
    const plain = unescapeOnce(current)
    if (plain === current) return false
    current = plain
  }
}

function scanKeyExpressions(text: string, ctx: InspectContext, literalOnly: boolean): boolean {
  let steps = 0
  for (const { index } of text.matchAll(/[{,]/g)) {
    if ((steps++ & 255) === 0) checkDeadline(ctx)
    const colon = sensitiveKeyColon(text, index + 1, ctx)
    if (colon === undefined) continue
    if (!literalOnly) return true
    LITERAL_VALUE.lastIndex = skipSourceComments(text, colon + 1)
    accountWork(ctx, LITERAL_VALUE.lastIndex - colon)
    if (LITERAL_VALUE.test(text)) return true
  }
  return false
}

function sourceObjectHasSensitiveKey(
  text: string, start: number, ctx: InspectContext, end = sourceObjectEnd(text, start, ctx),
): boolean {
  if (end === undefined) return true
  const candidate = text.slice(start, end)
  accountWork(ctx, candidate.length)
  if (hasSensitiveKeyExpression(candidate, ctx)) return true
  const state: SourceKeyContext = {
    canStartKey: true, modes: [], triple: false, escaped: false, lineComment: false, blockComment: false,
  }
  let cursor = 0
  let steps = 0
  while (cursor < candidate.length) {
    const index = cursor
    if ((steps++ & 4095) === 0) checkDeadline(ctx)
    const ch = candidate[index]
    if (state.canStartKey && (
      ch === "'" || ch === '"' || ch === "[" || isSourceKeyCharacter(ch) ||
      (ch === "\\" && candidate[index + 1] === "u")
    )) {
      let key = sourceKeyAt(candidate, index)
      if (key) {
        if (key.verifiable === false) return true
        if (key.literal) {
          let next = skipSourceComments(candidate, key.end)
          let adjacentSteps = 0
          while (next < candidate.length) {
            if ((adjacentSteps++ & 63) === 0) checkDeadline(ctx)
            const prefixLength = sourceStringPrefixLength(candidate, next)
            const quoteIndex = next + prefixLength
            if (candidate[quoteIndex] !== "'" && candidate[quoteIndex] !== '"') break
            const adjacent = readQuotedSourceKey(candidate, quoteIndex)
            if (!adjacent || adjacent.verifiable === false) return true
            if (key.name.length + adjacent.name.length >= 128) return true
            key = { name: key.name + adjacent.name, end: adjacent.end, literal: true }
            next = skipSourceComments(candidate, key.end)
          }
        }
        const colon = skipSourceComments(candidate, key.end)
        if (candidate[colon] === ":" && isSensitiveName(key.name, ctx)) return true
      }
    }
    cursor = advanceSourceKeyContext(candidate, index, state)
  }
  return false
}

/** Recognize a narrow set of unambiguous source-code object contexts. */
function sourceObjectCandidate(
  text: string, start: number, sourceFile: boolean, sourceFence: boolean, ctx: InspectContext,
  boundary?: number,
): number | false | undefined {
  if (text[start] !== "{") return undefined
  const next = skipSpace(text, start + 1)
  if (text[next] === '"' || text[next] === "}") return undefined
  const candidate = text.slice(start, start + 1024)
  const before = text.slice(Math.max(0, start - 256), start)
  const variableAssignment = /\b(?:const|let|var)\s+[$A-Z_a-z][\w$]*\s*=\s*$/.test(before)
  const pythonAssignment = /(?:^|[\r\n;])\s*[$A-Z_a-z][\w$]*\s*=\s*$/.test(before)
  const returnedObject = sourceFile && /\breturn\s*$/.test(before)
  const sourceContext = sourceFence || returnedObject ||
    (variableAssignment &&
      /^\{\s*[$A-Z_a-z][\w$]*\s*:/.test(candidate) &&
      /^\{[^{}]*\}\s*(?:satisfies|as)\s+[$A-Z_a-z][\w$]*(?:\s*;)?/.test(candidate)) ||
    (pythonAssignment && /^\{\s*'[^'\r\n]+'\s*:\s*(?:True|False|None)\b/.test(candidate))
  if (!sourceContext) return undefined
  // Source-shaped objects remain text only when their fields are benign.
  // Otherwise let the ordinary structured candidate path fail closed.
  const end = sourceObjectEnd(text, start, ctx, boundary)
  if (end === undefined) {
    if (boundary === undefined || !sourceFence ||
        sourceObjectHasSensitiveKey(text, start, ctx, boundary)) return false
    return boundary
  }
  if (sourceObjectHasSensitiveKey(text, start, ctx, end)) return false
  return end
}

function outermostFragments(fragments: Fragment[], ctx: InspectContext): Fragment[] {
  const selected: Fragment[] = []
  let maximumEnd = -1
  let index = 0
  let steps = 0
  while (index < fragments.length) {
    if ((steps++ & 4095) === 0) checkDeadline(ctx)
    const start = fragments[index].start
    let groupEnd = index + 1
    while (groupEnd < fragments.length && fragments[groupEnd].start === start) {
      if ((steps++ & 4095) === 0) checkDeadline(ctx)
      groupEnd++
    }
    for (let current = index; current < groupEnd; current++) {
      if ((steps++ & 4095) === 0) checkDeadline(ctx)
      const fragment = fragments[current]
      if (maximumEnd < fragment.end) selected.push(fragment)
    }
    for (let current = index; current < groupEnd; current++) {
      if ((steps++ & 4095) === 0) checkDeadline(ctx)
      maximumEnd = Math.max(maximumEnd, fragments[current].end)
    }
    index = groupEnd
  }
  return selected
}

/** Detect source-file syntax without treating every brace-bearing result as code. */
function sourceFileText(text: string): boolean {
  return /^(?:export\s+)?(?:async\s+)?function\s+[$A-Z_a-z][\w$]*\s*\(/m.test(text) ||
    /^(?:async\s+)?def\s+[A-Z_a-z]\w*\s*\(/m.test(text)
}

function skipSpace(text: string, from: number): number {
  let index = from
  while (index < text.length && /[\t\r\n ]/.test(text[index])) index++
  return index
}

/** Locate one balanced candidate; JSON.parse is still the syntax authority. */
function jsonEnd(text: string, start: number, ctx: InspectContext, depth: number): number {
  const stack: string[] = []
  let quoted = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    if ((i & 4095) === 0) checkDeadline(ctx)
    const ch = text[i]
    if (quoted) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') quoted = false
      continue
    }
    if (ch === '"') quoted = true
    else if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]")
      if (stack.length + depth > ctx.maxDepth + 1) throw new InspectionBlocked("max_depth_exceeded")
    } else if (ch === "}" || ch === "]") {
      if (stack.pop() !== ch) {
        throw new InspectionBlocked("nested_json_parse_failed", {
          format: "json",
          stage: "candidate_balance",
          failure: "mismatched_closer",
          offset: Math.min(i, text.length),
        }, "inline")
      }
      if (!stack.length) return i + 1
    }
  }
  throw new InspectionBlocked("nested_json_parse_failed", {
    format: "json",
    stage: "candidate_balance",
    failure: "unclosed_container",
    offset: Math.min(start, text.length),
  }, "inline")
}

/** Locate all recognized fences in one pass so independent matchers cannot
 * pair an opener across another fence's boundary.
 */
function fenceKind(info: string): Pick<OpenFence, "source" | "format"> | undefined {
  const language = info.trim().toLowerCase()
  if (SOURCE_LANGUAGES.has(language)) return { source: true }
  if (STRUCTURED_FORMATS.has(language as StructuredFormat)) {
    return { source: false, format: language as StructuredFormat }
  }
  return undefined
}

function matchingFence(stack: OpenFence[], delimiter: string): number {
  const isBacktick = delimiter.startsWith("\x60")
  // A closer belongs to the outermost compatible fence. In particular, a
  // parent closer must not be consumed by a shorter same-character opener
  // that CommonMark treats as literal content inside the parent.
  for (let index = 0; index < stack.length; index++) {
    const open = stack[index]
    if (open.delimiter.startsWith("\x60") === isBacktick && delimiter.length >= open.delimiter.length) {
      return index
    }
  }
  return -1
}

function recordClosedFence(
  open: OpenFence, end: number, fragments: Fragment[], sourceFences: SourceFence[], ctx: InspectContext,
): void {
  if (open.source) {
    sourceFences.push({ start: open.start, end })
  } else if (open.format) {
    accountWork(ctx, 64)
    fragments.push({ start: open.start, end, format: open.format })
  }
}

function closeFenceStack(
  stack: OpenFence[], delimiter: string, end: number,
  fragments: Fragment[], sourceFences: SourceFence[], ctx: InspectContext,
): void {
  const closing = matchingFence(stack, delimiter)
  if (closing < 0) return

  // A parent closer also ends nested source text. An incomplete structured
  // opener inside source code is text, not a fence that can consume later
  // content outside that source fence.
  for (let index = stack.length - 1; index > closing; index--) {
    if (stack[index].source) recordClosedFence(stack[index], end, fragments, sourceFences, ctx)
  }
  recordClosedFence(stack[closing], end, fragments, sourceFences, ctx)
  stack.length = closing
}

function rejectUnclosedFences(stack: OpenFence[], textLength: number): void {
  for (const open of stack) {
    if (open.source) {
      throw new InspectionBlocked("nested_json_parse_failed", {
        format: "json",
        stage: "fence",
        failure: "unclosed_fence",
        offset: Math.min(open.offset, textLength),
      }, "source_fence")
    }
    if (open.format === "json" || open.format === "jsonl") {
      throw new InspectionBlocked(open.format === "jsonl" ? "nested_jsonl_parse_failed" : "nested_json_parse_failed", {
        format: open.format,
        stage: "fence",
        failure: "unclosed_fence",
        offset: Math.min(open.offset, textLength),
      }, "explicit_fence")
    }
    if (open.format === "csv") throw new InspectionBlocked("invalid_table_quoting")
  }
}

function scanFences(text: string, ctx: InspectContext): FenceScan {
  const token = /^ {0,3}(\x60{3,}|~{3,})/gm
  const stack: OpenFence[] = []
  const fragments: Fragment[] = []
  const sourceFences: SourceFence[] = []
  let match: RegExpExecArray | null

  while ((match = token.exec(text))) {
    checkDeadline(ctx)
    const delimiter = match[1]
    const lineEnd = text.indexOf("\n", token.lastIndex)
    const infoEnd = lineEnd < 0 ? text.length : lineEnd
    const info = text.slice(token.lastIndex, infoEnd).replace(/\r$/, "").trim()
    const nextLine = lineEnd < 0 ? text.length : lineEnd + 1
    if (info) {
      const kind = fenceKind(info)
      if (kind) stack.push({
        start: nextLine, offset: match.index, delimiter, ...kind,
      })
      continue
    }
    closeFenceStack(stack, delimiter, match.index, fragments, sourceFences, ctx)
  }

  rejectUnclosedFences(stack, text.length)

  fragments.sort((a, b) => a.start - b.start)
  sourceFences.sort((a, b) => a.start - b.start)
  return { fragments, sourceFences }
}

/** A formerly rejected bracketed payload may contain loose field/column
 * syntax. Fail closed for sensitive or ambiguous fields that cannot be
 * attributed to a parsed structure. This is not a general code/YAML parser.
 */
function rejectLooseFields(text: string, ctx: InspectContext): void {
  if (/"(?:[^"\\\r\n]|\\.){1,128}"[ \t]*:/.test(text)) {
    throw new InspectionBlocked("ambiguous_mixed_fields")
  }
  const field = /(?:^|[\s;,])([\w.-]{1,128})[ \t]*:/g
  for (const match of text.matchAll(field)) {
    checkDeadline(ctx)
    if (isSensitiveName(match[1], ctx)) throw new InspectionBlocked("ambiguous_mixed_fields")
  }
  const assignment = /(?:^|[\s;,])([\w.-]{1,128})[ \t]*=[ \t]*([^\s;,]+)/g
  for (const match of text.matchAll(assignment)) {
    checkDeadline(ctx)
    if (isSensitiveName(match[1], ctx)) throw new InspectionBlocked("ambiguous_mixed_fields")
  }
  // An unquoted comma-separated array is neither a recognized prose label
  // nor JSON. In newly accepted bracketed prose it remains ambiguous.
  if (/\[[^\[\]\r\n]{0,256},[^\[\]\r\n]{0,256}\]/.test(text)) {
    throw new InspectionBlocked("ambiguous_mixed_fields")
  }
  const label = /\[([\w.-]{1,128})\](?:[ \t]+|:[ \t]*)(?=\S)/g
  for (const match of text.matchAll(label)) {
    checkDeadline(ctx)
    if (isSensitiveName(match[1], ctx)) throw new InspectionBlocked("ambiguous_mixed_fields")
  }
  // Unmarked table rows inside prose cannot establish reliable field
  // boundaries. Preserve strict whole/fenced table inspection; do not treat
  // a sensitive header with following data as a harmless log sentence.
  // A bare carriage return also ends a row. The whole line is kept as well.
  const rows = text.split(/\r?\n/).flatMap((line) => line.includes("\r") ? [line, ...line.split("\r")] : [line])
  for (const line of rows) {
    checkDeadline(ctx)
    for (const delimiter of [",", "|"]) {
      if (!line.includes(delimiter)) continue
      const names = line.split(delimiter).map((name) => name.trim().replace(/^"(.*)"$/, "$1"))
      // Short header-like cells, not a sentence which merely mentions a token.
      if (names.length > 1 && names.every((name) => name.length <= 64 && /^[\p{L}\p{N}_. -]*$/u.test(name)) &&
          names.some((name) => isSensitiveName(name, ctx))) {
        throw new InspectionBlocked("ambiguous_mixed_fields")
      }
    }
  }
}

interface NameJudgements {
  /** Lower-cased segments of the path rules that do not allow. */
  readonly segments: ReadonlySet<string>
  readonly anyName: boolean
  readonly judged: Map<string, boolean>
}

// Rules are built for one inspection and do not change during it.
const nameJudgements = new WeakMap<InspectContext["rules"], NameJudgements>()

function judgementsFor(rules: InspectContext["rules"]): NameJudgements {
  let cached = nameJudgements.get(rules)
  if (cached) return cached
  const segments = new Set<string>()
  let anyName = false
  for (const rule of [...rules.pathRules, ...rules.sensitivePaths]) {
    if (rule.decision === "ALLOW") continue
    for (const segment of rule.segments) segments.add(segment.toLowerCase())
    anyName ||= rule.segments.length === 1 && ["*", "**"].includes(rule.segments[0])
  }
  cached = { segments, anyName, judged: new Map() }
  nameJudgements.set(rules, cached)
  return cached
}

/** One name is judged many times, because scans repeat, and the work budget
 * counts only the characters read. So a judgement must not get slower with the
 * number of rules, and is made once for each name.
 */
function isSensitiveName(name: string, ctx: InspectContext): boolean {
  const { segments, anyName, judged } = judgementsFor(ctx.rules)
  let sensitive = judged.get(name)
  if (sensitive === undefined) {
    const field = fieldRuleDecision(name, ctx)
    const column = columnRuleDecision(name, ctx)
    sensitive = anyName || segments.has(name.toLowerCase()) || field === "BLOCK" || field === "REDACT" ||
      column === "BLOCK" || column === "REDACT" || Boolean(fieldRuleForKey(name))
    judged.set(name, sensitive)
  }
  return sensitive
}

/** The nearest fence edge that a candidate starting at index must not cross. */
function nextBoundary(index: number, end: number, ...spans: (SourceFence | undefined)[]): number {
  return Math.min(end, ...spans.flatMap((span) => span ? [span.start, span.end].filter((edge) => edge > index) : []))
}

/** A rule made only of wildcards depends on nesting that raw text cannot show. */
function dependsOnNesting(ctx: InspectContext): boolean {
  return [...ctx.rules.pathRules, ...ctx.rules.sensitivePaths].some((rule) =>
    rule.decision !== "ALLOW" && rule.segments.every((segment) => segment === "*" || segment === "**"))
}

/** True when the strict path cannot parse the candidate at `start`: brackets do
 * not balance, a fence cuts it, or JSON.parse rejects it. Other failures throw.
 */
function isUnparseable(
  text: string, start: number, fenceStart: number | undefined, ctx: InspectContext, depth: number,
): boolean {
  let end: number
  try {
    end = jsonEnd(text, start, ctx, depth)
  } catch (error) {
    if (!(error instanceof InspectionBlocked) || error.message !== "nested_json_parse_failed") throw error
    const diagnostic = error.parserDiagnostic
    // The scan is repeated for the next opener, so it must use the budget.
    accountWork(ctx, (diagnostic?.failure === "mismatched_closer" ? diagnostic.offset : text.length) - start)
    return true
  }
  accountWork(ctx, end - start)
  if (fenceStart !== undefined && end > fenceStart) return true
  try {
    JSON.parse(text.slice(start, end))
    return false
  } catch {
    return true
  }
}

/**
 * End of a positively recognized non-JSON candidate whose names and values
 * also pass the structured inspection. Undefined keeps the strict JSON path.
 */
function inspectedNonJsonEnd(
  text: string, start: number, limit: number, ctx: InspectContext, depth: number,
  inspectValue: (value: unknown) => boolean,
): number | undefined {
  if (dependsOnNesting(ctx)) return undefined
  const match = matchNonJson(text, start, limit, ctx, depth, decodeSourceKey)
  if (!match) return undefined
  accountWork(ctx, match.end - start)
  for (const name of match.names) {
    checkDeadline(ctx)
    if (isSensitiveName(name, ctx)) return undefined
    // The grammar is a guess too: a control character may be a plain backslash.
    const source = name.replace(/[\b\t\n\v\f\r]/g, (ch) => `\\${"btnvfr"["\b\t\n\v\f\r".indexOf(ch)]}`)
    if (source.includes("\\") && escapedNamePatterns(ctx, irregularRuleNames(ctx)).literal.test(source)) return undefined
  }
  return inspectValue(match.value) ? match.end : undefined
}

interface TextRange {
  readonly start: number
  readonly end: number
}

const MAX_FIELD_NAME = 1024
const MAX_NAME_GAP = 4096
const MAX_NAME_ENDS = 32
const MAX_NAME_PARTS = 16
const NAME_CHARACTER = /[\p{L}\p{M}\p{N}\p{Cf}\p{Cs}_$.\\-]/u

/** Start of the name that ends at `end`, including `\\u{...}` escapes.
 * Undefined when the name can continue before `floor`.
 */
function fieldNameStart(text: string, end: number, floor: number): number | undefined {
  let index = end
  while (index > floor) {
    if (NAME_CHARACTER.test(text[index - 1])) index--
    else if (text[index - 1] === "}") {
      const tail = text.slice(Math.max(0, index - 70), index)
      const escape = /\\u\{[0-9a-fA-F]{0,64}\}$/.exec(tail)
      if (!escape) {
        if (/[0-9a-fA-F]{65}\}$/.test(tail)) return undefined
        break
      }
      index -= escape[0].length
    } else break
  }
  if (floor > 0 && (index < floor || (index === floor &&
      (NAME_CHARACTER.test(text[floor - 1]) || text[floor - 1] === "}" || isQuote(text[floor - 1]))))) return undefined
  return index
}

/** Position before the string prefix, space and one `+` that can stand
 * between adjacent string literals. Undefined when the gap or another literal
 * can continue before `floor`.
 */
function literalGapStart(text: string, open: number, floor: number): number | undefined {
  let index = open
  while (index > floor && open - index < 2 && /[bruf]/i.test(text[index - 1])) index--
  const skipSpace = () => { while (index > floor && /\s/.test(text[index - 1])) index-- }
  skipSpace()
  if (index > floor && text[index - 1] === "+") {
    index--
    skipSpace()
  }
  if (floor > 0 && index === floor && /[\s+bruf"'\x60]/i.test(text[floor - 1])) return undefined
  return index
}

const isQuote = (ch: string | undefined): boolean => ch === "'" || ch === '"' || ch === "\x60"

/** The unquoted name ending at `nameEnd`, alone and joined with each adjacent
 * string literal before it. Undefined when they cannot be read completely.
 */
function plainNamesBefore(text: string, nameEnd: number, floor: number): string[] | undefined {
  let start = fieldNameStart(text, nameEnd, floor)
  if (start === undefined) return undefined
  const names = [text.slice(start, nameEnd)]
  while (start > floor && isQuote(text[start - 1])) {
    const close = literalGapStart(text, start - 1, floor)
    if (close === undefined) return undefined
    if (close <= floor || !isQuote(text[close - 1])) break
    const end = close - 1
    start = fieldNameStart(text, end, floor)
    if (start === undefined) return undefined
    if (start === end) break
    if (names.length === MAX_NAME_PARTS) return undefined
    names.push(text.slice(start, end) + names[names.length - 1])
  }
  return names
}

/** Raw content of the string literal closing at `end`, alone and joined with
 * each adjacent literal before it. Reading backwards from the separator keeps
 * earlier syntax irrelevant. Undefined when they cannot be read completely.
 */
function literalsBefore(text: string, end: number, floor: number): string[] | undefined {
  const contents: string[] = []
  let close: number | undefined = end
  while (close > floor && isQuote(text[close - 1])) {
    const quote = text[close - 1]
    const delimiter = close >= 3 && text.startsWith(quote.repeat(3), close - 3) ? quote.repeat(3) : quote
    const window = text.slice(floor, close - delimiter.length)
    let open = window.lastIndexOf(delimiter)
    while (open >= 0) {
      const escaped = isEscaped(text, floor + open, floor)
      if (escaped === undefined) return undefined
      if (!escaped) break
      open = open > 0 ? window.lastIndexOf(delimiter, open - 1) : -1
    }
    if (open < 0) {
      // The opening quote can stand before the part that was read.
      if (floor > 0) return undefined
      break
    }
    if (contents.length === MAX_NAME_PARTS) return undefined
    contents.push(window.slice(open + delimiter.length) + (contents[contents.length - 1] ?? ""))
    close = literalGapStart(text, floor + open, floor)
    if (close === undefined) return undefined
  }
  return contents
}

/** Undefined when the backslashes can continue before `floor`. */
function isEscaped(text: string, index: number, floor: number): boolean | undefined {
  let slashes = 0
  while (index - slashes > floor && text[index - slashes - 1] === "\\") slashes++
  if (floor > 0 && index - slashes === floor && text[floor - 1] === "\\") return undefined
  return slashes % 2 === 1
}

/** Positions before a separator where a field name can end: behind space,
 * comments, closing quotes, `]`, `?` and `!`. Every possible comment start is
 * followed, because a marker can also be part of a string. Undefined when the
 * text before the separator is too long or ambiguous to check.
 */
function fieldNameEnds(text: string, separator: number): Set<number> | undefined {
  const floor = Math.max(0, separator - MAX_NAME_GAP)
  const ends = new Set<number>()
  const starts = new Set([separator])
  for (const start of starts) {
    let end = start
    while (end > 0) {
      if (end <= floor || ends.size > MAX_NAME_ENDS || starts.size > MAX_NAME_ENDS) return undefined
      const ch = text[end - 1]
      if (ch === "\n") {
        const from = Math.max(floor, text.lastIndexOf("\n", end - 2) + 1)
        for (const comment of text.slice(from, end - 1).matchAll(/\/\/+|#+/g)) starts.add(from + comment.index)
        if (from === floor && floor > 0) return undefined
      }
      if (/\s/.test(ch)) {
        end--
        continue
      }
      ends.add(end)
      if (/[?!\]"'\x60]/.test(ch)) end--
      else if (text.startsWith("*/", end - 2)) {
        const open = text.slice(floor, end - 2).lastIndexOf("/*")
        if (open < 0) {
          if (floor > 0) return undefined
          break
        }
        end = floor + open
      } else break
    }
  }
  return ends
}

const HEX = "[0-9a-f]"
const byteEscape = (code: string): string => `(?:x${code}|u00${code}|u\\{0*${code}\\}|U0{6}${code})`
const NAMED_ESCAPE = "N\\{[^{}\\n]{1,80}\\}"
const CODE_ESCAPE = `(?:x${HEX}{2}|u${HEX}{4}|u\\{${HEX}+\\}|U${HEX}{8}|${NAMED_ESCAPE})`
// Escapes of ASCII letters, digits and `_`.
const WORD_ESCAPE = byteEscape("(?:3[0-9]|4[1-9a-f]|5[0-9af]|6[1-9a-f]|7[0-9a])")
// Escapes of controls, spaces and ASCII punctuation, which can end a name.
const GAP_CODE = `(?:[0-2]${HEX}|3[a-f]|40|5[b-e]|60|7[b-f]|[89]${HEX}|a0)`
const GAP_ESCAPE = `(?:${byteEscape(GAP_CODE)}|u\\{${HEX}\\}|u(?:20[0-6]${HEX}|3000)|${NAMED_ESCAPE})`
const GAP_OCTAL = "(?:0?[0-5]?[0-7]|0?7[2-7]|100|13[3-6]|140|17[3-7]|[23][0-7]{2})"

interface EscapedNames {
  /** A sensitive name in a dotted or spaced path. */
  readonly path: RegExp
  /** A sensitive name that is a whole literal, or a part between backslashes. */
  readonly literal: RegExp
  /** An irregular configured name at the end of the text. */
  readonly tail: RegExp | undefined
}

const escapedNames = new WeakMap<InspectContext["rules"], EscapedNames>()
// Each inspection has its own rules object, but the names rarely change.
let latestNames: { readonly key: string; readonly patterns: EscapedNames } | undefined

/** Every way to write one character of a name, with any number of backslashes. */
function escapedCharacter(ch: string): string {
  const codes = [ch, ch.toUpperCase()].filter((form) => [...form].length === 1).flatMap((form) => {
    const value = form.codePointAt(0) ?? 0
    const hex = value.toString(16)
    const units = form.split("").map((unit) => `u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
    return [units.join("\\\\+"), `u\\{0*${hex}\\}`, `U${hex.padStart(8, "0")}`,
      ...(value < 0x100 ? [`x${hex.padStart(2, "0")}`, `0{0,2}${value.toString(8)}`] : [])]
  })
  return `(?:${codes.join("|")}|${NAMED_ESCAPE})`
}

/**
 * Patterns for sensitive names in text with backslashes. Outside a proven
 * grammar a backslash can start an escape, separate two names (`C:\token`) or
 * only quote the next character, at any level of nesting and differently
 * within one name. So each character of a name may be written in any of these
 * ways, instead of decoding the text in one way and comparing the result.
 */
function escapedNamePatterns(ctx: InspectContext, irregular: readonly string[]): EscapedNames {
  const cached = escapedNames.get(ctx.rules)
  if (cached) return cached
  const names = configuredNames(ctx)
  const key = JSON.stringify(names)
  if (latestNames?.key === key) {
    escapedNames.set(ctx.rules, latestNames.patterns)
    return latestNames.patterns
  }
  const pattern = (name: string, before: string, gap: string, after: string): string => {
    const [first, ...rest] = [...name]
    const literal = (ch: string): string => ch.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")
    const any = (ch: string): string =>
      `(?:\\\\+\\r?\\n)?(?:\\\\*${literal(ch)}|\\\\+${escapedCharacter(ch)})`
    // Backslashes before the first character can also separate two names.
    return `(?:(?:${before}|(?<!\\\\)\\\\+(?:[bfnrtv]|${gap}|${GAP_OCTAL}|[^\\w\\s\\\\])\\s*)${any(first)}|` +
      `(?<!\\\\)(?:\\\\+\\s*${literal(first)}|\\\\{2,}${escapedCharacter(first)}))${rest.map(any).join("")}(?=${after})`
  }
  // The built-in rules look for a name between any other characters.
  const other = `(?!${WORD_ESCAPE})${CODE_ESCAPE}`
  const builtIn = SENSITIVE_FIELD_RULES.map((rule) => pattern(rule.id.slice("field:".length),
    "(?<![A-Za-z0-9_])", other, `[^A-Za-z0-9_\\\\]|$|\\\\+(?:${other}|(?!\\\\|${CODE_ESCAPE}))`))
  const end = `\\s*$|\\\\+(?:${GAP_ESCAPE}|(?!\\\\|${CODE_ESCAPE}))`
  const compile = (sources: readonly string[]): RegExp => new RegExp(sources.join("|"), "iu")
  const patterns: EscapedNames = {
    path: compile([...builtIn, ...names.map((name) => pattern(name, "^\\s*|(?<=[.$\\s])", GAP_ESCAPE, `${end}|[.$\\s]`))]),
    literal: compile([...builtIn, ...names.map((name) => pattern(name, "^\\s*", GAP_ESCAPE, end))]),
    tail: irregular.length === 0 ? undefined : compile(irregular.map((name) => pattern(name,
      /^[\p{L}\p{N}_]/u.test(name) ? "(?<![\\p{L}\\p{N}_])" : "", GAP_ESCAPE, "[\\s\\\\\"'\x60]*$"))),
  }
  escapedNames.set(ctx.rules, patterns)
  latestNames = { key, patterns }
  return patterns
}

/** Configured names that an identifier scan cannot return, such as names with
 * spaces or punctuation. The rules themselves say what to look for.
 */
function irregularRuleNames(ctx: InspectContext): string[] {
  return configuredNames(ctx).filter((name) => /[^\p{L}\p{M}\p{N}_]/u.test(name))
}

/** All names with a configured rule, in lower case. */
function configuredNames(ctx: InspectContext): string[] {
  const { rules } = ctx
  const names = new Set([...rules.sensitiveFields, ...rules.sensitiveColumns])
  for (const record of [rules.fieldRules, rules.columnRules]) {
    for (const [name, decision] of Object.entries(record)) if (decision !== "ALLOW") names.add(name)
  }
  for (const rule of [...rules.pathRules, ...rules.sensitivePaths]) {
    if (rule.decision !== "ALLOW") for (const segment of rule.segments) names.add(segment)
  }
  return [...names].map((name) => name.toLowerCase())
    .filter((name) => name && name !== "*" && name !== "**")
}

/**
 * True when raw text names a sensitive field before `:` or `=`. This does not
 * interpret the surrounding brackets, strings or comments, so they cannot hide
 * a field. Names are read whole, then checked by the ordinary field rules.
 * Only separators inside `ranges` count, but a name is read from the complete
 * text: a strictly inspected fragment such as `["name"]` can itself be a key.
 */
function hasSensitiveFieldName(
  text: string, ranges: readonly TextRange[], irregular: readonly string[], ctx: InspectContext,
): boolean {
  accountWork(ctx, ranges.reduce((length, range) => length + range.end - range.start, 0))
  const longest = irregular.reduce((length, name) => Math.max(length, name.length + 1), 0)
  const escaped = (): EscapedNames => escapedNamePatterns(ctx, irregular)
  const escapes = new RegExp(`\\\\+(?:${CODE_ESCAPE}|[0-7]{1,3})?`, "gi")
  const endsWithRuleName = (end: number): boolean => {
    if (longest === 0) return false
    const tail = text.slice(Math.max(0, end - longest), end).toLowerCase()
    if (irregular.some((name) => tail.endsWith(name) &&
      !(/^[\p{L}\p{N}_]/u.test(name) && /[\p{L}\p{N}_]$/u.test(tail.slice(0, -name.length))))) return true
    const start = Math.max(0, end - 12 * longest)
    const source = text.slice(start, end)
    if (!source.includes("\\")) return false
    // Too many escapes to be sure that the whole name was read.
    if (start > 0 && source.replace(escapes, "").length < longest) return true
    return escaped().tail?.test(source) ?? false
  }
  // Repeated names are common, and evaluating every rule for each is not cheap.
  const known = new Map<string, boolean>()
  const isSensitive = (raw: string, split: boolean): boolean => {
    const key = `${split ? "p" : "q"}${raw}`
    const cached = known.get(key)
    if (cached !== undefined) return cached
    // A character escape that cannot be decoded leaves the name unknown.
    const name = raw.includes("\\") ? decodeSourceKey(raw) : raw
    const parts = split && name !== undefined ? name.split(/[.$\s]+/) : []
    const result = (name === undefined && /\\[uUxN]/.test(raw)) ||
      (name !== undefined && isSensitiveName(name, ctx)) ||
      (parts.length > 1 && parts.some((part) => part !== "" && isSensitiveName(part, ctx))) ||
      (raw.includes("\\") && escaped()[split ? "path" : "literal"].test(raw))
    if (known.size < 1024) known.set(key, result)
    return result
  }
  const separators = /[:=]/g
  let steps = 0
  let range = 0
  for (let match = separators.exec(text); match; match = separators.exec(text)) {
    if ((steps++ & 255) === 0) checkDeadline(ctx)
    while (range < ranges.length && ranges[range].end <= match.index) range++
    if (range === ranges.length) break
    if (match.index < ranges[range].start) continue
    // Directly after another separator only a configured name can end.
    if (/[:=]/.test(text[match.index - 1] ?? "")) {
      if (endsWithRuleName(match.index)) return true
      continue
    }
    const ends = fieldNameEnds(text, match.index)
    if (!ends) return true
    for (const end of ends) {
      if (endsWithRuleName(end)) return true
      const floor = Math.max(0, end - Math.max(MAX_FIELD_NAME, longest))
      // Inline code in prose is not a key; a computed key needs a bracket.
      if (text[end - 1] !== "\x60" || text.slice(end, match.index).includes("]")) {
        const literals = literalsBefore(text, end, floor)
        if (!literals || literals.some((literal) => isSensitive(literal, false))) return true
      }
      const names = plainNamesBefore(text, end, floor)
      if (!names || names.some((name) => name !== "" && isSensitive(name, true))) return true
    }
  }
  return false
}

function unescapeOnce(text: string): string {
  return text.replace(/\\(?:u([0-9a-fA-F]{4})|([^]))/g, (_, code: string | undefined, ch: string) =>
    code !== undefined ? String.fromCharCode(parseInt(code, 16)) : /[bfnrt]/.test(ch) ? "\n" : ch)
}

/** The same check for a string or member name inside a strict fragment. */
export function hasSensitiveEmbeddedField(leaf: EmbeddedText, ctx: InspectContext): boolean {
  return embeddedFieldName(leaf, irregularRuleNames(ctx), ctx)
}

function embeddedFieldName(leaf: EmbeddedText, irregular: readonly string[], ctx: InspectContext): boolean {
  const { original } = leaf
  const check = (text: string, ranges: readonly TextRange[]): boolean =>
    hasSensitiveFieldName(text, ranges, irregular, ctx)
  if (check(original, [{ start: 0, end: original.length }])) return check(original, rangesNotReplaced(leaf, ctx))
  if (leaf.inspected !== undefined) return false
  // Strings inside a name are not walked, so read their escaped quotes too.
  // Each pass at least halves a run of backslashes.
  for (let text = original; text.includes("\\");) {
    const plain = unescapeOnce(text)
    if (plain === text) break
    if (check(plain, [{ start: 0, end: plain.length }])) return true
    text = plain
  }
  return false
}

/** Parts of the text whose replacement is not proven. A marker alone proves
 * nothing, because a pattern can replace only a part of a value.
 */
function rangesNotReplaced(leaf: EmbeddedText, ctx: InspectContext): TextRange[] {
  const { original, inspected } = leaf
  const all = [{ start: 0, end: original.length }]
  if (original.includes(REDACTED)) return all
  if (inspected?.endsWith(REDACTED)) {
    // Everything after the common start was replaced by one marker.
    const kept = inspected.slice(0, -REDACTED.length)
    if (original.startsWith(kept)) return [{ start: 0, end: kept.replace(/[:=]\s*$/, "").length }]
  }
  // A name is sent as JSON source, where an escape can hide it from the scan.
  if (inspected === undefined && (leaf.escaped || /["\\\p{Cc}]/u.test(original))) return all

  const recorded = ctx.detections.length
  const scan = (text: string, context = ctx): string => {
    accountWork(ctx, text.length)
    return inspectShellText(text, context, { count: 0 })
  }
  const builtIn: InspectContext = { ...ctx, detections: [], rules: { ...ctx.rules, contentRules: [] } }
  const assignments = new Map<string, boolean>()
  const isAssignment = (word: string): boolean => {
    const key = word.toLowerCase()
    let known = assignments.get(key)
    if (known === undefined) {
      known = scan(`${word}=x`, builtIn) === `${word}=${REDACTED}`
      if (assignments.size < 1024) assignments.set(key, known)
    }
    return known
  }
  const ranges: TextRange[] = []
  let masked = ""
  let start = 0
  let maskedTo = 0
  const total = quotes.map((quote) => countOf(original, quote, 0, original.length))
  const passed = quotes.map(() => 0)
  let counted = 0
  const assignment = /(?<!\w)(\w{1,40})(?!\w)(\s*)=\s*(\S+)/g
  for (let match = assignment.exec(original); match; match = assignment.exec(original)) {
    checkDeadline(ctx)
    const [found, word, space, value] = match
    if (!isAssignment(word)) {
      assignment.lastIndex = match.index + word.length
      continue
    }
    const valueStart = match.index + found.length - value.length
    const before = quotes.map((quote, i) => (passed[i] += countOf(original, quote, counted, valueStart)))
    counted = valueStart
    if (!isCompleteValue(value, before, total)) continue
    masked += `${original.slice(maskedTo, match.index)}${word}=${REDACTED}`
    ranges.push({ start, end: match.index + word.length + space.length })
    maskedTo = match.index + found.length
    // A value ending in a separator can itself name the text that follows.
    start = maskedTo - trailingSeparatorLength(value)
  }
  masked += original.slice(maskedTo)
  ranges.push({ start, end: original.length })
  // The output must be the same without the values, so it cannot contain them.
  const proven = scan(masked) === (inspected ?? scan(original))
  ctx.detections.length = recorded
  return proven ? ranges : all
}

/** Length from the first trailing separator through the end of the value. */
function trailingSeparatorLength(value: string): number {
  let suffixStart = value.length
  while (suffixStart > 0 && !/\w/.test(value[suffixStart - 1])) suffixStart--
  for (let index = suffixStart; index < value.length; index++) {
    if (value[index] === ":" || value[index] === "=") return value.length - index
  }
  return 0
}

const quotes = ["'", '"', "\x60"] as const

function countOf(text: string, ch: string, start: number, end: number): number {
  return text.slice(start, end).split(ch).length - 1
}

/** True when an unspaced value does not visibly continue after the space.
 * `before` and `total` count each quote before the value and in the text.
 */
function isCompleteValue(value: string, before: readonly number[], total: readonly number[]): boolean {
  if (/(?:^[:=])|\\/.test(value)) return false
  if ((value.match(/[([{]/g)?.length ?? 0) > (value.match(/[)\]}]/g)?.length ?? 0)) return false
  return quotes.every((quote, i) => {
    const inside = countOf(value, quote, 0, value.length)
    // One quote at the end closes a quotation around the assignment, provided
    // that all others pair up. Anywhere else it can open a longer value.
    return inside % 2 === 0 || (inside === 1 && before[i] % 2 === 1 && total[i] % 2 === 0 &&
      value.indexOf(quote) > 0 && !/\w/.test(value.slice(value.indexOf(quote))))
  })
}

/**
 * Inspect strict structured islands in text, then run the ordinary content
 * scanner over the reconstructed text. Non-JSON code and prose are not
 * blindly reinterpreted as a complete JSON document. All passes share the
 * caller's work/depth/deadline budgets; no source authority comes from text.
 */
export function inspectMixedText(
  text: string, ctx: InspectContext, findings: { count: number }, depth: number,
  inspect: (fragment: string, format: StructuredFormat, baseOffset: number, evidence: ParserEvidence) => string,
  inspectValue: (value: unknown) => boolean,
): string {
  if (!/[[{\x60~]/.test(text)) return inspectShellText(inspectProseTables(text, ctx, findings), ctx, findings)
  const bracketed = isBracketedText(text)
  // A tool call's arguments are commands and code that the model wrote. A
  // candidate that cannot be parsed there is inspected as text, not blocked.
  const textFallback = ctx.toolArguments === true && !ctx.databaseSource && !dependsOnNesting(ctx)
  accountWork(ctx, text.length)
  const scanned = scanFences(text, ctx)
  const fences = outermostFragments(scanned.fragments, ctx)
  const sourceFences = ctx.databaseSource ? [] : scanned.sourceFences
  const sourceFile = !ctx.databaseSource && sourceFileText(text)
  const parts: string[] = []
  let cursor = 0
  let fenceIndex = 0
  let sourceFenceIndex = 0
  let classified: number | undefined
  const embedded = ctx.embeddedText ?? []
  const embeddedStart = embedded.length
  const plainRanges: TextRange[] = []
  const appendPlain = (end: number) => {
    const plain = text.slice(cursor, end)
    if (bracketed) rejectLooseFields(plain, ctx)
    parts.push(plain)
    plainRanges.push({ start: cursor, end })
  }
  const appendFragment = (start: number, end: number, format: StructuredFormat, evidence: ParserEvidence) => {
    // Do not let observed fields in an embedded fragment authorize unrelated
    // text from a database source.
    if (ctx.databaseSource) throw new InspectionBlocked("database_mixed_content_unverifiable")
    accountWork(ctx, 64)
    appendPlain(start)
    const original = text.slice(start, end)
    const outer = ctx.embeddedText
    const recorded = embedded.length
    ctx.embeddedText = embedded
    const value = inspect(original, format, start, evidence)
    ctx.embeddedText = outer
    // Quotes and backslashes are the only escapes that nesting adds.
    if (/\\[^"\\]/.test(value)) {
      for (let i = recorded; i < embedded.length; i++) {
        if (embedded[i].inspected === undefined) embedded[i] = { ...embedded[i], escaped: true }
      }
    }
    accountWork(ctx, Math.max(0, utf8ByteLength(value) - utf8ByteLength(original)))
    parts.push(value)
    cursor = end
  }

  for (let index = 0; index < text.length;) {
    if ((index & 4095) === 0) checkDeadline(ctx)
    const fence = fences[fenceIndex]
    while (sourceFenceIndex < sourceFences.length && index >= sourceFences[sourceFenceIndex].end) {
      sourceFenceIndex++
    }
    const sourceFence = sourceFences[sourceFenceIndex]
    if (fence && index === fence.start) {
      appendFragment(fence.start, fence.end, fence.format, "explicit_fence")
      index = fence.end
      fenceIndex++
      continue
    }
    const insideSourceFence = sourceFence && index >= sourceFence.start && index < sourceFence.end
    let sourceObjectBoundary: number | undefined
    if (text[index] === "{") {
      if (fence && fence.start > index) sourceObjectBoundary = fence.start
      if (sourceFence && sourceFence.start > index) {
        sourceObjectBoundary = Math.min(sourceObjectBoundary ?? sourceFence.start, sourceFence.start)
      }
      if (insideSourceFence) {
        sourceObjectBoundary = Math.min(sourceObjectBoundary ?? sourceFence.end, sourceFence.end)
      }
    }
    const sourceObjectEndIndex = ctx.databaseSource
      ? undefined
      : sourceObjectCandidate(
        text, index, sourceFile, Boolean(insideSourceFence), ctx, sourceObjectBoundary,
      )
    if (typeof sourceObjectEndIndex === "number") {
      index = fence && sourceObjectEndIndex > fence.start ? fence.start : sourceObjectEndIndex
    } else if ((text[index] === "{" || text[index] === "[") &&
        (sourceObjectEndIndex === false || jsonCandidate(text, index))) {
      // A source object already refused above keeps its strict handling.
      const nonJsonEnd = ctx.databaseSource || sourceObjectEndIndex === false
        ? undefined
        : inspectedNonJsonEnd(text, index, nextBoundary(index, text.length, fence, sourceFence), ctx, depth, inspectValue)
      if (nonJsonEnd !== undefined) {
        // The span stays in the text for the final whole-text scan.
        classified ??= index
        index = nonJsonEnd
        continue
      }
      if (textFallback && sourceObjectEndIndex !== false && isUnparseable(text, index, fence?.start, ctx, depth)) {
        // Like a classified span: the text stays for the final scans, and
        // candidates inside it are still inspected.
        classified ??= index
        index++
        continue
      }
      const end = jsonEnd(text, index, ctx, depth)
      if (fence && end > fence.start) {
        throw new InspectionBlocked("nested_json_parse_failed", {
          format: "json",
          stage: "candidate_balance",
          failure: "unclosed_container",
          offset: Math.min(fence.start, text.length),
        }, "inline")
      }
      appendFragment(index, end, "json", "inline")
      index = end
    } else index++
  }
  appendPlain(text.length)
  // Before classification existed, such a candidate blocked the whole text and
  // thereby also protected fields around it that no parser had interpreted,
  // including those described inside the string values of strict fragments.
  const irregular = classified === undefined ? [] : irregularRuleNames(ctx)
  // Key expressions are read in what is sent: values are already replaced there,
  // and a value that is dropped as a whole is not sent at all.
  const output = parts.join("")
  const sent = !ctx.discardedValue
  if (classified !== undefined && (hasSensitiveFieldName(text, plainRanges, irregular, ctx) ||
      (sent && hasSensitiveKeyExpression(output, ctx)) ||
      embedded.slice(embeddedStart).some((leaf) => embeddedFieldName(leaf, irregular, ctx)))) {
    throw new InspectionBlocked("nested_json_parse_failed", {
      format: "json",
      stage: "strict_parse",
      failure: "invalid_json",
      offset: Math.min(classified, text.length),
    }, "inline")
  }
  // An object that opens with a computed key is not a JSON candidate, so no
  // check above reads it. A classified text was already read more strictly.
  if (sent && classified === undefined && hasSensitiveKeyExpression(output, ctx, true)) {
    throw new InspectionBlocked("ambiguous_mixed_fields")
  }
  checkDeadline(ctx)
  // Preserve the existing whole-text scanner (including custom patterns),
  // rather than scanning fragments only and dropping cross-span matches.
  // A table can have a fragment in a cell, so it is read in the joined text.
  return inspectShellText(inspectProseTables(output, ctx, findings), ctx, findings)
}
