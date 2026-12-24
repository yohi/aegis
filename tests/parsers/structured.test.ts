import { describe, expect, test } from "bun:test"
import { inspectPayload, REDACTED } from "../../src/parsers/format"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"

describe("F-004: structured surfaces are inspected semantically", () => {
  test("JSON inside a string value is parsed and redacted, structure preserved", () => {
    const outer = JSON.stringify({
      note: JSON.stringify({ password: "AEGIS_FAKE_KEY_123456789" }),
    })
    const result = inspectPayload(outer)
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("AEGIS_FAKE_KEY_123456789")
    const reparsed = JSON.parse(result.value)
    expect(typeof reparsed.note).toBe("string")
    expect(JSON.parse(reparsed.note).password).toBe(REDACTED)
  })

  test("a decoded separator does not hide a sensitive field in a JSON string value", () => {
    const result = inspectPayload("row = { body: 'password\\u003a opaque-value-7731' }")

    expect(result.decision).not.toBe("ALLOW")
    expect(result.value).not.toContain("opaque-value-7731")
  })

  test("JSONL lines are inspected line by line", () => {
    const input = '{"a":1}\n{"password":"AEGIS_FAKE_KEY_123456789"}\n{"b":2}'
    const result = inspectPayload(input)
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("AEGIS_FAKE_KEY_123456789")
    const lines = result.value.split("\n")
    expect(JSON.parse(lines[0]).a).toBe(1)
    expect(JSON.parse(lines[1]).password).toBe(REDACTED)
  })

  test("malformed JSONL fails closed", () => {
    const result = inspectPayload('{"a":1}\n{not json}')
    expect(result.decision).toBe("BLOCK")
    expect(result.value).toBe("[AEGIS BLOCKED: inspection failed]")
  })

  test("shell assignments are redacted without breaking the output", () => {
    const input = 'stdout: ok\nexport DB_PASSWORD=AEGIS_FAKE_KEY_123456789\ndone'
    const result = inspectPayload(input)
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("AEGIS_FAKE_KEY_123456789")
    expect(result.value).toContain("DB_PASSWORD")
    expect(result.value).toContain(REDACTED)
  })

  test("MCP-shaped results redact content[].text payloads", () => {
    const engine = new PolicyEngine(defaultConfig())
    const result = engine.evaluateValue({
      content: [{ type: "text", text: JSON.stringify({ api_key: "AEGIS_FAKE_KEY_123456789" }) }],
    })
    expect(result.decision).toBe("REDACT")
    const value = JSON.stringify(result.value)
    expect(value).not.toContain("AEGIS_FAKE_KEY_123456789")
    // The MCP shape itself is preserved.
    const parsed = JSON.parse(value)
    expect(parsed.content[0].type).toBe("text")
    expect(JSON.parse(parsed.content[0].text).api_key).toBe(REDACTED)
  })

  test("a blanket JSON.parse of a non-JSON surface is not required for shell text", () => {
    const input = "error: password=letmein123 traceback suppressed"
    const result = inspectPayload(input)
    expect(result.decision).toBe("REDACT")
    expect(result.value).toContain("password=" + REDACTED)
  })
})
