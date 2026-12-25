import { homedir } from "node:os"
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

export function createFileAccessGuard(options: {
  readonly config: AegisConfig
  readonly directory: string
  readonly home?: string
  readonly audit: Audit
  readonly notify?: GuardEventSink
}) {
  const { config, audit, notify } = options
  const policy = createFileAccessPolicy(config.fileAccess, options.directory, options.home ?? homedir())

  async function judge(event: ToolExecuteBeforeEvent): Promise<boolean> {
    if (event.tool !== "read" && event.tool !== "grep") return false
    const input = event.input
    if (typeof input !== "object" || input === null) return true
    const path = (input as { path?: unknown }).path
    if (path === undefined && event.tool === "grep") return false
    if (typeof path !== "string" || config.fileAccess.denyIncomplete) return true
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
