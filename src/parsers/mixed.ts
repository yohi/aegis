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

/** Recognize a narrow set of unambiguous source-code object contexts. */
function sourceObjectCandidate(text: string, start: number, sourceFile: boolean): boolean {
  if (text[start] !== "{") return false
  const next = skipSpace(text, start + 1)
  if (text[next] === '"' || text[next] === "}") return false
  const before = text.slice(Math.max(0, start - 256), start)
  const candidate = text.slice(start, start + 1024)
  const variableAssignment = /\b(?:const|let|var)\s+[$A-Z_a-z][\w$]*\s*=\s*$/.test(before)
  if (variableAssignment &&
      /^\{\s*[$A-Z_a-z][\w$]*\s*:/.test(candidate) &&
      /^\{[^{}]*\}\s*(?:satisfies|as)\s+[$A-Z_a-z][\w$]*(?:\s*;)?/.test(candidate)) {
    return true
  }
  const pythonAssignment = /(?:^|[\r\n;])\s*[$A-Z_a-z][\w$]*\s*=\s*$/.test(before)
  if (pythonAssignment && /^\{\s*'[^'\r\n]+'\s*:\s*(?:True|False|None)\b/.test(candidate)) {
    return true
  }
  // A file-level source hint only recognizes locally placed return objects;
  // it must not exempt unrelated later candidates from structured inspection.
  return sourceFile && /\breturn\s*$/.test(before)
}

/** Detect source-file syntax without treating every brace-bearing result as code. */
function sourceFileText(text: string): boolean {
  return /^(?:export\s+)?(?:async\s+)?function\s+[$A-Z_a-z][\w$]*\s*\(/m.test(text) ||
    /^(?:async\s+)?def\s+[A-Z_a-z]\w*\s*\(/m.test(text)
}

/** Mark known source-language fences as text while keeping their body scanned. */
function sourceCodeFences(text: string, ctx: InspectContext): SourceFence[] {
  accountWork(ctx, text.length)
  const opening = /^ {0,3}(`{3,}|~{3,})[ \t]*(typescript|ts|javascript|js|python|py)[ \t]*\r?$/gmi
  const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/gm
  const out: SourceFence[] = []
  let match: RegExpExecArray | null
  while ((match = opening.exec(text))) {
    checkDeadline(ctx)
    const start = opening.lastIndex + 1
    closing.lastIndex = start
    let end: RegExpExecArray | null
    do {
      checkDeadline(ctx)
      end = closing.exec(text)
    } while (end && (end[1][0] !== match[1][0] || end[1].length < match[1].length))
    if (!end) {
      throw new InspectionBlocked("nested_json_parse_failed", {
        format: "json",
        stage: "fence",
        failure: "unclosed_fence",
        offset: Math.min(match.index, text.length),
      })
    }
    out.push({ start, end: end.index })
    opening.lastIndex = closing.lastIndex
  }
  return out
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

/** Find explicitly marked JSON/JSONL/CSV fences, even inside log text.
 * The body is strict and delimiters are preserved; no unknown-language
 * fence exempts its contents from ordinary mixed scanning.
 */
function fencedFragments(text: string, ctx: InspectContext): Fragment[] {
  const opening = /^ {0,3}(\x60{3,}|~{3,})[ \t]*(jsonl|json|csv)[ \t]*\r?$/gmi
  const closing = /^ {0,3}(\x60{3,}|~{3,})[ \t]*\r?$/gm
  const out: Fragment[] = []
  let match: RegExpExecArray | null
  while ((match = opening.exec(text))) {
    checkDeadline(ctx)
    const start = opening.lastIndex + 1
    const format = match[2].toLowerCase() as StructuredFormat
    closing.lastIndex = start
    let end: RegExpExecArray | null
    do {
      checkDeadline(ctx)
      end = closing.exec(text)
    } while (end && (end[1][0] !== match[1][0] || end[1].length < match[1].length))
    if (!end) {
      if (format === "json" || format === "jsonl") {
        throw new InspectionBlocked(format === "jsonl" ? "nested_jsonl_parse_failed" : "nested_json_parse_failed", {
          format,
          stage: "fence",
          failure: "unclosed_fence",
          offset: Math.min(match.index, text.length),
        })
      }
      throw new InspectionBlocked("invalid_table_quoting")
    }
    accountWork(ctx, 64)
    // End before the fence, retaining the body newline as part of the value.
    out.push({ start, end: end.index, format })
    opening.lastIndex = closing.lastIndex
  }
  return out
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
  const fences = fencedFragments(text, ctx)
  const sourceFences = ctx.databaseSource ? [] : sourceCodeFences(text, ctx)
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
    if (sourceFence && index >= sourceFence.start && index < sourceFence.end) {
      while (fenceIndex < fences.length && fences[fenceIndex].start < sourceFence.end) {
        fenceIndex++
      }
      index++
      continue
    }
    if (fence && index === fence.start) {
      appendFragment(fence.start, fence.end, fence.format)
      index = fence.end
      fenceIndex++
      continue
    }
    const sourceObject = !ctx.databaseSource && sourceObjectCandidate(text, index, sourceFile)
    if ((text[index] === "{" || text[index] === "[") &&
        !sourceObject && jsonCandidate(text, index)) {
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
