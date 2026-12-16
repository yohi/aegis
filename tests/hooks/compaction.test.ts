import { describe, expect, test } from "bun:test"
import { createHttpGuard } from "../../src/hooks/http"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig, loadConfig } from "../../src/config/schema"
import type { SessionHttpRequest } from "@opencode/plugin/promise/session"

const CANARY = "AEGIS_FAKE_KEY_123456789"
const PUBLIC = "AEGIS_PUBLIC_STATUS_7F31"
const BLOCK = "[AEGIS BLOCKED: inspection failed]"
const encoder = new TextEncoder()

function event(body: string | Uint8Array | ReadableStream<Uint8Array>, mime = "application/json", responses = true): SessionHttpRequest {
  return {
    sessionID: "synthetic", agent: "synthetic", model: "synthetic", kind: "compaction",
    request: new Request(responses ? "http://127.0.0.1/v1/responses" : "http://127.0.0.1/v1/chat/completions", {
      method: "POST", headers: { "content-type": mime }, body,
    }),
  }
}

function guard(limits: Record<string, number> = {}, extra: Record<string, unknown> = {}) {
  const loaded = loadConfig({ ...extra, limits })
  expect(loaded.restricted).toBe(false)
  const entries: Record<string, unknown>[] = []
  const run = createHttpGuard(new PolicyEngine(loaded.config), { record: (item) => { entries.push(item) } })
  return { run, entries }
}

async function blocked(e: SessionHttpRequest, code: string) {
  expect(e.response?.status).toBe(400)
  const detail = await e.response!.json() as { error: { code: string; type: string; message: string; observed_bytes?: number; limit_bytes?: number } }
  expect(detail.error.type).toBe("aegis_blocked")
  expect(detail.error.code).toBe(code)
  expect(detail.error.message).toContain(code)
  expect(await e.request.text()).toBe(BLOCK)
  return detail.error
}

describe("Issue #16: bounded compaction-like HTTP payloads", () => {
  for (const [name, targetBytes, responses] of [
    ["chat-512KiB", 512 * 1024, false],
    ["responses-1536KiB", 1536 * 1024, true],
    ["responses-3MiB", 3 * 1024 * 1024, true],
  ] as const) {
    test(name + " preserves envelope and public text", async () => {
      const sentence = "Synthetic project context. The build remains available. 日本語の合成情報。 "
      const content = sentence.repeat(Math.ceil(32 * 1024 / encoder.encode(sentence).byteLength))
      const messages = Array.from({ length: Math.ceil(targetBytes / encoder.encode(content).byteLength) }, (_, i) => ({
        role: i % 2 ? "assistant" : "user", content: content + PUBLIC,
      }))
      messages.push({ role: "user", content: "[INFO] " + CANARY + " " + PUBLIC })
      messages.push({ role: "assistant", content: "[AEGIS_REDACTED]" })
      const nested = JSON.stringify({ password: CANARY, status: PUBLIC })
      const items = responses
        ? [...messages, { type: "function_call_output", call_id: "synthetic_call", output: nested }]
        : [...messages, { role: "tool", tool_call_id: "synthetic_call", content: nested }]
      const tools = responses
        ? [{ type: "function", name: "read_fixture", description: "Synthetic tool", parameters: { type: "object", properties: { path: { type: "string" } } } }]
        : [{ type: "function", function: { name: "read_fixture", description: "Synthetic tool", parameters: { type: "object", properties: { path: { type: "string" } } } } }]
      const payload = responses ? { model: "synthetic", input: items, tools } : { model: "synthetic", messages: items, tools }
      const body = JSON.stringify(payload)
      const bytes = encoder.encode(body).byteLength
      expect(bytes).toBeGreaterThanOrEqual(targetBytes)
      expect(bytes).toBeLessThan(defaultConfig().limits.maxBytes)
      const e = event(body, "application/json", responses)
      const { run } = guard()
      const before = process.memoryUsage()
      const start = performance.now()
      await run(e)
      const elapsed = performance.now() - start
      const after = process.memoryUsage()
      console.log("AEGIS_COMPACTION_METRIC " + JSON.stringify({
        name, input_bytes: bytes, elapsed_ms: Number(elapsed.toFixed(2)),
        rss_delta_bytes: after.rss - before.rss, heap_delta_bytes: after.heapUsed - before.heapUsed,
      }))
      expect(e.response).toBeUndefined()
      const result = await e.request.text()
      expect(result).not.toContain(CANARY)
      expect(result).toContain(PUBLIC)
      const parsed = JSON.parse(result)
      expect(parsed.tools).toEqual(tools)
      expect(parsed.model).toBe("synthetic")
      const output = responses ? parsed.input : parsed.messages
      expect(output.length).toBe(items.length)
      expect(output[0].content).toBe(messages[0].content)
      expect(JSON.parse(responses ? output.at(-1).output : output.at(-1).content).status).toBe(PUBLIC)
      expect(Number(e.request.headers.get("content-length"))).toBe(encoder.encode(result).byteLength)
    }, 15_000)
  }

  test("explicit small wire limit handles UTF-8 boundary independently of work budget", async () => {
    const { run } = guard({ maxBytes: 12, maxWorkBytes: 100 })
    for (const body of ["a".repeat(11), "界".repeat(4)]) {
      const e = event(body, "text/plain")
      await run(e)
      expect(e.response).toBeUndefined()
      expect(await e.request.text()).toBe(body)
    }
    const e = event("界".repeat(4) + "a", "text/plain")
    await run(e)
    const detail = await blocked(e, "HTTP_BODY_SIZE_LIMIT")
    expect(detail.observed_bytes).toBe(13)
    expect(detail.limit_bytes).toBe(12)
  })

  test("wire limit does not double-count JSON leaves; independent work limit still blocks", async () => {
    const body = JSON.stringify({ content: "safe text ".repeat(100) })
    const bytes = encoder.encode(body).byteLength
    const allowed = event(body)
    await guard({ maxBytes: bytes, maxWorkBytes: bytes * 4 }).run(allowed)
    expect(allowed.response).toBeUndefined()
    expect(await allowed.request.text()).toBe(body)
    const denied = event(body)
    await guard({ maxBytes: bytes, maxWorkBytes: bytes }).run(denied)
    await blocked(denied, "WORK_BUDGET_LIMIT")
  })

  test("nested encoded JSON cannot reset depth budget", async () => {
    let nested = "public"
    for (let i = 0; i < 6; i++) nested = JSON.stringify({ value: nested })
    const e = event(JSON.stringify({ content: nested }))
    await guard({ maxDepth: 4 }).run(e)
    await blocked(e, "DEPTH_LIMIT")
  })

  test("exact markers and narrow bracketed prose survive reinspection and are still scanned", async () => {
    const body = JSON.stringify({ input: ["[AEGIS_REDACTED]", "[AEGIS BLOCKED: sensitive data removed]", "[INFO] Processing request", "[Justice] " + CANARY] })
    const e = event(body)
    const { run } = guard()
    await run(e)
    expect(e.response).toBeUndefined()
    const once = await e.request.text()
    expect(once).not.toContain(CANARY)
    // Reinspect the actual redacted body, not a newly generated substitute.
    const again = event(once)
    await run(again)
    expect(again.response).toBeUndefined()
    expect(await again.request.text()).toBe(once)
  })

  test("declared malformed JSON and ambiguous nested JSON retain distinct safe diagnostics", async () => {
    const { run, entries } = guard()
    for (const [body, code] of [
      ['{"private_field_' + CANARY + '":', "HTTP_JSON_PARSE_FAILED"],
      ['   ', "HTTP_JSON_PARSE_FAILED"],
      [JSON.stringify({ content: '[INFO] {"password":"' + CANARY }), "NESTED_JSON_PARSE_FAILED"],
      [JSON.stringify({ content: '["secret", ' + CANARY }), "NESTED_JSON_PARSE_FAILED"],
      [JSON.stringify({ content: '{"password":' }), "NESTED_JSON_PARSE_FAILED"],
      [JSON.stringify({ content: '{"id":1}\n{not json}' }), "NESTED_JSONL_PARSE_FAILED"],
    ] as const) {
      const e = event(body)
      await run(e)
      const response = e.response!.clone()
      await blocked(e, code)
      expect(await response.text()).not.toContain(CANARY)
    }
    expect(JSON.stringify(entries)).not.toContain(CANARY)
    expect(JSON.stringify(entries)).not.toContain("private_field_")
  })

  test("policy and database allowlist reasons are fixed codes, not untrusted field names", async () => {
    const key = "private_" + CANARY
    const e = event(JSON.stringify({ [key]: "opaque" }))
    const { run, entries } = guard({}, { fieldRules: { [key]: "BLOCK" } })
    await run(e)
    const response = e.response!.clone()
    await blocked(e, "POLICY_BLOCK")
    expect(await response.text()).not.toContain(key)
    expect(JSON.stringify(entries)).not.toContain(key)

    const db = event(JSON.stringify({ id: 1, extra: "opaque" }))
    await guard({}, { sensitiveSources: { synthetic: { type: "database", allowlist: ["id"] } } }).run(db)
    await blocked(db, "DATABASE_ALLOWLIST")
  })

  test("malformed table remains blocked and valid CSV stays usable", async () => {
    const { run } = guard()
    const e = event("id,password\n1,opaque,unexpected", "text/csv")
    await run(e)
    await blocked(e, "TABLE_PARSE_FAILED")
    const valid = event(JSON.stringify({ output: "id,password\n1,opaque" }))
    await run(valid)
    expect(valid.response).toBeUndefined()
    const parsed = JSON.parse(await valid.request.text())
    expect(parsed.output).toBe("id,password\n1,[AEGIS_REDACTED]")
  })

  test("invalid UTF-8 and stalled streams fail closed", async () => {
    const bad = event(new Uint8Array([0xff]), "text/plain")
    await guard().run(bad)
    await blocked(bad, "INVALID_UTF8")
    const stalled = event(new ReadableStream<Uint8Array>({ start() {} }), "text/plain")
    await guard({ maxDurationMs: 50 }).run(stalled)
    await blocked(stalled, "HTTP_BODY_READ_TIMEOUT")
  })

  test("whole-payload REDACT on inspection failure is never sent as malformed provider JSON", async () => {
    const e = event('{"secret":')
    await guard({}, { failure: { defaultDecision: "REDACT" } }).run(e)
    await blocked(e, "HTTP_JSON_PARSE_FAILED")
  })
})
