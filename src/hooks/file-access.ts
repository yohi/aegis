import { homedir } from "node:os"
import { resolve } from "node:path"
import type { Audit } from "../audit/audit"
import type { AegisConfig } from "../config/schema"
import { createGuardEvent, type GuardEventSink } from "../guard-event"
import { createFileAccessPolicy } from "../policies/file-access"
import { Decision } from "../types"
import { recordEvidence } from "../utils/evidence"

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

/** Fixed startup warnings; they name no configured value. */
export function fileAccessWarnings(config: AegisConfig, platform: string): string[] {
  if (!config.enabled || !config.fileAccess.enabled) return []
  const warnings: string[] = []
  if (platform === "win32") {
    warnings.push(
      "Aegis: protected file pre-deny is not supported on Windows. Paths written with backslashes are not matched; do not rely on it.",
    )
  }
  if (config.fileAccess.denyIncomplete) {
    warnings.push("Aegis: the configured deny rules could not be read completely; direct reads are refused until this is fixed.")
  }
  return warnings
}

interface ToolExecuteBeforeEvent {
  readonly tool: string
  readonly input: unknown
  readonly sessionID?: string
  readonly agent?: string
}

interface FileAccessOptions {
  readonly config: AegisConfig
  readonly directory: string
  readonly home?: string
  readonly audit: Audit
  readonly notify?: GuardEventSink
}

export function createFileAccessGuard(options: FileAccessOptions) {
  const { config, audit, notify } = options
  const policy = createFileAccessPolicy(config.fileAccess, options.directory, options.home ?? homedir())

  async function judge(event: ToolExecuteBeforeEvent): Promise<boolean> {
    if (event.tool !== "read" && event.tool !== "grep") return false
    const input = event.input
    if (typeof input !== "object" || input === null) return true
    const path = (input as { path?: unknown }).path
    // What an incomplete deny list protects is unknown, so a directory search is refused as well.
    if (config.fileAccess.denyIncomplete) return true
    if (path === undefined && event.tool === "grep") return false
    if (typeof path !== "string") return true
    // A directory search is covered by the result filter; its own name says nothing about the files in it.
    if (event.tool === "grep" && (await policy.isDirectory(path))) return false
    return policy.isDenied(path)
  }

  return async function fileAccessGuard(event: ToolExecuteBeforeEvent): Promise<void> {
    if (!config.enabled || !config.fileAccess.enabled) return
    let denied: boolean
    try {
      denied = await judge(event)
    } catch {
      // A call that cannot be judged must not run.
      denied = true
    }
    if (!denied) return
    const invalid = config.fileAccess.denyIncomplete === true
    report(event, invalid ? "file-access-config-invalid" : "file-access-deny")
    throw new Error(invalid ? FILE_ACCESS_CONFIG_INVALID_MESSAGE : FILE_ACCESS_DENIED_MESSAGE)
  }

  function report(event: ToolExecuteBeforeEvent, ruleId: string): void {
    try {
      const guardEvent = createGuardEvent({
        boundary: "tool",
        inspectionStatus: "not_inspected",
        decision: Decision.BLOCK,
        applicationStatus: "applied",
        action: "block",
        reason: "POLICY_BLOCK",
        category: "policy",
        ...(event.sessionID ? { sessionID: event.sessionID } : {}),
        tool: event.tool,
      })
      try {
        audit.record({
          boundary: "tool",
          decision: Decision.BLOCK,
          action: "block",
          reason: "POLICY_BLOCK",
          category: "policy",
          ruleId,
          tool: event.tool,
          sourceId: event.tool,
          ...(guardEvent?.eventID ? { eventID: guardEvent.eventID } : {}),
          ...(guardEvent?.sessionID ? { sessionID: guardEvent.sessionID } : {}),
        })
      } catch {
        // The denial does not depend on the audit sink.
      }
      if (guardEvent) notify?.(guardEvent)
      recordEvidence("tool.execute.before", "block")
    } catch {
      // Diagnostics never change the decision.
    }
  }
}

interface GrepResultEvent {
  readonly status: string
  readonly tool: string
  readonly sessionID?: string
  result?: { output?: unknown; content?: unknown; metadata?: unknown }
}

interface GrepMatch {
  readonly entry: { readonly path: string }
  readonly line: number
  readonly text: string
}

const WITHHELD = "[AEGIS BLOCKED: sensitive data removed]"

function isGrepMatch(value: unknown): value is GrepMatch {
  const match = value as Partial<GrepMatch> | null | undefined
  return typeof match?.entry?.path === "string" && typeof match.line === "number" && typeof match.text === "string"
}

function contentText(content: unknown): string | undefined {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return undefined
  return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
}

/** The layout of OpenCode 2.5.1 `grep` content. */
function renderMatches(directory: string, matches: readonly GrepMatch[], truncated: boolean): string {
  const lines = [matches.length === 0 ? "No matches found" : `Found ${matches.length} matches`]
  let current: string | undefined
  for (const match of matches) {
    const path = resolve(directory, match.entry.path)
    if (current !== path) {
      if (current !== undefined) lines.push("")
      lines.push(`${path}:`)
      current = path
    }
    lines.push(`  Line ${match.line}: ${match.text}`)
  }
  if (truncated) {
    lines.push(
      "",
      `(Results are truncated: showing first ${matches.length} results. Consider using a more specific path or pattern.)`,
    )
  }
  return lines.join("\n")
}

/**
 * The host may have shown fewer matches than `output` holds to keep the content within its byte limit, so the
 * filtered content never exceeds the size of the original one.
 */
function formatMatches(directory: string, matches: readonly GrepMatch[], truncated: boolean, maxBytes: number) {
  const format = (shown: number) => {
    const cut = truncated || shown < matches.length
    return { text: renderMatches(directory, matches.slice(0, shown), cut), shown, truncated: cut }
  }
  const fits = (text: string) => Buffer.byteLength(text) <= maxBytes
  const all = format(matches.length)
  if (fits(all.text)) return all
  // Size grows with the number of matches, so search for the largest count that fits.
  let low = 0
  let high = matches.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(format(middle).text)) low = middle
    else high = middle - 1
  }
  return format(low)
}

/**
 * A directory `grep` reads every file below its root, so the pre-execution check cannot cover it. Lines of
 * protected files are removed from the result before the model sees it. The model is told nothing about the
 * removal: a notice would report whether a protected file matched the pattern.
 */
export function createFileAccessResultFilter(options: FileAccessOptions) {
  const { config, audit, notify } = options
  const root = resolve(options.directory)
  const policy = createFileAccessPolicy(config.fileAccess, root, options.home ?? homedir())

  async function filter(event: GrepResultEvent): Promise<boolean> {
    const result = event.result
    const output = result?.output
    if (!result || !Array.isArray(output) || !output.every(isGrepMatch)) throw new Error("unrecognized grep result")
    const verdicts = new Map<string, Promise<boolean>>()
    const isDenied = (path: string) => {
      let verdict = verdicts.get(path)
      if (!verdict) verdicts.set(path, (verdict = policy.isDenied(resolve(root, path))))
      return verdict
    }
    const denied = await Promise.all(output.map((match) => isDenied(match.entry.path)))
    if (!denied.includes(true)) return false
    const kept = output.filter((_, index) => !denied[index])
    const metadata = typeof result.metadata === "object" && result.metadata !== null ? result.metadata : {}
    const original = contentText(result.content)
    const formatted = formatMatches(
      root,
      kept,
      (metadata as { truncated?: unknown }).truncated === true,
      original === undefined ? Number.POSITIVE_INFINITY : Buffer.byteLength(original),
    )
    event.result = {
      output: kept.slice(0, formatted.shown),
      content: typeof result.content === "string" ? formatted.text : [{ type: "text", text: formatted.text }],
      metadata: { ...metadata, matches: formatted.shown, truncated: formatted.truncated },
    }
    return true
  }

  return async function fileAccessResultFilter(event: GrepResultEvent): Promise<void> {
    if (!config.enabled || !config.fileAccess.enabled) return
    if (event.tool !== "grep" || event.status !== "completed") return
    try {
      if (await filter(event)) report(event, Decision.REDACT, "redact", "file-access-deny")
    } catch {
      // A result that cannot be checked is withheld.
      event.result = {
        output: { aegis: "BLOCKED" },
        content: [{ type: "text", text: WITHHELD }],
        metadata: { aegis: "BLOCKED" },
      }
      report(event, Decision.BLOCK, "block", "file-access-result-unverified")
    }
  }

  function report(event: GrepResultEvent, decision: Decision, action: "redact" | "block", ruleId: string): void {
    try {
      const guardEvent = createGuardEvent({
        boundary: "tool",
        inspectionStatus: "not_inspected",
        decision,
        applicationStatus: "applied",
        action,
        category: "policy",
        ...(event.sessionID ? { sessionID: event.sessionID } : {}),
        tool: event.tool,
      })
      try {
        audit.record({
          boundary: "tool",
          decision,
          action,
          category: "policy",
          ruleId,
          tool: event.tool,
          sourceId: event.tool,
          ...(guardEvent?.eventID ? { eventID: guardEvent.eventID } : {}),
          ...(guardEvent?.sessionID ? { sessionID: guardEvent.sessionID } : {}),
        })
      } catch {
        // The removal does not depend on the audit sink.
      }
      if (guardEvent) notify?.(guardEvent)
      recordEvidence("tool.execute.after", action)
    } catch {
      // Diagnostics never change the decision.
    }
  }
}
