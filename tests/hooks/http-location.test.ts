import { describe, expect, test } from "bun:test"
import type { AuditEntry } from "../../src/audit/audit"
import { defaultConfig, type AegisConfig } from "../../src/config/schema"
import { createHttpGuard } from "../../src/hooks/http"
import { PolicyEngine } from "../../src/policies/engine"

const OPAQUE = "opaque-value-7731"
const BROKEN = `result {"note": ${OPAQUE}}`

async function send(payload: unknown, config: Partial<AegisConfig> = {}) {
  const records: Omit<AuditEntry, "timestamp">[] = []
  const guard = createHttpGuard(
    new PolicyEngine({ ...defaultConfig(), ...config }),
    { record: (entry) => void records.push(entry) },
  )
  const event = {
    sessionID: "ses_synthetic01", agent: "synthetic", model: "synthetic", kind: "primary",
    request: new Request("http://127.0.0.1/v1", {
      method: "POST", headers: { "content-type": "application/json" },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
    response: undefined as Response | undefined,
  }
  await guard(event)
  const error = event.response ? ((await event.response.json()) as { error: any }).error : undefined
  return { error, records }
}

describe("HTTP block location", () => {
  test("names the chat-completions tool result and the tool it answers", async () => {
    const { error, records } = await send({ messages: [
      { role: "user", content: "go" },
      { role: "assistant", content: null, tool_calls: [
        { id: "call_1", type: "function", function: { name: "read", arguments: "{}" } },
      ] },
      { role: "tool", tool_call_id: "call_1", content: BROKEN },
    ] })
    expect(error.location).toEqual({ path: "messages[2].content", items: 3, role: "tool", tool: "read" })
    expect(error.message).toEndWith(
      `; location: messages[2].content; items: 3; role: tool; tool: read; event: ${error.event_id}`,
    )
    expect(records.at(-1)).toMatchObject({
      location: "messages[2].content", locationItems: 3, locationRole: "tool", locationTool: "read",
      eventID: error.event_id,
    })
    expect(JSON.stringify([error, records])).not.toContain(OPAQUE)
  })

  test("names an Anthropic tool_result block", async () => {
    const { error } = await send({ messages: [
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "skill", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: BROKEN }] },
    ] })
    expect(error.location).toEqual({
      path: "messages[1].content[0].content", items: 2, role: "user", type: "tool_result", tool: "skill",
    })
  })

  test("does not resolve a tool name from a text content part sharing the call ID", async () => {
    const { error } = await send({ messages: [
      { role: "assistant", content: [{ type: "text", id: "call_1", name: "not_a_tool" }] },
      { role: "assistant", content: null, tool_calls: [
        { id: "call_1", type: "function", function: { name: "real_tool", arguments: "{}" } },
      ] },
      { role: "tool", tool_call_id: "call_1", content: BROKEN },
    ] })

    expect(error.location.tool).toBe("real_tool")
  })

  test("names a Responses function_call_output", async () => {
    const { error } = await send({ input: [
      { type: "function_call", call_id: "fc_1", name: "grep", arguments: "{}" },
      { type: "function_call_output", call_id: "fc_1", output: BROKEN },
    ] })
    expect(error.location).toEqual({ path: "input[1].output", items: 2, type: "function_call_output", tool: "grep" })
  })

  test("does not report a location when inspection exceeds the depth limit", async () => {
    let nested: unknown = BROKEN
    for (let i = 0; i < 65; i++) nested = { value: nested }

    const { error } = await send({ value: nested })
    expect(error.code).toBe("DEPTH_LIMIT")
    expect(error.location).toBeUndefined()
  })

  test("names a system prompt and a tool definition", async () => {
    const system = await send({ system: [{ type: "text", text: BROKEN }], messages: [] })
    expect(system.error.location).toEqual({ path: "system[0].text", items: 1, type: "text" })

    const definition = await send({ tools: [
      { type: "function", function: { name: "subagent", description: BROKEN } },
    ] })
    expect(definition.error.location).toEqual({
      path: "tools[0].function.description", items: 1, type: "function", tool: "subagent",
    })
  })

  test("does not expose a nested payload name as the tool", async () => {
    const payloadName = "payload_private"
    const { error, records } = await send({ messages: [{
      role: "user",
      content: [{ input: { type: "tool_use", name: payloadName, function: { name: payloadName }, output: BROKEN } }],
    }] })

    expect(error.location.path).toBe("messages[0].content[0].input.output")
    expect(error.location.tool).toBeUndefined()
    expect(records.at(-1)?.locationTool).toBeUndefined()
    expect(JSON.stringify([error, records])).not.toContain(payloadName)
  })

  test("keeps the enclosing provider tool name when payloads contain call-like fields", async () => {
    const payloadName = "payload_private"
    const { error, records } = await send({ messages: [{
      role: "assistant",
      tool_calls: [{
        type: "function",
        function: {
          name: "actual_tool",
          // Duplicate keys still block inside tool arguments.
          arguments: { nested: { type: "function_call", name: payloadName, output: '{"a":1,"a":2}' } },
        },
      }],
    }] })

    expect(error.location.tool).toBe("actual_tool")
    expect(records.at(-1)?.locationTool).toBe("actual_tool")
    expect(JSON.stringify([error, records])).not.toContain(payloadName)
  })

  test("masks unknown keys", async () => {
    const { error, records } = await send({ messages: [{ role: "user", "customer-4471": BROKEN }] })
    expect(error.location.path).toBe("messages[0].*")
    expect(JSON.stringify([error, records])).not.toContain("customer-4471")
  })

  test("drops a tool name that is not a safe identifier", async () => {
    for (const name of ["bad name\nx", "AEGIS_FAKE_TOOL_SECRET"]) {
      const { error } = await send({ input: [
        { type: "function_call", call_id: "fc_1", name, arguments: "{}" },
        { type: "function_call_output", call_id: "fc_1", output: BROKEN },
      ] })
      expect(error.location.tool).toBeUndefined()
    }
  })

  test("gives no location for an unparsable body but keeps the Event ID", async () => {
    const { error } = await send("{ broken")
    expect(error.location).toBeUndefined()
    expect(error.message).toBe(`Request blocked by Aegis inspection: HTTP_JSON_PARSE_FAILED (observed bytes read so far: 8); event: ${error.event_id}`)
  })

  test("a request quoting the block message is still allowed", async () => {
    const first = await send({ messages: [{ role: "tool", content: BROKEN }] })
    const second = await send({ messages: [{ role: "user", content: `why? ${first.error.message}` }] })
    expect(second.error).toBeUndefined()
  })
})

const NAME = "synthetic_private_name"
const chat = (content: string) => ({ messages: [
  { role: "assistant", content: null, tool_calls: [
    { id: "call_1", type: "function", function: { name: NAME, arguments: "{}" } },
  ] },
  { role: "tool", tool_call_id: "call_1", content },
] })
const responses = { input: [
  { type: "function_call", call_id: "fc_1", name: NAME, arguments: "{}" },
  { type: "function_call_output", call_id: "fc_1", output: BROKEN },
] }
const anthropic = { messages: [
  { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: NAME, input: {} }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: BROKEN }] },
] }

describe("HTTP block location honors field and path rules for tool names", () => {
  async function expectWithheld(payload: unknown, config: Partial<AegisConfig>, path: string, reason: string) {
    const { error, records } = await send(payload, config)
    expect(error.code).toBe(reason)
    expect(error.location.path).toBe(path)
    expect(error.location.tool).toBeUndefined()
    expect(records.at(-1)).toMatchObject({ reason, location: path, eventID: error.event_id, decision: "BLOCK" })
    expect(records.at(-1)?.locationTool).toBeUndefined()
    expect(error.message).toEndWith(`; event: ${error.event_id}`)
    expect(JSON.stringify([error, records])).not.toContain(NAME)
  }

  test("a field BLOCK on the call name itself", async () => {
    await expectWithheld(chat("ok"), { fieldRules: { name: "BLOCK" } },
      "messages[0].tool_calls[0].function.name", "POLICY_BLOCK")
  })

  test("a path BLOCK on the call name itself, in the form the engine matches", async () => {
    await expectWithheld(chat("ok"), { pathRules: { "messages.tool_calls.function.name.name": "BLOCK" } },
      "messages[0].tool_calls[0].function.name", "POLICY_BLOCK")
  })

  const nested = "NESTED_JSON_PARSE_FAILED"
  const referenced: [string, Partial<AegisConfig>][] = [
    ["a field REDACT", { fieldRules: { name: "REDACT" } }],
    ["a path REDACT written as documented", { pathRules: { "messages.tool_calls.function.name": "REDACT" } }],
    ["a path REDACT in the form the engine matches", { pathRules: { "messages.tool_calls.function.name.name": "REDACT" } }],
    ["a field REDACT above the name", { fieldRules: { tool_calls: "REDACT" } }],
    ["a path REDACT above the name", { pathRules: { "messages.tool_calls": "REDACT" } }],
    ["a source sensitive field", { sensitiveSources: { synthetic: { type: "mcp", sensitiveFields: ["name"] } } }],
  ]
  for (const [title, config] of referenced) {
    test(`${title} withholds the referenced call name`, async () => {
      await expectWithheld(chat(BROKEN), config, "messages[1].content", nested)
    })
  }

  test("a path BLOCK written as documented reports the blocked call name", async () => {
    await expectWithheld(chat(BROKEN), { pathRules: { "messages.tool_calls.function.name": "BLOCK" } },
      "messages[0].tool_calls[0].function.name", "POLICY_BLOCK")
  })

  test("referenced names in Responses and Anthropic shapes are withheld", async () => {
    await expectWithheld(responses, { fieldRules: { name: "REDACT" } }, "input[1].output", nested)
    await expectWithheld(anthropic, { pathRules: { "messages.content.name": "REDACT" } },
      "messages[1].content[0].content", nested)
  })

  test("rules that do not protect the name keep the correlation", async () => {
    for (const config of [
      { fieldRules: { name: "ALLOW" as const, unrelated: "BLOCK" as const } },
      { pathRules: { "messages.tool_calls.function.arguments": "REDACT" as const } },
    ]) {
      const { error, records } = await send(chat(BROKEN), config)
      expect(error.location).toMatchObject({ path: "messages[1].content", tool: NAME })
      expect(records.at(-1)?.locationTool).toBe(NAME)
    }
  })
})
