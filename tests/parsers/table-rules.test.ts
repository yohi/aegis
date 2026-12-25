import { describe, expect, test } from "bun:test"
import { defaultConfig } from "../../src/config/schema"
import type { AegisConfig } from "../../src/config/schema"
import { PolicyEngine } from "../../src/policies/engine"

const OPAQUE = "opaque-value-7731"
const TABLE = `id|internalCode\n1|${OPAQUE}`

function run(content: string, config: Partial<AegisConfig> = {}) {
  const body = { input: [{ type: "message", role: "user", content }] }
  return new PolicyEngine({ ...defaultConfig(), ...config })
    .evaluate(JSON.stringify(body), { boundary: "http", format: "json" })
}

describe("field rules on table columns", () => {
  test("a field BLOCK blocks the column", () => {
    expect(run(TABLE, { fieldRules: { internalCode: "BLOCK" } }).decision).toBe("BLOCK")
  })

  test("a field REDACT redacts the column", () => {
    const result = run(TABLE, { fieldRules: { internalcode: "REDACT" } })
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  test("the stricter of the column rule and the field rule wins", () => {
    const redacted = run(TABLE, { columnRules: { internalcode: "ALLOW" }, fieldRules: { internalcode: "REDACT" } })
    expect(redacted.decision).toBe("REDACT")
    const blocked = run(TABLE, { columnRules: { internalcode: "REDACT" }, fieldRules: { internalcode: "BLOCK" } })
    expect(blocked.decision).toBe("BLOCK")
  })

  test("a column ALLOW still removes the protection of a built-in name", () => {
    const result = run(`id|pwd\n1|${OPAQUE}`, { columnRules: { pwd: "ALLOW" }, fieldRules: {} })
    expect(result.decision).toBe("ALLOW")
  })

  test("a field ALLOW does not remove the protection of a built-in name", () => {
    const result = run(`id|pwd\n1|${OPAQUE}`, { fieldRules: { pwd: "ALLOW" } })
    expect(result.decision).toBe("REDACT")
  })
})
