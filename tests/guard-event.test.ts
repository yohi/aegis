import { expect, test } from "bun:test"
import { createGuardEvent, createGuardEventDeduper, formatGuardDiagnostic } from "../src/guard-event"

test("creates a fixed-vocabulary diagnostic without leaking untrusted strings", () => {
  const event = createGuardEvent({
    boundary: "tool",
    decision: "BLOCK",
    action: "block",
    reason: "POLICY_BLOCK",
    category: "AEGIS_FAKE_SECRET_VALUE",
    findings: 2,
    sessionID: "ses_0123456789abcdef",
    tool: "read_file",
    executionKind: "compaction",
  })
  if (!event) throw new Error("expected a diagnostic event")

  expect(event).toMatchObject({
    boundary: "tool",
    decision: "BLOCK",
    action: "block",
    reason: "POLICY_BLOCK",
    category: "other",
    findings: 2,
    sessionID: "ses_0123456789abcdef",
    tool: "read_file",
    executionKind: "compaction",
  })
  expect(JSON.stringify(event)).not.toContain("AEGIS_FAKE_SECRET_VALUE")
  expect(formatGuardDiagnostic(event)).not.toContain("AEGIS_FAKE_SECRET_VALUE")
})

test("omits identifiers that do not match the safe identifier grammar", () => {
  const event = createGuardEvent({
    boundary: "http",
    decision: "REDACT",
    action: "redact",
    reason: "POLICY_BLOCK",
    category: "credential",
    findings: 1,
    sessionID: "private/session",
    agent: "agent\nforged",
    executionKind: "user-controlled",
  })
  if (!event) throw new Error("expected a diagnostic event")

  expect(event.sessionID).toBeUndefined()
  expect(event.agent).toBeUndefined()
  expect(event.executionKind).toBeUndefined()
  expect(formatGuardDiagnostic(event)).toContain("HTTP Egress")
  expect(formatGuardDiagnostic(event)).toContain("Applied Action: redact")
})

test("does not create diagnostics for ALLOW", () => {
  const event = createGuardEvent({
    boundary: "http",
    decision: "ALLOW",
    action: "allow",
    findings: 0,
  })

  expect(event).toBeUndefined()
})

test("keeps an unverifiable allowlist failure distinct from a verified policy violation", () => {
  const verifiedViolation = createGuardEvent({
    boundary: "http",
    decision: "BLOCK",
    action: "block",
    reason: "DATABASE_ALLOWLIST",
    findings: 1,
  })
  const unverifiable = createGuardEvent({
    boundary: "http",
    decision: "BLOCK",
    action: "block",
    reason: "DATABASE_ALLOWLIST",
    inspectionFailed: true,
    findings: 0,
  })

  expect(verifiedViolation?.inspectionStatus).toBe("complete")
  expect(unverifiable?.inspectionStatus).toBe("failed")
})

test("suppresses duplicate notifications per session and bounds deduplication state", () => {
  let now = 0
  const dedupe = createGuardEventDeduper({ maxEntries: 2, windowMs: 1000, now: () => now })
  const make = (sessionID: string) => createGuardEvent({
    boundary: "http",
    decision: "BLOCK",
    action: "block",
    reason: "POLICY_BLOCK",
    category: "policy",
    findings: 1,
    sessionID,
  })!

  const first = make("ses_0000000000000001")
  expect(dedupe(first)).toBe(first)
  expect(dedupe(make("ses_0000000000000001"))).toBeUndefined()
  expect(dedupe(make("ses_0000000000000002"))).toBeDefined()
  expect(dedupe(make("ses_0000000000000003"))).toBeDefined()
  expect(dedupe(make("ses_0000000000000001"))).toBeDefined()
  now = 1001
  expect(dedupe(make("ses_0000000000000003"))).toBeDefined()
})
