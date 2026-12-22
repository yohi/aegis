import type { GuardEvent } from "../guard-event"
import { auditTarget, type AuditTarget } from "./target"

/** Audit fields that tie a record to the block notice carrying the same Event ID. */
export interface AuditTrace extends AuditTarget {
  readonly eventID?: string
  readonly failure?: string
  readonly tool?: string
  readonly sessionID?: string
}

/**
 * Copy only the event's already-validated values, and only for a block.
 * The raw hook event is untrusted: it is read for the file target alone, and
 * a throwing accessor must not disturb the audit record or the block.
 */
export function auditTrace(
  event: GuardEvent | undefined,
  hookEvent?: unknown,
  isSafe: (path: string) => boolean = () => false,
): AuditTrace {
  if (event?.action !== "block") return {}
  const { eventID, reason, tool, sessionID } = event
  let target: AuditTarget = {}
  try {
    if (tool) target = auditTarget(tool, (hookEvent as { input?: unknown } | undefined)?.input, isSafe)
  } catch {
    // The record is written without a target.
  }
  return {
    eventID,
    ...(reason ? { failure: reason } : {}),
    ...(tool ? { tool } : {}),
    ...(sessionID ? { sessionID } : {}),
    ...target,
  }
}
