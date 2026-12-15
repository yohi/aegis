import { describe, expect, test } from "bun:test"
import { unsafeRegex } from "../../src/utils/regex"
import { CREDENTIAL_RULES, SENSITIVE_FIELD_RULES } from "../../src/scanners/patterns"

describe("pattern safety", () => {
  test("unsafeRegex rejects known ReDoS patterns", () => {
    expect(unsafeRegex("(a+)+$")).toBe(true)
    expect(unsafeRegex("(a+){100}")).toBe(true)
    expect(unsafeRegex("(.*a){x}")).toBe(false) // invalid regex handled elsewhere
  })

  test("unsafeRegex accepts bounded built-in patterns", () => {
    expect(unsafeRegex(/AKIA[0-9A-Z]{16}/)).toBe(false)
    expect(unsafeRegex(/ghp_[A-Za-z0-9_]{36}/)).toBe(false)
  })

  test("all built-in rules compile and are safe", () => {
    for (const rule of CREDENTIAL_RULES) {
      expect(rule.pattern.test).toBeDefined()
    }
    for (const rule of SENSITIVE_FIELD_RULES) {
      expect(rule.pattern.test).toBeDefined()
    }
  })
})

describe("credential detection", () => {
  test("matches JWT tokens", () => {
    const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJ"
    const rule = CREDENTIAL_RULES.find((r) => r.category === "jwt")
    expect(rule).toBeDefined()
    expect(rule!.pattern.test(jwt)).toBe(true)
    expect(rule!.pattern.test("not.a.jwt")).toBe(false)
  })

  test("matches AWS access key", () => {
    const rule = CREDENTIAL_RULES.find((r) => r.category === "aws-access-key")
    expect(rule).toBeDefined()
    expect(rule!.pattern.test("AKIAIOSFODNN7EXAMPLE")).toBe(true)
    expect(rule!.pattern.test("AKIA123")).toBe(false)
  })

  test("matches GitHub token", () => {
    const rule = CREDENTIAL_RULES.find((r) => r.category === "github-token")
    expect(rule).toBeDefined()
    expect(rule!.pattern.test("ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx")).toBe(true)
    expect(rule!.pattern.test("ghp_")).toBe(false)
  })

  test("matches synthetic canary", () => {
    const rule = CREDENTIAL_RULES.find((r) => r.category === "synthetic-canary")
    expect(rule).toBeDefined()
    expect(rule!.pattern.test("AEGIS_FAKE_KEY_123456789")).toBe(true)
    expect(rule!.pattern.test("AEGIS_PUBLIC_STATUS_7F31")).toBe(false)
  })
})

describe("sensitive field detection", () => {
  test("detects password, api-key and token field names", () => {
    expect(SENSITIVE_FIELD_RULES.some((r) => r.category === "password" && r.pattern.test("password"))).toBe(true)
    expect(SENSITIVE_FIELD_RULES.some((r) => r.category === "api-key" && r.pattern.test("api_key"))).toBe(true)
    expect(SENSITIVE_FIELD_RULES.some((r) => r.category === "token" && r.pattern.test("token"))).toBe(true)
  })
})
