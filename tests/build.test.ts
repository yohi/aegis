import { test, expect } from "bun:test"
import { Inspection, Decision, Boundary } from "../src/types"

test("types module exports Decision and Boundary constants", () => {
  expect(Decision.ALLOW).toBe("ALLOW")
  expect(Decision.REDACT).toBe("REDACT")
  expect(Decision.BLOCK).toBe("BLOCK")
  expect(Boundary.TOOL).toBe("tool")
  expect(Boundary.HTTP).toBe("http")
})

test("Inspection type works as a runtime guard", () => {
  const i: Inspection<string> = { decision: Decision.ALLOW, value: "ok", findings: 0, boundary: Boundary.HTTP }
  expect(i.decision).toBe("ALLOW")
})
