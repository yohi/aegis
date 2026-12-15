import { readFile } from "node:fs/promises"
import { inspectPayload } from "./guard.ts"

const fixtureRoot = new URL("./fixtures/", import.meta.url)
const expected = new Map([
  ["sample.json", ["redacted", 2]],
  ["sample.jsonl", ["redacted", 1]],
  ["query-result.sql", ["redacted", 2]],
  ["export.csv", ["redacted", 4]],
  ["shell-output.txt", ["redacted", 1]],
  ["mcp-result.json", ["redacted", 1]],
] as const)

for (const [name, [status, findings]] of expected) {
  const input = await readFile(new URL(name, fixtureRoot), "utf8")
  const result = inspectPayload(input)
  if (result.status !== status || result.findings !== findings) {
    throw new Error(`${name}: expected status=${status} findings=${findings}; got status=${result.status} findings=${result.findings}`)
  }
  if (result.value.includes("AEGIS_FAKE_") || result.value.includes("synthetic@example.invalid")) {
    throw new Error(`${name}: synthetic canary remains after inspection`)
  }
  console.log(`${name}: ${result.status}; findings=${result.findings}; canaries=absent`)
}
