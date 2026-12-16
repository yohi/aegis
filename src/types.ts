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

export interface Inspection<T = unknown> {
  readonly decision: Decision
  readonly value: T
  readonly findings: number
  readonly boundary: Boundary
  /** Lowercased field/column names observed in the actual input (F-001). */
  readonly observedNames?: readonly string[]
  /** Set only when the decision came from an inspection failure (fail-closed). */
  readonly failureReason?: string
}

export interface Detection {
  readonly category: string
  readonly ruleId: string
  readonly position?: number
}

export interface DecisionResult {
  readonly decision: Decision
  readonly value: unknown
  readonly findings: Detection[]
  readonly reason?: InspectionReason
  /** True only when inspection itself did not complete; policy violations remain false. */
  readonly inspectionFailed: boolean
}

/** Fixed diagnostic vocabulary; never expose arbitrary parser/field strings. */
export type InspectionReason =
  | "HTTP_BODY_SIZE_LIMIT" | "HTTP_OUTPUT_SIZE_LIMIT" | "HTTP_BODY_READ_TIMEOUT" | "INVALID_UTF8"
  | "INPUT_SIZE_LIMIT" | "WORK_BUDGET_LIMIT" | "DEPTH_LIMIT" | "DEADLINE"
  | "HTTP_JSON_PARSE_FAILED" | "HTTP_JSONL_PARSE_FAILED"
  | "NESTED_JSON_PARSE_FAILED" | "NESTED_JSONL_PARSE_FAILED"
  | "AMBIGUOUS_STRUCTURED_TEXT" | "TABLE_PARSE_FAILED" | "POLICY_BLOCK"
  | "DATABASE_ALLOWLIST" | "UNKNOWN_SOURCE" | "INTERNAL_ERROR"
