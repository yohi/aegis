import { describe, expect, test } from "bun:test"
import { defaultConfig, validateConfig, loadConfig } from "../../src/config/schema"

describe("configuration schema", () => {
  test("default config has guards enabled and conservative limits", () => {
    const config = defaultConfig()
    expect(config.enabled).toBe(true)
    expect(config.toolResult.enabled).toBe(true)
    expect(config.http.enabled).toBe(true)
    expect(config.limits.maxBytes).toBe(8 * 1024 * 1024)
    expect(config.limits.maxWorkBytes).toBe(32 * 1024 * 1024)
    expect(config.limits.maxDepth).toBe(64)
    expect(config.failure.defaultDecision).toBe("BLOCK")
    expect(config.audit.enabled).toBe(false)
  })

  test("does not accept mode as a way to activate COUNT", () => {
    const loaded = loadConfig({ mode: "count" })
    expect(loaded.restricted).toBe(true)
    expect(loaded.config.failure.defaultDecision).toBe("BLOCK")
    expect(loaded.config.toolResult.enabled).toBe(true)
    expect(loaded.config.http.enabled).toBe(true)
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

  test("audit requires a non-empty path only when enabled", () => {
    expect(validateConfig({ audit: { enabled: false } }).valid).toBe(true)

    const missingPath = validateConfig({ audit: { enabled: true } })
    expect(missingPath.valid).toBe(false)
    expect(missingPath.errors).toContain("audit.path is required when audit.enabled is true")

    const emptyPath = validateConfig({ audit: { enabled: true, path: "" } })
    expect(emptyPath.valid).toBe(false)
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

test("resource settings are independent positive integers with absolute ceilings", () => {
  expect(validateConfig({ limits: { maxBytes: 1024, maxWorkBytes: 4096 } }).valid).toBe(true)
  for (const limits of [
    { maxBytes: 16 * 1024 * 1024 + 1 },
    { maxWorkBytes: 64 * 1024 * 1024 + 1 },
    { maxBytes: 1.5 }, { maxWorkBytes: 0 }, { maxDepth: 129 }, { maxDurationMs: 30001 },
  ]) {
    const result = loadConfig({ limits })
    expect(result.restricted).toBe(true)
    expect(result.config.failure.defaultDecision).toBe("BLOCK")
  }
})
