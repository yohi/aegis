/**
 * Automatic notices for guard outcomes the host has already published.
 *
 * The plugin only reads session events that the TUI receives anyway: it opens
 * no channel of its own and never influences a protection decision. A notice
 * is built from fixed words and validated fields, never from the event text.
 * That text can be quoted or forged, so a notice reports what was seen and does
 * not confirm that a protection was applied.
 */
import type { Plugin as TuiPlugin } from "@opencode/plugin/tui"
import {
  FILE_ACCESS_CONFIG_INVALID_MESSAGE,
  FILE_ACCESS_DENIED_MESSAGE,
  createGuardEvent,
  createGuardEventDeduper,
  type GuardEventInput,
} from "./guard-event"
import { REDACTED } from "./parsers/markers"
import { BLOCK_MARKER, parseAegisDiagnostic, parseAegisHttpBlock } from "./tui-diagnostic"
import { explainReason } from "./tui-format"
import type { InspectionReason } from "./types"

type Context = Parameters<NonNullable<TuiPlugin.Definition["setup"]>>[0]
type Fields = Record<string, unknown>
type Notice = {
  readonly kind: string
  readonly lines: readonly string[]
  /** Set when the host can deliver the same report through two events. */
  readonly reportID?: string
  readonly event: Omit<GuardEventInput, "applicationStatus" | "sessionID">
}

const BLOCK_DURATION_MS = 10_000
const MAX_REPORTS = 128
/**
 * A tool name is any text a plugin or MCP server chose, and a safe grammar does
 * not make it safe to show. Only names that Aegis itself fixes are used.
 */
const KNOWN_TOOLS: readonly unknown[] = ["read", "grep"]
const details = "Details: /aegis (unverified candidates)"
const unverified = "Unverified: this is read from the session text."
const withheld = "The result is reported as withheld; the session may go on without it."
const refused = "The call is reported as refused before the file was read; the session may go on without it."

function record(value: unknown): Fields | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Fields : undefined
}

function toolNotice(texts: readonly unknown[]): Notice | undefined {
  const text = texts.length === 1 ? texts[0] : undefined
  const blocked = { boundary: "tool", decision: "BLOCK", action: "block" } as const
  if (text === FILE_ACCESS_DENIED_MESSAGE) {
    return {
      kind: "protected file",
      lines: ["The file is on the protected list. Its content was not inspected.", refused, unverified],
      event: { ...blocked, inspectionStatus: "not_inspected", reason: "POLICY_BLOCK", category: "policy" },
    }
  }
  if (text === FILE_ACCESS_CONFIG_INVALID_MESSAGE) {
    return {
      kind: "configuration",
      lines: ["The Aegis configuration is invalid or unreadable, so direct reads are refused in every session.", refused, unverified],
      event: { ...blocked, inspectionStatus: "not_inspected", reason: "POLICY_BLOCK", category: "inspection-failure" },
    }
  }
  if (text === BLOCK_MARKER) {
    return {
      kind: "tool result",
      lines: ["The reason was not recorded in the result. This does not mean a secret was found.", withheld, unverified],
      event: { ...blocked, inspectionStatus: "unknown" },
    }
  }
  const parsed = typeof text === "string" ? parseAegisDiagnostic(text) : undefined
  if (parsed) {
    const reason = parsed.reason as InspectionReason | undefined
    return {
      kind: reason === "INTERNAL_ERROR" ? "internal error" : "tool result",
      lines: [...(reason ? [`Reason: ${reason}`] : []), explainReason(reason), withheld, details],
      event: { ...blocked, inspectionStatus: "unknown", ...(reason ? { reason } : {}) },
    }
  }
  if (!texts.some((item) => typeof item === "string" && item.includes(REDACTED))) return undefined
  return {
    kind: "tool result",
    lines: [
      `The result text contains ${REDACTED} marks. This does not prove that Aegis protected it.`,
      "Category, count and what reached the model are unknown here.",
      unverified,
    ],
    event: { boundary: "tool", decision: "REDACT", action: "redact", inspectionStatus: "unknown" },
  }
}

function requestNotice(text: unknown, executionKind: "primary" | "compaction", outcome: string): Notice | undefined {
  const parsed = typeof text === "string" ? parseAegisHttpBlock(text) : undefined
  if (!parsed) return undefined
  const reason = parsed.reason as InspectionReason
  const limit = parsed.limitBytes === undefined ? "" : ` (limit: ${parsed.limitBytes})`
  return {
    kind: reason === "INTERNAL_ERROR" ? "internal error" : "model request",
    lines: [
      `Reason: ${reason}`,
      explainReason(reason),
      ...(parsed.observedBytes === undefined ? [] : [`Bytes read so far: ${parsed.observedBytes}${limit}`]),
      `The request is reported as stopped. ${outcome}`,
      details,
    ],
    reportID: parsed.eventID,
    event: {
      boundary: "http", decision: "BLOCK", action: "block", inspectionStatus: "unknown", reason, executionKind,
      ...(KNOWN_TOOLS.includes(parsed.tool) ? { tool: parsed.tool } : {}),
    },
  }
}

/** The event carries a call ID only; the host's own transcript has the name. Unknown names are dropped here. */
function toolName(context: Context, data: Fields): string | undefined {
  try {
    const message = record(context.data.session.message.get(data.sessionID as string, data.assistantMessageID as string))
    const parts = Array.isArray(message?.content) ? message.content : []
    const name = parts.map(record).find((part) => part?.type === "tool" && part.id === data.id)?.name
    return KNOWN_TOOLS.includes(name) ? name as string : undefined
  } catch {
    return undefined
  }
}

/** Starts the notices and returns their cleanup. */
export function createGuardNotifier(context: Context): () => void {
  const firstOf = createGuardEventDeduper()
  const reports = new Set<string>()
  const cleanups: (() => void)[] = []
  let disposed = false
  let blockVisibleUntil = 0

  /** A failed compaction can also fail the turn, with the same Event ID. */
  function isRepeatedReport(sessionID: string, reportID: string): boolean {
    const key = `${sessionID}\n${reportID}`
    if (reports.has(key)) return true
    reports.add(key)
    if (reports.size > MAX_REPORTS) reports.delete(reports.values().next().value!)
    return false
  }

  function show(data: Fields, read: () => Notice | undefined): void {
    // Only the session on screen, by the host's own ID. Everything else is
    // left alone so that it cannot use up a later first notice.
    const route = context.ui.router.current()
    if (route.type !== "session" || !route.sessionID || route.sessionID !== data.sessionID) return
    const notice = read()
    if (!notice) return
    const blocked = notice.event.action === "block"
    // The host replaces the visible toast, so a REDACT must not hide a BLOCK.
    if (!blocked && Date.now() < blockVisibleUntil) return
    if (notice.reportID && isRepeatedReport(route.sessionID, notice.reportID)) return
    const event = createGuardEvent({
      ...notice.event,
      applicationStatus: "applied",
      sessionID: route.sessionID,
      ...(notice.event.boundary === "tool" ? { tool: toolName(context, data) } : {}),
    })
    if (!event || !firstOf(event)) return
    context.ui.toast.show({
      title: `Aegis — ${blocked ? "BLOCK" : "redaction marks seen"} (${notice.kind})`,
      message: [...(event.boundary === "tool" && event.tool ? [`Tool: ${event.tool}`] : []), ...notice.lines].join("\n"),
      variant: blocked ? "error" : "info",
      sessionID: route.sessionID,
      ...(blocked ? { duration: BLOCK_DURATION_MS } : {}),
    })
    if (blocked) blockVisibleUntil = Date.now() + BLOCK_DURATION_MS
  }

  const listen = (type: Parameters<Context["data"]["on"]>[0], read: (data: Fields) => Notice | undefined): void => {
    try {
      cleanups.push(context.data.on(type, (event) => {
        if (disposed) return
        try {
          const data = record(event.data)
          if (data) show(data, () => read(data))
        } catch {
          // A failed notice changes nothing; the protection was applied before.
        }
      }))
    } catch {
      // Without the subscription, /aegis still lists the session's blocks.
    }
  }

  listen("session.tool.success", (data) =>
    Array.isArray(data.content) ? toolNotice(data.content.map((part) => record(part)?.text)) : undefined)
  listen("session.tool.failed", (data) => toolNotice([record(data.error)?.message]))
  // Not session.step.failed: the host answers the execution failure with its
  // own "Session failed" toast, which would replace a notice shown earlier.
  listen("session.execution.failed", (data) =>
    requestNotice(record(data.error)?.message, "primary", "This turn did not complete."))
  listen("session.compaction.failed", (data) =>
    requestNotice(record(data.error)?.message, "compaction", "Compaction did not complete."))

  return () => {
    disposed = true
    reports.clear()
    for (const cleanup of cleanups.splice(0)) {
      try {
        cleanup()
      } catch {
        // Later handlers are inert once disposed.
      }
    }
  }
}
