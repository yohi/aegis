import { expect, test } from "bun:test"
import { GuardRpc } from "../src/guard-rpc"

test("RPC accepts only the safe Guard Event contract", () => {
  const schema = GuardRpc.events.guard.schema as {
    properties: Record<string, unknown>
    additionalProperties: boolean
    required: readonly string[]
  }
  expect(schema.additionalProperties).toBe(false)
  expect(schema.required).toContain("applicationStatus")
  expect(schema.required).toContain("inspectionStatus")
  expect(schema.properties).toHaveProperty("decision")
  expect(schema.properties).toHaveProperty("action")
  expect(schema.properties).not.toHaveProperty("prompt")
  expect(schema.properties).not.toHaveProperty("payload")
  expect(schema.properties).not.toHaveProperty("url")
  expect(schema.properties.findings).toMatchObject({ minimum: 0, maximum: 1_000_000 })
  expect(schema.properties.observedBytes).toMatchObject({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
  expect(schema.properties.limitBytes).toMatchObject({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
})

test("RPC schema encodes failed and unknown application states without success actions", () => {
  const schema = GuardRpc.events.guard.schema as {
    allOf?: readonly Record<string, any>[]
  }
  const conditions = JSON.stringify(schema.allOf)
  expect(conditions).toContain('"failed"')
  expect(conditions).toContain('"unknown"')
  expect(conditions).toContain('"FINAL_STATE_UNVERIFIED"')
  expect(conditions).toContain('"BLOCK_APPLY_FAILED"')
  expect(conditions).toContain('"not":{"required":["action"]}')
})

test("RPC schema allows the audit-failure reason in the top-level enum and fallback constraints", () => {
  const schema = GuardRpc.events.guard.schema as {
    properties: Record<string, { enum?: readonly string[] }>
    allOf?: readonly Record<string, any>[]
  }
  const conditions = JSON.stringify(schema.allOf)
  expect(schema.properties.applicationReason.enum).toContain("AUDIT_WRITE_FAILED")
  expect(conditions).toContain('"AUDIT_WRITE_FAILED"')
  expect(conditions).toContain('"fallback_applied"')
})

test("RPC exposes no query or mutation methods without native caller authorization", () => {
  expect(Object.keys(GuardRpc.methods)).toEqual([])
})
