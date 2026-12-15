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
}
