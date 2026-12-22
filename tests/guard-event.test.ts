import { expect, test } from "bun:test"
import {
  createGuardEvent,
  createGuardEventDeduper,
  formatGuardDiagnostic,
  validateGuardEvent,
} from "../src/guard-event"

test("creates a fixed-vocabulary diagnostic without leaking untrusted strings", () => {
  const event = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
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
    inspectionStatus: "complete",
    decision: "REDACT",
    applicationStatus: "applied",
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
    inspectionStatus: "complete",
    decision: "ALLOW",
    applicationStatus: "applied",
    action: "allow",
    findings: 0,
  })

  expect(event).toBeUndefined()
})

test("keeps explicit BLOCK diagnostics", () => {
  const event = createGuardEvent({
    boundary: "http",
    inspectionStatus: "failed",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    reason: "INTERNAL_ERROR",
    findings: 0,
  })

  expect(event).toMatchObject({
    decision: "BLOCK",
    action: "block",
    reason: "INTERNAL_ERROR",
  })
})

test("keeps configured byte limits and observed lower bounds above one megabyte", () => {
  for (const limitBytes of [8 * 1024 * 1024, 16 * 1024 * 1024]) {
    const event = createGuardEvent({
      boundary: "http",
      inspectionStatus: "failed",
      decision: "BLOCK",
      applicationStatus: "applied",
      action: "block",
      reason: "HTTP_BODY_SIZE_LIMIT",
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
      inspectionStatus: "complete",
      decision: "BLOCK",
      applicationStatus: "applied",
      action: "block",
      findings: 1,
      observedBytes: invalid,
      limitBytes: invalid,
    })
    expect(event?.observedBytes).toBeUndefined()
    expect(event?.limitBytes).toBeUndefined()
    expect(createGuardEvent({
      boundary: "tool",
      inspectionStatus: "complete",
      decision: "BLOCK",
      applicationStatus: "applied",
      action: "block",
      findings: invalid,
    })).toBeUndefined()
  }
})

test("retains the bounded finding-count contract independently from byte measurements", () => {
  const event = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "REDACT",
    applicationStatus: "applied",
    action: "redact",
    findings: 1_000_001,
    observedBytes: 1_000_001,
  })
  expect(event).toMatchObject({ findings: 1_000_000, observedBytes: 1_000_001 })
})

test("keeps an unverifiable allowlist failure distinct from a verified policy violation", () => {
  const verifiedViolation = createGuardEvent({
    boundary: "http",
    inspectionStatus: "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    reason: "DATABASE_ALLOWLIST",
    findings: 1,
  })
  const unverifiable = createGuardEvent({
    boundary: "http",
    inspectionStatus: "failed",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    reason: "DATABASE_ALLOWLIST",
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
    inspectionStatus: "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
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

test("validates the outcome matrix and preserves independent inspection and application state", () => {
  const fallback = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "REDACT",
    applicationStatus: "fallback_applied",
    action: "block",
    applicationReason: "REDACT_APPLY_FAILED",
    findings: 1,
  })
  expect(fallback).toMatchObject({
    decision: "REDACT",
    inspectionStatus: "complete",
    applicationStatus: "fallback_applied",
    action: "block",
    applicationReason: "REDACT_APPLY_FAILED",
    findings: 1,
  })

  const unknown = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "unknown",
    applicationStatus: "unknown",
    applicationReason: "FINAL_STATE_UNVERIFIED",
  })
  expect(unknown).toBeDefined()
  expect(unknown?.action).toBeUndefined()
  expect(unknown?.decision).toBeUndefined()
  expect(unknown?.findings).toBeUndefined()
  expect(validateGuardEvent(unknown)?.applicationStatus).toBe("unknown")
  expect(createGuardEvent({
    boundary: "tool",
    inspectionStatus: "unknown",
    applicationStatus: "unknown",
    applicationReason: "FINAL_STATE_UNVERIFIED",
    action: "block",
  })).toBeUndefined()
})

test("rejects legacy outcomes that omit explicit inspection and application status", () => {
  expect(createGuardEvent({
    boundary: "tool",
    decision: "BLOCK",
    action: "block",
    reason: "POLICY_BLOCK",
    findings: 1,
  } as any)).toBeUndefined()
})

test("rejects invalid state pairs, untrusted identifiers, and unknown runtime enums", () => {
  const invalid = {
    eventID: "evt_12345678",
    timestamp: new Date(0).toISOString(),
    boundary: "tool",
    mode: "ENFORCE",
    inspectionStatus: "complete",
    decision: "REDACT",
    applicationStatus: "applied",
    action: "allow",
    findings: 1,
  }
  expect(validateGuardEvent(invalid)).toBeUndefined()
  expect(validateGuardEvent({ ...invalid, action: "redact", rawRuleId: "secret" })).toBeUndefined()
  expect(createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    applicationReason: "UNTRUSTED_SECRET" as never,
    findings: 1,
  })).toBeUndefined()
  expect(createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    ruleCode: "CUSTOM_PATTERN",
    findings: 1,
  })?.ruleCode).toBe("CUSTOM_PATTERN")
  expect(createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    ruleCode: "custom:customer-secret" as never,
    findings: 1,
  })?.ruleCode).toBeUndefined()
})

test("normal verified ALLOW is silent and findings and bytes remain bounded", () => {
  expect(createGuardEvent({
    boundary: "tool",
    inspectionStatus: "not_inspected",
    decision: "ALLOW",
    applicationStatus: "applied",
    action: "allow",
    findings: 0,
  })).toBeUndefined()
  expect(createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "REDACT",
    applicationStatus: "applied",
    action: "redact",
    findings: 1_000_001,
    observedBytes: Number.MAX_SAFE_INTEGER,
  })).toMatchObject({ findings: 1_000_000, observedBytes: Number.MAX_SAFE_INTEGER })
})

test("explicit outcomes preserve fallback and request-failure application state", () => {
  const fallback = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "REDACT",
    applicationStatus: "fallback_applied",
    action: "block",
    reason: "POLICY_BLOCK",
    applicationReason: "REDACT_APPLY_FAILED",
    findings: 1,
  })
  expect(fallback).toMatchObject({
    applicationStatus: "fallback_applied",
    action: "block",
    applicationReason: "REDACT_APPLY_FAILED",
  })

  const requestFailure = createGuardEvent({
    boundary: "http",
    inspectionStatus: "complete",
    decision: "ALLOW",
    applicationStatus: "fallback_applied",
    action: "block",
    reason: "INTERNAL_ERROR",
    applicationReason: "REQUEST_APPLY_FAILED",
    findings: 0,
  })
  expect(requestFailure).toMatchObject({
    applicationStatus: "fallback_applied",
    action: "block",
    applicationReason: "REQUEST_APPLY_FAILED",
  })
})

test("rejects hostile event getters and non-ISO timestamps without throwing", () => {
  const hostile = Object.defineProperty({}, "eventID", {
    enumerable: true,
    get() {
      throw new Error("CANARY_SECRET_VALUE")
    },
  })
  expect(() => validateGuardEvent(hostile)).not.toThrow()
  expect(validateGuardEvent(hostile)).toBeUndefined()
  expect(validateGuardEvent({
    eventID: "evt_12345678",
    timestamp: "2026-12-17T12:00:00Z CANARY_SECRET_VALUE",
    boundary: "tool",
    mode: "ENFORCE",
    inspectionStatus: "unknown",
    applicationStatus: "unknown",
    applicationReason: "FINAL_STATE_UNVERIFIED",
  })).toBeUndefined()
})

test("creates events from one own-property snapshot before validation", () => {
  const inherited = Object.create({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
  })
  expect(createGuardEvent(inherited)).toBeUndefined()

  let reads = 0
  const changing = {
    boundary: "tool",
    get inspectionStatus() {
      reads += 1
      return reads === 1 ? "complete" : "failed"
    },
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    findings: 1,
  } as any
  const event = createGuardEvent(changing)
  expect(event?.inspectionStatus).toBe("complete")
  expect(reads).toBe(1)
})

test("accepts diagnostic failure fallback after a BLOCK replaces an ALLOW result", () => {
  expect(createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "ALLOW",
    applicationStatus: "fallback_applied",
    action: "block",
    applicationReason: "DIAGNOSTIC_APPLY_FAILED",
    findings: 0,
  })).toMatchObject({
    decision: "ALLOW",
    applicationStatus: "fallback_applied",
    action: "block",
    applicationReason: "DIAGNOSTIC_APPLY_FAILED",
  })
})

test("accepts audit-write failure fallback after a BLOCK replaces an ALLOW result", () => {
  expect(createGuardEvent({
    boundary: "http",
    inspectionStatus: "complete",
    decision: "ALLOW",
    applicationStatus: "fallback_applied",
    action: "block",
    applicationReason: "AUDIT_WRITE_FAILED",
    findings: 0,
  })).toMatchObject({
    decision: "ALLOW",
    applicationStatus: "fallback_applied",
    action: "block",
    applicationReason: "AUDIT_WRITE_FAILED",
  })
})
