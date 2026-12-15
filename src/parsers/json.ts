import type { Decision, Inspection } from "../types"
import { CREDENTIAL_RULES, fieldRuleForKey } from "../scanners/patterns"
import { REDACTED, BLOCKED } from "./format"

export interface JsonInspectOptions {
  readonly maxDepth: number
}

export function inspectJson(value: unknown, options: JsonInspectOptions): Inspection {
  const findings: { count: number; rules: string[] } = { count: 0, rules: [] }
  const result = walk(value, undefined, 0, options.maxDepth, findings)
  if (result === BLOCKED) {
    return { decision: "BLOCK", value: BLOCKED, findings: 0, boundary: "tool" }
  }
  return {
    decision: findings.count > 0 ? "REDACT" : "ALLOW",
    value: result,
    findings: findings.count,
    boundary: "tool",
  }
}

function walk(
  value: unknown,
  key: string | undefined,
  depth: number,
  maxDepth: number,
  findings: { count: number; rules: string[] },
): unknown {
  if (depth > maxDepth) return BLOCKED

  if (key) {
    const rule = fieldRuleForKey(key)
    if (rule) {
      if (value !== null && value !== undefined && value !== "") {
        findings.count++
        if (!findings.rules.includes(rule.id)) findings.rules.push(rule.id)
        return REDACTED
      }
    }
  }

  if (typeof value === "string") {
    let redacted = value
    for (const rule of CREDENTIAL_RULES) {
      redacted = redacted.replace(rule.pattern, (match) => {
        findings.count++
        if (!findings.rules.includes(rule.id)) findings.rules.push(rule.id)
        return rule.category === "email" ? REDACTED : `${rule.category}=${REDACTED}`
      })
    }
    return redacted
  }

  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const item of value) {
      const res = walk(item, key, depth + 1, maxDepth, findings)
      if (res === BLOCKED) return BLOCKED
      out.push(res)
    }
    return out
  }

  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [name, item] of Object.entries(value)) {
      const res = walk(item, name, depth + 1, maxDepth, findings)
      if (res === BLOCKED) return BLOCKED
      out[name] = res
    }
    return out
  }

  return value
}
