import { describe, expect, test } from "bun:test"
import type { AuditEntry } from "../../src/audit/audit"
import { defaultConfig } from "../../src/config/schema"
import { createHttpGuard } from "../../src/hooks/http"
import { PolicyEngine } from "../../src/policies/engine"

const OPAQUE = "opaque-value-7731"
const BROKEN = `result {"note": ${OPAQUE}}`

async function send(payload: unknown) {
  const records: Omit<AuditEntry, "timestamp">[] = []
  const guard = createHttpGuard(
    new PolicyEngine(defaultConfig()),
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

  test("names a Responses function_call_output", async () => {
    const { error } = await send({ input: [
      { type: "function_call", call_id: "fc_1", name: "grep", arguments: "{}" },
      { type: "function_call_output", call_id: "fc_1", output: BROKEN },
    ] })
    expect(error.location).toEqual({ path: "input[1].output", items: 2, type: "function_call_output", tool: "grep" })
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
