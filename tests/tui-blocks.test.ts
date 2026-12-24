import { expect, test } from "bun:test"
import { defaultConfig } from "../src/config/schema"
import { createGuardEvent, formatInlineBlock } from "../src/guard-event"
import { createHttpGuard } from "../src/hooks/http"
import { describeLocation } from "../src/parsers/location"
import { PolicyEngine } from "../src/policies/engine"
import { listAegisDiagnostics, parseAegisDiagnostic, parseAegisHttpBlock } from "../src/tui-diagnostic"
import { httpBlockMessage, toolBlockText, toolMessage, httpMessage } from "./helpers/transcript"

const entries = (messages: unknown[], revertMessageID?: string) => {
  const list = listAegisDiagnostics({ messages, ...(revertMessageID ? { revertMessageID } : {}) })
  if (list.kind !== "ready") throw new Error("unavailable")
  return list
}

test("parses every field of a formatted tool block", () => {
  const text = toolBlockText("event-000001", "NESTED_JSON_PARSE_FAILED", {
    format: "json", stage: "strict_parse", failure: "invalid_json", offset: 2433,
  })
  expect(parseAegisDiagnostic(text)).toEqual({
    eventID: "event-000001", reason: "NESTED_JSON_PARSE_FAILED", inspection: "failed",
    parser: { format: "json", stage: "strict_parse", failure: "invalid_json", offset: 2433 },
  })
})

test("locates a tool call after a large content array", () => {
  const root = { messages: [
    {
      role: "assistant",
      content: Array.from({ length: 1_000_000 }, () => null),
      tool_calls: [{ id: "call_1", function: { name: "read" } }],
    },
    { role: "tool", tool_call_id: "call_1", content: "blocked" },
  ] }
  expect(describeLocation(root, ["messages", 1, "content"], () => true)?.tool).toBe("read")
})

test("locates Gemini function call and response names", () => {
  const root = { contents: [{ parts: [
    { functionCall: { name: "read", args: { path: "secret" } } },
    { functionResponse: { name: "write", response: { ok: true } } },
  ] }] }

  expect(describeLocation(root, ["contents", 0, "parts", 0, "functionCall", "args"], () => true)?.tool)
    .toBe("read")
  expect(describeLocation(root, ["contents", 0, "parts", 1, "functionResponse", "response"], () => true)?.tool)
    .toBe("write")
})

test("parses the message the HTTP guard really produces", async () => {
  const message = await httpBlockMessage(new PolicyEngine(defaultConfig()), createHttpGuard)
  const parsed = parseAegisHttpBlock(message)
  expect(parsed).toMatchObject({
    reason: "NESTED_JSON_PARSE_FAILED",
    parser: { format: "json", stage: "strict_parse", failure: "invalid_json", offset: 7 },
    location: "messages[2].content", items: 3, role: "tool", tool: "read",
  })
  expect(parsed?.eventID).toBeDefined()
  expect(parsed?.observedBytes).toBeGreaterThan(0)
})

test("rejects altered HTTP messages", () => {
  const good = "Request blocked by Aegis inspection: POLICY_BLOCK; event: event-000001"
  expect(parseAegisHttpBlock(good)).toEqual({ eventID: "event-000001", reason: "POLICY_BLOCK" })
  for (const bad of [
    `note ${good}`, `${good} extra`, `${good}\nextra`,
    "Request blocked by Aegis inspection: POLICY_BLOCK",
    "Request blocked by Aegis inspection: NOT_A_REASON; event: event-000001",
    "Request blocked by Aegis inspection: POLICY_BLOCK; tool: read; event: event-000001",
  ]) expect(parseAegisHttpBlock(bad)).toBeUndefined()
})

test("lists tool and HTTP blocks together, newest first", () => {
  const list = entries([
    toolMessage("m1", toolBlockText("event-000001"), { time: 30 }),
    httpMessage("m2", "event-000002", { time: 40 }),
    toolMessage("m3", toolBlockText("event-000003"), { time: 10, name: "grep" }),
    httpMessage("m4", "event-000004", { time: 20, compaction: true }),
  ])
  expect(list.entries.map((entry) => [entry.boundary, entry.eventID, entry.time])).toEqual([
    ["http", "event-000002", 40], ["tool", "event-000001", 30],
    ["http", "event-000004", 20], ["tool", "event-000003", 10],
  ])
  expect(list.repeated).toBe(0)
})

test("orders equal times by message then part position", () => {
  const list = entries([
    toolMessage("m1", toolBlockText("event-000001"), { time: 5 }),
    toolMessage("m2", toolBlockText("event-000002"), { time: 5 }),
  ])
  expect(list.entries.map((entry) => entry.eventID)).toEqual(["event-000002", "event-000001"])
})

test("merges a repeated Event ID keeping the earliest", () => {
  const list = entries([
    toolMessage("m1", toolBlockText("event-000001"), { time: 10 }),
    toolMessage("m2", toolBlockText("event-000001"), { time: 20, name: "shell" }),
  ])
  expect(list.entries.map((entry) => [entry.time, entry.tool])).toEqual([[10, "read"]])
  expect(list.repeated).toBe(1)
})

test("excludes reverted messages and rejects an unknown boundary", () => {
  const messages = [
    toolMessage("m1", toolBlockText("event-000001")),
    { id: "boundary", type: "user" },
    httpMessage("m3", "event-000002"),
  ]
  expect(entries(messages, "boundary").entries.map((entry) => entry.eventID)).toEqual(["event-000001"])
  expect(listAegisDiagnostics({ messages, revertMessageID: "missing" })).toEqual({ kind: "unavailable" })
})

test("an empty loaded transcript is ready and empty", () => {
  expect(listAegisDiagnostics({ messages: [] })).toEqual({ kind: "ready", entries: [], repeated: 0 })
})

test("drops malformed data and keeps the rest", () => {
  const marker = formatInlineBlock(undefined)
  const list = entries([
    null,
    toolMessage("m1", marker),
    toolMessage("m2", `${toolBlockText("event-000001")}\ntrailing`),
    toolMessage("m3", toolBlockText("event-000002"), { time: 1e20 }),
    { id: "m4", type: "assistant", content: [], error: { type: "x", message: "other failure" }, time: { created: 1 } },
    toolMessage("m5", toolBlockText("event-000003")),
  ])
  expect(list.entries.map((entry) => entry.eventID)).toEqual(["event-000003"])
})

test("never shows an unsafe tool name", () => {
  const list = entries([toolMessage("m1", toolBlockText("event-000001"), { name: "read\nfake" })])
  expect(list.entries[0]?.tool).toBeUndefined()
})

test("tool formatter events stay parseable without reason or parser", () => {
  const event = createGuardEvent({
    boundary: "tool", inspectionStatus: "complete", decision: "BLOCK",
    applicationStatus: "applied", action: "block", eventID: "event-000001",
  })
  expect(parseAegisDiagnostic(formatInlineBlock(event))).toEqual({ eventID: "event-000001", inspection: "complete" })
})

const located = (location: string, extra = "") =>
  `Request blocked by Aegis inspection: POLICY_BLOCK; location: ${location}${extra}; event: event-000001`
const segments = (count: number) => `messages${".content".repeat(count - 1)}`

test("accepts only locations the server can produce", () => {
  for (const good of [
    "messages[12].content[0].text", "*", "[0].content", "messages[0].*", "input[1].output",
    "tools[0].function.parameters.properties.*.description", segments(16), `${segments(16)}.*`,
  ]) expect(parseAegisHttpBlock(located(good))?.location).toBe(good)
})

test("rejects words and shapes outside the location contract", () => {
  for (const bad of [
    "syntheticToken123", "messages[0].synthetic_value", "messages[0].**", "Messages[0]",
    "messages..content", ".messages", "messages.", "messages[]", "messages[01]", "messages[0]content",
    "messages]0[", "messages[0].content*", segments(17), `${segments(16)}.*.*`, `${segments(16)}[0]`,
  ]) {
    const message = located(bad)
    expect(parseAegisHttpBlock(message)).toBeUndefined()
    const list = listAegisDiagnostics({ messages: [
      { id: "m1", type: "assistant", content: [], error: { message }, time: { created: 1, completed: 2 } },
    ] })
    expect(list).toEqual({ kind: "ready", entries: [], repeated: 0 })
  }
})

test("rejects roles and types outside the fixed words", () => {
  expect(parseAegisHttpBlock(located("messages[0]", "; role: tool; type: tool_result")))
    .toMatchObject({ role: "tool", type: "tool_result" })
  for (const extra of ["; role: synthetic", "; type: synthetic_value", "; role: tool; type: constructor"]) {
    expect(parseAegisHttpBlock(located("messages[0]", extra))).toBeUndefined()
  }
})

test("accepts a truncated location as the server writes it", () => {
  let body: unknown = "leaf"
  const trail: (string | number)[] = []
  for (let depth = 0; depth < 20; depth += 1) {
    body = { content: body }
    trail.push("content")
  }
  const path = describeLocation(body, trail, () => true)!.path
  expect(path.endsWith(".*")).toBe(true)
  expect(parseAegisHttpBlock(located(path))?.location).toBe(path)
})
