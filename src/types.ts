import type { SafeLocation } from "./parsers/location"

export type Decision = "ALLOW" | "REDACT" | "BLOCK"

export const Decision = {
  ALLOW: "ALLOW" as Decision,
  REDACT: "REDACT" as Decision,
  BLOCK: "BLOCK" as Decision,
} as const

export type Boundary = "tool" | "http" | "ws"

export const Boundary = {
  TOOL: "tool" as Boundary,
  HTTP: "http" as Boundary,
  WS: "ws" as Boundary,
} as const

export interface ParserDiagnostic {
  readonly format: "json" | "jsonl"
  readonly stage: "candidate_balance" | "strict_parse" | "fence"
  readonly failure: "unclosed_container" | "mismatched_closer" | "invalid_json" | "duplicate_keys" | "unclosed_fence"
  readonly offset: number
}

/**
 * Why a failing span was parsed as structured data. "inline" is a heuristic
 * candidate found inside other text; every other source is parsed strictly.
 */
export type ParserEvidence = "whole_text" | "explicit_fence" | "source_fence" | "inline"

export interface Inspection<T = unknown> {
  /** Where a structured request body failed; fixed words and indices only. */
  readonly location?: SafeLocation
  readonly decision: Decision
  readonly value: T
  readonly findings: number
  readonly boundary: Boundary
  /** Lowercased field/column names observed in the actual input (F-001). */
  readonly observedNames?: readonly string[]
  /** Set only when the decision came from an inspection failure (fail-closed). */
  readonly failureReason?: string
  /** Closed, body-free parser failure details when available. */
  readonly parserDiagnostic?: ParserDiagnostic
  readonly parserEvidence?: ParserEvidence
}

export interface Detection {
  readonly category: string
  readonly ruleId: string
  readonly position?: number
}

export interface DecisionResult {
  readonly location?: SafeLocation
  readonly decision: Decision
  readonly value: unknown
  readonly findings: Detection[]
  readonly reason?: InspectionReason
  readonly parserDiagnostic?: ParserDiagnostic
  readonly parserEvidence?: ParserEvidence
  /** True only when inspection itself did not complete; policy violations remain false. */
  readonly inspectionFailed: boolean
  /** Evidence about whether this invocation reached inspection; absent means unknown. */
  readonly inspectionObservation?: InspectionObservation
}

export type InspectionStatus = "complete" | "failed" | "not_inspected" | "unknown"
export type ApplicationStatus = "applied" | "fallback_applied" | "host_stopped" | "failed" | "unknown"
export type ApplicationFailureReason =
  | "REDACT_APPLY_FAILED"
  | "BLOCK_APPLY_FAILED"
  | "REQUEST_APPLY_FAILED"
  | "OUTPUT_SIZE_LIMIT"
  | "AUDIT_WRITE_FAILED"
  | "DIAGNOSTIC_APPLY_FAILED"
  | "FINAL_STATE_UNVERIFIED"

export type SafeRuleCode =
  | "BUILTIN_FIELD_RULE"
  | "BUILTIN_CONTENT_PATTERN"
  | "CONFIGURED_FIELD_RULE"
  | "CONFIGURED_PATH_RULE"
  | "CUSTOM_PATTERN"
  | "DATABASE_ALLOWLIST"
  | "FORMAT_INSPECTION"
  | "RESOURCE_LIMIT"

export interface GuardOutcome {
  readonly inspectionStatus: InspectionStatus
  readonly decision?: Decision
  readonly applicationStatus: ApplicationStatus
  readonly action?: "allow" | "redact" | "block"
  readonly reason?: InspectionReason
  readonly applicationReason?: ApplicationFailureReason
  readonly findings?: number
}

export type EvaluationObservation = "performed" | "not_performed" | "unknown"

export interface InspectionObservation {
  readonly status: InspectionStatus
  readonly evaluation: EvaluationObservation
}

export interface InspectionAccountingInput extends InspectionObservation {
  readonly boundary: "tool" | "http"
  readonly sessionID?: string
}

export type InspectionAccountingSink = (input: InspectionAccountingInput) => void

/** Fixed diagnostic vocabulary; never expose arbitrary parser/field strings. */
export type InspectionReason =
  | "HTTP_BODY_SIZE_LIMIT" | "HTTP_OUTPUT_SIZE_LIMIT" | "HTTP_BODY_READ_TIMEOUT" | "INVALID_UTF8"
  | "AUDIT_WRITE_FAILED"
  | "INPUT_SIZE_LIMIT" | "WORK_BUDGET_LIMIT" | "DEPTH_LIMIT" | "DEADLINE"
  | "HTTP_JSON_PARSE_FAILED" | "HTTP_JSONL_PARSE_FAILED"
  | "NESTED_JSON_PARSE_FAILED" | "NESTED_JSONL_PARSE_FAILED"
  | "AMBIGUOUS_STRUCTURED_TEXT" | "TABLE_PARSE_FAILED" | "POLICY_BLOCK"
  | "DATABASE_ALLOWLIST" | "UNKNOWN_SOURCE" | "INTERNAL_ERROR"
