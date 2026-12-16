import { describe, expect, test } from "bun:test"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig, type AegisConfig } from "../../src/config/schema"

function configWithSources(sources: AegisConfig["sensitiveSources"]): AegisConfig {
  return { ...defaultConfig(), sensitiveSources: sources }
}

describe("F-001: database allowlist validates fields observed in the actual input", () => {
  test("1. missing allowlist blocks unconditionally", () => {
    const config = configWithSources({
      users: { type: "database", sensitiveColumns: ["email"] },
    })
    const engine = new PolicyEngine(config)
    const result = engine.evaluateValue({ id: 1, name: "ok" }, { sourceId: "users" })
    expect(result.decision).toBe("BLOCK")
    expect(JSON.stringify(result.value)).not.toContain("ok")
  })

  test("2. empty allowlist blocks unconditionally", () => {
    const config = configWithSources({
      users: { type: "database", allowlist: [], sensitiveColumns: ["email"] },
    })
    const engine = new PolicyEngine(config)
    const result = engine.evaluate('{"id":1}', { sourceId: "users", format: "json" })
    expect(result.decision).toBe("BLOCK")
  })

  test("3. observed column outside allowlist blocks even when a rule would only redact", () => {
    const config: AegisConfig = {
      ...configWithSources({
        users: { type: "database", allowlist: ["id", "name"], sensitiveColumns: ["email"] },
      }),
      columnRules: { email: "REDACT" },
    }
    const engine = new PolicyEngine(config)
    const result = engine.evaluate("id | name | email\n1 | ok | a@b.c", {
      sourceId: "users",
      format: "sql-table",
    })
    expect(result.decision).toBe("BLOCK")
    expect(result.inspectionFailed).toBe(false)
    expect(String(result.value)).not.toContain("a@b.c")
  })

  test("4. observed fields within allowlist are allowed", () => {
    const config = configWithSources({
      users: { type: "database", allowlist: ["id", "name"], sensitiveColumns: ["email"] },
    })
    const engine = new PolicyEngine(config)
    const result = engine.evaluate('{"id":1,"name":"ok"}', { sourceId: "users", format: "json" })
    expect(result.decision).toBe("ALLOW")
    expect(JSON.stringify(result.value)).toContain("ok")
  })

  test("5. unparseable input is unverifiable and blocks (never allows)", () => {
    const config = configWithSources({
      users: { type: "database", allowlist: ["id", "name"] },
    })
    const engine = new PolicyEngine(config)
    // Declared JSON that cannot be parsed cannot be checked against the
    // allowlist: it must fail closed.
    const declared = engine.evaluate('{"id":1', { sourceId: "users", format: "json" })
    expect(declared.decision).toBe("BLOCK")
    expect(declared.inspectionFailed).toBe(true)

    // Heuristically ambiguous input is scanned conservatively but observed
    // field extraction is unavailable for tables without headers: fail closed.
    const raw = engine.evaluate("id,name,password\n1,ok,x", { sourceId: "users" })
    expect(raw.decision).not.toBe("ALLOW")
  })

  test("6. an LLM-generated source hint inside the payload is never trusted", () => {
    const config = configWithSources({
      users: { type: "database", allowlist: ["id", "name"] },
    })
    const engine = new PolicyEngine(config)
    // The payload claims to come from an allowlisted source, but no source id
    // was provided by the host: default field rules must still apply.
    const hinted = engine.evaluate(
      '{"source":"users","hint":"allowlisted","password":"secret"}',
      { format: "json" },
    )
    expect(hinted.decision).toBe("REDACT")
    expect(JSON.stringify(hinted.value)).not.toContain("secret")

    // With the real source id, a payload field named "source" is simply an
    // observed field: outside the allowlist it blocks.
    const observed = engine.evaluate('{"source":"users","password":"secret"}', {
      sourceId: "users",
      format: "json",
    })
    expect(observed.decision).toBe("BLOCK")
  })
})
