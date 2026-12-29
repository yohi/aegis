import { isLocationPath, isLocationRole, isLocationType } from "./parsers/location"
import type { ParserEvidence } from "./types"

export type TranscriptLookup =
  | { kind: "ready"; messages: readonly unknown[]; revertMessageID?: string }
  | { kind: "unavailable" }

export type DiagnosticLookup =
  | { kind: "found"; text: string }
  | { kind: "none" }
  | { kind: "unavailable" }

export type ParserSummary = {
  readonly format: string
  readonly stage: string
  readonly failure: string
  readonly offset: number
  readonly evidence?: ParserEvidence
  readonly offsetBasis?: "UTF-16 code units in inspected string"
}

export type ParsedDiagnostic = {
  readonly eventID: string
  readonly reason?: string
  readonly parser?: ParserSummary
  readonly inspection: string
}

export type ParsedHttpBlock = {
  readonly eventID: string
  readonly reason: string
  readonly parser?: ParserSummary
  readonly location?: string
  readonly items?: number
  readonly role?: string
  readonly type?: string
  readonly tool?: string
  readonly observedBytes?: number
  readonly limitBytes?: number
}

/** One candidate from the transcript. Its text passed a full-string grammar. */
export type BlockEntry = Omit<ParsedHttpBlock, "reason"> & {
  readonly boundary: "tool" | "http"
  readonly reason?: string
  readonly inspection?: string
  readonly text: string
  readonly time: number
}

export type BlockList =
  | { readonly kind: "ready"; readonly entries: readonly BlockEntry[]; readonly repeated: number }
  | { readonly kind: "unavailable" }

const toolName = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const maxDate = 8.64e15
/** Also the whole text of a block whose diagnostic could not be attached. */
export const BLOCK_MARKER = "[AEGIS BLOCKED: sensitive data removed]"
const reasons = new Set([
  "HTTP_BODY_SIZE_LIMIT",
  "HTTP_OUTPUT_SIZE_LIMIT",
  "HTTP_BODY_READ_TIMEOUT",
  "INVALID_UTF8",
  "AUDIT_WRITE_FAILED",
  "INPUT_SIZE_LIMIT",
  "WORK_BUDGET_LIMIT",
  "DEPTH_LIMIT",
  "DEADLINE",
  "HTTP_JSON_PARSE_FAILED",
  "HTTP_JSONL_PARSE_FAILED",
  "NESTED_JSON_PARSE_FAILED",
  "NESTED_JSONL_PARSE_FAILED",
  "AMBIGUOUS_STRUCTURED_TEXT",
  "TABLE_PARSE_FAILED",
  "POLICY_BLOCK",
  "DATABASE_ALLOWLIST",
  "UNKNOWN_SOURCE",
  "INTERNAL_ERROR",
])

type Candidate = {
  readonly text: string
  readonly partTime: number
  readonly parentTime?: number
  readonly messageIndex: number
  readonly partIndex: number
  readonly boundary: "tool" | "http"
  readonly tool?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key))
}

export function parseAegisDiagnostic(text: string): ParsedDiagnostic | undefined {
  if (text.length > 1024) return undefined
  if (new TextEncoder().encode(text).byteLength > 1024) return undefined
  const lines = text.split("\n")
  if (lines.some((line) => line.length === 0) || lines[0] !== BLOCK_MARKER) return undefined
  if (lines.length < 6 || lines.length > 10) return undefined
  const event = /^Event: ([A-Za-z0-9_-]{8,64})$/.exec(lines[1] ?? "")
  if (!event) return undefined

  let index = 2
  let reason: string | undefined
  if (lines[index]?.startsWith("Reason: ")) {
    const match = /^Reason: ([A-Z0-9_]+)\.$/.exec(lines[index] ?? "")
    if (!match || !reasons.has(match[1]!)) return undefined
    reason = match[1]
    index += 1
  }

  let parser: ParserSummary | undefined
  if (lines[index]?.startsWith("Parser: ")) {
    const match = /^Parser: (json|jsonl) \/ (candidate_balance|strict_parse|fence) \/ (unclosed_container|mismatched_closer|invalid_json|duplicate_keys|unclosed_fence) \/ offset (0|[1-9][0-9]*)$/.exec(
      lines[index] ?? "",
    )
    if (!match || Number(match[4]) > 16_777_216) return undefined
    parser = { format: match[1]!, stage: match[2]!, failure: match[3]!, offset: Number(match[4]) }
    index += 1
  }

  if (lines[index]?.startsWith("Parser evidence: ")) {
    const match = /^Parser evidence: (whole_text|explicit_fence|source_fence|inline)$/.exec(lines[index] ?? "")
    if (!match || lines[index + 1] !== "Parser offset basis: UTF-16 code units in inspected string" || !parser) {
      return undefined
    }
    parser = {
      ...parser,
      evidence: match[1] as ParserEvidence,
      offsetBasis: "UTF-16 code units in inspected string",
    }
    index += 2
  }

  const next = reason === "DATABASE_ALLOWLIST"
    ? "Next: review the configured source allowlist; keep protection enabled."
    : reason === "POLICY_BLOCK"
      ? "Next: review the source policy and boundary; keep protection enabled."
      : "Next: inspect the input structure or configured limits; keep protection enabled."

  const inspection = /^Inspection: (complete|failed|not_inspected|unknown)$/.exec(lines[index] ?? "")
  if (lines.length !== index + 4 || !inspection ||
    lines[index + 1] !== "Applied Action: BLOCK" ||
    lines[index + 2] !== "Original content withheld." ||
    lines[index + 3] !== next) return undefined
  return {
    eventID: event[1]!,
    ...(reason ? { reason } : {}),
    ...(parser ? { parser } : {}),
    inspection: inspection[1]!,
  }
}

const count = "(0|[1-9][0-9]{0,8})"
const httpBlock = new RegExp(
  "^Request blocked by Aegis inspection: ([A-Z0-9_]+)" +
  `(?: \\(observed bytes read so far: ${count}(?:, limit: ${count})?\\))?` +
  "(?:; http parser: (json|jsonl) / (candidate_balance|strict_parse|fence)" +
  " / (unclosed_container|mismatched_closer|invalid_json|duplicate_keys|unclosed_fence)" +
  "(?: / (?:heuristic|strict) (?:whole_text|explicit_fence|source_fence|inline))?" +
  ` / offset ${count} in containing string)?` +
  "(?:; location: ([A-Za-z0-9_.*\\[\\]]{1,400})" +
  `(?:; items: ${count})?(?:; role: ([a-z]{1,16}))?(?:; type: ([a-z_]{1,32}))?` +
  "(?:; tool: ([A-Za-z0-9][A-Za-z0-9_.:-]{0,63}))?)?" +
  "; event: ([A-Za-z0-9_-]{8,64})$",
)

/** The whole message an HTTP block leaves on the assistant turn. */
export function parseAegisHttpBlock(text: string): ParsedHttpBlock | undefined {
  if (text.length > 1024 || text.includes("\n")) return undefined
  const match = httpBlock.exec(text)
  if (!match || !reasons.has(match[1]!)) return undefined
  const [, reason, observed, limit, format, stage, failure, offset, location, items, role, type, tool, eventID] = match
  // Location fields are fixed words and indices; anything else is not a candidate.
  if ((location && !isLocationPath(location)) || (role && !isLocationRole(role)) || (type && !isLocationType(type))) {
    return undefined
  }
  return {
    eventID: eventID!,
    reason: reason!,
    ...(format ? { parser: { format, stage: stage!, failure: failure!, offset: Number(offset) } } : {}),
    ...(location ? { location } : {}),
    ...(items ? { items: Number(items) } : {}),
    ...(role ? { role } : {}),
    ...(type ? { type } : {}),
    ...(tool ? { tool } : {}),
    ...(observed ? { observedBytes: Number(observed) } : {}),
    ...(limit ? { limitBytes: Number(limit) } : {}),
  }
}

function extractPart(partValue: unknown, messageValue: Record<string, unknown>, messageIndex: number, partIndex: number): Candidate | undefined {
  const part = record(partValue)
  if (!part || part.type !== "tool" ||
    typeof part.id !== "string" || typeof part.name !== "string" ||
    !hasOnlyKeys(part, ["type", "id", "name", "executed", "native", "state", "time"])) return undefined
  const state = record(part.state)
  const time = record(part.time)
  if (!state || !time || typeof time.created !== "number" || !Number.isFinite(time.created)) return undefined

  let text: unknown
  if (state.status === "completed") {
    if (!hasOnlyKeys(state, ["status", "input", "content", "metadata"]) ||
      !record(state.input) || !Array.isArray(state.content) || state.content.length !== 1) return undefined
    const content = record(state.content[0])
    if (!content || !hasOnlyKeys(content, ["type", "text"]) || content.type !== "text" ||
      typeof content.text !== "string") return undefined
    text = content.text
  } else if (state.status === "error") {
    if (!hasOnlyKeys(state, ["status", "input", "error", "content", "metadata"]) ||
      !record(state.input) || state.content !== undefined) return undefined
    const error = record(state.error)
    if (!error || typeof error.type !== "string" || typeof error.message !== "string") return undefined
    text = error.message
  } else {
    return undefined
  }
  if (typeof text !== "string" || !parseAegisDiagnostic(text)) return undefined

  const partTime = Object.hasOwn(time, "completed")
    ? time.completed
    : time.created
  if (typeof partTime !== "number" || !Number.isFinite(partTime)) return undefined

  const parent = parentCreated(messageValue)
  if (!parent.ok) return undefined

  return {
    text,
    partTime,
    ...(parent.time === undefined ? {} : { parentTime: parent.time }),
    messageIndex,
    partIndex,
    boundary: "tool",
    ...(toolName.test(part.name) ? { tool: part.name } : {}),
  }
}

function parentCreated(messageValue: Record<string, unknown>): { ok: boolean; time?: number } {
  if (messageValue.time === undefined) return { ok: true }
  const time = record(messageValue.time)
  if (!time) return { ok: false }
  if (!Object.hasOwn(time, "created")) return { ok: true }
  return typeof time.created === "number" && Number.isFinite(time.created)
    ? { ok: true, time: time.created }
    : { ok: false }
}

/** An HTTP block is the error of an assistant turn or of a failed compaction. */
function extractError(messageValue: Record<string, unknown>, messageIndex: number): Candidate | undefined {
  if (messageValue.type !== "assistant" &&
    !(messageValue.type === "compaction" && messageValue.status === "failed")) return undefined
  const text = record(messageValue.error)?.message
  if (typeof text !== "string" || !parseAegisHttpBlock(text)) return undefined
  const time = record(messageValue.time)
  const partTime = time && Object.hasOwn(time, "completed") ? time.completed : time?.created
  const parent = parentCreated(messageValue)
  if (typeof partTime !== "number" || !Number.isFinite(partTime) || !parent.ok) return undefined
  return {
    text,
    partTime,
    ...(parent.time === undefined ? {} : { parentTime: parent.time }),
    messageIndex,
    partIndex: Array.isArray(messageValue.content) ? messageValue.content.length : 0,
    boundary: "http",
  }
}

/** Index of the first reverted message, or undefined when the boundary is unknown. */
function visibleEnd(messages: readonly unknown[], revertMessageID: unknown): number | undefined {
  if (revertMessageID === undefined) return messages.length
  if (typeof revertMessageID !== "string") return undefined
  const boundary = messages.findIndex((message) => record(message)?.id === revertMessageID)
  return boundary < 0 ? undefined : boundary
}

function toEntry(candidate: Candidate): BlockEntry | undefined {
  if (Math.abs(candidate.partTime) > maxDate) return undefined
  const base = { boundary: candidate.boundary, text: candidate.text, time: candidate.partTime }
  if (candidate.boundary === "http") {
    const parsed = parseAegisHttpBlock(candidate.text)
    return parsed && { ...parsed, ...base }
  }
  const parsed = parseAegisDiagnostic(candidate.text)
  return parsed && { ...parsed, ...base, ...(candidate.tool ? { tool: candidate.tool } : {}) }
}

/**
 * Every tool and HTTP block candidate in a loaded transcript, newest first.
 * A repeated Event ID keeps its earliest occurrence: an echo follows its source.
 */
export function listAegisDiagnostics(input: {
  readonly messages: readonly unknown[]
  readonly revertMessageID?: string
}): BlockList {
  try {
    const end = visibleEnd(input.messages, input.revertMessageID)
    if (end === undefined) return { kind: "unavailable" }
    const candidates: Candidate[] = []
    for (let messageIndex = 0; messageIndex < end; messageIndex += 1) {
      const message = record(input.messages[messageIndex])
      if (!message) continue
      if (message.type === "assistant" && Array.isArray(message.content)) {
        for (let partIndex = 0; partIndex < message.content.length; partIndex += 1) {
          const candidate = extractPart(message.content[partIndex], message, messageIndex, partIndex)
          if (candidate) candidates.push(candidate)
        }
      }
      const failure = extractError(message, messageIndex)
      if (failure) candidates.push(failure)
    }
    candidates.sort((left, right) => later(left, right) ? 1 : later(right, left) ? -1 : 0)
    const seen = new Set<string>()
    const entries: BlockEntry[] = []
    let repeated = 0
    for (const candidate of candidates) {
      const entry = toEntry(candidate)
      if (!entry) continue
      if (seen.has(entry.eventID)) repeated += 1
      else {
        seen.add(entry.eventID)
        entries.push(entry)
      }
    }
    return { kind: "ready", entries: entries.reverse(), repeated }
  } catch {
    return { kind: "unavailable" }
  }
}

function later(left: Candidate, right: Candidate): boolean {
  if (left.partTime !== right.partTime) return left.partTime > right.partTime
  if (left.parentTime !== right.parentTime) {
    if (left.parentTime === undefined) return false
    if (right.parentTime === undefined) return true
    return left.parentTime > right.parentTime
  }
  if (left.messageIndex !== right.messageIndex) return left.messageIndex > right.messageIndex
  return left.partIndex > right.partIndex
}

export function findLatestAegisDiagnostic(input: TranscriptLookup): DiagnosticLookup {
  try {
    if (!input || input.kind === "unavailable") return { kind: "unavailable" }
    if (input.kind !== "ready" || !Array.isArray(input.messages)) return { kind: "unavailable" }
    if (input.messages.length === 0) return { kind: "unavailable" }

    const end = visibleEnd(input.messages, input.revertMessageID)
    if (end === undefined) return { kind: "unavailable" }

    let latest: Candidate | undefined
    for (let messageIndex = 0; messageIndex < end; messageIndex += 1) {
      const message = record(input.messages[messageIndex])
      if (!message || message.type !== "assistant" || !Array.isArray(message.content)) continue
      for (let partIndex = 0; partIndex < message.content.length; partIndex += 1) {
        const candidate = extractPart(message.content[partIndex], message, messageIndex, partIndex)
        if (candidate && (!latest || later(candidate, latest))) latest = candidate
      }
    }
    return latest ? { kind: "found", text: latest.text } : { kind: "none" }
  } catch {
    return { kind: "unavailable" }
  }
}
