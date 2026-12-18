import { describe, expect, test } from "bun:test"
import { createToolGuard } from "../../src/hooks/tool"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"
import { Decision } from "../../src/types"

type ToolExecuteAfterEvent = {
  status: "completed" | "error"
  tool: string
  sessionID?: string
  agent?: string
  result?: { output?: unknown; content?: unknown; metadata?: unknown }
  error?: { message?: string; details?: unknown }
}

function fakeAudit() {
  const entries: Record<string, unknown>[] = []
  return {
    record: (entry: Record<string, unknown>) => entries.push(entry),
    entries: () => entries,
  }
}

const CANARY = "AEGIS_FAKE_KEY_123456789"
const BLOCKED_MARKER = "[AEGIS BLOCKED: sensitive data removed]"

function makeEvent(partial: Partial<ToolExecuteAfterEvent>): ToolExecuteAfterEvent {
  return { status: "completed", tool: "read_file", ...partial } as unknown as ToolExecuteAfterEvent
}

function expectInlineDiagnostic(event: ToolExecuteAfterEvent) {
  const content = event.result?.content as Array<{ type: string; text: string }> | undefined
  expect(Array.isArray(content)).toBe(true)
  expect(content).toHaveLength(1)
  expect(content?.[0]?.type).toBe("text")
  expect(content?.[0]?.text).toContain(BLOCKED_MARKER)
  expect(content?.[0]?.text).toContain("Event:")
  expect(content?.[0]?.text).toContain("Original content withheld.")
  expect(content?.[0]?.text).not.toContain("processing stops")
}

describe("F-006: tool guard fail-closed coverage", () => {
  test("error surfaces cover message and details", () => {
    const engine = new PolicyEngine(defaultConfig())
    const audit = fakeAudit()
    const guard = createToolGuard(engine, audit)
    const event = makeEvent({
      status: "error",
      error: { name: "ToolError", message: `query failed: ${CANARY}`, details: { debug: CANARY } } as unknown as Record<string, unknown>,
    })
    guard(event)
    expect(event.error?.message).not.toContain(CANARY)
    expect(JSON.stringify(event.error?.details)).not.toContain(CANARY)
  })

  test("BLOCK on one surface replaces ALL surfaces", () => {
    // A configured BLOCK field rule makes the secret surface fail closed.
    const blockedConfig = {
      ...defaultConfig(),
      fieldRules: { ...defaultConfig().fieldRules, secret: Decision.BLOCK },
    }
    const engine = new PolicyEngine(blockedConfig)
    const guard = createToolGuard(engine, fakeAudit())
    const event = makeEvent({
      result: {
        output: { secret: CANARY },
        content: [{ type: "text", text: "harmless" }],
        metadata: { harmless: true },
      },
    })
    guard(event)
    expect(event.result!.output).toEqual({ aegis: "BLOCKED" })
    expectInlineDiagnostic(event)
    expect(event.result!.metadata).toEqual({ aegis: "BLOCKED" })
  })

  test("circular references fail closed and replace every surface", () => {
    const engine = new PolicyEngine(defaultConfig())
    const guard = createToolGuard(engine, fakeAudit())
    const circular: Record<string, unknown> = { note: "harmless" }
    circular.self = circular
    const event = makeEvent({
      result: {
        output: circular,
        content: [{ type: "text", text: "also harmless" }],
        metadata: { n: 1 },
      },
    })
    guard(event)
    expect(event.result!.output).toEqual({ aegis: "BLOCKED" })
    expectInlineDiagnostic(event)
    expect(event.result!.metadata).toEqual({ aegis: "BLOCKED" })
  })

  test("a surface getter that throws fails closed and replaces every surface", () => {
    const engine = new PolicyEngine(defaultConfig())
    const audit = fakeAudit()
    const guard = createToolGuard(engine, audit)
    const result: Record<string, unknown> = { content: [{ type: "text", text: "fine" }], metadata: {} }
    Object.defineProperty(result, "output", {
      get() {
        throw new Error("simulated serialization failure")
      },
      enumerable: true,
    })
    const event = makeEvent({ result: result as never })
    guard(event)
    expect(event.result!.output).toEqual({ aegis: "BLOCKED" })
    expectInlineDiagnostic(event)
    expect(event.result!.metadata).toEqual({ aegis: "BLOCKED" })
    expect(audit.entries().some((e) => e.decision === "BLOCK")).toBe(true)
  })

  test("blocked error status replaces result and error surfaces", () => {
    const engine = new PolicyEngine(defaultConfig())
    const guard = createToolGuard(engine, fakeAudit())
    // Malformed nested JSON in the error message is uninspectable: BLOCK.
    const event = makeEvent({
      status: "error",
      error: { message: '{"password":' },
      result: { output: { note: "leftover" }, content: [], metadata: {} },
    })
    guard(event)
    expect(event.result!.output).toEqual({ aegis: "BLOCKED" })
    expect(event.result!.content).toEqual([{ type: "text", text: BLOCKED_MARKER }])
    expect(event.error?.message).not.toContain(CANARY)
  })

  test("REDACT keeps structure and removes secrets per surface", () => {
    const engine = new PolicyEngine(defaultConfig())
    const guard = createToolGuard(engine, fakeAudit())
    const event = makeEvent({
      result: {
        output: { api_key: CANARY, keep: "visible" },
        content: [{ type: "text", text: "no secrets here" }],
        metadata: { attempt: 1 },
      },
    })
    guard(event)
    expect(JSON.stringify(event.result!.output)).not.toContain(CANARY)
    expect(JSON.stringify(event.result!.output)).toContain("visible")
    expect(event.result!.content).toEqual([{ type: "text", text: "no secrets here" }])
  })
})
