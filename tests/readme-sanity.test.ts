import { test, expect } from "bun:test"
import { readFile } from "node:fs/promises"

test("README contains required sections", async () => {
  const readme = await readFile("README.md", "utf8")
  expect(readme).toContain("## Installation")
  expect(readme).toContain("## Configuration")
  expect(readme).toContain("## Protected Boundaries")
  expect(readme).toContain("## Unverified / Out-of-Scope Boundaries")
  expect(readme).toContain("## Safety Notes")
})
