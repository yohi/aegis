import { fieldRuleForKey } from "../scanners/patterns"
import { isBracketedText } from "./detect"
import { inspectShellText } from "./text"
import {
  accountWork, checkDeadline, columnRuleDecision, fieldRuleDecision,
  InspectionBlocked, utf8ByteLength, type InspectContext,
} from "./context"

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
    return /^[\w$.-]{1,128}\s*:/.test(text.slice(next, next + 256))
  }
  if (ch === '"' || ch === "'" || ch === "{" || ch === "[" || ch === "]") return true
  // Numeric indexes and literal arrays are valid JSON fragments. Numbered
  // log prefixes/timestamps are prose unless a JSON delimiter follows.
  return /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)\s*[,\]]/.test(text.slice(next, next + 256))
}

function sourceObjectEnd(text: string, start: number, ctx: InspectContext): number {
  let depth = 0
  let quote: string | undefined
  let triple = false
  let escaped = false
  const modes: Array<{ kind: "template" } | { kind: "expression"; depth: number }> = []
  let lineComment = false
  let blockComment = false
  for (let index = start; index < text.length; index++) {
    if ((index & 4095) === 0) checkDeadline(ctx)
    const ch = text[index]
    const mode = modes[modes.length - 1]
    if (mode?.kind === "template") {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === "\x60") modes.pop()
      else if (ch === "$" && text[index + 1] === "{") {
        modes.push({ kind: "expression", depth: 0 })
        index++
      }
      continue
    }
    if (lineComment) {
      if (ch === "\n" || ch === "\r") lineComment = false
      continue
    }
    if (blockComment) {
      if (ch === "*" && text[index + 1] === "/") {
        blockComment = false
        index++
      }
      continue
    }
    if (quote) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (triple
        ? ch === quote && text[index + 1] === quote && text[index + 2] === quote
        : ch === quote) {
        index += triple ? 2 : 0
        quote = undefined
        triple = false
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      triple = text[index + 1] === ch && text[index + 2] === ch
      if (triple) index += 2
    } else if (ch === "\x60") modes.push({ kind: "template" })
    else if (ch === "/" && text[index + 1] === "/") {
      lineComment = true
      index++
    } else if (ch === "/" && text[index + 1] === "*") {
      blockComment = true
      index++
    } else if (ch === "#") lineComment = true
    else if (ch === "/") return text.length
    else if (mode?.kind === "expression") {
      if (ch === "{") mode.depth++
      else if (ch === "}") {
        if (mode.depth === 0) modes.pop()
        else mode.depth--
      }
    } else if (ch === "{") depth++
    else if (ch === "}" && --depth === 0) return index + 1
  }
  return text.length
}

function sourceObjectHasSensitiveKey(text: string, start: number, ctx: InspectContext): boolean {
  const candidate = text.slice(start, sourceObjectEnd(text, start, ctx))
  accountWork(ctx, candidate.length)
  const uncommented = candidate.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?\*\/|#[^\r\n]*/g,
    (match, quoted: string | undefined) => quoted ?? " ".repeat(match.length),
  )
  const key = /(?:^|[\s{;,])(?:"([^"\r\n]{1,128})"|'([^'\r\n]{1,128})'|([\w$.-]{1,128})|\[\s*(?:"([^"\r\n]{1,128})"|'([^'\r\n]{1,128})')\s*\])(?:[ \t\r\n]|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|#[^\r\n]*)*:/g
  for (const match of uncommented.matchAll(key)) {
    checkDeadline(ctx)
    const name = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5]
    if (isSensitiveName(name, ctx)) return true
  }
  return false
}

/** Recognize a narrow set of unambiguous source-code object contexts. */
function sourceObjectCandidate(
  text: string, start: number, sourceFile: boolean, sourceFence: boolean, ctx: InspectContext,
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
  if (sourceObjectHasSensitiveKey(text, start, ctx)) return false
  return sourceObjectEnd(text, start, ctx)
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
        })
      }
      if (!stack.length) return i + 1
    }
  }
  throw new InspectionBlocked("nested_json_parse_failed", {
    format: "json",
    stage: "candidate_balance",
    failure: "unclosed_container",
    offset: Math.min(start, text.length),
  })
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
      })
    }
    if (open.format === "json" || open.format === "jsonl") {
      throw new InspectionBlocked(open.format === "jsonl" ? "nested_jsonl_parse_failed" : "nested_json_parse_failed", {
        format: open.format,
        stage: "fence",
        failure: "unclosed_fence",
        offset: Math.min(open.offset, textLength),
      })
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
  for (const line of text.split(/\r?\n/)) {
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

function isSensitiveName(name: string, ctx: InspectContext): boolean {
  const field = fieldRuleDecision(name, ctx)
  const column = columnRuleDecision(name, ctx)
  const lc = name.toLowerCase()
  const configuredPath = [...ctx.rules.pathRules, ...ctx.rules.sensitivePaths].some((rule) =>
    rule.decision !== "ALLOW" && (rule.segments.some((segment) => segment.toLowerCase() === lc) ||
      (rule.segments.length === 1 && ["*", "**"].includes(rule.segments[0]))))
  return configuredPath || field === "BLOCK" || field === "REDACT" ||
    column === "BLOCK" || column === "REDACT" || Boolean(fieldRuleForKey(name))
}

/**
 * Inspect strict structured islands in text, then run the ordinary content
 * scanner over the reconstructed text. Non-JSON code and prose are not
 * blindly reinterpreted as a complete JSON document. All passes share the
 * caller's work/depth/deadline budgets; no source authority comes from text.
 */
export function inspectMixedText(
  text: string, ctx: InspectContext, findings: { count: number }, depth: number,
  inspect: (fragment: string, format: StructuredFormat, baseOffset: number) => string,
): string {
  if (!/[[{\x60~]/.test(text)) return inspectShellText(text, ctx, findings)
  const bracketed = isBracketedText(text)
  accountWork(ctx, text.length)
  const scanned = scanFences(text, ctx)
  const fences = scanned.fragments.filter((fragment) =>
    !scanned.fragments.some((outer) => outer.start < fragment.start && outer.end >= fragment.end))
  const sourceFences = ctx.databaseSource ? [] : scanned.sourceFences
  const sourceFile = !ctx.databaseSource && sourceFileText(text)
  const parts: string[] = []
  let cursor = 0
  let fenceIndex = 0
  let sourceFenceIndex = 0
  const appendPlain = (end: number) => {
    const plain = text.slice(cursor, end)
    if (bracketed) rejectLooseFields(plain, ctx)
    parts.push(plain)
  }
  const appendFragment = (start: number, end: number, format: StructuredFormat) => {
    // Do not let observed fields in an embedded fragment authorize unrelated
    // text from a database source.
    if (ctx.databaseSource) throw new InspectionBlocked("database_mixed_content_unverifiable")
    accountWork(ctx, 64)
    appendPlain(start)
    const original = text.slice(start, end)
    const value = inspect(original, format, start)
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
      appendFragment(fence.start, fence.end, fence.format)
      index = fence.end
      fenceIndex++
      continue
    }
    const insideSourceFence = sourceFence && index >= sourceFence.start && index < sourceFence.end
    const sourceObjectEndIndex = !ctx.databaseSource &&
      sourceObjectCandidate(text, index, sourceFile, Boolean(insideSourceFence), ctx)
    if (typeof sourceObjectEndIndex === "number") {
      index = sourceObjectEndIndex
    } else if ((text[index] === "{" || text[index] === "[") &&
        (sourceObjectEndIndex === false || jsonCandidate(text, index))) {
      const end = jsonEnd(text, index, ctx, depth)
      if (fence && end > fence.start) {
        throw new InspectionBlocked("nested_json_parse_failed", {
          format: "json",
          stage: "candidate_balance",
          failure: "unclosed_container",
          offset: Math.min(fence.start, text.length),
        })
      }
      appendFragment(index, end, "json")
      index = end
    } else index++
  }
  appendPlain(text.length)
  checkDeadline(ctx)
  // Preserve the existing whole-text scanner (including custom patterns),
  // rather than scanning fragments only and dropping cross-span matches.
  return inspectShellText(parts.join(""), ctx, findings)
}
