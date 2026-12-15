import { expect, test } from "bun:test"
import { startMockProvider } from "./mock-provider.ts"

test("counts received payload evidence without returning or logging request bodies", async () => {
  const provider = startMockProvider(0)
  try {
    const response = await fetch(`${provider.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "aegis-mock-model",
        messages: [{ role: "tool", content: "AEGIS_FAKE_KEY_123456789 AEGIS_PUBLIC_STATUS_7F31" }],
      }),
    })
    const body = await response.json()
    const evidence = await (await fetch(`${provider.url}/evidence`)).json()

    expect(response.status).toBe(200)
    expect(body.choices[0].message.content).toBe("Mock response.")
    expect(evidence.requests).toBe(1)
    expect(evidence.canaryDetected).toBe(true)
    expect(evidence.nonSensitivePreserved).toBe(true)
    expect(JSON.stringify(evidence)).not.toContain("AEGIS_FAKE_KEY_123456789")
  } finally {
    provider.stop()
  }
})

test("serves OpenAI-compatible server-sent event chunks for streaming requests", async () => {
  const provider = startMockProvider(0)
  try {
    const response = await fetch(`${provider.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "aegis-mock-model", stream: true, messages: [{ role: "user", content: "read" }] }),
    })
    const body = await response.text()
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    expect(body).toContain('"name":"read"')
    expect(body).toContain("[DONE]")
  } finally {
    provider.stop()
  }
})

test("serves OpenAI Responses API requests with streaming function-call events", async () => {
  const provider = startMockProvider(0)
  try {
    const response = await fetch(`${provider.url}/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "aegis-mock-model",
        stream: true,
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "read fixture" }] }],
      }),
    })
    const body = await response.text()

    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    expect(body).toContain('"type":"response.output_item.done"')
    expect(body).toContain('"type":"response.completed"')
    expect(body).toContain('"type":"function_call"')
    expect(provider.evidence().requests).toBe(1)
    expect(provider.evidence().requestPaths["/v1/responses"]).toBe(1)
  } finally {
    provider.stop()
  }
})
