import type { Boundary, Decision, InspectionReason } from "./types"

export type GuardAction = "allow" | "redact" | "block"
export type GuardCategory = "credential" | "policy" | "allowlist" | "inspection-failure" | "other"
export type ExecutionKind = "primary" | "compaction" | "title" | "generate"

export interface GuardEvent {
  readonly eventID: string
  readonly timestamp: string
  readonly boundary: Boundary
  readonly mode: "ENFORCE"
  readonly inspectionStatus: "complete" | "failed"
  readonly decision: Decision
  readonly action: GuardAction
  readonly reason?: InspectionReason
  readonly category?: GuardCategory
  readonly findings: number
  /** Bytes observed up to the decision; on interrupted HTTP reads this is a lower bound. */
  readonly observedBytes?: number
  readonly limitBytes?: number
  readonly sessionID?: string
  readonly tool?: string
  readonly agent?: string
  readonly executionKind?: ExecutionKind
}

export interface GuardEventInput {
  readonly boundary: Boundary
  readonly decision: Decision
  readonly action: GuardAction
  readonly reason?: InspectionReason
  readonly inspectionFailed?: boolean
  readonly category?: string
  readonly findings: number
  readonly observedBytes?: number
  readonly limitBytes?: number
  readonly sessionID?: string
  readonly tool?: string
  readonly agent?: string
  readonly executionKind?: string
}

export type GuardEventSink = (event: GuardEvent) => void

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const SESSION_IDENTIFIER = /^ses_[A-Za-z0-9]{8,64}$/
const EXECUTION_KINDS = new Set<string>(["primary", "compaction", "title", "generate"])
const BOUNDARY_LABELS: Record<Boundary, string> = {
  tool: "Tool Result",
  http: "HTTP Egress",
  ws: "WebSocket",
}
const ACTION_LABELS: Record<GuardAction, string> = {
  allow: "allow",
  redact: "redact (processing continues)",
  block: "block (processing stops)",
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
  if (input.decision === "ALLOW" && input.action === "allow") return undefined
  const findings = safeFindings(input.findings)
  if (findings === undefined) return undefined

  const category = safeCategory(input.category)
  const observedBytes = safeBytes(input.observedBytes)
  const limitBytes = safeBytes(input.limitBytes)
  const failed = input.inspectionFailed ??
    (input.reason !== undefined && input.reason !== "POLICY_BLOCK" && input.reason !== "DATABASE_ALLOWLIST")
  return {
    eventID: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    boundary: input.boundary,
    mode: "ENFORCE",
    inspectionStatus: failed ? "failed" : "complete",
    decision: input.decision,
    action: input.action,
    ...(input.reason ? { reason: input.reason } : {}),
    ...(category ? { category } : {}),
    findings,
    ...(observedBytes !== undefined ? { observedBytes } : {}),
    ...(limitBytes !== undefined ? { limitBytes } : {}),
    ...(input.sessionID && SESSION_IDENTIFIER.test(input.sessionID) ? { sessionID: input.sessionID } : {}),
    ...(input.tool && IDENTIFIER.test(input.tool) ? { tool: input.tool } : {}),
    ...(input.agent && IDENTIFIER.test(input.agent) ? { agent: input.agent } : {}),
    ...(input.executionKind && EXECUTION_KINDS.has(input.executionKind)
      ? { executionKind: input.executionKind as ExecutionKind }
      : {}),
  }
}

export function formatGuardDiagnostic(event: GuardEvent): string {
  const boundary = BOUNDARY_LABELS[event.boundary]
  const action = ACTION_LABELS[event.action]
  const reason = event.reason ? `\nReason: ${event.reason}.` : ""
  const category = event.category ? `\nCategory: ${event.category}.` : ""
  const findings = `\nFindings: ${event.findings}.`
  const bytes = formatObservedBytes(event.observedBytes, event.limitBytes)
  return `Aegis Guard Event — ${boundary}\nPolicy Decision: ${event.decision}\nApplied Action: ${action}\nInspection: ${event.inspectionStatus}${reason}${category}${findings}${bytes}${nextStep(event)}`
}

export function publishGuardEvent(event: GuardEvent | undefined, sink: GuardEventSink = writeDiagnostic): void {
  if (!event) return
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

function writeDiagnostic(event: GuardEvent): void {
  console.error(formatGuardDiagnostic(event))
}
