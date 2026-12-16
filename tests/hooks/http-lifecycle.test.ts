import { describe, expect, test } from "bun:test"
import { createHttpGuard } from "../../src/hooks/http"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"
import type { SessionHttpRequest } from "@opencode/plugin/promise/session"

function fakeAudit() {
  const entries: Record<string, unknown>[] = []
  return {
    record: (entry: Record<string, unknown>) => entries.push(entry),
    entries: () => entries,
  }
}

function makeRequest(
  body: string,
  opts: { contentType?: string; method?: string; auth?: string; signal?: AbortSignal } = {},
): SessionHttpRequest {
  const headers: Record<string, string> = { "content-type": opts.contentType ?? "application/json" }
  if (opts.auth) headers["authorization"] = opts.auth
  return {
    sessionID: "sess-1",
    agent: "agent-1",
    model: "aegis-mock-model",
    kind: "primary",
    request: new Request("http://127.0.0.1/v1/responses", {
      method: opts.method ?? "POST",
      headers,
      body,
      signal: opts.signal,
    }),
  }
}

const CANARY = JSON.stringify({ messages: [{ role: "user", content: "AEGIS_FAKE_KEY_123456789" }] })
const MALFORMED_JSON = '{"messages": ['

describe("F-005: HTTP request body lifecycle", () => {
  test("BLOCK returns a fresh, readable response every time", async () => {
    const guard = createHttpGuard(new PolicyEngine(defaultConfig()), fakeAudit())
    const first = makeRequest(MALFORMED_JSON)
    await guard(first)
    expect(first.response).toBeDefined()
    expect(await first.response!.text()).toContain("blocked by Aegis")
    expect(first.response!.status).toBe(400)

    const second = makeRequest(MALFORMED_JSON)
    await guard(second)
    expect(await second.response!.text()).toContain("blocked by Aegis")
  })

  test("blocked request bodies are replaced with the BLOCK marker", async () => {
    const guard = createHttpGuard(new PolicyEngine(defaultConfig()), fakeAudit())
    const event = makeRequest(MALFORMED_JSON)
    await guard(event)
    expect(await event.request.text()).toBe("[AEGIS BLOCKED: inspection failed]")
  })

  test("ALLOW hands downstream a request with a readable body and preserved identity", async () => {
    const guard = createHttpGuard(new PolicyEngine(defaultConfig()), fakeAudit())
    const body = JSON.stringify({ messages: [{ role: "user", content: "hello world" }] })
    const event = makeRequest(body, { method: "PUT", auth: "Bearer x" })
    const requestBefore = event.request
    await guard(event)
    expect(event.request).not.toBe(requestBefore) // stream was consumed, a fresh request is provided
    expect(event.request.method).toBe("PUT")
    expect(event.request.url).toBe("http://127.0.0.1/v1/responses")
    expect(event.request.headers.get("authorization")).toBe("Bearer x")
    expect(event.request.headers.get("content-type")).toBe("application/json")
    expect(await event.request.text()).toBe(body)
    const length = Number(event.request.headers.get("content-length"))
    expect(length).toBe(new TextEncoder().encode(body).byteLength)
  })

  test("REDACT replaces the body and keeps Content-Length consistent", async () => {
    const guard = createHttpGuard(new PolicyEngine(defaultConfig()), fakeAudit())
    const event = makeRequest(JSON.stringify({ messages: [{ role: "user", content: "mail synthetic@example.invalid" }] }))
    await guard(event)
    expect(event.response).toBeUndefined()
    const body = await event.request.text()
    expect(body).not.toContain("synthetic@example.invalid")
    expect(body).toContain("[AEGIS_REDACTED]")
    const length = Number(event.request.headers.get("content-length"))
    expect(length).toBe(new TextEncoder().encode(body).byteLength)
  })

  test("streaming bodies over the size limit are blocked before reaching the provider", async () => {
    const config = defaultConfig()
    const guard = createHttpGuard(new PolicyEngine({ ...config, limits: { ...config.limits, maxBytes: 256 * 1024 } }), fakeAudit())
    const big = `AEGIS_PUBLIC_STATUS_7F31 ${"x".repeat(300 * 1024)}`
    const event = makeRequest(big, { contentType: "text/plain" })
    await guard(event)
    expect(event.response).toBeDefined()
    expect((await event.response!.text()).length).toBeGreaterThan(0)
    expect(await event.request.text()).toBe("[AEGIS BLOCKED: inspection failed]")
  })

  test("the abort signal is preserved on the rebuilt request", async () => {
    const controller = new AbortController()
    const guard = createHttpGuard(new PolicyEngine(defaultConfig()), fakeAudit())
    const event = makeRequest(JSON.stringify({ ok: true }), { signal: controller.signal })
    await guard(event)
    controller.abort()
    expect(event.request.signal.aborted).toBe(true)
  })

  test("bodyless requests pass through untouched", async () => {
    const guard = createHttpGuard(new PolicyEngine(defaultConfig()), fakeAudit())
    const event = makeRequest("")
    await guard(event)
    expect(event.response).toBeUndefined()
    const body = await event.request.text()
    expect(body).toBe("")
  })
})
