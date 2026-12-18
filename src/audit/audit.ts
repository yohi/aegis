import { appendFileSync, chmodSync, existsSync, statSync, renameSync } from "node:fs"
import type { Boundary, Decision, ParserDiagnostic } from "../types"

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
  readonly parserFormat?: ParserDiagnostic["format"]
  readonly parserStage?: ParserDiagnostic["stage"]
  readonly parserFailure?: ParserDiagnostic["failure"]
  readonly parserOffset?: number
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
const PARSER_FIELDS = ["parserFormat", "parserStage", "parserFailure", "parserOffset"] as const
const PARSER_FORMATS = new Set(["json", "jsonl"])
const PARSER_STAGES = new Set(["candidate_balance", "strict_parse", "fence"])
const PARSER_FAILURES = new Set(["unclosed_container", "mismatched_closer", "invalid_json", "duplicate_keys", "unclosed_fence"])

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
        const parserDiagnosticValid = validParserDiagnostic(entry)
        for (const [key, value] of Object.entries(entry)) {
          if ((PARSER_FIELDS as readonly string[]).includes(key)) continue
          safe[key] = typeof value === "string" ? sanitizeString(value) : value
        }
        if (parserDiagnosticValid) {
          for (const key of PARSER_FIELDS) {
            if (key in entry) safe[key] = entry[key]
          }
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

function validParserDiagnostic(entry: Omit<AuditEntry, "timestamp">): boolean {
  const present = PARSER_FIELDS.filter((key) => key in entry)
  if (present.length === 0) return false
  return present.length === PARSER_FIELDS.length &&
    PARSER_FORMATS.has(entry.parserFormat as string) &&
    PARSER_STAGES.has(entry.parserStage as string) &&
    PARSER_FAILURES.has(entry.parserFailure as string) &&
    Number.isSafeInteger(entry.parserOffset) && (entry.parserOffset ?? -1) >= 0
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
