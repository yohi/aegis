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

test("keeps ALLOW diagnostics when the applied action is BLOCK", () => {
  const event = createGuardEvent({
    boundary: "http",
    decision: "ALLOW",
    action: "block",
    reason: "INTERNAL_ERROR",
    inspectionFailed: false,
    findings: 0,
  })

  expect(event).toMatchObject({
    decision: "ALLOW",
    action: "block",
    reason: "INTERNAL_ERROR",
  })
})

test("keeps configured byte limits and observed lower bounds above one megabyte", () => {
  for (const limitBytes of [8 * 1024 * 1024, 16 * 1024 * 1024]) {
    const event = createGuardEvent({
      boundary: "http",
      decision: "BLOCK",
      action: "block",
      reason: "HTTP_BODY_SIZE_LIMIT",
      inspectionFailed: true,
      findings: 1,
      observedBytes: limitBytes + 257,
      limitBytes,
    })
    expect(event).toMatchObject({
      observedBytes: limitBytes + 257,
      limitBytes,
      findings: 1,
    })
    expect(formatGuardDiagnostic(event!)).toContain(`Observed bytes so far: ${limitBytes + 257} (limit: ${limitBytes}).`)
  }
})

test("omits invalid byte measurements and rejects invalid finding counts", () => {
  for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const event = createGuardEvent({
      boundary: "http",
      decision: "BLOCK",
      action: "block",
      findings: 1,
      observedBytes: invalid,
      limitBytes: invalid,
    })
    expect(event?.observedBytes).toBeUndefined()
    expect(event?.limitBytes).toBeUndefined()
    expect(createGuardEvent({
      boundary: "tool",
      decision: "BLOCK",
      action: "block",
      findings: invalid,
    })).toBeUndefined()
  }
})

test("retains the bounded finding-count contract independently from byte measurements", () => {
  const event = createGuardEvent({
    boundary: "tool",
    decision: "REDACT",
    action: "redact",
    findings: 1_000_001,
    observedBytes: 1_000_001,
  })
  expect(event).toMatchObject({ findings: 1_000_000, observedBytes: 1_000_001 })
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
