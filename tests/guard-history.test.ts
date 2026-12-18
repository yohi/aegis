import { expect, test } from "bun:test"
import { createGuardHistory } from "../src/guard-history"
import { createGuardEvent } from "../src/guard-event"
import type { InspectionAccountingInput } from "../src/types"

const SESSION_A = "ses_0123456789abcdef"
const SESSION_B = "ses_fedcba9876543210"

function makeEvent(eventID: string, sessionID = SESSION_A, overrides: Record<string, unknown> = {}) {
  return createGuardEvent({
    eventID,
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    reason: "POLICY_BLOCK",
    findings: 1,
    sessionID,
    ...overrides,
  })!
}

function observation(
  status: InspectionAccountingInput["status"],
  evaluation: InspectionAccountingInput["evaluation"],
  sessionID?: string,
): InspectionAccountingInput {
  return {
    boundary: "tool",
    status,
    evaluation,
    ...(sessionID ? { sessionID } : {}),
  }
}

test("history retains at most 128 events per session, newest first, and counts evictions", () => {
  let now = 1_000
  const history = createGuardHistory({ now: () => now })
  for (let index = 0; index < 129; index += 1) {
    history.record(makeEvent(`event-${String(index).padStart(8, "0")}`))
    now += 1
  }
  const events = history.history(SESSION_A, 128)
  expect(events).toHaveLength(128)
  expect(history.history(SESSION_A)).toHaveLength(50)
  expect(events[0]?.eventID).toBe("event-00000128")
  expect(events.at(-1)?.eventID).toBe("event-00000001")
  expect(history.get(SESSION_A, "event-00000000")).toBeUndefined()
  expect(history.summary(SESSION_A)).toMatchObject({
    eventCount: 129,
    blocks: 129,
    retainedEvents: 128,
    evictedEvents: 1,
    historyTruncated: true,
  })
})

test("process history cap evicts oldest events without crossing session queries", () => {
  const history = createGuardHistory({ now: () => 10 })
  for (let index = 0; index < 1_025; index += 1) {
    const sessionID = `ses_${String(index).padStart(16, "0")}`
    history.record(makeEvent(`global-${String(index).padStart(8, "0")}`, sessionID))
  }
  expect(history.history("ses_0000000000000000")).toHaveLength(0)
  expect(history.history("ses_0000000000001024")).toHaveLength(1)
  expect(history.summary("ses_0000000000001024").historyTruncated).toBe(true)
})

test("process cap evicts the earliest inserted event when timestamps tie", () => {
  let now = 0
  const history = createGuardHistory({ now: () => now })
  history.record(makeEvent("event-first-a", SESSION_A))
  now = 1
  history.record(makeEvent("event-first-b", SESSION_B))
  history.record(makeEvent("event-later-a", SESSION_A))

  now = 86_400_000
  for (let index = 0; index < 1_023; index += 1) {
    history.record(makeEvent(`event-fill-${String(index).padStart(8, "0")}`, `ses_${String(index).padStart(16, "0")}`))
  }

  expect(history.get(SESSION_B, "event-first-b")).toBeUndefined()
  expect(history.get(SESSION_A, "event-later-a")).toBeDefined()
})

test("history expires at 24 hours and marks truncation", () => {
  let now = 50
  const history = createGuardHistory({ now: () => now })
  history.record(makeEvent("expiry-00000001"))
  now += 86_400_000
  expect(history.history(SESSION_A)).toEqual([])
  expect(history.summary(SESSION_A)).toMatchObject({ retainedEvents: 0, historyTruncated: true })
})

test("duplicate event IDs do not add history or event counts, and session lookup is isolated", () => {
  const history = createGuardHistory({ now: () => 100 })
  history.record(makeEvent("duplicate-0001", SESSION_A))
  history.record(makeEvent("duplicate-0001", SESSION_B))
  history.record(makeEvent("unique-event-01", SESSION_B))
  expect(history.history(SESSION_A).map((event) => event.eventID)).toEqual(["duplicate-0001"])
  expect(history.history(SESSION_B).map((event) => event.eventID)).toEqual(["unique-event-01"])
  expect(history.get(SESSION_B, "duplicate-0001")).toBeUndefined()
  expect(history.summary(SESSION_A).eventCount).toBe(1)
  expect(history.summary(SESSION_B).eventCount).toBe(1)
})

test("stored event snapshots and returned history arrays are immutable", () => {
  const history = createGuardHistory({ now: () => 100 })
  const source = { ...makeEvent("frozen-event-1") }
  history.record(source)
  source.eventID = "mutated-event-1"
  const events = history.history(SESSION_A)
  expect(Object.isFrozen(events)).toBe(true)
  expect(Object.isFrozen(events[0])).toBe(true)
  expect(events[0]?.eventID).toBe("frozen-event-1")
})

test("accounting counts completed, skipped, failed and unknown observations independently of events", () => {
  const history = createGuardHistory({ now: () => 100 })
  history.recordInspection(observation("complete", "performed", SESSION_A))
  history.recordInspection(observation("not_inspected", "not_performed", SESSION_A))
  history.recordInspection(observation("failed", "not_performed", SESSION_A))
  history.recordInspection(observation("failed", "performed", SESSION_A))
  history.recordInspection(observation("unknown", "unknown", SESSION_A))
  const summary = history.summary(SESSION_A)
  expect(summary).toMatchObject({
    observedInvocations: 5,
    inspections: 2,
    inspectionFailures: 2,
    notInspected: 1,
    unknownStatus: 1,
    unknownEvaluation: 1,
    eventCount: 0,
    accountingCoverage: "partial",
  })
})

test("unattributed accounting stays private and does not appear in a session summary", () => {
  const history = createGuardHistory({ now: () => 100 })
  history.recordInspection(observation("complete", "performed"))
  expect(history.summary(SESSION_A)).toMatchObject({ accountingCoverage: "unavailable" })
  expect(history.summary(SESSION_A).observedInvocations).toBeUndefined()
})

test("accounting epoch expires without resetting cumulative coverage to complete", () => {
  let now = 100
  const history = createGuardHistory({ now: () => now })
  history.recordInspection(observation("complete", "performed", SESSION_A))
  now += 86_400_000
  history.recordInspection(observation("complete", "performed", SESSION_A))
  expect(history.summary(SESSION_A)).toMatchObject({
    observedInvocations: 1,
    inspections: 1,
    accountingCoverage: "partial",
    epochStart: new Date(now).toISOString(),
  })
})

test("event eviction is attributed to the accounting epoch that accepted it", () => {
  let now = 0
  const history = createGuardHistory({ now: () => now })
  history.recordInspection(observation("complete", "performed", SESSION_A))
  now = 1
  history.record(makeEvent("event-old-epoch", SESSION_A))
  now = 86_399_999
  history.record(makeEvent("event-late-epoch", SESSION_A))
  now = 86_400_000
  history.record(makeEvent("event-new-epoch", SESSION_A))
  now = 86_400_001

  expect(history.history(SESSION_A).map((event) => event.eventID)).toContain("event-late-epoch")
  expect(history.summary(SESSION_A)).toMatchObject({
    eventCount: 1,
    evictedEvents: 0,
    historyTruncated: true,
  })
})

test("unknown evidence and evicted accounting records make coverage partial", () => {
  const history = createGuardHistory({ now: () => 200 })
  history.recordInspection(observation("complete", "unknown", SESSION_A))
  expect(history.summary(SESSION_A)).toMatchObject({ accountingCoverage: "partial", unknownEvaluation: 1 })

  for (let index = 0; index < 1_025; index += 1) {
    history.recordInspection(observation("complete", "performed", `ses_${String(index).padStart(16, "0")}`))
  }
  expect(history.summary("ses_0000000000001024").accountingCoverage).toBe("partial")
})

test("application failure and unknown outcomes are not reported as verified blocks", () => {
  const history = createGuardHistory({ now: () => 300 })
  history.record(makeEvent("failed-event-001", SESSION_A, {
    decision: "BLOCK",
    applicationStatus: "failed",
    action: undefined,
    applicationReason: "BLOCK_APPLY_FAILED",
  }))
  history.record(makeEvent("unknown-event-01", SESSION_A, {
    inspectionStatus: "unknown",
    decision: undefined,
    applicationStatus: "unknown",
    action: undefined,
    applicationReason: "FINAL_STATE_UNVERIFIED",
    reason: undefined,
    findings: undefined,
  }))
  history.record(makeEvent("redacted-event-01", SESSION_A, {
    decision: "REDACT",
    applicationStatus: "applied",
    action: "redact",
    category: "credential",
  }))
  expect(history.summary(SESSION_A)).toMatchObject({
    blocks: 0,
    redactions: 1,
    applicationFailures: 1,
    applicationUnknown: 1,
    eventCount: 3,
    reasonCounts: { POLICY_BLOCK: 2 },
    categoryCounts: { credential: 1 },
  })
})
