import { readFile } from "node:fs/promises"
import { inspectPayload } from "../src/parsers/format.ts"

// F-007: fixture verification runs against the product parser, not the PoC
// copy. Every fixture must reach a REDACT decision, report at least one
// finding, and leave no synthetic canary in the redacted output. Any failure
// (or a fixture that cannot be read) exits nonzero.

const fixtureRoot = new URL("./fixtures/", import.meta.url)
const expectations = new Map([
  ["sample.json", 1],
  ["sample.jsonl", 1],
  ["query-result.sql", 1],
  ["export.csv", 1],
  ["shell-output.txt", 1],
  ["mcp-result.json", 1],
] as const)

const canaries = ["AEGIS_FAKE_", "synthetic@example.invalid"]
let failures = 0

for (const [name, minFindings] of expectations) {
  const input = await readFile(new URL(name, fixtureRoot), "utf8")
  const result = inspectPayload(input)
  const problems: string[] = []
  if (result.decision !== "REDACT") {
    problems.push(`decision=${result.decision} (expected REDACT)`)
  }
  if (result.findings < minFindings) {
    problems.push(`findings=${result.findings} (expected >= ${minFindings})`)
  }
  if (canaries.some((canary) => result.value.includes(canary))) {
    problems.push("synthetic canary remains after inspection")
  }
  if (problems.length > 0) failures++
  console.log(`${name}: ${problems.length === 0 ? "PASS" : "FAIL"} ${result.decision}; findings=${result.findings}; canaries=absent${problems.length > 0 ? `; ${problems.join("; ")}` : ""}`)
}

if (failures > 0) {
  console.error(`verify:fixtures FAILED (${failures} fixture(s) rejected)`)
  process.exit(1)
}
console.log("verify:fixtures PASS (product parser)")
