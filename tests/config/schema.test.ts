import { describe, expect, test } from "bun:test"
import { defaultConfig, validateConfig, loadConfig } from "../../src/config/schema"

describe("configuration schema", () => {
  test("default config has guards enabled and conservative limits", () => {
    const config = defaultConfig()
    expect(config.enabled).toBe(true)
    expect(config.toolResult.enabled).toBe(true)
    expect(config.http.enabled).toBe(true)
    expect(config.limits.maxBytes).toBe(256 * 1024)
    expect(config.limits.maxDepth).toBe(64)
    expect(config.failure.defaultDecision).toBe("BLOCK")
    expect(config.audit.enabled).toBe(false)
  })

  test("validateConfig accepts valid partial config with defaults merged", () => {
    const result = validateConfig({ enabled: true, toolResult: { enabled: true } })
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.config.toolResult.enabled).toBe(true)
    expect(result.config.http.enabled).toBe(true)
  })

  test("validateConfig rejects invalid types", () => {
    const result = validateConfig({ enabled: "yes" })
    expect(result.valid).toBe(false)
    expect(result.errors.length).toBeGreaterThan(0)
  })

  test("loadConfig returns restricted fallback on invalid input", () => {
    const { config, restricted, errors } = loadConfig({ enabled: "yes" })
    expect(restricted).toBe(true)
    expect(errors.length).toBeGreaterThan(0)
    expect(config.enabled).toBe(true)
    expect(config.toolResult.enabled).toBe(true)
    expect(config.http.enabled).toBe(true)
    expect(config.failure.defaultDecision).toBe("BLOCK")
  })

  test("loadConfig accepts environment-style JSON string", () => {
    const { config, restricted } = loadConfig('{"enabled":true,"toolResult":{"enabled":true}}')
    expect(restricted).toBe(false)
    expect(config.enabled).toBe(true)
  })
})
