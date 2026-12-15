import { readFile } from "node:fs/promises"
import { inspectPayload } from "./guard.ts"

const sample = await readFile(new URL("./fixtures/shell-output.txt", import.meta.url), "utf8")
const iterations = 10_000
const bytes = new TextEncoder().encode(sample).byteLength * iterations
const start = performance.now()
for (let i = 0; i < iterations; i++) inspectPayload(sample)
const elapsedMs = performance.now() - start
console.log(`iterations=${iterations} input_bytes=${bytes} elapsed_ms=${elapsedMs.toFixed(1)} throughput_mib_s=${(bytes / 1024 / 1024 / elapsedMs * 1000).toFixed(1)}`)
