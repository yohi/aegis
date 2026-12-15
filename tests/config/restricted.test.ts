import { describe, expect, test } from "bun:test"
import { loadConfig, defaultConfig } from "../../src/config/schema"

describe("F-002: Restricted Mode drops weakening values", () => {
  test("guards disabled in an invalid config are dropped and protection is enforced", () => {
    // `badKey` makes the config invalid; enabled:false must not survive.
    const result = loadConfig({ enabled: false, badKey: "x" })
    expect(result.restricted).toBe(true)
    expect(result.config.enabled).toBe(true)
    expect(result.config.toolResult.enabled).toBe(true)
    expect(result.config.http.enabled).toBe(true)
    expect(result.config.failure.defaultDecision).toBe("BLOCK")
  })

  test("an ALLOW failure decision is invalid and never weakens Restricted Mode", () => {
    const result = loadConfig({ failure: { defaultDecision: "ALLOW" } })
    expect(result.restricted).toBe(true)
    expect(result.errors.some((e) => e.includes("failure.defaultDecision"))).toBe(true)
    expect(result.config.failure.defaultDecision).toBe("BLOCK")
  })

  test("weakening guard values inside an invalid config are dropped", () => {
    const result = loadConfig({
      toolResult: { enabled: false },
      unknownKey: true,
    })
    expect(result.restricted).toBe(true)
    expect(result.config.toolResult.enabled).toBe(true)
    expect(result.config.http.enabled).toBe(true)
  })

  test("invalid limits and audit redirection are dropped in Restricted Mode", () => {
    const result = loadConfig({ limits: { maxBytes: -1 }, audit: { enabled: true, path: "/tmp/opencode/audit.jsonl" } })
    expect(result.restricted).toBe(true)
    expect(result.config.limits.maxBytes).toBe(defaultConfig().limits.maxBytes)
    expect(result.config.limits.maxDepth).toBe(defaultConfig().limits.maxDepth)
    expect(result.config.limits.maxDurationMs).toBe(defaultConfig().limits.maxDurationMs)
    expect(result.config.audit.enabled).toBe(false)
  })

  test("a valid config is not restricted and keeps its values", () => {
    const result = loadConfig({ toolResult: { enabled: true } })
    expect(result.restricted).toBe(false)
    expect(result.config.toolResult.enabled).toBe(true)
    expect(result.config.http.enabled).toBe(true)
  })
})
