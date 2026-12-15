import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import AegisPlugin from "./plugin.ts"

test("registers hooks and redacts Tool results before the hook returns", async () => {
  const toolHooks = new Map<string, (event: any) => void>()
  const sessionHooks = new Map<string, (event: any) => void>()
  await AegisPlugin.setup({
    tool: { hook: async (name: string, callback: (event: any) => void) => toolHooks.set(name, callback) },
    session: { hook: async (name: string, callback: (event: any) => void) => sessionHooks.set(name, callback) },
  } as any)

  const executeAfter = toolHooks.get("execute.after")
  expect(executeAfter).toBeDefined()
  const event = {
    status: "completed",
    result: { content: [{ type: "text", text: "synthetic@example.invalid" }] },
  }
  executeAfter!(event)
  expect(JSON.stringify(event.result)).not.toContain("synthetic@example.invalid")

  const httpRequest = sessionHooks.get("http.request")
  expect(httpRequest).toBeDefined()
  const requestEvent = {
    request: new Request("http://127.0.0.1/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "aegis-mock", messages: [{ content: "synthetic@example.invalid" }] }),
    }),
  }
  await httpRequest!(requestEvent)
  expect(requestEvent.response).toBeUndefined()
  expect(await requestEvent.request.clone().text()).not.toContain("synthetic@example.invalid")

  const oversizedEvent = {
    request: new Request("http://127.0.0.1/v1/chat/completions", {
      method: "POST",
      body: "x".repeat(300 * 1024),
    }),
  }
  await httpRequest!(oversizedEvent)
  expect(oversizedEvent.response?.status).toBe(400)

  const wsSend = sessionHooks.get("experimental.ws.send")
  const frame = { frame: JSON.stringify({ type: "response.create", input: "synthetic@example.invalid" }) }
  wsSend!(frame)
  expect(frame.frame).not.toContain("synthetic@example.invalid")
})

test("records only hook names and decisions to the isolated evidence file", async () => {
  const root = await mkdtemp(join(tmpdir(), "aegis-evidence-"))
  const evidencePath = join(root, "evidence.jsonl")
  const previous = process.env.AEGIS_EVIDENCE_PATH
  process.env.AEGIS_EVIDENCE_PATH = evidencePath
  const toolHooks = new Map<string, (event: any) => void>()
  const sessionHooks = new Map<string, (event: any) => void>()
  try {
    await AegisPlugin.setup({
      tool: { hook: async (name: string, callback: (event: any) => void) => toolHooks.set(name, callback) },
      session: { hook: async (name: string, callback: (event: any) => void) => sessionHooks.set(name, callback) },
    } as any)
    await toolHooks.get("execute.after")!({
      status: "completed",
      result: { content: [{ type: "text", text: "synthetic@example.invalid" }] },
    })
    await sessionHooks.get("http.request")!({
      request: new Request("http://127.0.0.1/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ messages: [{ role: "user", content: "normal public fixture" }] }),
      }),
    })
    const evidence = await readFile(evidencePath, "utf8")
    expect(evidence).toContain('"hook":"plugin","decision":"plugin_loaded"')
    expect(evidence).toContain('"hook":"tool.execute.after","decision":"redacted"')
    expect(evidence).toContain('"hook":"session.http.request","decision":"clean"')
    expect(evidence).not.toContain("synthetic@example.invalid")
  } finally {
    if (previous === undefined) delete process.env.AEGIS_EVIDENCE_PATH
    else process.env.AEGIS_EVIDENCE_PATH = previous
    await rm(root, { recursive: true })
  }
})
