import { describe, expect, test } from "bun:test"
import { defaultConfig } from "../../src/config/schema"
import { createHttpGuard } from "../../src/hooks/http"
import { createToolGuard } from "../../src/hooks/tool"
import { PolicyEngine } from "../../src/policies/engine"
import type { AuditEntry } from "../../src/audit/audit"

const F = "\x60\x60\x60"
const OPAQUE = "opaque-value-7731"
const GUIDE = [
  "# Synthetic guide", "", "See [[other-page]].", "",
  F + "dot", 'digraph flow {', '  "Ready?" [shape=diamond];', '  "Ready?" -> "Run it" [label="yes"];', "}", F, "",
  F + "bash", 'if [[ "$x" == y ]]; then echo ok; fi', F, "",
  F + "typescript", "expect(result).toEqual([{ id: 1, name: 'x' }])", F, "",
  "Call dispatch({ description: 'do it', prompt: 'read README.md' }).",
].join("\n")
const BROKEN = `result {"note": ${OPAQUE}}`
/** Tool arguments are inspected as text, so only a sensitive name still blocks. */
const BROKEN_SENSITIVE = `result {"password": ${OPAQUE}}`

function guards() {
  const records: Omit<AuditEntry, "timestamp">[] = []
  const engine = new PolicyEngine(defaultConfig())
  const audit = { record: (entry: Omit<AuditEntry, "timestamp">) => { records.push(entry) } }
  return { records, http: createHttpGuard(engine, audit), tool: createToolGuard(engine, audit) }
}

async function send(body: string) {
  const { records, http } = guards()
  const event = {
    sessionID: "ses_synthetic01", agent: "synthetic", model: "synthetic", kind: "primary",
    request: new Request("http://127.0.0.1/v1", { method: "POST", headers: { "content-type": "application/json" }, body }),
    response: undefined as Response | undefined,
  }
  await http(event)
  return { records, body: await event.request.text(), error: event.response ? (await event.response.json() as { error: any }).error : undefined }
}

const tool = (description: string) => [{ type: "function", function: { name: "run", description, parameters: { type: "object" } } }]
const POSITIONS: Record<string, (text: string) => unknown> = {
  "system prompt": (text) => ({ messages: [{ role: "system", content: text }, { role: "user", content: "go" }] }),
  "subagent task prompt": (text) => ({ messages: [{ role: "user", content: text }] }),
  "tool description": (text) => ({ messages: [{ role: "user", content: "go" }], tools: tool(text) }),
  "past tool arguments": (text) => ({ messages: [{ role: "assistant", content: null,
    tool_calls: [{ id: "c1", type: "function", function: { name: "subagent", arguments: JSON.stringify({ prompt: text }) } }] }] }),
  "past Responses input": (text) => ({ input: [{ type: "function_call_output", call_id: "c1", output: text }] }),
}

describe("Issue #27: HTTP request positions", () => {
  for (const [name, build] of Object.entries(POSITIONS)) {
    test(`${name} with ordinary code is sent unchanged`, async () => {
      const body = JSON.stringify(build(GUIDE))
      const result = await send(body)
      expect(result.error).toBeUndefined()
      expect(result.body).toBe(body)
    })
    const toolArguments = name === "past tool arguments"
    if (toolArguments) {
      test(`${name} with broken JSON and no sensitive name is sent unchanged`, async () => {
        const body = JSON.stringify(build(BROKEN))
        const result = await send(body)
        expect(result.error).toBeUndefined()
        expect(result.body).toBe(body)
      })
    }
    test(`${name} with broken ${toolArguments ? "sensitive " : ""}JSON is blocked with fixed diagnostics`, async () => {
      const body = JSON.stringify(build(toolArguments ? BROKEN_SENSITIVE : BROKEN))
      const result = await send(body)
      expect(result.error.code).toBe("NESTED_JSON_PARSE_FAILED")
      expect(result.error.parser).toEqual({
        boundary: "http", format: "json", stage: "strict_parse", failure: "invalid_json",
        candidate_offset: 7, candidate: "heuristic", evidence: "inline",
      })
      expect(result.error.observed_bytes).toBe(body.length)
      expect(result.error.message).toContain(`observed bytes read so far: ${body.length}`)
      expect(result.error.message).toContain("offset 7 in containing string")
      expect(JSON.stringify([result.error, result.records, result.body])).not.toContain(OPAQUE)
    })
  }

  test("a configured name with a space blocks without exposing content", async () => {
    const records: Omit<AuditEntry, "timestamp">[] = []
    const engine = new PolicyEngine({ ...defaultConfig(), fieldRules: { "customer code": "BLOCK" } })
    const event = {
      sessionID: "ses_synthetic01", agent: "synthetic", model: "synthetic", kind: "primary",
      request: new Request("http://127.0.0.1/v1", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: `x({ a, b: ['x'], 'customer code': '${OPAQUE}' })` }),
      }),
      response: undefined as Response | undefined,
    }
    await createHttpGuard(engine, { record: (entry) => { records.push(entry) } })(event)
    const response = await event.response!.text()
    expect(JSON.parse(response).error.code).toBe("NESTED_JSON_PARSE_FAILED")
    expect(records.length).toBeGreaterThan(0)
    for (const output of [response, JSON.stringify(records)]) {
      expect(output).not.toContain(OPAQUE)
      expect(output).not.toContain("customer code")
    }
  })

  test("ordinary code does not depend on request size", async () => {
    for (const size of [1_000, 87_039, 1_048_576]) {
      const build = (padding: string) => JSON.stringify({ messages: [{ role: "system", content: padding }, { role: "user", content: GUIDE }] })
      const body = build("a".repeat(size - Math.min(size, build("").length)))
      expect((await send(body)).error).toBeUndefined()
    }
  })

  test("evidence separates strict sources from heuristic candidates", async () => {
    const cases = [
      ['{"note":', "strict", "whole_text"],
      [`x\n${F}json\n{"note": ${OPAQUE}}\n${F}`, "strict", "explicit_fence"],
      [`x\n${F}json\n{}`, "strict", "explicit_fence"],
      [`x\n${F}typescript\nconst a = 1`, "strict", "source_fence"],
      ['x {"a":1,"a":2}', "heuristic", "inline"],
      ['x {"a":[1', "heuristic", "inline"],
    ] as const
    for (const [text, candidate, evidence] of cases) {
      const { error } = await send(JSON.stringify({ content: text }))
      expect(error.parser).toMatchObject({ candidate, evidence })
    }
  })

  test("non-parser blocks carry no parser details", async () => {
    const { error } = await send("{")
    expect(error.code).toBe("HTTP_JSON_PARSE_FAILED")
    expect(error).not.toHaveProperty("parser")
  })
})

describe("Issue #27: Skill and subagent results", () => {
  for (const [name, wrap] of [
    ["skill", (text: string) => `<skill_content name="synthetic">\n${text}\n</skill_content>`],
    ["subagent", (text: string) => `<task_result>\n${text}\n</task_result>`],
  ] as const) {
    const run = (text: string) => {
      const { tool } = guards()
      const event = { status: "completed" as const, tool: name, result: {
        output: wrap(text) as unknown, content: [{ type: "text", text: wrap(text) }] as unknown, metadata: { title: "synthetic" } as unknown,
      } }
      tool(event)
      return event.result
    }
    test(`${name} with ordinary code is unchanged`, () => {
      expect(run(GUIDE).output).toBe(wrap(GUIDE))
    })
    test(`${name} still redacts structured secrets next to code`, () => {
      const result = JSON.stringify(run(`${GUIDE}\n{"password":"${OPAQUE}"}`))
      expect(result).not.toContain(OPAQUE)
      expect(result).toContain("Synthetic guide")
    })
    test(`${name} with a sensitive literal or broken JSON is blocked`, () => {
      for (const text of [`${GUIDE}\nf({ password: '${OPAQUE}' })`, `${GUIDE}\n${BROKEN}`]) {
        const result = JSON.stringify(run(text))
        expect(result).toContain("NESTED_JSON_PARSE_FAILED")
        expect(result).not.toContain(OPAQUE)
      }
    })
  }
})

for (const [title, key] of [
  ["a field name that is too long to read", `password.${"x".repeat(1_100)}`],
  ["a double-quoted computed key", '["password"]'],
  ["a field inside a JSON string value", `"c": 1 }) ${JSON.stringify({ text: `password: '${OPAQUE}'` })} y({ a, note`],
  ["a field inside a JSON member name", `"c": 1 }) ${JSON.stringify({ [`password: ${OPAQUE}`]: 1 })} y({ a, note`],
  ["a member name whose redaction is lost in JSON", `"c": 1 }) ${JSON.stringify({ [`x\npassword=${OPAQUE}`]: 1 })} y({ a, note`],
  ["a name after a backslash", String.raw`"c": 1 }) \token: '${OPAQUE}' y({ a, note`],
] as const) describe(`Issue #27: ${title}`, () => {
  const text = `x({ a, b: ['x'], ${key}: '${key.includes(OPAQUE) ? "x" : OPAQUE}' })`

  test("HTTP request blocks without exposing content", async () => {
    const { records, error } = await send(JSON.stringify({ content: text }))
    expect(error.code).toBe("NESTED_JSON_PARSE_FAILED")
    expect(records.length).toBeGreaterThan(0)
    for (const output of [JSON.stringify(error), JSON.stringify(records)]) expect(output).not.toContain(OPAQUE)
  })

  test("Tool Result blocks without exposing content", () => {
    const { records, tool } = guards()
    const event = { status: "completed" as const, tool: "skill", result: {
      output: text as unknown, content: [{ type: "text", text }] as unknown, metadata: { title: "synthetic" } as unknown,
    } }
    tool(event)
    expect(JSON.stringify(event.result)).toContain("NESTED_JSON_PARSE_FAILED")
    for (const output of [JSON.stringify(event.result), JSON.stringify(records)]) expect(output).not.toContain(OPAQUE)
  })
})
