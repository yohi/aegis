import { appendFileSync, chmodSync, existsSync, statSync, renameSync } from "node:fs"
import type { ApplicationFailureReason, Boundary, Decision, InspectionObservation, InspectionReason, ParserDiagnostic } from "../types"

export interface AuditEntry {
  readonly timestamp: string
  readonly boundary: Boundary
  readonly decision?: Decision
  readonly inspectionStatus?: InspectionObservation["status"]
  readonly evaluation?: InspectionObservation["evaluation"]
  readonly action?: "allow" | "redact" | "block"
  readonly sourceId?: string
  readonly ruleId?: string
  readonly category?: string
  readonly count?: number
  readonly failure?: string
  /** Fixed inspection reason and distinct application outcome; failure is legacy. */
  readonly reason?: InspectionReason
  readonly applicationReason?: ApplicationFailureReason
  readonly observedBytes?: number
  readonly limitBytes?: number
  readonly message?: string
  readonly parserFormat?: ParserDiagnostic["format"]
  readonly parserStage?: ParserDiagnostic["stage"]
  readonly parserFailure?: ParserDiagnostic["failure"]
  readonly parserOffset?: number
  /** Route to the failing value of an HTTP request body; no body text. */
  readonly location?: string
  readonly locationItems?: number
  readonly locationRole?: string
  readonly locationType?: string
  readonly locationTool?: string
  readonly eventID?: string
  readonly tool?: string
  readonly sessionID?: string
  /** File tool targets. Audit-only: never copied into guard events or notices. */
  readonly targetPath?: string
  readonly targetOffset?: number
  readonly targetLimit?: number
}

export interface Audit {
  readonly record: (entry: Omit<AuditEntry, "timestamp">) => void
}

export interface AuditFileSystem {
  existsSync(path: string): boolean
  chmodSync(path: string, mode: number): void
  statSync(path: string): { readonly size: number }
  renameSync(oldPath: string, newPath: string): void
  appendFileSync(path: string, data: string, options: { readonly mode: number }): void
}

export interface AuditConfig {
  readonly enabled: boolean
  readonly path?: string
}

const MAX_FILE_BYTES = 10 * 1024 * 1024
const SAFE_MESSAGE = "[redacted]"
const TARGET_FIELDS = ["targetPath", "targetOffset", "targetLimit"] as const
const PARSER_FIELDS = ["parserFormat", "parserStage", "parserFailure", "parserOffset"] as const
const PARSER_FORMATS = new Set(["json", "jsonl"])
const PARSER_STAGES = new Set(["candidate_balance", "strict_parse", "fence"])
const PARSER_FAILURES = new Set(["unclosed_container", "mismatched_closer", "invalid_json", "duplicate_keys", "unclosed_fence"])

const nodeFileSystem: AuditFileSystem = { existsSync, chmodSync, statSync, renameSync, appendFileSync }

export function createAudit(config: AuditConfig, fileSystem: AuditFileSystem = nodeFileSystem): Audit {
  if (!config.enabled) {
    return { record: () => {} }
  }
  if (!config.path?.trim()) throw new Error("Audit is enabled but audit.path is missing")

  const path = config.path
  let initialized = false

  return {
    record: (entry) => {
      if (!initialized) {
        if (fileSystem.existsSync(path)) {
          fileSystem.chmodSync(path, 0o600)
          rotateIfNeeded(path, fileSystem)
        }
      }
      const safe: Record<string, unknown> = {}
      const parserDiagnosticValid = validParserDiagnostic(entry)
      // A replaced path names no real file, so drop the target and its range together.
      const omitTarget = typeof entry.targetPath === "string" && sanitizeString(entry.targetPath) !== entry.targetPath
      for (const [key, value] of Object.entries(entry)) {
        if ((PARSER_FIELDS as readonly string[]).includes(key)) continue
        if (omitTarget && (TARGET_FIELDS as readonly string[]).includes(key)) continue
        safe[key] = typeof value === "string" ? sanitizeString(value) : value
      }
      if (parserDiagnosticValid) {
        for (const key of PARSER_FIELDS) {
          if (key in entry) safe[key] = entry[key]
        }
      }
      safe.timestamp = new Date().toISOString()
      const line = JSON.stringify(safe)
      fileSystem.appendFileSync(path, `${line}\n`, { mode: 0o600 })
      initialized = true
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

function rotateIfNeeded(path: string, fileSystem: AuditFileSystem) {
  const stats = fileSystem.statSync(path)
  if (stats.size > MAX_FILE_BYTES) {
    fileSystem.renameSync(path, `${path}.1`)
  }
}
