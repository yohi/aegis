import { describe, expect, test } from "bun:test"
import { inspectPayload, inspectToolResult } from "./guard.ts"

describe("synthetic canary inspection", () => {
  test("replaces sensitive JSON values without logging them", () => {
    const result = inspectToolResult({
      output: { account: "AEGIS_FAKE_ACCOUNT_123456", api_key: "AEGIS_FAKE_KEY_123456789" },
      content: [{ type: "text", text: "api_key=AEGIS_FAKE_KEY_123456789" }],
      metadata: { source: "fixture" },
    })

    expect(result.status).toBe("redacted")
    expect(JSON.stringify(result.value)).not.toContain("AEGIS_FAKE_KEY_123456789")
    expect(JSON.stringify(result.value)).not.toContain("AEGIS_FAKE_ACCOUNT_123456")
    expect(result.findings).toBe(3)
  })

  test("handles JSONL, CSV, SQL rows, shell and MCP text", () => {
    for (const text of [
      '{"password":"synthetic-pass"}\n{"event":"ok"}',
      "email,token\nsynthetic@example.invalid,fixture-token",
      "email | api_key\nsynthetic@example.invalid | fixture-token",
      "stdout: password=fixture-pass",
      "MCP result: {\"secret\":\"fixture-secret\"}",
    ]) {
      const result = inspectPayload(text)
      expect(result.status).toBe("redacted")
      expect(result.value).not.toContain("synthetic@example.invalid")
      expect(result.value).not.toContain("fixture-token")
      expect(result.value).not.toContain("fixture-pass")
      expect(result.value).not.toContain("fixture-secret")
    }
  })

  test("fails closed for malformed structured data and oversized input", () => {
    expect(inspectPayload('{"password":').status).toBe("blocked")
    expect(inspectPayload("x".repeat(1024), { maxBytes: 32 }).status).toBe("blocked")
  })

  test("leaves ordinary text usable", () => {
    const result = inspectPayload("The build completed successfully.")
    expect(result.status).toBe("clean")
    expect(result.value).toBe("The build completed successfully.")
  })
})
