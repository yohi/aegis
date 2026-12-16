import { describe, expect, test } from "bun:test"
import AegisPlugin from "../src/server"
import { defaultConfig } from "../src/config/schema"
import { PolicyEngine } from "../src/policies/engine"

describe("native plugin entrypoint", () => {
  test("registers tool and http hooks", async () => {
    const toolHooks = new Map<string, (event: unknown) => void>()
    const sessionHooks = new Map<string, (event: unknown) => void>()
    let rpcID: string | undefined
    const ctx = {
      options: {},
      tool: { hook: async (name: string, callback: (event: unknown) => void) => toolHooks.set(name, callback) },
      session: { hook: async (name: string, callback: (event: unknown) => void) => sessionHooks.set(name, callback) },
      rpc: {
        register: async (definition: { id: string }) => {
          rpcID = definition.id
          return { events: { emit: async () => {} } }
        },
      },
    }
    await AegisPlugin.setup(ctx as any)
    expect(toolHooks.has("execute.after")).toBe(true)
    expect(sessionHooks.has("http.request")).toBe(true)
    expect(rpcID).toBe("aegis.guard")
  })

  test("publishes the safe event over RPC without forwarding the original tool content", async () => {
    const originalError = console.error
    const toolHooks = new Map<string, (event: unknown) => void | Promise<void>>()
    const rpcEvents: Array<{ name: string; data: unknown }> = []
    const stderr: string[] = []
    console.error = (...values: unknown[]) => { stderr.push(values.join(" ")) }
    try {
      await AegisPlugin.setup({
        options: {},
        tool: { hook: async (name: string, callback: (event: unknown) => void | Promise<void>) => toolHooks.set(name, callback) },
        session: { hook: async () => {} },
        rpc: {
          register: async () => ({
            events: {
              emit: async (name: string, data: unknown) => { rpcEvents.push({ name, data }) },
            },
          }),
        },
      } as any)
      const canary = "AEGIS_FAKE_RPC_CANARY_123"
      await toolHooks.get("execute.after")?.({
        status: "completed",
        tool: "read_file",
        sessionID: "ses_0123456789abcdef",
        agent: "build",
        result: { output: { password: canary }, content: [], metadata: {} },
      })
      await toolHooks.get("execute.after")?.({
        status: "completed",
        tool: "read_file",
        sessionID: "ses_0123456789abcdef",
        agent: "build",
        result: { output: { password: "AEGIS_FAKE_RPC_CANARY_456" }, content: [], metadata: {} },
      })
      expect(rpcEvents).toHaveLength(1)
      expect(rpcEvents[0]?.name).toBe("guard")
      expect(JSON.stringify(rpcEvents[0]?.data)).not.toContain(canary)
      expect(stderr.join(" ")).toContain("Applied Action: redact")
      expect(stderr.join(" ")).not.toContain(canary)
      expect(rpcEvents[0]?.data).toMatchObject({
        boundary: "tool",
        decision: "REDACT",
        action: "redact",
        sessionID: "ses_0123456789abcdef",
        tool: "read_file",
      })
    } finally {
      console.error = originalError
    }
  })

  test("deduplicates same-session HTTP events despite changed canary, findings, and bytes", async () => {
    const originalError = console.error
    const sessionHooks = new Map<string, (event: any) => void | Promise<void>>()
    const rpcEvents: Array<{ name: string; data: any }> = []
    console.error = () => {}
    try {
      await AegisPlugin.setup({
        options: {},
        tool: { hook: async () => {} },
        session: {
          hook: async (name: string, callback: (event: any) => void | Promise<void>) =>
            sessionHooks.set(name, callback),
        },
        rpc: {
          register: async () => ({
            events: {
              emit: async (name: string, data: unknown) => { rpcEvents.push({ name, data }) },
            },
          }),
        },
      } as any)
      const hook = sessionHooks.get("http.request")
      const firstBody = '{"password":"AEGIS_FAKE_HTTP_DEDUPE_1"}'
      const secondBody = '{"password":"AEGIS_FAKE_HTTP_DEDUPE_2","token":"AEGIS_FAKE_HTTP_DEDUPE_3"}'
      const engine = new PolicyEngine(defaultConfig())
      const firstResult = engine.evaluate(firstBody, { boundary: "http", format: "json" })
      const secondResult = engine.evaluate(secondBody, { boundary: "http", format: "json" })
      const firstBytes = new TextEncoder().encode(firstBody).byteLength
      const secondBytes = new TextEncoder().encode(secondBody).byteLength
      const makeEvent = (body: string) => ({
        sessionID: "ses_0123456789abcdef",
        agent: "build",
        model: "aegis-mock-model",
        kind: "primary",
        request: new Request("http://127.0.0.1/v1/responses", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        }),
      })

      await hook?.(makeEvent(firstBody))
      await hook?.(makeEvent(secondBody))

      expect(firstResult.decision).toBe("REDACT")
      expect(secondResult.decision).toBe(firstResult.decision)
      expect(firstResult.findings).toHaveLength(1)
      expect(secondResult.findings).toHaveLength(2)
      expect(secondResult.findings[0]?.category).toBe(firstResult.findings[0]?.category)
      expect(secondBytes).toBeGreaterThan(firstBytes)
      expect(rpcEvents).toHaveLength(1)
      expect(rpcEvents[0]?.name).toBe("guard")
      expect(rpcEvents[0]?.data).toMatchObject({
        decision: "REDACT",
        action: "redact",
        findings: 1,
        observedBytes: firstBytes,
      })
      expect(JSON.stringify(rpcEvents)).not.toContain("AEGIS_FAKE_HTTP_DEDUPE_")
    } finally {
      console.error = originalError
    }
  })

  test("keeps RPC delivery independent when stderr diagnostics fail", async () => {
    const originalError = console.error
    const toolHooks = new Map<string, (event: unknown) => void | Promise<void>>()
    const rpcEvents: unknown[] = []
    console.error = () => { throw new Error("synthetic stderr failure") }
    try {
      await AegisPlugin.setup({
        options: {},
        tool: { hook: async (name: string, callback: (event: unknown) => void | Promise<void>) => toolHooks.set(name, callback) },
        session: { hook: async () => {} },
        rpc: {
          register: async () => ({
            events: { emit: async (_name: string, data: unknown) => { rpcEvents.push(data) } },
          }),
        },
      } as any)
      await toolHooks.get("execute.after")?.({
        status: "completed",
        tool: "read_file",
        sessionID: "ses_0123456789abcdef",
        result: { output: { password: "AEGIS_FAKE_STDERR_CANARY" }, content: [], metadata: {} },
      })
    } finally {
      console.error = originalError
    }
    expect(rpcEvents).toHaveLength(1)
    expect(JSON.stringify(rpcEvents)).not.toContain("AEGIS_FAKE_STDERR_CANARY")
  })

  test("retains enforcement hooks when RPC registration fails", async () => {
    const toolHooks = new Map<string, unknown>()
    const sessionHooks = new Map<string, unknown>()
    await AegisPlugin.setup({
      options: {},
      tool: { hook: async (name: string, callback: unknown) => toolHooks.set(name, callback) },
      session: { hook: async (name: string, callback: unknown) => sessionHooks.set(name, callback) },
      rpc: { register: async () => { throw new Error("synthetic RPC registration failure") } },
    } as any)
    expect(toolHooks.has("execute.after")).toBe(true)
    expect(sessionHooks.has("http.request")).toBe(true)
  })

  test("keeps a protected result when RPC event emission fails", async () => {
    const originalError = console.error
    const toolHooks = new Map<string, (event: unknown) => void | Promise<void>>()
    console.error = () => {}
    try {
      await AegisPlugin.setup({
        options: {},
        tool: { hook: async (name: string, callback: (event: unknown) => void | Promise<void>) => toolHooks.set(name, callback) },
        session: { hook: async () => {} },
        rpc: {
          register: async () => ({
            events: { emit: async () => { throw new Error("synthetic RPC emit failure") } },
          }),
        },
      } as any)
      const event = {
        status: "completed",
        tool: "read_file",
        result: { output: { password: "AEGIS_FAKE_RPC_FAILURE_CANARY" }, content: [], metadata: {} },
      }
      await toolHooks.get("execute.after")?.(event)
      expect(JSON.stringify(event.result)).not.toContain("AEGIS_FAKE_RPC_FAILURE_CANARY")
    } finally {
      console.error = originalError
    }
  })

  test("plugin id is aegis", () => {
    expect(AegisPlugin.id).toBe("aegis")
  })

  test("hooks still register on invalid config", async () => {
    const toolHooks = new Map<string, (event: unknown) => void>()
    const sessionHooks = new Map<string, (event: unknown) => void>()
    const ctx = {
      options: { enabled: "yes" },
      tool: { hook: async (name: string, callback: (event: unknown) => void) => toolHooks.set(name, callback) },
      session: { hook: async (name: string, callback: (event: unknown) => void) => sessionHooks.set(name, callback) },
    }
    await AegisPlugin.setup(ctx as any)
    expect(toolHooks.has("execute.after")).toBe(true)
    expect(sessionHooks.has("http.request")).toBe(true)
  })

  test("warns that invalid configuration activates Restricted Mode", async () => {
    const originalError = console.error
    const messages: string[] = []
    console.error = (...values: unknown[]) => messages.push(values.join(" "))
    try {
      await AegisPlugin.setup({
        options: { config: { enabled: "not-a-boolean" } },
        tool: { hook: async () => {} },
        session: { hook: async () => {} },
      } as any)
    } finally {
      console.error = originalError
    }
    expect(messages.join(" ")).toContain("Restricted Mode")
    expect(messages.join(" ")).not.toContain("not-a-boolean")
  })

  test("continues registering fail-closed hooks if the Restricted Mode warning fails", async () => {
    const originalError = console.error
    const toolHooks = new Map<string, unknown>()
    const sessionHooks = new Map<string, unknown>()
    console.error = () => { throw new Error("synthetic logger failure") }
    try {
      await AegisPlugin.setup({
        options: { config: { enabled: "not-a-boolean" } },
        tool: { hook: async (name: string, callback: unknown) => toolHooks.set(name, callback) },
        session: { hook: async (name: string, callback: unknown) => sessionHooks.set(name, callback) },
      } as any)
    } finally {
      console.error = originalError
    }
    expect(toolHooks.has("execute.after")).toBe(true)
    expect(sessionHooks.has("http.request")).toBe(true)
  })
})
