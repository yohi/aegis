import type { Inspection } from "../types"
import { CREDENTIAL_RULES } from "../scanners/patterns"
import { REDACTED } from "./format"

const SHELL_ASSIGNMENT = /\b(password|passwd|pwd|secret|token|api_key|apikey|authorization|auth|cookie|session|private_key)\s*=\s*(\S+)/gi

export function inspectText(input: string): Inspection<string> {
  let findings = 0
  let output = input

  for (const rule of CREDENTIAL_RULES) {
    output = output.replace(rule.pattern, (match) => {
      findings++
      if (rule.category === "email") return REDACTED
      if (rule.category === "synthetic-canary") return REDACTED
      return `${rule.category}=${REDACTED}`
    })
  }

  output = output.replace(SHELL_ASSIGNMENT, (match, key, value) => {
    findings++
    return `${key}=${REDACTED}`
  })

  return {
    decision: findings > 0 ? "REDACT" : "ALLOW",
    value: output,
    findings,
    boundary: "http",
  }
}
