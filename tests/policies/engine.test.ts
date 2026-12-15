import { describe, expect, test } from "bun:test"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig, type AegisConfig } from "../../src/config/schema"

describe("policy engine", () => {
  const baseConfig = defaultConfig()

  test("database allowlist allows listed columns", () => {
    const config: AegisConfig = {
      ...baseConfig,
      sensitiveSources: {
        users: { type: "database", allowlist: ["id", "name"], sensitiveColumns: ["email", "password"] },
      },
    }
    const engine = new PolicyEngine(config)
    const result = engine.evaluate('{"id":1,"name":"ok","email":"a@b.c"}', { sourceId: "users", format: "json" })
    expect(result.decision).toBe("BLOCK")
    expect(JSON.stringify(result.value)).not.toContain("a@b.c")
  })

  test("JSON source with sensitive field redacts", () => {
    const engine = new PolicyEngine(baseConfig)
    const result = engine.evaluate('{"password":"secret","ok":true}', { sourceId: "api", format: "json" })
    expect(result.decision).toBe("REDACT")
    expect(JSON.stringify(result.value)).not.toContain("secret")
  })

  test("unknown source with sensitive field detection redacts", () => {
    const engine = new PolicyEngine(baseConfig)
    const result = engine.evaluate('{"token":"abc"}', { format: "json" })
    expect(result.decision).toBe("REDACT")
  })

  test("unknown source that is marked sensitive but unparseable is blocked", () => {
    const config: AegisConfig = {
      ...baseConfig,
      sensitiveSources: { legacy: { type: "unknown" } },
    }
    const engine = new PolicyEngine(config)
    const result = engine.evaluate("not-json", { sourceId: "legacy", format: "json" })
    expect(result.decision).toBe("BLOCK")
  })

  test("custom pattern in config triggers REDACT", () => {
    const config: AegisConfig = {
      ...baseConfig,
      customPatterns: { internal: { pattern: "INTERNAL_[A-Z0-9]{8}", category: "internal-token" } },
    }
    const engine = new PolicyEngine(config)
    const result = engine.evaluate("token=INTERNAL_12345678", { format: "text" })
    expect(result.decision).toBe("REDACT")
  })

  test("does not trust payload source hint for allowlist", () => {
    const config: AegisConfig = {
      ...baseConfig,
      sensitiveSources: {
        users: { type: "database", allowlist: ["id"] },
      },
    }
    const engine = new PolicyEngine(config)
    // A payload claiming to be from "users" must not bypass allowlist.
    const payload = JSON.stringify({ _source: "users", id: 1, password: "secret" })
    const result = engine.evaluate(payload, { format: "json" })
    // Without an authoritative sourceId, the database allowlist is not applied.
    expect(result.decision).toBe("REDACT")
    expect(JSON.stringify(result.value)).not.toContain("secret")
  })
})
