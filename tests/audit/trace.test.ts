import { describe, expect, test } from "bun:test"
import { auditTrace } from "../../src/audit/trace"
import type { GuardEvent } from "../../src/guard-event"

const blocked = { eventID: "id", action: "block", reason: "CODE", tool: "read" } as unknown as GuardEvent

describe("auditTrace", () => {
  test("adds nothing without a guard event, so the record is still written as before", () => {
    expect(auditTrace(undefined, { input: { path: "/a" } }, () => true)).toEqual({})
  })

  test("adds nothing for a decision other than block", () => {
    const redacted = { ...blocked, action: "redact" } as unknown as GuardEvent
    expect(auditTrace(redacted, { input: { path: "/a" } }, () => true)).toEqual({})
  })

  test("keeps the trace when reading the hook arguments throws", () => {
    const hookEvent = { get input(): unknown { throw new Error("SENTINEL") } }
    expect(auditTrace(blocked, hookEvent, () => true)).toEqual({ eventID: "id", failure: "CODE", tool: "read" })
  })
})
