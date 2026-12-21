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

function expectOpaqueNotAllowed(text: string): void {
  const result = inspectPayload(text)
  expect(result.decision).not.toBe("ALLOW")
  expect(String(result.value)).not.toContain(OPAQUE)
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

  test("benign Python dictionary syntax remains source text", () => {
    const source = "row = {'status': True, 'count': 2}"
    const result = inspectPayload(source)
    expect(result.decision).toBe("ALLOW")
    expect(result.value).toBe(source)
  })

  test("adjacent Python string keys are joined before sensitivity checks", () => {
    const source = "row = {'status': True, 'pass' 'word': '" + OPAQUE + "'}"
    expectOpaqueNotAllowed(source)
  })

  const sensitiveSourceCases = [
    "```ts\n{'password': '" + OPAQUE + "'}\n```",
    "config = {'ok': True, 'password': '" + OPAQUE + "'}",
    "const config = { ok: 1, 'password': '" + OPAQUE + "' } as Config",
    "```py\n{ 'ok': True, # don't\n 'x': '}', 'password': '" + OPAQUE + "' }\n```",
    "```py\n{ 'doc': \"\"\" \" } \"\"\", 'password': '" + OPAQUE + "' }\n```",
    "```ts\n{ a: `${`}`}`, password: \"" + OPAQUE + "\" }\n```",
    "```ts\n{ password\n: '" + OPAQUE + "' }\n```",
    "```ts\n{ password/*c*/: '" + OPAQUE + "' }\n```",
    "```ts\n{/**/\"password\": '" + OPAQUE + "'}\n```",
    "```ts\n{ ok: 1, // comment\n password: '" + OPAQUE + "' }\n```",
    "```ts\n{ ok: 1, // comment\r\n password: '" + OPAQUE + "' }\n```",
    "```ts\n{ ok: 1, // comment\r password: '" + OPAQUE + "' }\n```",
    "```ts\n{ /* comment with /* marker */ \"password\": '" + OPAQUE + "' }\n```",
    "```ts\n{[\"password\"]: '" + OPAQUE + "'}\n```",
    '```ts\n{password: "' + OPAQUE + '"}\n```',
    'const config = {password: "' + OPAQUE + '"} as Config',
    'export function state() {\n  return {password: "' + OPAQUE + '"}\n}',
    "```ts\nconst config = {" +
      " benign: 1,".repeat(120) +
      " password: '" + OPAQUE + "' }\n```",
  ]

  for (const [index, source] of sensitiveSourceCases.entries()) {
    test("sensitive fields are inspected in source case " + index, () => {
      const result = inspectPayload(source)
      expect(result.decision).not.toBe("ALLOW")
      expect(String(result.value)).not.toContain(OPAQUE)
    })
  }

  test("arbitrary brace-heavy text does not consume repeated candidate work", () => {
    const source = "[INFO] " + "{ a / ".repeat(100)
    const result = inspectPayload(source, "text", { maxWorkBytes: 5_000 })

    expect(result.decision).toBe("ALLOW")
    expect(result.value).toBe(source)
  })

  test("long source-object keys remain bounded and sensitive values are not exposed", () => {
    const source = "```ts\nconst config = {" +
      " /* benign key-like text: */ value: 1,".repeat(180) +
      " password: '" + OPAQUE + "' }\n```"
    const result = inspectPayload(source, "text", { maxWorkBytes: 16_000 })

    expect(result.decision).not.toBe("ALLOW")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  test("source keys at the static-key limit are rejected as unverifiable", () => {
    for (const key of [
      "'" + "a".repeat(128) + "password'",
      "`" + "a".repeat(128) + "password`",
      "a".repeat(128) + "password",
    ]) {
      const source = key.startsWith("`")
        ? "const config = { status: 'ready', [" + key + "]: '" + OPAQUE + "' } satisfies Config;"
        : key.startsWith("'")
          ? "row = {'status': True, " + key + ": '" + OPAQUE + "'}"
          : "const config = { status: 'ready', " + key + ": '" + OPAQUE + "' } satisfies Config;"
      expectOpaqueNotAllowed(source)
    }
  })

  test("short benign source keys remain allowed", () => {
    const source = "const config = { status: 'ready' } satisfies Config;"
    const result = inspectPayload(source)
    expect(result.decision).toBe("ALLOW")
    expect(result.value).toBe(source)
  })

  test("TypeScript object literals with trailing TypeScript syntax are inspected as source", () => {
    const source = 'const user = { name: "Ada", active: true } satisfies User;'
    const result = inspectPayload(source)
    expect(result.decision).toBe("ALLOW")
    expect(result.value).toBe(source)
  })

  test("template literal comment markers do not hide later sensitive source keys", () => {
    for (const value of ["`https://example.com`", "`src/*`", "`src/#file`", "`#fff`", "`/* */`"]) {
      const source = "const config = { url: " + value + ', password: "' + OPAQUE + '" } satisfies Config;'
      const result = inspectPayload(source)

      expect(result.decision).not.toBe("ALLOW")
      expect(String(result.value)).not.toContain(OPAQUE)
    }
  })

  test("line-comment delimiters do not hide later sensitive source keys", () => {
    const source = [
      "const config = {",
      "  status: true, // /*",
      '  password: "' + OPAQUE + '", // */',
      "} satisfies Config;",
    ].join("\n")
    const result = inspectPayload(source)

    expect(result.decision).not.toBe("ALLOW")
    expect(String(result.value)).not.toContain(OPAQUE)
  })

  const privateSyntaxCases: Array<{ name: string; source: string }> = [
    {
      name: "private field access in a fence",
      source: [
        "```ts",
        "class Example {",
        "  #field = 1",
        "  getConfig() {",
        "    return { value: this.#field, password: \"" + OPAQUE + "\"",
        "    }",
        "  }",
        "}",
        "```",
      ].join("\n"),
    },
    {
      name: "private brand check in a fence",
      source: [
        "```ts",
        "class Example {",
        "  #field = 1",
        "  getConfig() {",
        "    return { has: #field in this, password: \"" + OPAQUE + "\" }",
        "  }",
        "}",
        "```",
      ].join("\n"),
    },
    {
      name: "private brand check in an unfenced source file",
      source: [
        "export function create() {",
        "  class Example {",
        "    #field = 1",
        "    getConfig() {",
        '      return { has: #field in this, password: "' + OPAQUE + '" }',
        "    }",
        "  }",
        "}",
      ].join("\n"),
    },
  ]

  for (const { name, source } of privateSyntaxCases) {
    test(name + " does not hide sensitive source keys", () => {
      expectOpaqueNotAllowed(source)
    })
  }

  test("key-like text inside source strings and comments is not treated as an object key", () => {
    for (const source of [
      'const config = { note: "reset password: no" } satisfies Config;',
      "const config = { // password: unused\n host: \"localhost\" } satisfies Config;",
    ]) {
      const result = inspectPayload(source)

      expect(result.decision).toBe("ALLOW")
      expect(result.value).toBe(source)
    }
  })

  test("Python triple-quoted sensitive dictionary keys are inspected", () => {
    for (const key of ["'''password'''", '"""password"""']) {
      const source = "```py\n{ " + key + ": '" + OPAQUE + "' }\n```"
      const result = inspectPayload(source)

      expect(result.decision).not.toBe("ALLOW")
      expect(String(result.value)).not.toContain(OPAQUE)
    }
  })

  test("computed source keys may contain comments around quoted keys", () => {
    for (const key of ['[/* c */ "password"]', '["password" /* c */]']) {
      const source = "```ts\n{ " + key + ': "' + OPAQUE + '" }\n```'
      expectOpaqueNotAllowed(source)
    }
  })

  test("Python-prefixed string keys are inspected", () => {
    for (const key of ['b"password"', 'r"api_key"', 'u"secret"', 'f"token"', 'rb"password"']) {
      const source = "```py\n{ 'ok': True, " + key + ': "' + OPAQUE + '" }\n```'
      expectOpaqueNotAllowed(source)
    }
  })

  test("static template literals are recognized as computed source keys", () => {
    for (const key of ["`password`", "`pass\\\r\nword`"]) {
      const source = 'const config = { host: "localhost", [' + key + ']: "' + OPAQUE + '" } satisfies Config;'
      expectOpaqueNotAllowed(source)
    }
  })

  test("escaped quoted source keys are decoded before sensitivity checks", () => {
    for (const key of [
      "'api\\_key'", "'pass\\x77ord'", '"\\u0070assword"', '"tok\\u0065n"',
      '["pass\\\r\nword"]', '["\\u{0000070}assword"]',
    ]) {
      const source = "const config = { " + key + ': "' + OPAQUE + '" } satisfies Config;'
      expectOpaqueNotAllowed(source)
    }
  })

  test("Python octal escapes decode and unsupported named escapes fail closed", () => {
    for (const key of [
      "'\\160assword'",
      "'se\\143ret'",
      "'pa\\N{LATIN SMALL LETTER S}word'",
      "'p\\qassword'",
    ]) {
      expectOpaqueNotAllowed("row = {'status': True, " + key + ": '" + OPAQUE + "'}")
    }
  })

  test("Unicode escapes in identifier keys are decoded before sensitivity checks", () => {
    for (const key of ["pass\\u0077ord", "pass\\u{77}ord", "\\u0070assword"]) {
      expectOpaqueNotAllowed(
        "const config = { status: 'ready', " + key + ": '" + OPAQUE + "' } satisfies Config;",
      )
    }
  })

  test("template expression text after a newline is not interpreted as an object key", () => {
    const source = [
      "```ts",
      "const config = {",
      "  message: `status ${",
      "    getStatus()",
      "} password: ok`",
      "} satisfies Config;",
      "```",
    ].join("\n")
    const result = inspectPayload(source)

    expect(result.decision).toBe("ALLOW")
    expect(result.value).toBe(source)
  })

  test("unquoted computed expressions are not interpreted as quoted source keys", () => {
    const source = "```ts\n{ [xpasswordx]: '" + OPAQUE + "' }\n```"
    const result = inspectPayload(source)

    expect(result.decision).toBe("ALLOW")
    expect(result.value).toBe(source)
  })

  test("malformed source-object boundaries do not swallow later structured JSON", () => {
    for (const source of [
      'const ratio = { value: 1 / 2 } satisfies Ratio;\n[INFO] {"id":1,"id":2}',
      'export function ratio() { return { value: 1 / 2\n[INFO] {"id":1,"id":2}',
    ]) {
      const result = inspectPayload(source)

      expect(result.decision).toBe("BLOCK")
      expect(result.failureReason).toBe("nested_json_parse_failed")
    }
  })

  test("an unclosed returned object outside a source fence cannot skip JSON before a later fence", () => {
    const source = 'export function example() { return { ok: true\n{"id":}\n```json\n{}\n```'

    expect(inspectPayload(source).decision).toBe("BLOCK")
  })

  test("source-object deadline checks continue across even-length tokens", () => {
    const source = "```ts\n{/**/" + "/**/".repeat(5_000) + "}\n```"
    const originalNow = performance.now
    let calls = 0
    performance.now = () => {
      calls++
      return originalNow.call(performance)
    }
    try {
      inspectPayload(source)
    } finally {
      performance.now = originalNow
    }

    expect(calls).toBeGreaterThan(15)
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

  test("an incomplete source object cannot consume a later JSON fence", () => {
    const source = [
      "~~~ts",
      "const config = { name: 1",
      "~~~",
      "~~~json",
      '{"password":"' + OPAQUE + '"}',
      "~~~",
      "}",
    ].join("\n")
    const result = inspectPayload(source)

    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
    expect(String(result.value)).toContain(REDACTED)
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

  test("many independent structured fragments remain independently inspected", () => {
    const source = Array.from({ length: 300 }, (_, index) =>
      "```json\n{\"id\":" + index + ",\"password\":\"" + OPAQUE + "\"}\n```",
    ).join("\n")
    const result = inspectPayload(source)
    expect(result.decision).toBe("REDACT")
    expect(String(result.value)).not.toContain(OPAQUE)
    expect(String(result.value).split(REDACTED).length - 1).toBe(300)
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

  test("source objects spanning structured fences do not stale-skip later fragments", () => {
    const text = [
      "````ts",
      "const config = {",
      "  note: `",
      "~~~csv",
      "id,status",
      "1,ready",
      "~~~",
      "`,",
      "  ready: true",
      "}",
      "````",
      "```csv",
      "id,password",
      "2," + OPAQUE,
      "```",
      '[INFO] {"password":"' + OPAQUE + '"}',
    ].join("\n")

    const value = expectOpaqueRedacted(text)
    expect(value).toContain("2," + REDACTED)
    expect(value).not.toContain(OPAQUE)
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

  test("ordinary bracketed database text is not parsed as an inline JSON candidate", () => {
    const db = new PolicyEngine({
      ...defaultConfig(),
      sensitiveSources: { db: { type: "database", allowlist: ["id"] } },
    })

    const result = db.evaluate("[INFO] ordinary log text", { sourceId: "db" })

    expect(result.decision).toBe("BLOCK")
    expect(result.reason).toBe("DATABASE_ALLOWLIST")
    expect(result.findings.some((finding) => finding.ruleId === "failure:nested_json_parse_failed")).toBe(false)
    expect(result.findings.some((finding) => finding.ruleId === "failure:database_mixed_content_unverifiable")).toBe(true)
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
