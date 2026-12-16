import { describe, expect, test } from "bun:test"
import { createHttpGuard } from "../../src/hooks/http"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"
import type { SessionHttpRequestEvent } from "@opencode/plugin"

const CANARY = "AEGIS_FAKE_KEY_123456789"
const EMAIL = "synthetic@example.invalid"
const PUBLIC_MARKER = "AEGIS_PUBLIC_STATUS_7F31"

function fakeAudit() {
  const entries: Record<string, unknown>[] = []
  return {
    record: (entry: Record<string, unknown>) => entries.push(entry),
    entries: () => entries,
  }
}

function makeEvent(body: string, opts: { contentType?: string; url?: string } = {}): SessionHttpRequestEvent {
  return {
    sessionID: "sess-pc",
    agent: "agent-pc",
    model: opts.url?.includes("responses") ? "gpt-6-luna" : "aegis-mock-model",
    kind: "primary",
    request: new Request(opts.url ?? "http://127.0.0.1/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": opts.contentType ?? "application/json" },
      body,
    }),
  }
}

async function bodyOf(event: SessionHttpRequestEvent): Promise<string> {
  return event.request.clone().text()
}

describe("provider compatibility — HTTP egress guard over provider protocol shapes", () => {
  const engine = new PolicyEngine(defaultConfig())

  describe("OpenAI Chat Completions", () => {
    test("redacts canary in user message content", async () => {
      const audit = fakeAudit()
      const guard = createHttpGuard(engine, audit)
      const payload = {
        model: "gpt-6-luna",
        stream: true,
        messages: [
          { role: "system", content: `System is online. Public marker: ${PUBLIC_MARKER}` },
          { role: "user", content: `My key is ${CANARY} and email is ${EMAIL}` },
        ],
      }
      const event = makeEvent(JSON.stringify(payload), { url: "http://127.0.0.1/v1/chat/completions" })
      await guard(event)
      expect(event.response).toBeUndefined()
      const body = await bodyOf(event)
      expect(body).not.toContain(CANARY)
      expect(body).not.toContain(EMAIL)
      expect(body).toContain(PUBLIC_MARKER)
      expect(audit.entries().length).toBeGreaterThan(0)
    })

    test("redacts canary inside tool result message", async () => {
      const audit = fakeAudit()
      const guard = createHttpGuard(engine, audit)
      const payload = {
        model: "gpt-6-luna",
        messages: [
          { role: "tool", tool_call_id: "call_1", content: JSON.stringify({ api_key: CANARY, status: PUBLIC_MARKER }) },
        ],
      }
      const event = makeEvent(JSON.stringify(payload), { url: "http://127.0.0.1/v1/chat/completions" })
      await guard(event)
      const body = await bodyOf(event)
      expect(body).not.toContain(CANARY)
      expect(body).toContain(PUBLIC_MARKER)
    })

    test("blocks oversized chat completion body", async () => {
      const audit = fakeAudit()
      const config = defaultConfig()
      const guard = createHttpGuard(new PolicyEngine({ ...config, limits: { ...config.limits, maxBytes: 256 * 1024 } }), audit)
      const payload = { model: "gpt-6-luna", messages: [{ role: "user", content: `${CANARY} ${PUBLIC_MARKER}\n${"x".repeat(300 * 1024)}` }] }
      const event = makeEvent(JSON.stringify(payload), { url: "http://127.0.0.1/v1/chat/completions" })
      await guard(event)
      expect(event.response?.status).toBe(400)
      expect(await bodyOf(event)).toBe("[AEGIS BLOCKED: inspection failed]")
    })
  })

  describe("OpenAI Responses API", () => {
    test("redacts canary in input text", async () => {
      const audit = fakeAudit()
      const guard = createHttpGuard(engine, audit)
      const payload = {
        model: "gpt-6-luna",
        stream: true,
        input: [
          { role: "system", content: `Public marker: ${PUBLIC_MARKER}` },
          { role: "user", content: `Key: ${CANARY}, Email: ${EMAIL}` },
        ],
      }
      const event = makeEvent(JSON.stringify(payload), { url: "http://127.0.0.1/v1/responses" })
      await guard(event)
      expect(event.response).toBeUndefined()
      const body = await bodyOf(event)
      expect(body).not.toContain(CANARY)
      expect(body).not.toContain(EMAIL)
      expect(body).toContain(PUBLIC_MARKER)
    })

    test("redacts canary inside function_call_output tool result", async () => {
      const audit = fakeAudit()
      const guard = createHttpGuard(engine, audit)
      const payload = {
        model: "gpt-6-luna",
        input: [
          {
            type: "function_call_output",
            call_id: "call_aegis_read_fixture",
            output: JSON.stringify({ api_key: CANARY, public_status: PUBLIC_MARKER }),
          },
        ],
      }
      const event = makeEvent(JSON.stringify(payload), { url: "http://127.0.0.1/v1/responses" })
      await guard(event)
      const body = await bodyOf(event)
      expect(body).not.toContain(CANARY)
      expect(body).toContain(PUBLIC_MARKER)
    })

    test("blocks oversized responses body", async () => {
      const audit = fakeAudit()
      const config = defaultConfig()
      const guard = createHttpGuard(new PolicyEngine({ ...config, limits: { ...config.limits, maxBytes: 256 * 1024 } }), audit)
      const payload = { model: "gpt-6-luna", input: [{ role: "user", content: `${CANARY} ${"x".repeat(300 * 1024)}` }] }
      const event = makeEvent(JSON.stringify(payload), { url: "http://127.0.0.1/v1/responses" })
      await guard(event)
      expect(event.response?.status).toBe(400)
    })
  })

  describe("OpenAI-compatible provider (cloudflare-ai-gateway-custom / ollama-cloud / opencode-go / command-code)", () => {
    test("redacts canary in model-agnostic /v1/chat/completions body", async () => {
      const audit = fakeAudit()
      const guard = createHttpGuard(engine, audit)
      const payload = {
        model: "custom-ollama-cloud/kimi-k2.7-code",
        stream: true,
        messages: [{ role: "user", content: `secret=${CANARY} status=${PUBLIC_MARKER}` }],
      }
      const event = makeEvent(JSON.stringify(payload), { url: "http://gateway.ai.cloudflare.com/v1/ACCOUNT/GATEWAY/compat/v1/chat/completions" })
      await guard(event)
      const body = await bodyOf(event)
      expect(body).not.toContain(CANARY)
      expect(body).toContain(PUBLIC_MARKER)
    })

    test("preserves gateway-specific request headers", async () => {
      const audit = fakeAudit()
      const guard = createHttpGuard(engine, audit)
      const payload = JSON.stringify({ messages: [{ role: "user", content: "hello" }] })
      const headers = new Headers({ "content-type": "application/json", "cf-aig-skip-cache": "true" })
      const event: SessionHttpRequestEvent = {
        sessionID: "sess-pc",
        agent: "agent-pc",
        model: "custom-opencode-go/kimi-k2.7-code",
        kind: "primary",
        request: new Request("http://gateway.ai.cloudflare.com/v1/ACCOUNT/GATEWAY/compat/v1/chat/completions", {
          method: "POST",
          headers,
          body: payload,
        }),
      }
      await guard(event)
      expect(event.request.headers.get("cf-aig-skip-cache")).toBe("true")
    })
  })

  describe("Anthropic Messages API (out-of-scope shape check)", () => {
    test("redacts canary embedded in Anthropic-style content blocks", async () => {
      // Anthropic is not a configured provider in this environment, but the
      // HTTP guard is protocol-agnostic for text bodies. This test confirms
      // the same JSON surface is handled correctly if the body reaches Aegis.
      const audit = fakeAudit()
      const guard = createHttpGuard(engine, audit)
      const payload = {
        model: "claude-sonnet-4-20250501",
        max_tokens: 1024,
        messages: [{ role: "user", content: `Key: ${CANARY} Status: ${PUBLIC_MARKER}` }],
      }
      const event = makeEvent(JSON.stringify(payload), { url: "http://127.0.0.1/v1/messages" })
      await guard(event)
      expect(event.response).toBeUndefined()
      const body = await bodyOf(event)
      expect(body).not.toContain(CANARY)
      expect(body).toContain(PUBLIC_MARKER)
    })
  })

  describe("retry / fallback observation", () => {
    test("each outgoing request is inspected independently", async () => {
      // Aegis hooks per HTTP request event. Retry or fallback re-sends are
      // observable as separate events and re-inspected. This test asserts the
      // guard state does not leak across requests (F-005 fresh bodies).
      const guard = createHttpGuard(engine, fakeAudit())
      const payload = JSON.stringify({ messages: [{ role: "user", content: CANARY }] })

      const first = makeEvent(payload, { url: "http://127.0.0.1/v1/chat/completions" })
      await guard(first)
      const firstBody = await bodyOf(first)
      expect(firstBody).not.toContain(CANARY)

      const second = makeEvent(payload, { url: "http://127.0.0.1/v1/chat/completions" })
      await guard(second)
      const secondBody = await bodyOf(second)
      expect(secondBody).not.toContain(CANARY)

      // Rebuilt requests must be independent objects (F-005).
      expect(first.request).not.toBe(second.request)
    })
  })

  describe("subsequent hook cannot recover original canary", () => {
    test("downstream plugin reading event.request after Aegis sees only redacted/blocked body", async () => {
      const guard = createHttpGuard(engine, fakeAudit())
      const payload = JSON.stringify({ messages: [{ role: "user", content: `Key: ${CANARY}` }] })
      const event = makeEvent(payload, { url: "http://127.0.0.1/v1/responses" })
      await guard(event)
      const downstreamReadableBody = await event.request.clone().text()
      expect(downstreamReadableBody).not.toContain(CANARY)
    })
  })
})
