import { PolicyEngine } from "../src/policies/engine.ts"
import { defaultConfig } from "../src/config/schema.ts"
import { createToolGuard } from "../src/hooks/tool.ts"
import { createHttpGuard } from "../src/hooks/http.ts"

type ToolExecuteAfterEvent = {
  status: "completed" | "error"
  tool: string
  sessionID?: string
  agent?: string
  result?: { output?: unknown; content?: unknown; metadata?: unknown }
  error?: { message?: string; details?: unknown }
}

const config = defaultConfig()
const engine = new PolicyEngine(config)
const httpGuard = createHttpGuard(engine, { record: () => {} })

function makeAudit() {
  const decisions: string[] = []
  return {
    record: (entry: Record<string, unknown>) => {
      if (typeof entry.decision === "string") decisions.push(entry.decision)
    },
    lastDecision: () => decisions.at(-1),
  }
}
const toolGuard = createToolGuard(engine, { record: () => {} })

const BLOCKED_BODY = "[AEGIS BLOCKED: inspection failed]"

function makeHttpEvent(body: string): { sessionID: string; agent: string; model: string; kind: "primary"; request: Request; response?: Response } {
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
    status: "completed" as const,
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

const CANARY = "AEGIS_FAKE_PASSWORD_000000"
const PUBLIC_MARKER = "AEGIS_PUBLIC_STATUS_7F31"

const smallJson = JSON.stringify({ messages: [{ role: "user", content: `hello world ${PUBLIC_MARKER}` }] })
const mediumJson = JSON.stringify({
  messages: Array.from({ length: 50 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "assistant",
    content: `message ${i} password=AEGIS_FAKE_PASSWORD_${i.toString().padStart(6, "0")} ${PUBLIC_MARKER}`,
  })),
})
// Separate input and inspection-work budgets. Use a representative large
// synthetic conversation, not an artificially unbroken token string.
const largeJson = JSON.stringify({
  messages: [{ role: "user", content: `hello world ${PUBLIC_MARKER} ` + "Synthetic project context. ".repeat(20000) }],
})
const oversizeJson = JSON.stringify({
  messages: [{ role: "user", content: "x".repeat(config.limits.maxBytes + 1) }],
})

// Generate a synthetic object whose depth exceeds the configured maxDepth.
// Root is depth 0; each nested "a" key increases depth by 1.
const maxDepth = config.limits.maxDepth
const targetDepth = maxDepth + 5
let deepObj: unknown = null
for (let i = 0; i < targetDepth; i++) deepObj = { a: deepObj }
const deepJson = JSON.stringify(deepObj)

console.log(`Aegis product benchmark — synthetic payloads only`)
console.log(`Bun ${Bun.version}, engine defaultConfig, maxDepth=${maxDepth}, iterations scaled per payload`)

function assertEqual<T>(actual: T, expected: T, label: string) {
  if (actual !== expected) {
    console.error(`benchmark precondition failed: ${label} expected ${expected}, got ${actual}`)
    process.exit(1)
  }
}

async function assertBodyContains(event: { request: Request }, substring: string, expected: boolean, label: string) {
  const body = await event.request.clone().text()
  const has = body.includes(substring)
  if (has !== expected) {
    console.error(`benchmark precondition failed: ${label} ${expected ? "should contain" : "should not contain"} ${substring}`)
    process.exit(1)
  }
}

async function assertHttpDecision(body: string, expectedDecision: "allow" | "redact" | "block", canary?: string, marker?: string) {
  const audit = makeAudit()
  const guard = createHttpGuard(engine, audit)
  const event = makeHttpEvent(body)
  await guard(event)
  const lastDecision = audit.lastDecision()?.toLowerCase()
  const actual = event.response ? "block" : lastDecision === "allow" ? "allow" : "redact"
  assertEqual(actual, expectedDecision, `HTTP decision for ${body.slice(0, 40)}`)
  if (expectedDecision === "block") {
    assertEqual(event.response?.status, 400, "HTTP BLOCK status")
    await assertBodyContains(event, BLOCKED_BODY, true, "HTTP BLOCK body replacement")
  } else if (expectedDecision === "redact") {
    assertEqual(event.response, undefined, "HTTP REDACT must not set response")
    if (canary) await assertBodyContains(event, canary, false, "HTTP REDACT canary removed")
    if (marker) await assertBodyContains(event, marker, true, "HTTP REDACT marker preserved")
  } else {
    assertEqual(event.response, undefined, "HTTP ALLOW must not set response")
    if (marker) await assertBodyContains(event, marker, true, "HTTP ALLOW marker preserved")
  }
}

function assertToolDecision(surface: unknown, expectedDecision: "allow" | "redact" | "block") {
  const audit = makeAudit()
  const guard = createToolGuard(engine, audit)
  const event = makeToolEvent(surface)
  guard(event)
  const actual = audit.lastDecision()?.toLowerCase()
  assertEqual(actual, expectedDecision, `Tool decision for ${JSON.stringify(surface).slice(0, 40)}`)
}

function assertToolErrorDecision(errorEvent: { tool: string; status: "error"; error: { message: string; details?: unknown } }, expectedDecision: "allow" | "redact" | "block") {
  const audit = makeAudit()
  const guard = createToolGuard(engine, audit)
  guard(errorEvent as unknown as ToolExecuteAfterEvent)
  const actual = audit.lastDecision()?.toLowerCase()
  assertEqual(actual, expectedDecision, `Tool error decision for ${JSON.stringify(errorEvent).slice(0, 40)}`)
}

// Pre-benchmark decision checks (not measured).
await assertHttpDecision(smallJson, "allow", undefined, PUBLIC_MARKER)
await assertHttpDecision(mediumJson, "redact", CANARY, PUBLIC_MARKER)
await assertHttpDecision(largeJson, "allow", undefined, PUBLIC_MARKER)
await assertHttpDecision(oversizeJson, "block")
await assertHttpDecision(deepJson, "block")
assertToolDecision({ output: { ok: true }, content: [], metadata: {} }, "allow")
assertToolDecision({ output: mediumJson, content: [], metadata: {} }, "redact")
assertToolErrorDecision({
  tool: "read_fixture",
  status: "error" as const,
  error: { message: "failed: password=AEGIS_FAKE_PASSWORD_000001" },
}, "redact")
console.log("pre-benchmark decision checks: OK")

await measureAsync("http_small_allow", async () => {
  await httpGuard(makeHttpEvent(smallJson))
}, 1000)

await measureAsync("http_medium_redact", async () => {
  await httpGuard(makeHttpEvent(mediumJson))
}, 500)

await measureAsync("http_large_allow", async () => {
  await httpGuard(makeHttpEvent(largeJson))
}, 20)

await measureAsync("http_oversize_block", async () => {
  await httpGuard(makeHttpEvent(oversizeJson))
}, 10)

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
