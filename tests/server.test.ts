import { describe, expect, test } from "bun:test"
import AegisPlugin from "../src/server"

describe("native plugin entrypoint", () => {
  test("registers tool and http hooks", async () => {
    const toolHooks = new Map<string, (event: unknown) => void>()
    const sessionHooks = new Map<string, (event: unknown) => void>()
    const ctx = {
      options: {},
      tool: { hook: async (name: string, callback: (event: unknown) => void) => toolHooks.set(name, callback) },
      session: { hook: async (name: string, callback: (event: unknown) => void) => sessionHooks.set(name, callback) },
    }
    await AegisPlugin.setup(ctx as any)
    expect(toolHooks.has("execute.after")).toBe(true)
    expect(sessionHooks.has("http.request")).toBe(true)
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
})
