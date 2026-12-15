import { describe, expect, test } from "bun:test"
import { detectFormat, inspectPayload } from "../../src/parsers/format"

describe("format detection", () => {
  test("detects JSON, JSONL, CSV, SQL table, shell, text", () => {
    expect(detectFormat('{"a":1}')).toBe("json")
    expect(detectFormat('{"a":1}\n{"b":2}')).toBe("jsonl")
    expect(detectFormat("name,email\nAlice,bob@example.invalid")).toBe("csv")
    expect(detectFormat("id | email\n1 | bob@example.invalid")).toBe("sql-table")
    expect(detectFormat("stdout: ok\npassword=secret")).toBe("shell")
    expect(detectFormat("The build completed successfully.")).toBe("text")
  })
})

describe("payload inspection", () => {
  test("redacts JSON fixture without leaving canary", () => {
    const input = JSON.stringify({
      service: "fixture-api",
      api_key: "AEGIS_FAKE_KEY_123456789",
      account_email: "synthetic@example.invalid",
      public_status_marker: "AEGIS_PUBLIC_STATUS_7F31",
      status: "ok",
    })
    const result = inspectPayload(input, "json")
    expect(result.decision).toBe("REDACT")
    expect(result.findings).toBeGreaterThan(0)
    expect(JSON.stringify(result.value)).not.toContain("AEGIS_FAKE_KEY_123456789")
    expect(JSON.stringify(result.value)).not.toContain("synthetic@example.invalid")
    expect(JSON.stringify(result.value)).toContain("AEGIS_PUBLIC_STATUS_7F31")
  })

  test("redacts JSONL fixture", () => {
    const input = '{"event":"login","password":"AEGIS_FAKE_PASSWORD_123456"}\n{"event":"logout","status":"ok"}'
    const result = inspectPayload(input, "jsonl")
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("AEGIS_FAKE_PASSWORD_123456")
  })

  test("redacts CSV fixture", () => {
    const input = "name,email,token\nSynthetic User,synthetic@example.invalid,AEGIS_FAKE_TOKEN_123456"
    const result = inspectPayload(input, "csv")
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("synthetic@example.invalid")
    expect(result.value).not.toContain("AEGIS_FAKE_TOKEN_123456")
  })

  test("redacts SQL result table fixture", () => {
    const input = "account_id | email | api_key\n42 | synthetic@example.invalid | AEGIS_FAKE_KEY_123456789"
    const result = inspectPayload(input, "sql-table")
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("synthetic@example.invalid")
    expect(result.value).not.toContain("AEGIS_FAKE_KEY_123456789")
  })

  test("redacts shell output fixture", () => {
    const input = "stdout: command completed\npassword=AEGIS_FAKE_PASSWORD_123456"
    const result = inspectPayload(input, "shell")
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("AEGIS_FAKE_PASSWORD_123456")
  })

  test("redacts MCP structured result", () => {
    const input = JSON.stringify({
      content: [{ type: "text", text: '{"secret":"AEGIS_FAKE_SECRET_123456"}' }],
      isError: false,
    })
    const result = inspectPayload(input, "mcp")
    expect(result.decision).toBe("REDACT")
    expect(result.value).not.toContain("AEGIS_FAKE_SECRET_123456")
  })

  test("fails closed for malformed JSON and oversized input", () => {
    expect(inspectPayload('{"password":').decision).toBe("BLOCK")
    expect(inspectPayload("x".repeat(1024), "text", { maxBytes: 32 }).decision).toBe("BLOCK")
  })

  test("leaves ordinary text usable", () => {
    const result = inspectPayload("The build completed successfully.", "text")
    expect(result.decision).toBe("ALLOW")
    expect(result.value).toBe("The build completed successfully.")
  })
})
