export type TranscriptLookup =
  | { kind: "ready"; messages: readonly unknown[]; revertMessageID?: string }
  | { kind: "unavailable" }

export type DiagnosticLookup =
  | { kind: "found"; text: string }
  | { kind: "none" }
  | { kind: "unavailable" }

const marker = "[AEGIS BLOCKED: sensitive data removed]"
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
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key))
}

function isDiagnostic(text: string): boolean {
  if (text.length > 1024) return false
  if (new TextEncoder().encode(text).byteLength > 1024) return false
  const lines = text.split("\n")
  if (lines.some((line) => line.length === 0) || lines[0] !== marker) return false
  if (lines.length < 6 || lines.length > 8 || !/^Event: [A-Za-z0-9_-]{8,64}$/.test(lines[1] ?? "")) return false

  let index = 2
  let reason: string | undefined
  if (lines[index]?.startsWith("Reason: ")) {
    const match = /^Reason: ([A-Z0-9_]+)\.$/.exec(lines[index] ?? "")
    if (!match || !reasons.has(match[1]!)) return false
    reason = match[1]
    index += 1
  }

  if (lines[index]?.startsWith("Parser: ")) {
    const match = /^Parser: (json|jsonl) \/ (candidate_balance|strict_parse|fence) \/ (unclosed_container|mismatched_closer|invalid_json|duplicate_keys|unclosed_fence) \/ offset (0|[1-9][0-9]*)$/.exec(
      lines[index] ?? "",
    )
    if (!match || Number(match[4]) > 16_777_216) return false
    index += 1
  }

  const next = reason === "DATABASE_ALLOWLIST"
    ? "Next: review the configured source allowlist; keep protection enabled."
    : reason === "POLICY_BLOCK"
      ? "Next: review the source policy and boundary; keep protection enabled."
      : "Next: inspect the input structure or configured limits; keep protection enabled."

  return lines.length === index + 4 &&
    /^Inspection: (complete|failed|not_inspected|unknown)$/.test(lines[index] ?? "") &&
    lines[index + 1] === "Applied Action: BLOCK" &&
    lines[index + 2] === "Original content withheld." &&
    lines[index + 3] === next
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
      !record(state.input) || Object.hasOwn(state, "content")) return undefined
    const error = record(state.error)
    if (!error || typeof error.type !== "string" || typeof error.message !== "string") return undefined
    text = error.message
  } else {
    return undefined
  }
  if (typeof text !== "string" || !isDiagnostic(text)) return undefined

  const partTime = Object.hasOwn(time, "completed")
    ? time.completed
    : time.created
  if (typeof partTime !== "number" || !Number.isFinite(partTime)) return undefined

  let parentTime: number | undefined
  if (messageValue.time !== undefined) {
    const parentTimeValue = record(messageValue.time)
    if (!parentTimeValue) return undefined
    if (Object.hasOwn(parentTimeValue, "created")) {
      if (typeof parentTimeValue.created !== "number" || !Number.isFinite(parentTimeValue.created)) return undefined
      parentTime = parentTimeValue.created
    }
  }

  return {
    text,
    partTime,
    ...(parentTime === undefined ? {} : { parentTime }),
    messageIndex,
    partIndex,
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

    let end = input.messages.length
    if (input.revertMessageID !== undefined) {
      if (typeof input.revertMessageID !== "string") return { kind: "unavailable" }
      const boundaryIndex = input.messages.findIndex((messageValue) => {
        const message = record(messageValue)
        return message?.id === input.revertMessageID
      })
      if (boundaryIndex < 0) return { kind: "unavailable" }
      end = boundaryIndex
    }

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
