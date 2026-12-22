import { describe, expect, test } from "bun:test"
import { createHttpGuard } from "../../src/hooks/http"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"
import { createAudit } from "../../src/audit/audit"
import type { SessionHttpRequest } from "@opencode/plugin/promise/session"

function fakeAudit() {
  const entries: Record<string, unknown>[] = []
  return {
    record: (entry: Record<string, unknown>) => entries.push(entry),
    entries: () => entries,
  }
}

function makeRequest(body: string, opts: { contentType?: string; auth?: string } = {}): SessionHttpRequest {
  const headers: Record<string, string> = { "content-type": opts.contentType ?? "application/json" }
  if (opts.auth) headers["authorization"] = opts.auth
  return {
    sessionID: "sess-1",
    agent: "agent-1",
    model: "aegis-mock-model",
    kind: "primary",
    request: new Request("http://127.0.0.1/v1/responses", {
      method: "POST",
      headers,
      body,
    }),
  }
}

describe("http egress guard", () => {
  const config = defaultConfig()
  const engine = new PolicyEngine(config)

  test("redacts secret in JSON body", async () => {
    const audit = fakeAudit()
    const events: unknown[] = []
    const guard = createHttpGuard(engine, audit, (event) => events.push(event))
    const event = makeRequest(JSON.stringify({ messages: [{ role: "user", content: "password=AEGIS_FAKE_PASSWORD_123456" }] }))
    await guard(event)
    expect(event.response).toBeUndefined()
    const body = await event.request.clone().text()
    expect(body).not.toContain("AEGIS_FAKE_PASSWORD_123456")
    expect(events).toHaveLength(1)
    expect(JSON.stringify(events)).not.toContain("AEGIS_FAKE_PASSWORD_123456")
    expect(events[0]).toMatchObject({ boundary: "http", decision: "REDACT", action: "redact" })
  })

  test("blocks bracketed opaque sensitive assignments without leaking the value", async () => {
    const audit = fakeAudit()
    const secret = "synthetic-database-value"
    const event = makeRequest(`[INFO] database_url=${secret}`, { contentType: "text/plain" })
    await createHttpGuard(engine, audit)(event)

    expect(event.response?.status).toBe(400)
    expect(await event.request.clone().text()).toBe("[AEGIS BLOCKED: inspection failed]")
    expect(await event.response?.clone().text()).not.toContain(secret)
    expect(JSON.stringify(audit.entries())).not.toContain(secret)
  })

  test("reports the actual fixed category and finding count for a policy BLOCK", async () => {
    const events: unknown[] = []
    const blockEngine = new PolicyEngine({
      ...config,
      fieldRules: { ...config.fieldRules, password: "BLOCK" },
      pathRules: { ...config.pathRules, "*.password": "BLOCK" },
    })
    const event = makeRequest('{"password":"AEGIS_FAKE_BLOCKED_VALUE"}')

    await createHttpGuard(blockEngine, fakeAudit(), (guardEvent) => events.push(guardEvent))(event)

    expect(event.response?.status).toBe(400)
    expect(events[0]).toMatchObject({
      decision: "BLOCK",
      action: "block",
      reason: "POLICY_BLOCK",
      inspectionStatus: "complete",
      category: "policy",
      findings: 1,
    })
    expect(JSON.stringify(events)).not.toContain("AEGIS_FAKE_BLOCKED_VALUE")
  })

  test("HTTP BLOCK response uses the same event ID and does not claim zero outbound requests", async () => {
    const events: any[] = []
    const blockEngine = new PolicyEngine({
      ...config,
      fieldRules: { ...config.fieldRules, password: "BLOCK" },
    })
    const event = makeRequest('{"password":"AEGIS_FAKE_HTTP_INLINE"}')
    await createHttpGuard(blockEngine, fakeAudit(), (guardEvent) => events.push(guardEvent))(event)
    const body = await event.response?.json() as { error: { event_id?: string; message: string } }
    expect(body.error.event_id).toBe(events[0]?.eventID)
    expect(body.error.message).not.toContain("zero outbound requests")
    expect(body.error.message).toContain("POLICY_BLOCK")
    expect(events[0]).toMatchObject({ applicationStatus: "applied", action: "block" })
    expect(JSON.stringify(body)).not.toContain("AEGIS_FAKE_HTTP_INLINE")
  })

  test("reports failed HTTP application without claiming BLOCK when response and request setters reject", async () => {
    const original = makeRequest('{"password":"AEGIS_FAKE_UNREPLACED_HTTP"}')
    const originalRequest = original.request
    Object.defineProperty(original, "request", {
      configurable: false,
      get: () => originalRequest,
      set: () => { throw new Error("request replacement rejected") },
    })
    Object.defineProperty(original, "response", {
      configurable: false,
      get: () => undefined,
      set: () => { throw new Error("response replacement rejected") },
    })
    const blockEngine = new PolicyEngine({
      ...config,
      fieldRules: { ...config.fieldRules, password: "BLOCK" },
    })
    const events: any[] = []
    await createHttpGuard(blockEngine, fakeAudit(), (guardEvent) => events.push(guardEvent))(original)
    expect(events[0]).toMatchObject({
      decision: "BLOCK",
      applicationStatus: "failed",
      applicationReason: "BLOCK_APPLY_FAILED",
    })
    expect(events[0]?.action).toBeUndefined()
    expect(original.response).toBeUndefined()
  })

  test("verifies HTTP replacements even when setters throw after storing the values", async () => {
    const event = makeRequest('{"password":"AEGIS_FAKE_THROW_AFTER_STORE"}')
    let storedRequest = event.request
    let storedResponse: Response | undefined
    Object.defineProperty(event, "request", {
      configurable: false,
      get: () => storedRequest,
      set: (value) => {
        storedRequest = value
        throw new Error("request setter threw after storing")
      },
    })
    Object.defineProperty(event, "response", {
      configurable: false,
      get: () => storedResponse,
      set: (value) => {
        storedResponse = value
        throw new Error("response setter threw after storing")
      },
    })
    const blockEngine = new PolicyEngine({
      ...config,
      fieldRules: { ...config.fieldRules, password: "BLOCK" },
    })
    const events: any[] = []

    await createHttpGuard(blockEngine, fakeAudit(), (guardEvent) => events.push(guardEvent))(event)

    expect(events[0]).toMatchObject({
      applicationStatus: "applied",
      action: "block",
    })
    expect(await event.response?.json()).toMatchObject({ error: { type: "aegis_blocked" } })
  })

  test("uses the HTTP response fallback and accounts once when the initial request read throws", async () => {
    const event = makeRequest('{"password":"AEGIS_FAKE_REQUEST_GETTER"}')
    Object.defineProperty(event, "request", {
      configurable: false,
      get() { throw new Error("request unavailable") },
    })
    const observations: unknown[] = []
    const events: any[] = []
    const blockEngine = new PolicyEngine({
      ...config,
      fieldRules: { ...config.fieldRules, password: "BLOCK" },
    })

    await expect(createHttpGuard(blockEngine, fakeAudit(), (guardEvent) => events.push(guardEvent),
      (observation) => observations.push(observation))(event)).resolves.toBeUndefined()

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ applicationStatus: "applied", action: "block" })
    expect(event.response).toBeDefined()
    expect(observations).toHaveLength(1)
  })

  test("empty HTTP body stays a known skip when no replacement is needed", async () => {
    const original = makeRequest("")
    const originalRequest = original.request
    Object.defineProperty(originalRequest, "body", { value: null })
    Object.defineProperty(original, "request", {
      configurable: false,
      get: () => originalRequest,
      set: () => { throw new Error("unexpected replacement") },
    })
    const observations: unknown[] = []
    const events: unknown[] = []
    await createHttpGuard(
      engine,
      fakeAudit(),
      (event) => events.push(event),
      (observation) => observations.push(observation),
    )(original)
    expect(original.response).toBeUndefined()
    expect(original.request).toBe(originalRequest)
    expect(events).toHaveLength(0)
    expect(observations).toEqual([
      { boundary: "http", status: "not_inspected", evaluation: "not_performed" },
    ])
  })

  test("records empty and bodyless HTTP requests as not inspected before allowing them", async () => {
    const auditEntries: Record<string, unknown>[] = []
    const audit = { record: (entry: Record<string, unknown>) => auditEntries.push(entry) }
    const bodyless = makeRequest("")
    Object.defineProperty(bodyless.request, "body", { value: null })
    const empty = makeRequest("")

    await createHttpGuard(engine, audit)(bodyless)
    await createHttpGuard(engine, audit)(empty)

    expect(auditEntries).toHaveLength(2)
    expect(auditEntries).toEqual([
      expect.objectContaining({
        boundary: "http",
        inspectionStatus: "not_inspected",
        evaluation: "not_performed",
      }),
      expect.objectContaining({
        boundary: "http",
        inspectionStatus: "not_inspected",
        evaluation: "not_performed",
      }),
    ])
    expect(auditEntries.every((entry) => !("decision" in entry) && !("action" in entry))).toBe(true)
  })

  test("blocks empty and bodyless HTTP requests when their required audit cannot be recorded", async () => {
    const bodyless = makeRequest("")
    Object.defineProperty(bodyless.request, "body", { value: null })
    const empty = makeRequest("")
    const audit = { record: () => { throw new Error("synthetic audit failure") } }

    await createHttpGuard(engine, audit)(bodyless)
    await createHttpGuard(engine, audit)(empty)

    for (const event of [bodyless, empty]) {
      expect(event.response?.status).toBe(400)
      expect(await event.request.clone().text()).toBe("[AEGIS BLOCKED: inspection failed]")
    }
  })

  test("blocks on audit initialization failure and permits a later request only after initialization succeeds", async () => {
    let permissionsReady = false
    const appended: string[] = []
    const audit = createAudit({ enabled: true, path: "/synthetic/http-audit.jsonl" }, {
      existsSync: () => true,
      chmodSync: () => {
        if (!permissionsReady) throw new Error("synthetic permission failure")
      },
      statSync: () => ({ size: 0 }),
      renameSync: () => {},
      appendFileSync: (_path, data) => appended.push(data),
    })
    const guard = createHttpGuard(engine, audit)
    const first = makeRequest('{"status":"ok"}')

    await guard(first)

    expect(first.response?.status).toBe(400)
    expect(appended).toHaveLength(0)
    permissionsReady = true
    const second = makeRequest('{"status":"ok"}')
    await guard(second)

    expect(second.response).toBeUndefined()
    expect(appended).toHaveLength(1)
  })

  test("HTTP body-read failure omits a policy decision that inspection never produced", async () => {
    const limitedEngine = new PolicyEngine({
      ...config,
      limits: { ...config.limits, maxBytes: 32 },
    })
    const events: any[] = []
    const event = makeRequest("x".repeat(64), { contentType: "text/plain" })
    await createHttpGuard(limitedEngine, fakeAudit(), (guardEvent) => events.push(guardEvent))(event)
    expect(events[0]).toMatchObject({
      boundary: "http",
      inspectionStatus: "failed",
      applicationStatus: "applied",
      action: "block",
      reason: "HTTP_BODY_SIZE_LIMIT",
    })
    expect(events[0]?.decision).toBeUndefined()
    expect(events[0]?.findings).toBeUndefined()
  })

  test("HTTP evaluation exception keeps unavailable inspection evidence unknown", async () => {
    const events: any[] = []
    const auditEntries: Record<string, unknown>[] = []
    const observations: unknown[] = []
    const throwingEngine = {
      limits: engine.limits,
      evaluate: () => { throw new Error("synthetic engine failure") },
    }
    const event = makeRequest('{"status":"ok"}')
    await createHttpGuard(throwingEngine as any, { record: (entry) => auditEntries.push(entry) }, (guardEvent) => events.push(guardEvent),
      (observation) => observations.push(observation))(event)
    expect(observations).toEqual([
      { boundary: "http", status: "unknown", evaluation: "unknown" },
    ])
    expect(events[0]).toMatchObject({
      inspectionStatus: "unknown",
      applicationStatus: "applied",
    })
    expect(events[0]?.decision).toBeUndefined()
    expect(auditEntries[0]).toMatchObject({ inspectionStatus: "unknown", evaluation: "unknown" })
    expect(auditEntries[0]?.decision).toBeUndefined()
  })

  test("reports BLOCK action when applying a REDACTed HTTP body fails", async () => {
    const auditEntries: Record<string, unknown>[] = []
    const events: any[] = []
    const event = makeRequest('{"password":"AEGIS_FAKE_HTTP_CANARY"}')
    Object.defineProperty(event, "request", { value: event.request, writable: false })
    const audit = { record: (entry: Record<string, unknown>) => auditEntries.push(entry) }

    await createHttpGuard(engine, audit, (guardEvent) => events.push(guardEvent))(event)

    expect(event.response?.status).toBe(400)
    expect(events[0]).toMatchObject({
      decision: "REDACT",
      action: "block",
      inspectionStatus: "complete",
    })
    expect(auditEntries[0]).toMatchObject({ decision: "REDACT", action: "block" })
    expect(await event.response?.clone().text()).not.toContain("AEGIS_FAKE_HTTP_CANARY")
  })

  test("preserves the engine REDACT decision when an inspection failure applies BLOCK", async () => {
    const events: any[] = []
    const auditEntries: Record<string, unknown>[] = []
    const redactFailureEngine = new PolicyEngine({
      ...config,
      failure: { defaultDecision: "REDACT" },
    })
    const event = makeRequest('{"password":')

    await createHttpGuard(redactFailureEngine, { record: (entry) => auditEntries.push(entry) },
      (guardEvent) => events.push(guardEvent))(event)

    expect(event.response?.status).toBe(400)
    expect(auditEntries[0]).toMatchObject({ decision: "REDACT", action: "block" })
    expect(events[0]).toMatchObject({ decision: "REDACT", action: "block" })
  })

  test("emits a Guard Event when ALLOW request replacement fails and BLOCK is applied", async () => {
    const events: any[] = []
    const auditEntries: Record<string, unknown>[] = []
    const event = makeRequest('{"status":"ok"}')
    Object.defineProperty(event, "request", { value: event.request, writable: false })

    await createHttpGuard(engine, { record: (entry) => auditEntries.push(entry) },
      (guardEvent) => events.push(guardEvent))(event)

    expect(event.response?.status).toBe(400)
    expect(auditEntries[0]).toMatchObject({ decision: "ALLOW", action: "block" })
    expect(events[0]).toMatchObject({ decision: "ALLOW", action: "block" })
  })

  test("blocks HTTP when Audit fails after sanitizing a REDACT request", async () => {
    const events: any[] = []
    const auditEntries: Record<string, unknown>[] = []
    let calls = 0
    const event = makeRequest('{"password":"AEGIS_FAKE_HTTP_AUDIT_CANARY"}')
    const audit = {
      record: (entry: Record<string, unknown>) => {
        calls += 1
        if (calls === 1) throw new Error("synthetic audit failure")
        auditEntries.push(entry)
      },
    }

    await createHttpGuard(engine, audit, (guardEvent) => events.push(guardEvent))(event)

    expect(event.response?.status).toBe(400)
    expect(await event.request.clone().text()).toBe("[AEGIS BLOCKED: inspection failed]")
    expect(auditEntries[0]).toMatchObject({ decision: "REDACT", count: 1 })
    expect(events[0]).toMatchObject({
      decision: "REDACT",
      action: "block",
      reason: "AUDIT_WRITE_FAILED",
      findings: 1,
      applicationStatus: "fallback_applied",
      applicationReason: "AUDIT_WRITE_FAILED",
    })
  })

  test("preserves a guard event when Audit fails after an ALLOW decision", async () => {
    const events: any[] = []
    let calls = 0
    const audit = {
      record: () => {
        calls += 1
        if (calls === 1) throw new Error("synthetic audit failure")
      },
    }
    const event = makeRequest('{"status":"ok"}')

    await createHttpGuard(engine, audit, (guardEvent) => events.push(guardEvent))(event)

    expect(event.response?.status).toBe(400)
    expect(await event.request.clone().text()).toBe("[AEGIS BLOCKED: inspection failed]")
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      decision: "ALLOW",
      action: "block",
      reason: "AUDIT_WRITE_FAILED",
      applicationStatus: "fallback_applied",
      applicationReason: "AUDIT_WRITE_FAILED",
    })
  })

  test("preserves parser diagnostics when Audit fails after REDACT", async () => {
    const events: any[] = []
    const auditEntries: Record<string, unknown>[] = []
    let calls = 0
    const event = makeRequest('{"password":"synthetic"}')
    const redactEngine = {
      limits: config.limits,
      evaluate: () => ({
        decision: "REDACT",
        value: '{"password":"[REDACTED]"}',
        findings: [{ category: "credential", ruleId: "test-rule" }],
        inspectionFailed: false,
        inspectionObservation: { status: "complete", evaluation: "performed" },
        parserDiagnostic: {
          format: "json",
          stage: "strict_parse",
          failure: "duplicate_keys",
          offset: 11,
        },
      }),
    } as unknown as PolicyEngine
    const audit = {
      record: (entry: Record<string, unknown>) => {
        calls += 1
        if (calls === 1) throw new Error("synthetic audit failure")
        auditEntries.push(entry)
      },
    }

    await createHttpGuard(redactEngine, audit, (guardEvent) => events.push(guardEvent))(event)

    expect(event.response?.status).toBe(400)
    expect(auditEntries[0]).toMatchObject({
      failure: "AUDIT_WRITE_FAILED",
      reason: "AUDIT_WRITE_FAILED",
      applicationReason: "AUDIT_WRITE_FAILED",
      parserFormat: "json",
      parserStage: expect.any(String),
      parserFailure: expect.any(String),
      parserOffset: expect.any(Number),
    })
    expect(events[0]).toMatchObject({ decision: "REDACT", reason: "AUDIT_WRITE_FAILED" })
  })

  test("keeps HTTP REDACT when the notification sink throws", async () => {
    const event = makeRequest('{"password":"AEGIS_FAKE_HTTP_NOTIFY_CANARY"}')
    await createHttpGuard(engine, fakeAudit(), () => { throw new Error("synthetic notification failure") })(event)
    expect(event.response).toBeUndefined()
    expect(await event.request.clone().text()).not.toContain("AEGIS_FAKE_HTTP_NOTIFY_CANARY")
  })

  test("reports HTTP output-limit BLOCK separately from the REDACT policy result", async () => {
    const events: any[] = []
    const auditEntries: Record<string, unknown>[] = []
    const outputLimitedEngine = new PolicyEngine({
      ...config,
      limits: { ...config.limits, maxBytes: 128 },
      customPatterns: { expand: { pattern: "x", category: "synthetic" } },
    })
    const event = makeRequest(JSON.stringify({ note: "x".repeat(50) }))
    await createHttpGuard(outputLimitedEngine, { record: (entry) => auditEntries.push(entry) },
      (guardEvent) => events.push(guardEvent))(event)

    expect(event.response?.status).toBe(400)
    expect(events[0]).toMatchObject({
      decision: "REDACT",
      action: "block",
      inspectionStatus: "complete",
      reason: "HTTP_OUTPUT_SIZE_LIMIT",
    })
    expect(auditEntries[0]).toMatchObject({ decision: "REDACT", action: "block" })
  })

  test("emits fixed failure diagnostics without weakening a BLOCK when delivery fails", async () => {
    const secret = "synthetic-payload-canary"
    const event = makeRequest(`{"password":"${secret}"`)
    const guard = createHttpGuard(engine, fakeAudit(), () => {
      throw new Error(secret)
    })

    await guard(event)

    expect(event.response?.status).toBe(400)
    expect(await event.response?.clone().text()).not.toContain(secret)
  })

  test("blocks duplicate-key mixed JSON before restoring it to an HTTP envelope", async () => {
    const audit = fakeAudit()
    const secret = "synthetic-duplicate-property-value"
    for (const redactEnvelope of [false, true]) {
      const payload: Record<string, unknown> = {
        messages: [{ role: "user", content: `[INFO] {"data":{"password":"${secret}"},"data":"public"}` }],
      }
      if (redactEnvelope) payload.password = "synthetic-envelope-redaction"
      const event = makeRequest(JSON.stringify(payload))
      await createHttpGuard(engine, audit)(event)

      expect(event.response?.status).toBe(400)
      expect(await event.request.clone().text()).toBe("[AEGIS BLOCKED: inspection failed]")
      expect(await event.response?.clone().text()).not.toContain(secret)
      expect(JSON.stringify(audit.entries())).not.toContain(secret)
    }
  })

  test("audits fixed diagnostics for nested JSON parse failures without payload text", async () => {
    const audit = fakeAudit()
    const marker = "AEGIS_FAKE_HTTP_AUDIT_DIAGNOSTIC_CANARY"
    const event = makeRequest(JSON.stringify({ content: `prefix {"a":"${marker}"` }))

    await createHttpGuard(engine, audit)(event)

    expect(event.response?.status).toBe(400)
    expect(audit.entries()[0]).toMatchObject({
      boundary: "http",
      failure: "NESTED_JSON_PARSE_FAILED",
      parserFormat: "json",
      parserStage: "candidate_balance",
      parserFailure: "unclosed_container",
    })
    expect(audit.entries()[0]?.parserOffset).toBeGreaterThanOrEqual(0)
    expect(JSON.stringify(audit.entries())).not.toContain(marker)
  })

  test("blocks an HTTP request when its required audit write fails", async () => {
    const marker = "AEGIS_FAKE_HTTP_AUDIT_WRITE_CANARY"
    const event = makeRequest(JSON.stringify({ prompt: marker }))
    const audit = { record: () => { throw new Error(`private write detail ${marker}`) } }

    await createHttpGuard(engine, audit)(event)

    expect(event.response?.status).toBe(400)
    expect(await event.request.clone().text()).toBe("[AEGIS BLOCKED: inspection failed]")
    const response = await event.response!.json() as { error: { code: string; message: string } }
    expect(response.error.code).toBe("AUDIT_WRITE_FAILED")
    expect(response.error.message).not.toContain(marker)
    expect(response.error.message).not.toContain("private write detail")
  })

  test("blocks oversized body and does not send original", async () => {
    const audit = fakeAudit()
    const bigBody = "x".repeat(300 * 1024)
    const event = makeRequest(bigBody)
    const boundedGuard = createHttpGuard(new PolicyEngine({ ...config, limits: { ...config.limits, maxBytes: 256 * 1024 } }), audit)
    await boundedGuard(event)
    expect(event.response?.status).toBe(400)
    const body = await event.request.clone().text()
    expect(body).toBe("[AEGIS BLOCKED: inspection failed]")
  })

  test("keeps HTTP response and Guard Event byte measurements aligned at configured ceilings", async () => {
    for (const maxBytes of [8 * 1024 * 1024, 16 * 1024 * 1024]) {
      const events: Array<{ observedBytes?: number; limitBytes?: number }> = []
      const body = "x".repeat(maxBytes + 1)
      const event = makeRequest(body)
      const limitedEngine = new PolicyEngine({
        ...config,
        limits: { ...config.limits, maxBytes },
      })
      await createHttpGuard(limitedEngine, fakeAudit(), (guardEvent) => events.push(guardEvent))(event)

      const response = await event.response!.json() as {
        error: { observed_bytes: number; limit_bytes: number; message: string }
      }
      expect(response.error.limit_bytes).toBe(maxBytes)
      expect(events[0]?.limitBytes).toBe(maxBytes)
      expect(events[0]?.observedBytes).toBeDefined()
      expect(response.error.observed_bytes).toBe(events[0]!.observedBytes!)
      expect(response.error.observed_bytes).toBeGreaterThan(1_000_000)
      expect(response.error.message).toContain("observed bytes read so far")
      expect(response.error.observed_bytes).toBeGreaterThan(maxBytes)
    }
  })

  test("blocks redaction expansion without exposing payload in response or audit", async () => {
    const audit = fakeAudit()
    const secret = "synthetic-sensitive-value"
    const expandingEngine = new PolicyEngine({
      ...config,
      limits: { ...config.limits, maxWorkBytes: 160 },
      customPatterns: {
        first: { pattern: "x", category: "first" },
        second: { pattern: ".", category: "second" },
        third: { pattern: ".", category: "third" },
      },
    })
    const event = makeRequest(`{"note":"x","canary":"${secret}"}`)
    await createHttpGuard(expandingEngine, audit)(event)

    expect(event.response?.status).toBe(400)
    expect(await event.request.clone().text()).toBe("[AEGIS BLOCKED: inspection failed]")
    const response = await event.response?.clone().text()
    expect(response).toContain("WORK_BUDGET_LIMIT")
    expect(response).not.toContain(secret)
    expect(JSON.stringify(audit.entries())).not.toContain(secret)
  })

  test("does not mask Authorization header value", async () => {
    const audit = fakeAudit()
    const guard = createHttpGuard(engine, audit)
    const event = makeRequest(JSON.stringify({ ok: true }), { auth: "Bearer AEGIS_DUMMY_NOT_A_CREDENTIAL" })
    await guard(event)
    expect(event.request.headers.get("authorization")).toBe("Bearer AEGIS_DUMMY_NOT_A_CREDENTIAL")
  })

  test("handles empty body cleanly", async () => {
    const audit = fakeAudit()
    const guard = createHttpGuard(engine, audit)
    const event = makeRequest("")
    await guard(event)
    expect(event.response).toBeUndefined()
    expect(await event.request.clone().text()).toBe("")
  })

  test("rebuilds an empty consumed body stream and accounts once without a Guard Event", async () => {
    const events: unknown[] = []
    const observations: unknown[] = []
    const event = makeRequest("")
    const originalRequest = event.request

    await createHttpGuard(engine, fakeAudit(),
      (guardEvent) => events.push(guardEvent),
      (observation) => observations.push(observation))(event)

    expect(event.request).not.toBe(originalRequest)
    expect(await event.request.text()).toBe("")
    expect(events).toHaveLength(0)
    expect(observations).toEqual([
      { boundary: "http", status: "not_inspected", evaluation: "not_performed" },
    ])
  })

  test("rebuilds a non-null empty stream so downstream can read it", async () => {
    const request = new Request("http://127.0.0.1/v1/responses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: new ReadableStream<Uint8Array>({ start(controller) { controller.close() } }),
      duplex: "half",
    } as RequestInit & { duplex: "half" })
    const event: SessionHttpRequest = {
      sessionID: "sess-1",
      agent: "agent-1",
      model: "aegis-mock-model",
      kind: "primary",
      request,
    }
    const observations: unknown[] = []
    const events: unknown[] = []

    await createHttpGuard(engine, fakeAudit(), (guardEvent) => events.push(guardEvent),
      (observation) => observations.push(observation))(event)

    expect(event.request).not.toBe(request)
    expect(await event.request.text()).toBe("")
    expect(events).toHaveLength(0)
    expect(observations).toEqual([
      { boundary: "http", status: "not_inspected", evaluation: "not_performed" },
    ])
  })

  test("reports empty-body request reconstruction failure as a BLOCK application failure", async () => {
    const event = makeRequest("")
    const originalRequest = event.request
    Object.defineProperty(event, "request", {
      configurable: false,
      get: () => originalRequest,
      set: () => { throw new Error("empty request replacement rejected") },
    })
    const events: any[] = []
    const observations: unknown[] = []

    await createHttpGuard(engine, fakeAudit(), (guardEvent) => events.push(guardEvent),
      (observation) => observations.push(observation))(event)

    expect(event.response?.status).toBe(400)
    expect(events[0]).toMatchObject({
      inspectionStatus: "not_inspected",
      applicationStatus: "fallback_applied",
      action: "block",
      applicationReason: "REQUEST_APPLY_FAILED",
    })
    expect(events[0]?.decision).toBeUndefined()
    expect(observations).toEqual([
      { boundary: "http", status: "not_inspected", evaluation: "not_performed" },
    ])
  })

  test("keeps the applied HTTP REDACT when event diagnostic reads throw", async () => {
    const events: any[] = []
    const event = makeRequest('{"password":"AEGIS_FAKE_HTTP_DIAG_REDACT"}')
    Object.defineProperty(event, "sessionID", {
      configurable: false,
      get() { throw new Error("session unavailable") },
    })

    await createHttpGuard(engine, fakeAudit(), (guardEvent) => events.push(guardEvent))(event)

    expect(event.response).toBeUndefined()
    expect(await event.request.clone().text()).not.toContain("AEGIS_FAKE_HTTP_DIAG_REDACT")
    expect(events[0]).toMatchObject({ decision: "REDACT", action: "redact" })
    expect(events[0]?.sessionID).toBeUndefined()
  })

  test("contains Guard Event diagnostic failures when a BLOCK is applied", async () => {
    const blockEngine = new PolicyEngine({
      ...config,
      fieldRules: { ...config.fieldRules, password: "BLOCK" },
    })
    const events: any[] = []
    const observations: unknown[] = []
    const event = makeRequest('{"password":"AEGIS_FAKE_HTTP_DIAG_BLOCK"}')
    Object.defineProperty(event, "sessionID", {
      configurable: false,
      get() { throw new Error("session unavailable") },
    })

    await expect(createHttpGuard(blockEngine, fakeAudit(), (guardEvent) => events.push(guardEvent),
      (observation) => observations.push(observation))(event)).resolves.toBeUndefined()

    expect(event.response?.status).toBe(400)
    expect(await event.request.clone().text()).toBe("[AEGIS BLOCKED: inspection failed]")
    expect(events[0]).toMatchObject({
      decision: "BLOCK",
      action: "block",
      applicationStatus: "applied",
    })
    expect(events[0]?.sessionID).toBeUndefined()
    expect(observations).toHaveLength(1)
  })

  test("redacts non-JSON text body", async () => {
    const audit = fakeAudit()
    const guard = createHttpGuard(engine, audit)
    const event = makeRequest("password=AEGIS_FAKE_PASSWORD_123456", { contentType: "text/plain" })
    await guard(event)
    const body = await event.request.clone().text()
    expect(body).not.toContain("AEGIS_FAKE_PASSWORD_123456")
  })
})
