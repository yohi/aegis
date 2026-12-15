import { describe, expect, test } from "bun:test"
import { PolicyEngine } from "../../src/policies/engine"
import { loadConfig, validateConfig, defaultConfig, type AegisConfig } from "../../src/config/schema"

// Values below intentionally avoid every standard credential pattern: they
// exercise configured rules only.
const TOKEN = "ZX9-7731-INTERNAL"
const TOKEN_PATTERN = "ZX9-[0-9]+-INTERNAL"

function withConfig(partial: Partial<AegisConfig>): AegisConfig {
  return { ...defaultConfig(), ...partial }
}

describe("F-003: accepted config keys actually affect protection", () => {
  test("custom patterns remove matching values and keep the JSON structure", () => {
    const engine = new PolicyEngine(
      withConfig({ customPatterns: { internalToken: { pattern: TOKEN_PATTERN, category: "internal-token" } } }),
    )
    const result = engine.evaluate(JSON.stringify({ note: `code ${TOKEN}`, keep: "public" }), {
      format: "json",
    })
    expect(result.decision).toBe("REDACT")
    expect(JSON.stringify(result.value)).not.toContain(TOKEN)
    expect(JSON.stringify(result.value)).toContain("keep")
  })

  test("ReDoS-unsafe custom patterns are rejected at validation and never compiled", () => {
    const result = validateConfig({ customPatterns: { evil: { pattern: "(a+)+$", category: "x" } } })
    expect(result.valid).toBe(false)
    expect(result.errors.some((e) => e.includes("unsafe regular expression"))).toBe(true)
    expect(result.config.customPatterns.evil).toBeUndefined()
  })

  test("pathRules take precedence over fieldRules deterministically", () => {
    const engine = new PolicyEngine(
      withConfig({
        fieldRules: { customfield: "ALLOW" },
        pathRules: { "*.customfield": "REDACT" },
      }),
    )
    const result = engine.evaluate(JSON.stringify({ customfield: TOKEN }), { format: "json" })
    expect(result.decision).toBe("REDACT")
    expect(JSON.stringify(result.value)).not.toContain(TOKEN)
  })

  test("fieldRules ALLOW suppresses the name default but content scanning stays on", () => {
    const engine = new PolicyEngine(
      withConfig({
        fieldRules: { apikey: "ALLOW" },
        customPatterns: { internalToken: { pattern: TOKEN_PATTERN, category: "internal-token" } },
      }),
    )
    const result = engine.evaluate(JSON.stringify({ apikey: TOKEN }), { format: "json" })
    // The name default is suppressed, but the configured content pattern still
    // removes the secret value.
    expect(result.decision).toBe("REDACT")
    expect(JSON.stringify(result.value)).not.toContain(TOKEN)

    const plain = engine.evaluate(JSON.stringify({ apikey: "public-info" }), { format: "json" })
    expect(plain.decision).toBe("ALLOW")
  })

  test("columnRules redact configured columns in CSV data rows", () => {
    const engine = new PolicyEngine(withConfig({ columnRules: { internal_code: "REDACT" } }))
    const result = engine.evaluate(`item,internal_code\nwidget,${TOKEN}`, { format: "csv" })
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(TOKEN)
    expect(String(result.value)).toContain("widget")
  })

  test("unknown top-level configuration keys are rejected", () => {
    const result = validateConfig({ toolReslt: { enabled: true } })
    expect(result.valid).toBe(false)
    expect(result.errors.some((e) => e.includes("unknown configuration key: toolReslt"))).toBe(true)
  })

  test("rule keys are normalized so configured rules match regardless of case", () => {
    const engine = new PolicyEngine(withConfig({ fieldRules: { CUSTOMFIELD: "REDACT" } }))
    const result = engine.evaluate(JSON.stringify({ customfield: TOKEN }), { format: "json" })
    expect(result.decision).toBe("REDACT")
    expect(JSON.stringify(result.value)).not.toContain(TOKEN)
  })
})
