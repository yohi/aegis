import { appendFileSync, chmodSync, existsSync, statSync, renameSync } from "node:fs"
import type { Boundary, Decision } from "../types"

export interface AuditEntry {
  readonly timestamp: string
  readonly boundary: Boundary
  readonly decision: Decision
  readonly action?: "allow" | "redact" | "block"
  readonly sourceId?: string
  readonly ruleId?: string
  readonly category?: string
  readonly count?: number
  readonly failure?: string
  readonly observedBytes?: number
  readonly limitBytes?: number
  readonly message?: string
}

export interface Audit {
  readonly record: (entry: Omit<AuditEntry, "timestamp">) => void
}

export interface AuditConfig {
  readonly enabled: boolean
  readonly path?: string
}

const MAX_FILE_BYTES = 10 * 1024 * 1024
const SAFE_MESSAGE = "[redacted]"

export function createAudit(config: AuditConfig): Audit {
  if (!config.enabled || !config.path) {
    return { record: () => {} }
  }

  const path = config.path
  let initialized = false

  return {
    record: (entry) => {
      try {
        if (!initialized) {
          initialized = true
          if (existsSync(path)) {
            chmodSync(path, 0o600)
            rotateIfNeeded(path)
          }
        }
        const safe: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(entry)) {
          safe[key] = typeof value === "string" ? sanitizeString(value) : value
        }
        safe.timestamp = new Date().toISOString()
        const line = JSON.stringify(safe)
        appendFileSync(path, `${line}\n`)
        chmodSync(path, 0o600)
      } catch {
        // Audit failures must never change the protection decision.
      }
    },
  }
}

function sanitizeString(value: string): string {
  if (value.includes("AEGIS_FAKE_") || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(value)) {
    return SAFE_MESSAGE
  }
  return value
}

function rotateIfNeeded(path: string) {
  try {
    const stats = statSync(path)
    if (stats.size > MAX_FILE_BYTES) {
      renameSync(path, `${path}.1`)
    }
  } catch {
    // ignore rotation errors
  }
}
