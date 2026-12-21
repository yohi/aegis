import { describe, expect, test } from "bun:test"
import { detectFormat, inspectPayload, REDACTED } from "../../src/parsers/format"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"

const engine = new PolicyEngine(defaultConfig())
const CANARY = "AEGIS_FAKE_KEY_123456789"
const OPAQUE = "opaque-value-7731"
const PUBLIC = "AEGIS_PUBLIC_STATUS_7F31"

function nested(content: string) {
  return engine.evaluate(JSON.stringify({ content }), { format: "json" })
}

function expectOpaqueRedacted(text: string): string {
  const result = inspectPayload(text)
  expect(result.decision).toBe("REDACT")
  const value = String(result.value)
  expect(value).not.toContain(OPAQUE)
  expect(value).toContain(REDACTED)
  return value
}

describe("Issue #16: distinguish prose from structured data", () => {
  for (const text of [
    "[INFO] Status: completed",
    "[Unknown-Agent] Task finished.\n[Worker] Next action",
    "[Documentation](https://example.invalid/manual)",
    "[1] First task\n[2] Second task",
    "[2026-12-16T12:35:00+09:00] status: completed",
    "[手順] 実行を開始しました。",
    "[x] completed\n[ ] pending",
    "[AEGIS_REDACTED] followed by ordinary text.",
    "[INFO] build returned code 0, next action pending",
  ]) {
    test("prose preserved: " + text.slice(0, 48), () => {
      expect(detectFormat(text)).toBe("text")
      const result = nested(text)
      expect(result.decision).toBe("ALLOW")
      expect(JSON.parse(String(result.value)).content).toBe(text)
    })
  }

  test("arbitrary agent names, multiline logs and bracketed prose remain content-scanned", () => {
    const text = "[New-Agent] started\n[Worker] status: " + PUBLIC + "\n" + CANARY
    const result = nested(text)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(CANARY)
    expect(String(result.value)).toContain(PUBLIC)
    const again = engine.evaluate(String(result.value), { format: "json" })
    expect(again.decision).toBe("ALLOW")
  })

  test("mixed inline JSON uses structural field rules even for opaque secrets", () => {
    const text = '[INFO] Result: {"password":"' + OPAQUE + '","status":"' + PUBLIC + '"} done'
    const result = nested(text)
    expect(result.decision).toBe("REDACT")
    const content = JSON.parse(String(result.value)).content
    expect(content).toBe('[INFO] Result: {"password":"' + REDACTED + '","status":"' + PUBLIC + '"} done')
    expect(engine.evaluate(String(result.value), { format: "json" }).decision).toBe("REDACT")
  })

  const sourceInspectionCases: Array<{
    label: string
    source: string
    expected: "ALLOW" | "INSPECTED"
    format?: "text"
    maxWorkBytes?: number
  }> = [
    {
      label: "Python dictionary syntax",
      source: "row = {'status': True, 'count': 2}",
      expected: "ALLOW",
    },
    {
      label: "single-quoted fields in source",
      source: "```ts\n{'password': '" + OPAQUE + "'}\n```",
      expected: "INSPECTED",
    },
    {
      label: "single-quoted fields in Python assignment",
      source: "config = {'ok': True, 'password': '" + OPAQUE + "'}",
      expected: "INSPECTED",
    },
    {
      label: "single-quoted fields in TypeScript assignment",
      source: "const config = { ok: 1, 'password': '" + OPAQUE + "' } as Config",
      expected: "INSPECTED",
    },
    {
      label: "Python comments",
      source: "```py\n{ 'ok': True, # don't\n 'x': '}', 'password': '" + OPAQUE + "' }\n```",
      expected: "INSPECTED",
    },
    {
      label: "Python triple-quoted strings",
      source: "```py\n{ 'doc': \"\"\" \" } \"\"\", 'password': '" + OPAQUE + "' }\n```",
      expected: "INSPECTED",
    },
    {
      label: "nested template literals",
      source: "```ts\n{ a: `${`}`}`, password: \"" + OPAQUE + "\" }\n```",
      expected: "INSPECTED",
    },
    {
      label: "newline before colon",
      source: "```ts\n{ password\n: '" + OPAQUE + "' }\n```",
      expected: "INSPECTED",
    },
    {
      label: "block comment before colon",
      source: "```ts\n{ password/*c*/: '" + OPAQUE + "' }\n```",
      expected: "INSPECTED",
    },
    {
      label: "block comment before quoted key",
      source: "```ts\n{/**/\"password\": '" + OPAQUE + "'}\n```",
      expected: "INSPECTED",
    },
    {
      label: "line comment before sensitive key",
      source: "```ts\n{ ok: 1, // comment\n password: '" + OPAQUE + "' }\n```",
      expected: "INSPECTED",
    },
    {
      label: "CRLF line comment before sensitive key",
      source: "```ts\n{ ok: 1, // comment\r\n password: '" + OPAQUE + "' }\n```",
      expected: "INSPECTED",
    },
    {
      label: "CR-only line comment before sensitive key",
      source: "```ts\n{ ok: 1, // comment\r password: '" + OPAQUE + "' }\n```",
      expected: "INSPECTED",
    },
    {
      label: "nested comment marker before sensitive key",
      source: "```ts\n{ /* comment with /* marker */ \"password\": '" + OPAQUE + "' }\n```",
      expected: "INSPECTED",
    },
    {
      label: "computed property",
      source: "```ts\n{[\"password\"]: '" + OPAQUE + "'}\n```",
      expected: "INSPECTED",
    },
    {
      label: "arbitrary brace-heavy text",
      source: "[INFO] " + "{ a / ".repeat(100),
      expected: "ALLOW",
      format: "text",
      maxWorkBytes: 5_000,
    },
    {
      label: "unquoted source-fence fields",
      source: '```ts\n{password: "' + OPAQUE + '"}\n```',
      expected: "INSPECTED",
    },
    {
      label: "unquoted TypeScript assignment fields",
      source: 'const config = {password: "' + OPAQUE + '"} as Config',
      expected: "INSPECTED",
    },
    {
      label: "unquoted returned object fields",
      source: 'export function state() {\n  return {password: "' + OPAQUE + '"}\n}',
      expected: "INSPECTED",
    },
    {
      label: "sensitive field after a long benign source-object prefix",
      source: "```ts\nconst config = {" +
        " benign: 1,".repeat(120) +
        " password: '" + OPAQUE + "' }\n```",
      expected: "INSPECTED",
    },
    {
      label: "long source-object keys",
      source: "```ts\nconst config = {" +
        " /* benign key-like text: */ value: 1,".repeat(180) +
        " password: '" + OPAQUE + "' }\n```",
      expected: "INSPECTED",
      maxWorkBytes: 16_000,
    },
  ]

  for (const testCase of sourceInspectionCases) {
    test("source inspection: " + testCase.label, () => {
      const result = inspectPayload(testCase.source, testCase.format, {
        ...(testCase.maxWorkBytes === undefined ? {} : { maxWorkBytes: testCase.maxWorkBytes }),
      })

      if (testCase.expected === "ALLOW") {
        expect(result.decision).toBe("ALLOW")
        expect(result.value).toBe(testCase.source)
      } else {
        expect(result.decision).not.toBe("ALLOW")
        expect(String(result.value)).not.toContain(OPAQUE)
      }
    })
  }

  test("TypeScript object literals with trailing TypeScript syntax are inspected as source", () => {
    const source = 'const user = { name: "Ada", active: true } satisfies User;'
    const result = inspectPayload(source)
    expect(result.decision).toBe("ALLOW")
    expect(result.value).toBe(source)
  })

  test("TypeScript source files with returned object literals are inspected as source", () => {
    const source = [
      "export function state() {",
      '  return { mode: "safe", active: true }',
      "}",
    ].join("\n")
    const result = inspectPayload(source)
    expect(result.decision).toBe("ALLOW")
    expect(result.value).toBe(source)
  })

  test("source syntax classification does not exempt later malformed structured candidates", () => {
    const source = [
      "export function state() {",
      '  return { mode: "safe", active: true }',
      "}",
      '[INFO] {password: "' + OPAQUE + '"}',
    ].join("\n")
    const result = nested(source)

    expect(result.decision).toBe("BLOCK")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  test("source-code classification retains ordinary secret scanning", () => {
    const source = [
      "export function settings() {",
      '  const password = "synthetic-placeholder";',
      "}",
    ].join("\n")
    const result = inspectPayload(source)
    expect(result.decision).toBe("REDACT")
    expect(result.value).toContain(REDACTED)
    expect(result.value).not.toContain("synthetic-placeholder")
  })

  test("TypeScript fenced examples remain content-scanned", () => {
    const source = '```ts\nconst settings = { name: "Ada" } satisfies Config;\nconst password = "synthetic-placeholder";\n```'
    const result = inspectPayload(source)
    expect(result.decision).toBe("REDACT")
    expect(result.value).toContain(REDACTED)
    expect(result.value).not.toContain("synthetic-placeholder")
  })

  test("same-character fence info lines do not extend a source fence boundary", () => {
    const source = [
      "```ts",
      "const first = 1;",
      "```ts",
      "ordinary prose",
      "```bash",
      "echo hi",
      "```",
      '{ password: "' + OPAQUE + '" }',
      "```",
    ].join("\n")

    const result = inspectPayload(source)

    expect(result.decision).toBe("BLOCK")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  test("fence-looking lines inside multiline CSV cells do not open nested fences", () => {
    const source = [
      "```csv",
      "id,note",
      '1,"first line',
      "```ts",
      'last line"',
      "```",
    ].join("\n")

    const result = inspectPayload(source)

    expect(result.decision).toBe("ALLOW")
    expect(result.value).toBe(source)
  })

  test("a longer parent closer closes the parent instead of an unclosed inner fence", () => {
    const source = [
      "````ts",
      "```json",
      '{"id":1}',
      "````",
      "ordinary prose",
    ].join("\n")

    const result = inspectPayload(source)

    expect(result.decision).toBe("ALLOW")
    expect(result.value).toBe(source)
  })

  test("JSON objects inside source fences retain structured field inspection", () => {
    const source = '```ts\n{"password":"' + OPAQUE + '"}\n```'

    expectOpaqueRedacted(source)
  })

  test("explicit JSON, JSONL, and CSV fences inside source fences remain inspected", () => {
    const source = [
      "````ts",
      "~~~json",
      '{"password":"' + OPAQUE + '"}',
      "~~~",
      "~~~jsonl",
      '{"password":"' + OPAQUE + '"}',
      "~~~",
      "~~~csv",
      "id,password",
      "1," + OPAQUE,
      "~~~",
      "````",
    ].join("\n")

    const value = expectOpaqueRedacted(source)
    expect(value.split(REDACTED).length - 1).toBe(3)
  })

  test("a structured fence crossing a source fence cannot hide the outside payload", () => {
    const text = [
      "```ts",
      "~~~csv",
      "example",
      "```",
      "~~~csv",
      "id,password",
      "1," + OPAQUE,
      "~~~",
    ].join("\n")

    const value = expectOpaqueRedacted(text)
    expect(value).toContain("1," + REDACTED)
  })

  test("a source fence inside CSV cannot stale-skip later structured JSON", () => {
    const text = [
      "~~~~csv",
      "id",
      "1",
      "```ts",
      "~~~~",
      "```json",
      '{"password":"' + OPAQUE + '"}',
      "```",
    ].join("\n")

    expectOpaqueRedacted(text)
  })

  test("structured fences after nested source examples are still inspected", () => {
    const text = [
      "````ts",
      "```json",
      '{"id":1}',
      "```",
      "````",
      "```csv",
      "id,password",
      "1," + OPAQUE,
      "```",
    ].join("\n")

    const value = expectOpaqueRedacted(text)
    expect(value).toContain("1," + REDACTED)
  })

  test("inline JSON after a nested source example is not rejected by a stale fence", () => {
    const text = [
      "````ts",
      "```json",
      '{"id":1}',
      "```",
      "````",
      '[INFO] {"password":"' + OPAQUE + '"}',
    ].join("\n")

    expectOpaqueRedacted(text)
  })

  test("an unclosed source fence cannot hide a later inline JSON fragment", () => {
    const text = 'before\n```ts\nconst example = 1;\n{"password":"' + OPAQUE + '"}'

    const result = inspectPayload(text)

    expect(result.decision).toBe("BLOCK")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  test("code and Markdown fragments are not entire JSON documents", () => {
    const text = "[Guide] Example:\nconst n = items[0];\nfunction f() { return n; }\n" +
      "result = " + JSON.stringify({ password: OPAQUE, status: PUBLIC })
    const result = nested(text)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
    expect(JSON.parse(String(result.value)).content).toContain("function f() { return n; }")
  })

  test("explicit JSON, JSONL and CSV fences retain structure and redact opaque fields", () => {
    const fence = "\x60\x60\x60"
    const text = "[Documentation](https://example.invalid)\n" +
      fence + 'json\n{"password":"' + OPAQUE + '","status":"' + PUBLIC + '"}\n' + fence + "\n" +
      fence + 'jsonl\n{"id":1}\n{"password":"' + OPAQUE + '"}\n' + fence + "\n" +
      fence + "csv\nid,password\n1," + OPAQUE + "\n" + fence
    const result = nested(text)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
    const content = JSON.parse(String(result.value)).content
    expect(content).toContain(PUBLIC)
    expect(content).toContain(fence + "jsonl")
    expect(content).toContain("id,password\n1," + REDACTED)
    expect(content).toContain('"}\n' + fence)
    expect(engine.evaluate(String(result.value), { format: "json" }).decision).not.toBe("BLOCK")
  })

  test("malformed declared and nested data do not use a text fallback", () => {
    const fence = "\x60\x60\x60"
    for (const text of [
      '[INFO] {"password":"' + OPAQUE,
      '[INFO] {"password":' + OPAQUE + "}",
      '[INFO] {password:"' + OPAQUE + '"}',
      '["password",' + OPAQUE + "]",
      '{"password":',
      '[INFO]\n' + fence + "json\nnot-json\n" + fence,
      '[INFO]\n' + fence + "jsonl\n{\"id\":1}\n{not json}\n" + fence,
    ]) {
      const result = nested(text)
      expect(result.decision).toBe("BLOCK")
      expect(String(result.value)).not.toContain(OPAQUE)
    }
    expect(inspectPayload("[INFO] hello", "json").decision).toBe("BLOCK")
    expect(inspectPayload("id,password\n1,2,3", "csv").decision).toBe("BLOCK")
  })

  test("nested JSON crossing an explicit fence boundary reports a bounded diagnostic", () => {
    const canary = "AEGIS_FAKE_FENCE_BOUNDARY_SECRET_7F31"
    const content = '🚀 prefix {"a":1\n```json\n{"secret":"' + canary + '"}\n```\n}'
    const fenceStart = content.indexOf("```json") + "```json\n".length
    const result = inspectPayload(JSON.stringify({ content }), "json")

    expect(fenceStart).toBe(25)
    expect(result.decision).toBe("BLOCK")
    expect(result.failureReason).toBe("nested_json_parse_failed")
    expect(result.parserDiagnostic).toEqual({
      format: "json",
      stage: "candidate_balance",
      failure: "unclosed_container",
      offset: fenceStart,
    })
    expect(result.parserDiagnostic?.offset).toBeLessThanOrEqual(content.length)
    expect(JSON.stringify(result.parserDiagnostic)).not.toContain(canary)
  })

  test("nested JSON failures report body-free structural diagnostics", () => {
    const cases = [
      {
        content: 'prefix {"a":',
        diagnostic: {
          format: "json",
          stage: "candidate_balance",
          failure: "unclosed_container",
          offset: 7,
        },
      },
      {
        content: 'prefix {"a":1]',
        diagnostic: {
          format: "json",
          stage: "candidate_balance",
          failure: "mismatched_closer",
          offset: 13,
        },
      },
      {
        content: 'prefix {"a":}',
        diagnostic: {
          format: "json",
          stage: "strict_parse",
          failure: "invalid_json",
          offset: 7,
        },
      },
      {
        content: 'prefix {"a":1,"a":2}',
        diagnostic: {
          format: "json",
          stage: "strict_parse",
          failure: "duplicate_keys",
          offset: 7,
        },
      },
      {
        content: 'prefix\n```json\n{"a":1}',
        diagnostic: {
          format: "json",
          stage: "fence",
          failure: "unclosed_fence",
          offset: 7,
        },
      },
    ] as const

    for (const { content, diagnostic } of cases) {
      const result = inspectPayload(JSON.stringify({ content }), "json")
      expect(result.decision).toBe("BLOCK")
      expect(result.failureReason).toBe("nested_json_parse_failed")
      expect(result.parserDiagnostic).toEqual(diagnostic)
      expect(JSON.stringify(result.parserDiagnostic)).not.toContain(content)
    }
  })

  test("nested JSONL diagnostics use offsets in the containing string", () => {
    const content = 'prefix\n```jsonl\n{"a":}\n```'
    const result = inspectPayload(JSON.stringify({ content }), "json")

    expect(result.decision).toBe("BLOCK")
    expect(result.failureReason).toBe("nested_jsonl_parse_failed")
    expect(result.parserDiagnostic).toEqual({
      format: "jsonl",
      stage: "strict_parse",
      failure: "invalid_json",
      offset: 16,
    })
  })

  test("ambiguous loose fields and unmarked sensitive table headers cannot use prose admission", () => {
    for (const text of [
      '[INFO] "password":"' + OPAQUE + '"',
      "[INFO] password: " + OPAQUE,
      "[password] " + OPAQUE,
      "[INFO]\nid,password\n1," + OPAQUE,
      "[INFO] [unknown," + OPAQUE + "]",
    ]) {
      const result = nested(text)
      expect(result.decision).toBe("BLOCK")
      expect(result.reason).toBe("AMBIGUOUS_STRUCTURED_TEXT")
    }
  })

  test("bracketed assignments apply configured field and column protection", () => {
    const redact = (key: string, rules = defaultConfig()) =>
      new PolicyEngine(rules).evaluate(`[INFO] ${key}=${OPAQUE}`, { format: "text" })

    for (const key of ["database_url", "password"]) {
      const result = redact(key)
      expect(result.decision).toBe("BLOCK")
      expect(String(result.value)).not.toContain(OPAQUE)
    }

    const configuredField = defaultConfig()
    const fieldResult = redact("private_endpoint", {
      ...configuredField,
      fieldRules: { ...configuredField.fieldRules, private_endpoint: "REDACT" },
    })
    expect(fieldResult.decision).toBe("BLOCK")

    const configuredColumn = defaultConfig()
    const columnResult = redact("internal_code", {
      ...configuredColumn,
      columnRules: { ...configuredColumn.columnRules, internal_code: "REDACT" },
    })
    expect(columnResult.decision).toBe("BLOCK")

    const pathConfig = defaultConfig()
    const pathResult = redact("internal_endpoint", {
      ...pathConfig,
      pathRules: { ...pathConfig.pathRules, "*.internal_endpoint": "REDACT" },
    })
    expect(pathResult.decision).toBe("BLOCK")

    const sourceConfig = defaultConfig()
    const sourceEngine = new PolicyEngine({
      ...sourceConfig,
      sensitiveSources: { service: { type: "json", sensitiveFields: ["service_password"] } },
    })
    const sourceResult = sourceEngine.evaluate(`[INFO] service_password=${OPAQUE}`, { format: "text", sourceId: "service" })
    expect(sourceResult.decision).toBe("BLOCK")
    expect(String(sourceResult.value)).not.toContain(OPAQUE)

    const customConfig = defaultConfig()
    const customResult = new PolicyEngine({
      ...customConfig,
      customPatterns: { synthetic: { pattern: "opaque-value-7731", category: "synthetic" } },
    }).evaluate("[INFO] note=opaque-value-7731", { format: "text" })
    expect(customResult.decision).toBe("REDACT")
    expect(String(customResult.value)).not.toContain(OPAQUE)

    const blocked = redact("blocked_value", {
      ...defaultConfig(),
      fieldRules: { ...defaultConfig().fieldRules, blocked_value: "BLOCK" },
    })
    expect(blocked.decision).toBe("BLOCK")
  })

  test("safe assignments and ordinary bracketed logs remain allowed", () => {
    expect(nested("[INFO] retry_count=3").decision).toBe("ALLOW")
    expect(nested("[INFO] Status: completed").decision).toBe("ALLOW")
  })

  test("duplicate keys in mixed JSON islands fail closed without restoring raw secrets", () => {
    for (const text of [
      '[INFO] details: {"data":{"password":"' + OPAQUE + '"},"data":"public"}',
      '[INFO] details: ```json\n{"data":{"password":"' + OPAQUE + '"},"data":"public"}\n```',
      '[INFO] details: ```jsonl\n{"data":{"password":"' + OPAQUE + '"},"data":"public"}\n```',
    ]) {
      const result = nested(text)
      expect(result.decision).toBe("BLOCK")
      expect(String(result.value)).not.toContain(OPAQUE)
    }
  })

  test("database source never treats embedded fragments as proof for unrelated text", () => {
    const db = new PolicyEngine({
      ...defaultConfig(),
      sensitiveSources: { db: { type: "database", allowlist: ["id"] } },
    })
    expect(db.evaluate('{"id":1}', { sourceId: "db", format: "json" }).decision).toBe("ALLOW")
    const result = db.evaluate('[INFO] opaque text {"id":1}', { sourceId: "db" })
    expect(result.decision).toBe("BLOCK")
    expect(result.reason).toBe("DATABASE_ALLOWLIST")
  })

  test("database source fences cannot bypass the mixed-content guard", () => {
    const db = new PolicyEngine({
      ...defaultConfig(),
      sensitiveSources: { db: { type: "database", allowlist: ["id"] } },
    })

    const result = db.evaluate('```ts\n{"id":1}\n```', { sourceId: "db" })

    expect(result.decision).toBe("BLOCK")
    expect(result.reason).toBe("DATABASE_ALLOWLIST")
    expect(result.inspectionFailed).toBe(true)
  })

  test("database source object syntax cannot bypass the mixed-content guard", () => {
    const db = new PolicyEngine({
      ...defaultConfig(),
      sensitiveSources: { db: { type: "database", allowlist: ["id"] } },
    })

    const result = db.evaluate('const x = {password: "' + OPAQUE + '"} as T', { sourceId: "db" })

    expect(result.decision).toBe("BLOCK")
    expect(result.reason).toBe("DATABASE_ALLOWLIST")
    expect(result.inspectionFailed).toBe(true)
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  test("unchanged embedded data preserve original formatting", () => {
    const text = "[INFO] details: { \"id\" : 1 } done"
    const result = nested(text)
    expect(result.decision).toBe("ALLOW")
    expect(JSON.parse(String(result.value)).content).toBe(text)
  })

  test("mixed candidate traversal consumes shared depth and work budgets", () => {
    const config = defaultConfig()
    const depth = new PolicyEngine({ ...config, limits: { ...config.limits, maxDepth: 3 } })
    expect(depth.evaluate(JSON.stringify({ content: '[INFO] {"a":{"b":{"c":1}}}' }), { format: "json" }).reason).toBe("DEPTH_LIMIT")
    const work = new PolicyEngine({ ...config, limits: { ...config.limits, maxWorkBytes: 300 } })
    expect(work.evaluate("[INFO] " + "{} ".repeat(30), { format: "text" }).reason).toBe("WORK_BUDGET_LIMIT")
  })
})
