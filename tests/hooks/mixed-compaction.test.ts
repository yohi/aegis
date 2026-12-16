import { expect, test } from "bun:test"
import { createHttpGuard } from "../../src/hooks/http"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"
import type { SessionHttpRequest } from "@opencode/plugin/promise/session"

const TARGET_BYTES = 1_583_306
const CANARY = "AEGIS_FAKE_KEY_123456789"
const OPAQUE = "opaque-value-7731"
const PUBLIC = "AEGIS_PUBLIC_STATUS_7F31"
const encoder = new TextEncoder()

for (const responses of [true, false]) {
  test("mixed compaction regression at reported byte size: " + (responses ? "Responses" : "Chat Completions"), async () => {
    const fence = "\x60\x60\x60"
    const notes = [
      "[Custom-Agent] Status: completed\n[Worker] next action",
      "[Documentation](https://example.invalid/manual)\n[1] First\n[2] Second",
      "[Guide] code:\nconst n = list[0];\nfunction f() { return n; }",
      "[INFO] result: " + JSON.stringify({ password: OPAQUE, status: PUBLIC }),
      "[Agent] detail:\n" + fence + "json\n" + JSON.stringify({ secret: OPAQUE, status: PUBLIC }) + "\n" + fence,
      "[Agent] result:\n" + fence + "jsonl\n{\"id\":1}\n{\"password\":\"" + OPAQUE + "\"}\n" + fence,
      "[Agent] table:\n" + fence + "csv\nid,password\n1," + OPAQUE + "\n" + fence,
      "[Agent] " + CANARY,
    ]
    const filler = "Synthetic project context. Non-sensitive conversation history. 日本語の合成情報。 "
    const messages = Array.from({ length: 48 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      content: notes[i % notes.length] + "\n" + filler.repeat(300),
    }))
    const padding = { role: "user", content: "Public padding: " }
    messages.push(padding)
    const tool = JSON.stringify({ password: OPAQUE, status: PUBLIC })
    const items = responses
      ? [...messages, { type: "function_call_output", call_id: "synthetic", output: tool }]
      : [...messages, { role: "tool", tool_call_id: "synthetic", content: tool }]
    const payload = responses ? { model: "synthetic", input: items } : { model: "synthetic", messages: items }
    const initial = encoder.encode(JSON.stringify(payload)).byteLength
    expect(initial).toBeLessThan(TARGET_BYTES)
    const remaining = TARGET_BYTES - initial
    const sentence = " Additional public context."
    padding.content += sentence.repeat(Math.floor(remaining / sentence.length)) + " ".repeat(remaining % sentence.length)
    const body = JSON.stringify(payload)
    expect(encoder.encode(body).byteLength).toBe(TARGET_BYTES)

    const e: SessionHttpRequest = {
      sessionID: "synthetic", agent: "synthetic", model: "synthetic", kind: "compaction",
      request: new Request("http://127.0.0.1/v1/" + (responses ? "responses" : "chat/completions"), {
        method: "POST", headers: { "content-type": "application/json" }, body,
      }),
    }
    const guard = createHttpGuard(new PolicyEngine(defaultConfig()), { record: () => {} })
    const before = process.memoryUsage()
    const start = performance.now()
    await guard(e)
    const elapsed = performance.now() - start
    const after = process.memoryUsage()
    console.log("AEGIS_MIXED_COMPACTION_METRIC " + JSON.stringify({
      route: responses ? "responses" : "chat-completions", input_bytes: TARGET_BYTES,
      elapsed_ms: Number(elapsed.toFixed(2)), rss_delta_bytes: after.rss - before.rss,
      heap_delta_bytes: after.heapUsed - before.heapUsed,
      blocked: Boolean(e.response),
    }))
    expect(e.response).toBeUndefined()
    const output = await e.request.text()
    expect(output).not.toContain(CANARY)
    expect(output).not.toContain(OPAQUE)
    expect(output).toContain(PUBLIC)
    const parsed = JSON.parse(output)
    const resultItems = responses ? parsed.input : parsed.messages
    expect(resultItems.length).toBe(items.length)
    expect(resultItems[0].content).toBe(messages[0].content)
    expect(resultItems[1].content).toBe(messages[1].content)
    expect(resultItems[2].content).toBe(messages[2].content)
    expect(resultItems[48].content).toBe(padding.content)
    expect(Number(e.request.headers.get("content-length"))).toBe(encoder.encode(output).byteLength)
  }, 15_000)
}
