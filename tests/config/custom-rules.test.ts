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

  test("blocks custom redaction expansion before generated output exceeds the work budget", () => {
    const engine = new PolicyEngine(withConfig({
      limits: { ...defaultConfig().limits, maxWorkBytes: 128 },
      customPatterns: {
        first: { pattern: "x", category: "first" },
        second: { pattern: ".", category: "second" },
        third: { pattern: ".", category: "third" },
      },
    }))

    const result = engine.evaluate("x".repeat(8), { format: "text" })

    expect(result.decision).toBe("BLOCK")
    expect(result.reason).toBe("WORK_BUDGET_LIMIT")
    expect(result.value).not.toContain("x")
  })

  test("allows bounded custom redaction and counts multibyte output as UTF-8 bytes", () => {
    const engine = new PolicyEngine(withConfig({
      limits: { ...defaultConfig().limits, maxWorkBytes: 256 },
      customPatterns: {
        multibyte: { pattern: "猫", category: "animal" },
      },
    }))

    const result = engine.evaluate("猫 ok", { format: "text" })

    expect(result.decision).toBe("REDACT")
    expect(result.value).toBe("[AEGIS_REDACTED] ok")
  })

  test("does not charge a length-decreasing redaction as output expansion", () => {
    const engine = new PolicyEngine(withConfig({
      limits: { ...defaultConfig().limits, maxWorkBytes: 30 },
      customPatterns: {
        compact: { pattern: "x+", category: "compact" },
      },
    }))

    const result = engine.evaluate("x".repeat(30), { format: "text" })

    expect(result.decision).toBe("REDACT")
    expect(result.value).toBe("[AEGIS_REDACTED]")
  })

  test("uses UTF-8 byte counts for the generated replacement budget", () => {
    const engine = new PolicyEngine(withConfig({
      limits: { ...defaultConfig().limits, maxWorkBytes: 17 },
      customPatterns: {
        multibyte: { pattern: "猫", category: "animal" },
      },
    }))

    const result = engine.evaluate("猫界", { format: "text" })

    expect(result.decision).toBe("BLOCK")
    expect(result.reason).toBe("WORK_BUDGET_LIMIT")
  })

  test("allows a generated multibyte payload at its exact UTF-8 budget", () => {
    const engine = new PolicyEngine(withConfig({
      limits: { ...defaultConfig().limits, maxWorkBytes: 19 },
      customPatterns: {
        multibyte: { pattern: "猫", category: "animal" },
      },
    }))

    const result = engine.evaluate("猫界", { format: "text" })

    expect(result.decision).toBe("REDACT")
    expect(result.value).toBe("[AEGIS_REDACTED]界")
  })

  test("zero-length custom matches terminate and remain within the work budget", () => {
    const engine = new PolicyEngine(withConfig({
      limits: { ...defaultConfig().limits, maxWorkBytes: 32 },
      customPatterns: {
        zeroLength: { pattern: "(?=x)", category: "boundary" },
      },
    }))

    const result = engine.evaluate("xx", { format: "text" })

    expect(result.decision).toBe("BLOCK")
    expect(result.reason).toBe("WORK_BUDGET_LIMIT")
  })

  test("bounds shell-assignment replacement before constructing its output", () => {
    const engine = new PolicyEngine(withConfig({
      limits: { ...defaultConfig().limits, maxWorkBytes: 20 },
    }))

    const result = engine.evaluate("password=x", { format: "shell" })

    expect(result.decision).toBe("BLOCK")
    expect(result.reason).toBe("WORK_BUDGET_LIMIT")
  })

  test("bounds reconstructed table output after sensitive-cell replacement", () => {
    const engine = new PolicyEngine(withConfig({
      limits: { ...defaultConfig().limits, maxWorkBytes: 800 },
      columnRules: { password: "REDACT" },
    }))

    const result = engine.evaluate(`password\n${Array(10).fill("x").join("\n")}`, { format: "csv" })

    expect(result.decision).toBe("BLOCK")
    expect(result.reason).toBe("WORK_BUDGET_LIMIT")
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
