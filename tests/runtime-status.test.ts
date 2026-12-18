import { expect, test } from "bun:test"
import AegisPlugin from "../src/server"

test("runtime status remains unavailable when the native RPC audience is unverified", async () => {
  let registrations = 0
  await AegisPlugin.setup({
    options: {},
    tool: { hook: async () => {} },
    session: { hook: async () => {} },
    rpc: {
      register: async () => {
        registrations += 1
        return { events: { emit: async () => {} } }
      },
    },
  } as any)
  expect(registrations).toBe(0)
})
