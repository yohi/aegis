import { expect, test } from "bun:test"
import { defaultConfig } from "../src/config/schema"
import { createGuardEvent, formatInlineBlock } from "../src/guard-event"
import { createHttpGuard } from "../src/hooks/http"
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
