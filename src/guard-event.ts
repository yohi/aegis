import type {
  ApplicationFailureReason,
  ApplicationStatus,
  Boundary,
  Decision,
  GuardOutcome,
  InspectionReason,
  InspectionStatus,
  ParserDiagnostic,
  ParserEvidence,
  SafeRuleCode,
} from "./types"

export type GuardAction = "allow" | "redact" | "block"
export type GuardCategory = "credential" | "policy" | "allowlist" | "inspection-failure" | "other"
export type ExecutionKind = "primary" | "compaction" | "title" | "generate"

export interface GuardEvent extends GuardOutcome {
  readonly eventID: string
  readonly timestamp: string
  readonly boundary: Boundary
  readonly mode: "ENFORCE"
  readonly category?: GuardCategory
  /** Bytes observed up to the decision; on interrupted HTTP reads this is a lower bound. */
  readonly observedBytes?: number
  readonly limitBytes?: number
  readonly sessionID?: string
  readonly tool?: string
  readonly agent?: string
  readonly executionKind?: ExecutionKind
  readonly ruleCode?: SafeRuleCode
}

export interface GuardEventInput extends GuardOutcome {
  readonly eventID?: string
  readonly boundary: Boundary
  readonly category?: string
  readonly observedBytes?: number
  readonly limitBytes?: number
  readonly sessionID?: string
  readonly tool?: string
  readonly agent?: string
  readonly executionKind?: string
  readonly ruleCode?: SafeRuleCode
}

export type GuardEventSink = (event: GuardEvent) => void

/**
 * Fixed text: the requested path is never echoed to the model, the audit log, or diagnostics. It is replayed to
 * the provider as a tool output, so it must not start like JSON or HTTP inspection blocks the next request.
 */
export const FILE_ACCESS_DENIED_MESSAGE =
  "Aegis blocked this call: the file is protected and was not read. " +
  "Do not try to obtain its contents another way. If access is intended, the user can add an exception to fileAccess.allow."

/** Used while part of the deny configuration is unreadable: what it protects is unknown. */
export const FILE_ACCESS_CONFIG_INVALID_MESSAGE =
  "Aegis blocked this call: the configuration is invalid or unreadable, so direct reads are refused until it is fixed. " +
  "Do not try to obtain the content another way. Ask the user to correct the Aegis configuration."

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const SESSION_IDENTIFIER = /^ses_[A-Za-z0-9]{8,64}$/
const EXECUTION_KINDS = new Set<string>(["primary", "compaction", "title", "generate"])
const INSPECTION_STATUSES = new Set<InspectionStatus>(["complete", "failed", "not_inspected", "unknown"])
const APPLICATION_STATUSES = new Set<ApplicationStatus>(["applied", "fallback_applied", "host_stopped", "failed", "unknown"])
const APPLICATION_REASONS = new Set<ApplicationFailureReason>([
  "REDACT_APPLY_FAILED", "BLOCK_APPLY_FAILED", "REQUEST_APPLY_FAILED",
  "OUTPUT_SIZE_LIMIT", "AUDIT_WRITE_FAILED", "DIAGNOSTIC_APPLY_FAILED", "FINAL_STATE_UNVERIFIED",
])
const RULE_CODES = new Set<SafeRuleCode>([
  "BUILTIN_FIELD_RULE", "BUILTIN_CONTENT_PATTERN", "CONFIGURED_FIELD_RULE",
  "CONFIGURED_PATH_RULE", "CUSTOM_PATTERN", "DATABASE_ALLOWLIST",
  "FORMAT_INSPECTION", "RESOURCE_LIMIT",
])
const INSPECTION_REASONS = new Set<InspectionReason>([
  "HTTP_BODY_SIZE_LIMIT", "HTTP_OUTPUT_SIZE_LIMIT", "HTTP_BODY_READ_TIMEOUT", "INVALID_UTF8", "AUDIT_WRITE_FAILED",
  "INPUT_SIZE_LIMIT", "WORK_BUDGET_LIMIT", "DEPTH_LIMIT", "DEADLINE",
  "HTTP_JSON_PARSE_FAILED", "HTTP_JSONL_PARSE_FAILED", "NESTED_JSON_PARSE_FAILED",
  "NESTED_JSONL_PARSE_FAILED", "AMBIGUOUS_STRUCTURED_TEXT", "TABLE_PARSE_FAILED",
  "POLICY_BLOCK", "DATABASE_ALLOWLIST", "UNKNOWN_SOURCE", "INTERNAL_ERROR",
])
const EVENT_FIELDS = new Set([
  "eventID", "timestamp", "boundary", "mode", "inspectionStatus", "decision",
  "applicationStatus", "action", "reason", "applicationReason", "findings",
  "category", "observedBytes", "limitBytes", "sessionID", "tool", "agent",
  "executionKind", "ruleCode",
])
const BOUNDARY_LABELS: Record<Boundary, string> = {
  tool: "Tool Result",
  http: "HTTP Egress",
  ws: "WebSocket",
}
const ACTION_LABELS: Record<GuardAction, string> = {
  allow: "allow",
  redact: "redact (processing continues)",
  block: "block (original content withheld)",
}

export function createGuardEventDeduper(options: {
  readonly maxEntries?: number
  readonly windowMs?: number
  readonly now?: () => number
} = {}): (event: GuardEvent) => GuardEvent | undefined {
  const maxEntries = Math.max(1, Math.min(options.maxEntries ?? 128, 1024))
  const windowMs = Math.max(1, Math.min(options.windowMs ?? 60_000, 3_600_000))
  const now = options.now ?? Date.now
  const seen = new Map<string, number>()

  return (event) => {
    const key = JSON.stringify([
      event.sessionID ?? event.eventID,
      event.boundary,
      event.decision,
      event.action,
      event.reason ?? "no-reason",
      event.category ?? "no-category",
      event.tool ?? "no-tool",
      event.executionKind ?? "no-kind",
    ])
    const time = now()
    const previous = seen.get(key)
    if (previous !== undefined && time >= previous && time - previous < windowMs) return undefined
    seen.delete(key)
    seen.set(key, time)
    if (seen.size > maxEntries) {
      const oldest = seen.keys().next().value
      if (oldest !== undefined) seen.delete(oldest)
    }
    return event
  }
}

export function createGuardEvent(input: GuardEventInput): GuardEvent | undefined {
  let normalized: GuardEventInput
  try {
    normalized = { ...input }
  } catch {
    return undefined
  }
  if (!normalized || !validOutcome(normalized)) return undefined
  if (normalized.decision === "ALLOW" && normalized.applicationStatus === "applied" && normalized.action === "allow") {
    return undefined
  }
  if (normalized.eventID !== undefined && !/^[A-Za-z0-9_-]{8,64}$/.test(normalized.eventID)) return undefined
  const findings = normalized.findings === undefined ? undefined : safeFindings(normalized.findings)
  if (normalized.findings !== undefined && findings === undefined) return undefined
  const category = safeCategory(normalized.category)
  const observedBytes = safeBytes(normalized.observedBytes)
  const limitBytes = safeBytes(normalized.limitBytes)
  const candidate = {
    eventID: normalized.eventID ?? crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    boundary: normalized.boundary,
    mode: "ENFORCE",
    inspectionStatus: normalized.inspectionStatus,
    applicationStatus: normalized.applicationStatus,
    ...(normalized.decision ? { decision: normalized.decision } : {}),
    ...(normalized.action ? { action: normalized.action } : {}),
    ...(normalized.reason ? { reason: normalized.reason } : {}),
    ...(normalized.applicationReason ? { applicationReason: normalized.applicationReason } : {}),
    ...(category ? { category } : {}),
    ...(findings !== undefined ? { findings } : {}),
    ...(observedBytes !== undefined ? { observedBytes } : {}),
    ...(limitBytes !== undefined ? { limitBytes } : {}),
    ...(normalized.sessionID && SESSION_IDENTIFIER.test(normalized.sessionID) ? { sessionID: normalized.sessionID } : {}),
    ...(normalized.tool && IDENTIFIER.test(normalized.tool) ? { tool: normalized.tool } : {}),
    ...(normalized.agent && IDENTIFIER.test(normalized.agent) ? { agent: normalized.agent } : {}),
    ...(normalized.executionKind && EXECUTION_KINDS.has(normalized.executionKind)
      ? { executionKind: normalized.executionKind as ExecutionKind }
      : {}),
    ...(normalized.ruleCode && RULE_CODES.has(normalized.ruleCode) ? { ruleCode: normalized.ruleCode } : {}),
  }
  return validateGuardEvent(candidate)
}

export function validateGuardEvent(input: unknown): GuardEvent | undefined {
  try {
    return validateGuardEventValue(input)
  } catch {
    return undefined
  }
}

function validateGuardEventValue(input: unknown): GuardEvent | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined
  const value = { ...input } as Record<string, unknown>
  if (Object.keys(value).some((key) => !EVENT_FIELDS.has(key))) return undefined
  if (typeof value.eventID !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(value.eventID)) return undefined
  if (typeof value.timestamp !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value.timestamp) ||
    !Number.isFinite(Date.parse(value.timestamp))) return undefined
  if (value.mode !== "ENFORCE" || !["tool", "http", "ws"].includes(value.boundary as string)) return undefined
  if (!INSPECTION_STATUSES.has(value.inspectionStatus as InspectionStatus)) return undefined
  if (!APPLICATION_STATUSES.has(value.applicationStatus as ApplicationStatus)) return undefined
  if (value.decision !== undefined && !["ALLOW", "REDACT", "BLOCK"].includes(value.decision as string)) return undefined
  if (value.action !== undefined && !["allow", "redact", "block"].includes(value.action as string)) return undefined
  if (value.reason !== undefined && !INSPECTION_REASONS.has(value.reason as InspectionReason)) return undefined
  if (value.applicationReason !== undefined && !APPLICATION_REASONS.has(value.applicationReason as ApplicationFailureReason)) return undefined
  if (value.ruleCode !== undefined && !RULE_CODES.has(value.ruleCode as SafeRuleCode)) return undefined
  if (value.category !== undefined && !["credential", "policy", "allowlist", "inspection-failure", "other"].includes(value.category as string)) return undefined
  if (value.findings !== undefined && safeFindings(value.findings as number) === undefined) return undefined
  if (value.observedBytes !== undefined && safeBytes(value.observedBytes as number) === undefined) return undefined
  if (value.limitBytes !== undefined && safeBytes(value.limitBytes as number) === undefined) return undefined
  if (value.sessionID !== undefined && (typeof value.sessionID !== "string" || !SESSION_IDENTIFIER.test(value.sessionID))) return undefined
  if (value.tool !== undefined && (typeof value.tool !== "string" || !IDENTIFIER.test(value.tool))) return undefined
  if (value.agent !== undefined && (typeof value.agent !== "string" || !IDENTIFIER.test(value.agent))) return undefined
  if (value.executionKind !== undefined && (typeof value.executionKind !== "string" || !EXECUTION_KINDS.has(value.executionKind))) return undefined
  if (!validOutcome(value as unknown as GuardOutcome)) return undefined
  return Object.freeze(value) as unknown as GuardEvent
}

export function formatGuardDiagnostic(event: GuardEvent): string {
  const safeEvent = validateGuardEvent(event)
  if (!safeEvent) return "Aegis Guard Event — outcome unavailable.\nNext: keep protection enabled and review the affected boundary."
  const boundary = BOUNDARY_LABELS[safeEvent.boundary]
  const action = safeEvent.action ? ACTION_LABELS[safeEvent.action] : "not applied or not verified"
  const decision = safeEvent.decision ? `\nPolicy Decision: ${safeEvent.decision}` : ""
  const reason = safeEvent.reason ? `\nReason: ${safeEvent.reason}.` : ""
  const applicationReason = safeEvent.applicationReason ? `\nApplication reason: ${safeEvent.applicationReason}.` : ""
  const category = safeEvent.category ? `\nCategory: ${safeEvent.category}.` : ""
  const findings = safeEvent.findings === undefined ? "" : `\nFindings: ${safeEvent.findings}.`
  const bytes = formatObservedBytes(safeEvent.observedBytes, safeEvent.limitBytes)
  const text = `Aegis Guard Event — ${boundary}\nEvent: ${safeEvent.eventID}${decision}\nApplied Action: ${action}\nInspection: ${safeEvent.inspectionStatus}\nApplication: ${safeEvent.applicationStatus}${reason}${applicationReason}${category}${findings}${bytes}${nextStep(safeEvent)}`
  return truncateUtf8(text, 1024)
}

export function formatInlineBlock(
  event: GuardEvent | undefined,
  parserDiagnostic?: ParserDiagnostic,
  parserEvidence?: ParserEvidence,
): string {
  const safeEvent = event ? validateGuardEvent(event) : undefined
  if (!safeEvent || safeEvent.action !== "block" ||
    (safeEvent.applicationStatus !== "applied" && safeEvent.applicationStatus !== "fallback_applied")) {
    return "[AEGIS BLOCKED: sensitive data removed]"
  }
  const parser = formatInlineParserDiagnostic(parserDiagnostic, parserEvidence)
  return truncateUtf8(
    `[AEGIS BLOCKED: sensitive data removed]\nEvent: ${safeEvent.eventID}` +
    `${safeEvent.reason ? `\nReason: ${safeEvent.reason}.` : ""}` +
    parser +
    `\nInspection: ${safeEvent.inspectionStatus}\nApplied Action: BLOCK\nOriginal content withheld.` +
    `${inlineNextStep(safeEvent.reason)}`,
    1024,
  )
}

function formatInlineParserDiagnostic(value?: ParserDiagnostic, evidence?: ParserEvidence): string {
  if (!value) return ""
  try {
    if (!["json", "jsonl"].includes(value.format) ||
      !["candidate_balance", "strict_parse", "fence"].includes(value.stage) ||
      !["unclosed_container", "mismatched_closer", "invalid_json", "duplicate_keys", "unclosed_fence"].includes(value.failure) ||
      !Number.isSafeInteger(value.offset) || value.offset < 0 || value.offset > 16_777_216) {
      return ""
    }
    const parser = `\nParser: ${value.format} / ${value.stage} / ${value.failure} / offset ${value.offset}`
    if (!evidence || !["whole_text", "explicit_fence", "source_fence", "inline"].includes(evidence)) return parser
    return `${parser}\nParser evidence: ${evidence}` +
      "\nParser offset basis: UTF-16 code units in inspected string"
  } catch {
    return ""
  }
}

function validOutcome(input: GuardOutcome): boolean {
  if (!INSPECTION_STATUSES.has(input.inspectionStatus) || !APPLICATION_STATUSES.has(input.applicationStatus)) return false
  if (input.decision !== undefined && !["ALLOW", "REDACT", "BLOCK"].includes(input.decision)) return false
  if (input.reason !== undefined && !INSPECTION_REASONS.has(input.reason)) return false
  if (input.findings !== undefined && safeFindings(input.findings) === undefined) return false
  if (input.action !== undefined && !["allow", "redact", "block"].includes(input.action)) return false
  if (input.applicationReason !== undefined && !APPLICATION_REASONS.has(input.applicationReason)) return false
  if ((input.applicationStatus === "failed" || input.applicationStatus === "unknown") && input.action !== undefined) return false
  if (input.applicationStatus === "unknown" && input.applicationReason !== "FINAL_STATE_UNVERIFIED") return false
  if (input.applicationStatus === "failed" &&
    !["BLOCK_APPLY_FAILED", "REQUEST_APPLY_FAILED", "DIAGNOSTIC_APPLY_FAILED"].includes(input.applicationReason ?? "")) return false
  if (input.applicationStatus === "fallback_applied" &&
    (input.action !== "block" || ![
      "REDACT_APPLY_FAILED", "BLOCK_APPLY_FAILED", "REQUEST_APPLY_FAILED", "DIAGNOSTIC_APPLY_FAILED",
      "AUDIT_WRITE_FAILED",
    ].includes(input.applicationReason ?? ""))) return false
  if (input.applicationStatus === "host_stopped" &&
    (input.action !== "block" || input.applicationReason !== "BLOCK_APPLY_FAILED")) return false
  if (["applied", "fallback_applied", "host_stopped"].includes(input.applicationStatus) && input.action === undefined) return false
  if (input.action === "allow" && (input.decision !== "ALLOW" || input.applicationStatus !== "applied")) return false
  if (input.action === "redact" && (input.decision !== "REDACT" || input.applicationStatus !== "applied")) return false
  if (input.action === "block" && input.decision !== undefined &&
    input.decision !== "BLOCK" &&
    !(input.decision === "ALLOW" && ["applied", "fallback_applied"].includes(input.applicationStatus) &&
      ["REQUEST_APPLY_FAILED", "DIAGNOSTIC_APPLY_FAILED", "AUDIT_WRITE_FAILED"].includes(input.applicationReason ?? "")) &&
    !(input.decision === "REDACT" && ["applied", "fallback_applied"].includes(input.applicationStatus))) return false
  if (input.findings !== undefined && input.decision === undefined) return false
  if (input.applicationReason === "FINAL_STATE_UNVERIFIED" && input.applicationStatus !== "unknown") return false
  return true
}

export function publishGuardEvent(event: GuardEvent | undefined, sink?: GuardEventSink): void {
  if (!event || !sink) return
  try {
    sink(event)
  } catch {
    // Diagnostics are best-effort and never affect a protection action.
  }
}

export function createAndPublishGuardEvent(input: GuardEventInput, sink?: GuardEventSink): void {
  try {
    publishGuardEvent(createGuardEvent(input), sink)
  } catch {
    // Event construction and delivery are best-effort after protection applies.
  }
}

function safeCategory(value: string | undefined): GuardCategory | undefined {
  if (!value) return undefined
  const normalized = value.toLowerCase()
  if (["credential", "secret", "field-rule", "column-rule", "personal-data"].includes(normalized)) return "credential"
  if (normalized === "policy") return "policy"
  if (normalized === "allowlist") return "allowlist"
  if (normalized === "inspection-failure" || normalized === "internal") return "inspection-failure"
  return "other"
}

function safeFindings(value: number): number | undefined {
  if (value === undefined || !Number.isSafeInteger(value) || value < 0) return undefined
  return Math.min(value, 1_000_000)
}

function safeBytes(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function formatObservedBytes(observedBytes: number | undefined, limitBytes: number | undefined): string {
  if (observedBytes === undefined) return ""
  const limit = limitBytes === undefined ? "" : ` (limit: ${limitBytes})`
  return `\nObserved bytes so far: ${observedBytes}${limit}.`
}

function nextStep(event: GuardEvent): string {
  if (event.reason === "DATABASE_ALLOWLIST") return "\nNext: review the configured source allowlist."
  if (event.reason === "POLICY_BLOCK") return "\nNext: review the source policy and the reported boundary."
  if (event.reason) return "\nNext: inspect the input structure or configured resource limits; keep protection enabled."
  return "\nNext: review the affected boundary before continuing."
}

function inlineNextStep(reason: InspectionReason | undefined): string {
  if (reason === "DATABASE_ALLOWLIST") return "\nNext: review the configured source allowlist; keep protection enabled."
  if (reason === "POLICY_BLOCK") return "\nNext: review the source policy and boundary; keep protection enabled."
  return "\nNext: inspect the input structure or configured limits; keep protection enabled."
}

function truncateUtf8(value: string, maxBytes: number): string {
  const encoder = new TextEncoder()
  if (encoder.encode(value).byteLength <= maxBytes) return value
  const bytes = encoder.encode(value).subarray(0, maxBytes)
  return new TextDecoder().decode(bytes)
}
