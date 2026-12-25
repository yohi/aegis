import { describe, expect, test } from "bun:test"
import { inspectPayload } from "../../src/parsers/format"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"
import { hasSensitiveColumnName } from "../../src/parsers/table"
import { InspectionBlocked, type InspectContext } from "../../src/parsers/context"

describe("F-008: strict CSV/table parsing", () => {
  test("sensitive-column fallback charges work for each cell", () => {
    const context: InspectContext = {
      maxBytes: 1024,
      maxWorkBytes: 63,
      maxDepth: 64,
      deadline: Number.POSITIVE_INFINITY,
      formatExplicit: false,
      databaseSource: false,
      rules: {
        fieldRules: {},
        pathRules: [],
        columnRules: {},
        contentRules: [],
        sensitiveFields: new Set(),
        sensitivePaths: [],
        sensitiveColumns: new Set(),
      },
      observed: new Set(),
      detections: [],
      bytesUsed: 0,
    }

    expect(() => hasSensitiveColumnName("a,b", ",", context)).toThrow(InspectionBlocked)
    expect(context.bytesUsed).toBe(0)
  })

  test("quoted delimiters keep one row intact and redact sensitive columns", () => {
    const input = 'name,notes\n"a, comma person",AEGIS_FAKE_KEY_123456789'
    const result = inspectPayload(input)
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("AEGIS_FAKE_KEY_123456789")
    expect(result.value).toContain('"a, comma person"')
  })

  test("quoted newlines inside cells are parsed correctly", () => {
    const input = 'name,notes\n"line one\nline two",AEGIS_FAKE_KEY_123456789\nplain,ok'
    const result = inspectPayload(input)
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("AEGIS_FAKE_KEY_123456789")
    expect(result.value).toContain('"line one\nline two"')
    expect(result.value).toContain("plain,ok")
  })

  test("escaped quotes inside quoted cells are handled", () => {
    const input = 'name,notes\n"a ""quoted"" name",AEGIS_FAKE_KEY_123456789'
    const result = inspectPayload(input)
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("AEGIS_FAKE_KEY_123456789")
    expect(result.value).toContain('""quoted""')
  })

  test("header/data count mismatch blocks when the format is declared", () => {
    const engine = new PolicyEngine(defaultConfig())
    const result = engine.evaluate("a,b\n1,2,3", { format: "csv" })
    expect(result.decision).toBe("BLOCK")
    expect(result.value).toBe("[AEGIS BLOCKED: inspection failed]")
  })

  test("duplicate header names block when the format is declared", () => {
    const engine = new PolicyEngine(defaultConfig())
    const result = engine.evaluate("a,a\n1,2", { format: "csv" })
    expect(result.decision).toBe("BLOCK")
  })

  test("invalid quoting blocks when the format is declared", () => {
    const engine = new PolicyEngine(defaultConfig())
    const result = engine.evaluate('a,b\nmid"quote,2', { format: "csv" })
    expect(result.decision).toBe("BLOCK")
  })

  test("unnamed columns block when the format is declared", () => {
    const engine = new PolicyEngine(defaultConfig())
    const result = engine.evaluate("a,\n1,2", { format: "csv" })
    expect(result.decision).toBe("BLOCK")
  })

  test("ambiguous tables detected heuristically also fail closed", () => {
    const engine = new PolicyEngine(defaultConfig())
    // Column count mismatch: the layout cannot be interpreted reliably.
    const result = engine.evaluate("a,b,password\n1,2,3,secretvalue")
    expect(result.decision).toBe("BLOCK")
  })

  test("well-formed heuristic tables still parse", () => {
    const input = "name,email\nAlice,bob@example.invalid"
    const result = inspectPayload(input)
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("bob@example.invalid")
  })
})
