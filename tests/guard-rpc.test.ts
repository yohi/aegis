import { expect, test } from "bun:test"
import { GuardRpc } from "../src/guard-rpc"

test("RPC accepts only the safe Guard Event contract", () => {
  const schema = GuardRpc.events.guard.schema as {
    properties: Record<string, unknown>
    additionalProperties: boolean
    required: readonly string[]
  }
  expect(schema.additionalProperties).toBe(false)
  expect(schema.required).toContain("decision")
  expect(schema.required).toContain("action")
  expect(schema.properties).not.toHaveProperty("prompt")
  expect(schema.properties).not.toHaveProperty("payload")
  expect(schema.properties).not.toHaveProperty("url")
  expect(schema.properties.findings).toMatchObject({ minimum: 0, maximum: 1_000_000 })
  expect(schema.properties.observedBytes).toMatchObject({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
  expect(schema.properties.limitBytes).toMatchObject({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
})
