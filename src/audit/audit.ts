import { appendFileSync } from "node:fs"
import type { Boundary, Decision } from "../types"

export interface AuditEntry {
  readonly timestamp: string
  readonly boundary: Boundary
  readonly decision: Decision
  readonly sourceId?: string
  readonly ruleId?: string
  readonly category?: string
  readonly count?: number
  readonly failure?: string
  readonly message?: string
}

export interface Audit {
  readonly record: (entry: Omit<AuditEntry, "timestamp">) => void
}

export interface AuditConfig {
  readonly enabled: boolean
  readonly path?: string
}

export function createAudit(config: AuditConfig): Audit {
  if (!config.enabled || !config.path) {
    return { record: () => {} }
  }

  return {
    record: (entry) => {
      try {
        const line = JSON.stringify({ ...entry, timestamp: new Date().toISOString() })
        // Writing to disk is done synchronously for simplicity in hooks.
        // Errors are swallowed so audit failures never change the protection decision.
        appendFileSync(config.path!, `${line}\n`)
      } catch {
        // ignore
      }
    },
  }
}
