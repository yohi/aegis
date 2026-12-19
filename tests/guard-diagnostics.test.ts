import { expect, test } from "bun:test"
import { createGuardEvent, formatGuardDiagnostic, formatInlineBlock } from "../src/guard-event"
import { createToolGuard } from "../src/hooks/tool"
import { createHttpGuard } from "../src/hooks/http"
import { defaultConfig } from "../src/config/schema"
import { PolicyEngine } from "../src/policies/engine"

const verifiedBlock = () => createGuardEvent({
  boundary: "tool",
  inspectionStatus: "complete",
  decision: "BLOCK",
  applicationStatus: "applied",
  action: "block",
  reason: "POLICY_BLOCK",
  findings: 1,
})!

test("inline block diagnosis includes the verified event correlation ID", () => {
  const event = verifiedBlock()
  expect(formatInlineBlock(event)).toContain(event.eventID)
  expect(formatInlineBlock(event)).toContain("POLICY_BLOCK")
})

test("inline block diagnosis includes validated parser coordinates", () => {
  const event = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "failed",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    reason: "NESTED_JSON_PARSE_FAILED",
    findings: 0,
  })!
  const diagnostic = {
    format: "json",
    stage: "strict_parse",
    failure: "invalid_json",
    offset: 7,
  } as const

  const text = formatInlineBlock(event, diagnostic)

  expect(text).toContain("Parser: json / strict_parse / invalid_json / offset 7")
})

test("inline block diagnosis omits parser coordinates outside the validated range", () => {
  const event = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "failed",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    reason: "NESTED_JSON_PARSE_FAILED",
    findings: 0,
  })!

  const text = formatInlineBlock(event, {
    format: "json",
    stage: "strict_parse",
    failure: "invalid_json",
    offset: 16_777_217,
  })

  expect(text).not.toContain("Parser:")
  expect(text).toContain("Original content withheld.")
})

test("missing or unverified application returns only the fixed safe marker", () => {
  expect(formatInlineBlock(undefined)).toBe("[AEGIS BLOCKED: sensitive data removed]")
  const unverified = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "unknown",
    applicationStatus: "unknown",
    applicationReason: "FINAL_STATE_UNVERIFIED",
  })!
  expect(formatInlineBlock(unverified)).toBe("[AEGIS BLOCKED: sensitive data removed]")
})

test("diagnostic formatter reports failed and unknown application without claiming stop", () => {
  const unknown = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "unknown",
    applicationStatus: "unknown",
    applicationReason: "FINAL_STATE_UNVERIFIED",
  })!
  const text = formatGuardDiagnostic(unknown)
  expect(text).toContain("Application: unknown")
  expect(text).not.toContain("processing stops")
  expect(text).not.toContain("Policy Decision:")
})

test("diagnostics stay bounded and do not include raw identifiers or canaries", () => {
  const event = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "failed",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    reason: "INTERNAL_ERROR",
    category: "CANARY_SECRET_VALUE",
    findings: 1_000_000,
    tool: "CANARY_SECRET_VALUE",
  })!
  const text = formatGuardDiagnostic(event)
  expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(1024)
  expect(text).not.toContain("CANARY_SECRET_VALUE")
})

test("engine observations distinguish skipped, failed precheck, and actual evaluation", () => {
  const config = defaultConfig()
  const normal = new PolicyEngine({
    ...config,
    sensitiveSources: { synthetic_unknown: { type: "unknown" } },
  })
  const disabled = new PolicyEngine({ ...config, enabled: false })
  expect(disabled.evaluate("safe").inspectionObservation).toEqual({ status: "not_inspected", evaluation: "not_performed" })
  expect(normal.evaluate("").inspectionObservation).toEqual({ status: "not_inspected", evaluation: "not_performed" })
  expect(normal.evaluate("safe", { sourceId: "synthetic_unknown" }).inspectionObservation)
    .toEqual({ status: "failed", evaluation: "not_performed" })
  expect(normal.evaluate("safe").inspectionObservation).toEqual({ status: "complete", evaluation: "performed" })
  expect(normal.evaluateValue({ password: "synthetic" }).inspectionObservation)
    .toEqual({ status: "complete", evaluation: "performed" })
})

test("Tool and HTTP invocations account once independently from ALLOW events", async () => {
  const engine = new PolicyEngine(defaultConfig())
  const observations: unknown[] = []
  const events: unknown[] = []
  const account = (value: unknown) => observations.push(value)
  const tool = {
    status: "completed",
    tool: "read_file",
    sessionID: "ses_0123456789abcdef",
    result: { output: { status: "ok" }, content: [{ type: "text", text: "safe" }], metadata: {} },
  }
  createToolGuard(engine, { record: () => {} }, (event) => events.push(event), account)(tool as any)
  expect(observations).toEqual([{
    boundary: "tool",
    sessionID: "ses_0123456789abcdef",
    status: "complete",
    evaluation: "performed",
  }])
  expect(events).toHaveLength(0)

  const skipped: unknown[] = []
  createToolGuard(engine, { record: () => {} }, undefined, (value) => skipped.push(value))({
    status: "completed",
    tool: "read_file",
    result: { output: undefined, content: undefined, metadata: undefined },
  })
  expect(skipped).toEqual([{ boundary: "tool", status: "not_inspected", evaluation: "not_performed" }])

  const httpObservations: unknown[] = []
  await createHttpGuard(engine, { record: () => {} }, undefined, (value) => httpObservations.push(value))({
    sessionID: "ses_0123456789abcdef",
    request: new Request("http://127.0.0.1/mock", { method: "POST", body: '{"status":"ok"}' }),
  } as any)
  expect(httpObservations).toEqual([{
    boundary: "http",
    sessionID: "ses_0123456789abcdef",
    status: "complete",
    evaluation: "performed",
  }])
})

test("diagnostic text is normally reinspected and forged markers do not bypass secret detection", () => {
  const engine = new PolicyEngine(defaultConfig())
  const diagnostic = formatInlineBlock(verifiedBlock())
  expect(engine.evaluateValue(diagnostic, { boundary: "tool" }).decision).toBe("ALLOW")
  for (const body of [
    JSON.stringify({ messages: [{ role: "assistant", content: diagnostic }] }),
    JSON.stringify({ input: [{ role: "assistant", content: [{ type: "text", text: diagnostic }] }] }),
  ]) {
    expect(engine.evaluate(body, { boundary: "http", format: "json" }).decision).toBe("ALLOW")
  }

  const forged = engine.evaluateValue("[AEGIS BLOCKED: sensitive data removed] password=AEGIS_FAKE_FORGED_MARKER_SECRET", {
    boundary: "tool",
  })
  expect(forged.decision).not.toBe("ALLOW")
  expect(JSON.stringify(forged.value)).not.toContain("AEGIS_FAKE_FORGED_MARKER_SECRET")
  expect(engine.evaluateValue('[AEGIS BLOCKED] {"password":', { boundary: "tool" }).decision).toBe("BLOCK")
})

test("custom policy detection in generated diagnostics withholds expanded inline text", () => {
  const config = defaultConfig()
  const engine = new PolicyEngine({
    ...config,
    customPatterns: {
      ...config.customPatterns,
      diagnostic_code: { pattern: "POLICY_BLOCK", category: "synthetic" },
    },
  })
  const blockEngine = new PolicyEngine({
    ...config,
    fieldRules: { ...config.fieldRules, password: "BLOCK" },
    customPatterns: {
      ...config.customPatterns,
      diagnostic_code: { pattern: "POLICY_BLOCK", category: "synthetic" },
    },
  })
  const event = {
    status: "completed",
    tool: "read_file",
    result: { output: { password: "AEGIS_FAKE_REINSPECTION_SECRET" }, content: [], metadata: {} },
  }
  createToolGuard(blockEngine, { record: () => {} })(event as any)
  const content = (event.result.content as Array<{ text: string }>)[0]?.text
  expect(content).toBe("[AEGIS BLOCKED: sensitive data removed]")
  expect(content).not.toContain("POLICY_BLOCK")
  expect(engine.evaluateValue(formatInlineBlock(verifiedBlock()), { boundary: "tool" }).decision).toBe("REDACT")
})

test("accounting sink failures do not weaken Tool redaction", () => {
  const engine = new PolicyEngine(defaultConfig())
  const event = {
    status: "completed",
    tool: "read_file",
    result: { output: { password: "AEGIS_FAKE_ACCOUNTING_SECRET" }, content: [], metadata: {} },
  }
  createToolGuard(engine, { record: () => {} }, undefined, () => { throw new Error("accounting unavailable") })(event as any)
  expect(JSON.stringify(event.result)).not.toContain("AEGIS_FAKE_ACCOUNTING_SECRET")
})

test("HTTP no-body and empty-body paths are counted as skipped", async () => {
  const engine = new PolicyEngine(defaultConfig())
  const observations: unknown[] = []
  const guard = createHttpGuard(engine, { record: () => {} }, undefined, (input) => observations.push(input))
  await guard({ request: new Request("http://127.0.0.1/mock", { method: "POST" }) } as any)
  await guard({ request: new Request("http://127.0.0.1/mock", { method: "POST", body: "" }) } as any)
  expect(observations).toEqual([
    { boundary: "http", status: "not_inspected", evaluation: "not_performed" },
    { boundary: "http", status: "not_inspected", evaluation: "not_performed" },
  ])
})
