import type { PolicyEngine } from "../policies/engine"

/** Audit-only description of what a blocked file tool was looking at. */
export interface AuditTarget {
  readonly targetPath?: string
  readonly targetOffset?: number
  readonly targetLimit?: number
}

const MAX_PATH_LENGTH = 4096

const isRange = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

/** A path may be recorded only when the policy engine inspects it without any finding. */
export const pathCheck = (engine: Pick<PolicyEngine, "evaluate">) => (path: string): boolean => {
  const result = engine.evaluate(path, {})
  return !result.inspectionFailed && result.findings.length === 0
}

/**
 * Return the target of `read` and `grep` calls. Commands, search patterns and
 * content are never read. Anything that cannot be checked yields `{}`.
 */
export function auditTarget(tool: string, args: unknown, isSafe: (path: string) => boolean): AuditTarget {
  if ((tool !== "read" && tool !== "grep") || typeof args !== "object" || args === null) return {}
  try {
    const record = args as Record<string, unknown>
    const path = record.path ?? record.filePath
    if (typeof path !== "string" || !path || path.length > MAX_PATH_LENGTH || !isSafe(path)) return {}
    if (tool === "grep") return { targetPath: path }
    const { offset, limit } = record
    return {
      targetPath: path,
      ...(isRange(offset) ? { targetOffset: offset } : {}),
      ...(isRange(limit) ? { targetLimit: limit } : {}),
    }
  } catch {
    return {}
  }
}
