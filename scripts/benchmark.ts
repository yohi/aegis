import { PolicyEngine } from "../src/policies/engine.ts"
import { defaultConfig } from "../src/config/schema.ts"
import { createToolGuard } from "../src/hooks/tool.ts"
import { createHttpGuard } from "../src/hooks/http.ts"
import type { ToolExecuteAfterEvent } from "@opencode/plugin"

const config = defaultConfig()
const engine = new PolicyEngine(config)
const toolGuard = createToolGuard(engine, { record: () => {} })
const httpGuard = createHttpGuard(engine, { record: () => {} })

function makeHttpEvent(body: string) {
  return {
    sessionID: "bench",
    agent: "bench-agent",
    model: "bench-model",
    kind: "primary" as const,
    request: new Request("http://127.0.0.1/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }),
  }
}

function makeToolEvent(surface: unknown): ToolExecuteAfterEvent {
  return {
    tool: "read_fixture",
    status: "success" as const,
    result: surface,
  } as unknown as ToolExecuteAfterEvent
}

function measureSync(name: string, fn: () => void, iterations: number) {
  const memBefore = process.memoryUsage?.().heapUsed ?? 0
  const start = performance.now()
  for (let i = 0; i < iterations; i++) fn()
  const elapsed = performance.now() - start
  const memAfter = process.memoryUsage?.().heapUsed ?? 0
  const memDeltaMiB = memAfter > memBefore ? ((memAfter - memBefore) / 1024 / 1024).toFixed(2) : "n/a"
  console.log(`${name}: iterations=${iterations} total_ms=${elapsed.toFixed(1)} per_op_ms=${(elapsed / iterations).toFixed(3)} mem_delta_mib=${memDeltaMiB}`)
}

async function measureAsync(name: string, fn: () => Promise<void>, iterations: number) {
  const memBefore = process.memoryUsage?.().heapUsed ?? 0
  const start = performance.now()
  for (let i = 0; i < iterations; i++) await fn()
  const elapsed = performance.now() - start
  const memAfter = process.memoryUsage?.().heapUsed ?? 0
  const memDeltaMiB = memAfter > memBefore ? ((memAfter - memBefore) / 1024 / 1024).toFixed(2) : "n/a"
  console.log(`${name}: iterations=${iterations} total_ms=${elapsed.toFixed(1)} per_op_ms=${(elapsed / iterations).toFixed(3)} mem_delta_mib=${memDeltaMiB}`)
}

const smallJson = JSON.stringify({ messages: [{ role: "user", content: "hello world" }] })
const mediumJson = JSON.stringify({
  messages: Array.from({ length: 50 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "assistant",
    content: `message ${i} password=AEGIS_FAKE_PASSWORD_${i.toString().padStart(6, "0")}`,
  })),
})
const largeJson = JSON.stringify({
  messages: [{ role: "user", content: "x".repeat(200 * 1024) }],
})
const oversizeJson = JSON.stringify({
  messages: [{ role: "user", content: "x".repeat(300 * 1024) }],
})
const deepJson = JSON.stringify(JSON.parse(`{"a":${"{\"a\":".repeat(60)}{}}${"}".repeat(60)}`))

console.log("Aegis product benchmark — synthetic payloads only")
console.log(`Bun ${Bun.version}, engine defaultConfig, iterations scaled per payload`)

await measureAsync("http_small_allow", async () => {
  await httpGuard(makeHttpEvent(smallJson))
}, 1000)

await measureAsync("http_medium_redact", async () => {
  await httpGuard(makeHttpEvent(mediumJson))
}, 500)

await measureAsync("http_large_allow", async () => {
  await httpGuard(makeHttpEvent(largeJson))
}, 100)

await measureAsync("http_oversize_block", async () => {
  await httpGuard(makeHttpEvent(oversizeJson))
}, 100)

await measureAsync("http_deep_block", async () => {
  await httpGuard(makeHttpEvent(deepJson))
}, 100)

measureSync("tool_small_allow", () => {
  toolGuard(makeToolEvent({ output: { ok: true }, content: [], metadata: {} }))
}, 10000)

measureSync("tool_medium_redact", () => {
  toolGuard(makeToolEvent({ output: mediumJson, content: [], metadata: {} }))
}, 5000)

measureSync("tool_error_redact", () => {
  toolGuard({
    tool: "read_fixture",
    status: "error" as const,
    error: { message: "failed: password=AEGIS_FAKE_PASSWORD_000001" },
  } as unknown as ToolExecuteAfterEvent)
}, 5000)

console.log("benchmark complete")
