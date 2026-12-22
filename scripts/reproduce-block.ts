// Replay inspection of one file. Prints fixed codes and numbers, never content.
import { readFileSync } from "node:fs"
import { loadConfig } from "../src/config/schema"
import { PolicyEngine } from "../src/policies/engine"
import { readExternalConfig, resolveAuditConfiguration } from "../src/server"

const USAGE = "usage: bun scripts/reproduce-block.ts <file> [--config <json>]"

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

const [file, flag, configPath, ...rest] = process.argv.slice(2)
if (!file || rest.length || (flag !== undefined && (flag !== "--config" || !configPath))) fail(USAGE)

// Same source order as the plugin: options (--config), then AEGIS_CONFIG_PATH.
let config: ReturnType<typeof loadConfig>["config"]
try {
  const options: unknown = configPath ? JSON.parse(readFileSync(configPath, "utf8")) : undefined
  // An explicit options file must actually contain a configuration.
  if (configPath && options == null) fail("cannot load config")
  const selected = resolveAuditConfiguration(options,
    configPath ? { kind: "unset" } : readExternalConfig())
  if (selected.state === "invalid") fail("cannot load config")
  const loaded = loadConfig(selected.input ?? {})
  if (loaded.restricted) fail("cannot load config")
  config = loaded.config
} catch {
  fail("cannot load config")
}

let content: string
try {
  content = readFileSync(file, "utf8")
} catch {
  fail("cannot read file")
}

try {
  // Inspect the current file as a single read result string, not an HTTP body.
  const result = new PolicyEngine(config).evaluateValue(content, { boundary: "tool", sourceId: "read" })
  const output = [`decision=${result.decision}`]
  if (result.inspectionObservation?.status === "not_inspected") output.push("inspection=not_inspected")
  // Only fixed codes are printed; free-form reasons could quote the input.
  if (result.reason && /^[A-Z0-9_]+$/.test(result.reason)) output.push(`reason=${result.reason}`)
  if (result.parserDiagnostic) {
    output.push(`stage=${result.parserDiagnostic.stage}`, `offset=${result.parserDiagnostic.offset}`)
  }
  console.log(output.join(" "))
} catch {
  fail("cannot inspect file")
}
