import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import AegisPlugin, { resolveAuditConfiguration } from "../src/server"
import { defaultConfig } from "../src/config/schema"
import { FILE_ACCESS_CONFIG_INVALID_MESSAGE, FILE_ACCESS_DENIED_MESSAGE } from "../src/hooks/file-access"
import { PolicyEngine } from "../src/policies/engine"

describe("native plugin entrypoint", () => {
  test("distinguishes unspecified, disabled, required, and invalid audit configuration", () => {
    const externalUnset = { kind: "unset" } as const

    expect(resolveAuditConfiguration(undefined, externalUnset).state).toBe("unspecified")
    expect(resolveAuditConfiguration({ audit: { enabled: false } }, externalUnset).state).toBe("disabled")
    expect(resolveAuditConfiguration({ audit: { enabled: true, path: "/synthetic/audit.jsonl" } }, externalUnset).state).toBe("required")
    expect(resolveAuditConfiguration({ audit: { enabled: true } }, externalUnset).state).toBe("invalid")
    expect(resolveAuditConfiguration(undefined, { kind: "unreadable" }).state).toBe("invalid")
    expect(resolveAuditConfiguration(undefined, { kind: "loaded", value: { audit: { enabled: true } } }).state).toBe("invalid")
    expect(resolveAuditConfiguration(undefined, { kind: "loaded", value: "{ invalid json" }).state).toBe("invalid")
    expect(resolveAuditConfiguration(undefined, { kind: "loaded", value: "null" }).state).toBe("invalid")
  })

  test("does not let an ignored external source override valid plugin options", () => {
    const selection = resolveAuditConfiguration(
      { audit: { enabled: false } },
      { kind: "loaded", value: { audit: { enabled: true, path: "/synthetic/lower.jsonl" } } },
    )
    const invalidLowerSource = resolveAuditConfiguration(
      { audit: { enabled: false } },
      { kind: "loaded", value: { audit: { enabled: true } } },
    )
    const unreadableLowerSource = resolveAuditConfiguration(
      { audit: { enabled: false } },
      { kind: "unreadable" },
    )

    expect(selection.state).toBe("disabled")
    expect(selection.source).toBe("options")
    expect(invalidLowerSource.state).toBe("disabled")
    expect(unreadableLowerSource.state).toBe("disabled")
  })

  async function preDeny(
    config: unknown,
    run: (
      before: (tool: string, input: unknown) => unknown,
      hooks: string[],
      http: (event: unknown) => unknown,
      after: (event: unknown) => unknown,
    ) => Promise<void>,
    external?: string,
  ) {
    const location = mkdtempSync(join(tmpdir(), "aegis-entry-"))
    const toolHooks = new Map<string, (event: unknown) => unknown>()
    const originalError = console.error
    console.error = () => {}
    const previous = process.env.AEGIS_CONFIG_PATH
    delete process.env.AEGIS_CONFIG_PATH
    const sessionHooks = new Map<string, (event: unknown) => unknown>()
    try {
      if (external !== undefined) {
        process.env.AEGIS_CONFIG_PATH = join(location, "external.json")
        if (external !== "<missing>") writeFileSync(process.env.AEGIS_CONFIG_PATH, external)
      }
      mkdirSync(join(location, "secrets"))
      for (const name of [".env", "app.ts", "secrets/db.yaml"]) writeFileSync(join(location, name), "synthetic\n")
      symlinkSync(join(location, ".env"), join(location, "innocent.txt"))
      await AegisPlugin.setup({
        options: { config },
        location: { directory: location },
        tool: { hook: async (name: string, callback: (event: unknown) => unknown) => toolHooks.set(name, callback) },
        session: { hook: async (name: string, callback: (event: unknown) => unknown) => sessionHooks.set(name, callback) },
      } as any)
      await run(
        (tool, input) => toolHooks.get("execute.before")!({ tool, input, sessionID: "ses_0123456789abcdef" }),
        [...toolHooks.keys(), ...sessionHooks.keys()],
        (event) => sessionHooks.get("http.request")!(event),
        (event) => toolHooks.get("execute.after")!(event),
      )
    } finally {
      console.error = originalError
      if (previous === undefined) delete process.env.AEGIS_CONFIG_PATH
      else process.env.AEGIS_CONFIG_PATH = previous
      rmSync(location, { recursive: true, force: true })
    }
  }

  test("the registered post-execution hook removes protected files from a directory grep", async () => {
    await preDeny({}, async (_before, _hooks, _http, after) => {
      const event = {
        status: "completed",
        tool: "grep",
        sessionID: "ses_0123456789abcdef",
        input: { pattern: "x" },
        result: {
          output: [{ entry: { path: ".env", type: "file" }, line: 1, offset: 0, text: "DB_PASSWORD=hunter2", submatches: [] }],
          content: "Found 1 matches\n.env:\n  Line 1: DB_PASSWORD=hunter2",
          metadata: { matches: 1, truncated: false },
        },
      }
      await after(event)
      expect(JSON.stringify(event.result)).not.toContain("hunter2")
    })
  })

  test("the registered pre-execution hook rejects protected reads and lets ordinary ones run", async () => {
    await preDeny({}, async (before) => {
      await expect(Promise.resolve(before("read", { path: ".env" }))).rejects.toThrow("Aegis blocked this call")
      // Only the plugin's location makes this relative link resolve to the protected file.
      await expect(Promise.resolve(before("read", { path: "innocent.txt" }))).rejects.toThrow("Aegis blocked this call")
      await expect(Promise.resolve(before("read", { path: "app.ts" }))).resolves.toBeUndefined()
    })
  })

  test("the registered hook keeps user deny rules in Restricted Mode", async () => {
    await preDeny({ limits: { maxBytes: -1 }, fileAccess: { deny: ["secrets/**"] } }, async (before) => {
      await expect(Promise.resolve(before("read", { path: "secrets/db.yaml" }))).rejects.toThrow("Aegis blocked this call")
      await expect(Promise.resolve(before("read", { path: "app.ts" }))).resolves.toBeUndefined()
    })
  })

  const unreadable: [string, unknown, string | undefined][] = [
    ["a missing external file", undefined, "<missing>"],
    ["an external file that is not JSON", undefined, '{"fileAccess":{"deny":["secrets/**"]},'],
    ["an external null", undefined, "null"],
    ["an external array", undefined, '[{"fileAccess":{}}]'],
    ["an options string that is not JSON", '{"fileAccess":', undefined],
    ["an options string holding null", "null", undefined],
    ["an options string holding an array", "[]", undefined],
    ["an options number", 7, undefined],
  ]

  // Audit is unavailable or disabled in every one of these states, so the refusal must not depend on it.
  test.each(unreadable)("refuses direct reads after %s (F-047-02)", async (_name, config, external) => {
    await preDeny(config, async (before, hooks) => {
      expect(hooks).toEqual(["execute.before", "execute.after", "http.request"])
      for (const path of ["secrets/db.yaml", "app.ts"]) {
        await expect(Promise.resolve(before("read", { path }))).rejects.toThrow(FILE_ACCESS_CONFIG_INVALID_MESSAGE)
      }
      await expect(Promise.resolve(before("grep", { pattern: "x", path: "app.ts" }))).rejects.toThrow(FILE_ACCESS_CONFIG_INVALID_MESSAGE)
    }, external)
  })

  test("valid plugin options are not affected by a broken lower-priority source (F-047-02)", async () => {
    await preDeny({ fileAccess: { deny: ["secrets/**"] } }, async (before) => {
      await expect(Promise.resolve(before("read", { path: "secrets/db.yaml" }))).rejects.toThrow(FILE_ACCESS_DENIED_MESSAGE)
      await expect(Promise.resolve(before("read", { path: "app.ts" }))).resolves.toBeUndefined()
    }, "{ broken")
  })

  test("an unspecified configuration keeps the ordinary rules (F-047-02)", async () => {
    await preDeny(undefined, async (before) => {
      await expect(Promise.resolve(before("read", { path: "app.ts" }))).resolves.toBeUndefined()
    })
  })

  // The file must hold the object itself; unlike a plugin option, a JSON string inside it is not decoded.
  const wrapped: [string, object][] = [
    ["deny rules", { fileAccess: { deny: ["secrets/**"] } }],
    ["the pre-deny switched off", { fileAccess: { enabled: false } }],
    ["the plugin switched off", { enabled: false }],
  ]

  test.each(wrapped)("treats an external file holding a string of %s as unreadable (F-047-02-R1)", async (_name, inner) => {
    await preDeny(undefined, async (before, hooks, http) => {
      expect(hooks).toEqual(["execute.before", "execute.after", "http.request"])
      await expect(Promise.resolve(before("read", { path: "app.ts" }))).rejects.toThrow(FILE_ACCESS_CONFIG_INVALID_MESSAGE)
      await expect(Promise.resolve(before("grep", { pattern: "x", path: "app.ts" }))).rejects.toThrow(FILE_ACCESS_CONFIG_INVALID_MESSAGE)

      const event: any = {
        request: new Request("http://127.0.0.1/v1/responses", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"prompt":"synthetic"}',
        }),
      }
      await http(event)
      expect(((await event.response?.json()) as { error: { code: string } } | undefined)?.error.code).toBe("AUDIT_WRITE_FAILED")
    }, JSON.stringify(JSON.stringify(inner)))
  })

  const supplied: [string, unknown, string][] = [
    ["a direct external object", undefined, '{"fileAccess":{"deny":["secrets/**"]}}'],
    ["an options object over a wrapped external file", { fileAccess: { deny: ["secrets/**"] } }, '"{}"'],
    ["an options JSON string over a wrapped external file", '{"fileAccess":{"deny":["secrets/**"]}}', '"{}"'],
  ]

  test.each(supplied)("applies the rules of %s (F-047-02-R1)", async (_name, config, external) => {
    await preDeny(config, async (before) => {
      await expect(Promise.resolve(before("read", { path: "secrets/db.yaml" }))).rejects.toThrow(FILE_ACCESS_DENIED_MESSAGE)
      await expect(Promise.resolve(before("read", { path: "app.ts" }))).resolves.toBeUndefined()
    }, external)
  })

  test("registers enforcement hooks without exposing unscoped event RPC", async () => {
    const toolHooks = new Map<string, (event: unknown) => void>()
    const sessionHooks = new Map<string, (event: unknown) => void>()
    let rpcRegistrations = 0
    const ctx = {
      options: {},
      tool: { hook: async (name: string, callback: (event: unknown) => void) => toolHooks.set(name, callback) },
      session: { hook: async (name: string, callback: (event: unknown) => void) => sessionHooks.set(name, callback) },
      rpc: {
        register: async (definition: { id: string }) => {
          rpcRegistrations += 1
          return { events: { emit: async () => {} } }
        },
      },
    }
    await AegisPlugin.setup(ctx as any)
    expect(toolHooks.has("execute.before")).toBe(true)
    expect(toolHooks.has("execute.after")).toBe(true)
    expect(sessionHooks.has("http.request")).toBe(true)
    expect(rpcRegistrations).toBe(0)
  })

  test("blocks HTTP when audit was requested but its configuration is invalid", async () => {
    const sessionHooks = new Map<string, (event: any) => void | Promise<void>>()
    const originalError = console.error
    const diagnostics: string[] = []
    console.error = (...values: unknown[]) => diagnostics.push(values.join(" "))
    try {
      await AegisPlugin.setup({
        options: { config: { audit: { enabled: true } } },
        tool: { hook: async () => {} },
        session: {
          hook: async (name: string, callback: (event: any) => void | Promise<void>) =>
            sessionHooks.set(name, callback),
        },
        rpc: { register: async () => ({ events: { emit: async () => {} } }) },
      } as any)
      const event: any = {
        request: new Request("http://127.0.0.1/v1/responses", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"prompt":"synthetic"}',
        }),
      }

      await sessionHooks.get("http.request")?.(event)

      expect(event.response?.status).toBe(400)
      const response = await event.response!.json() as { error: { code: string } }
      expect(response.error.code).toBe("AUDIT_WRITE_FAILED")
      expect(await event.request.clone().text()).toBe("[AEGIS BLOCKED: inspection failed]")
      expect(diagnostics).toContain("Aegis audit configuration is unavailable; HTTP requests will be blocked.")
      expect(diagnostics.join(" ")).not.toContain("/synthetic")
    } finally {
      console.error = originalError
    }
  })

  test("withholds event-specific stderr and unscoped RPC publication", async () => {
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
      expect(rpcEvents).toHaveLength(0)
      expect(stderr.join(" ")).not.toContain("Applied Action:")
      expect(stderr.join(" ")).not.toContain("Event:")
      expect(stderr.join(" ")).not.toContain(canary)
      expect(rpcEvents).toHaveLength(0)
    } finally {
      console.error = originalError
    }
  })

  test("does not emit HTTP events over the unscoped RPC transport", async () => {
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
      expect(rpcEvents).toHaveLength(0)
      expect(JSON.stringify(rpcEvents)).not.toContain("AEGIS_FAKE_HTTP_DEDUPE_")
    } finally {
      console.error = originalError
    }
  })

  test("does not attempt event-specific output even when stderr fails", async () => {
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
    expect(rpcEvents).toHaveLength(0)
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
    expect(toolHooks.has("execute.before")).toBe(true)
    expect(toolHooks.has("execute.after")).toBe(true)
    expect(sessionHooks.has("http.request")).toBe(true)
  })

  test("keeps a protected result with RPC event publication unavailable", async () => {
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
    expect(toolHooks.has("execute.before")).toBe(true)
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
    expect(messages.join(" ")).toContain("every session of this plugin instance")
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
    expect(toolHooks.has("execute.before")).toBe(true)
    expect(toolHooks.has("execute.after")).toBe(true)
    expect(sessionHooks.has("http.request")).toBe(true)
  })
})
