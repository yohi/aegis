// Replay inspection of one file. Prints fixed codes and numbers, never content.
import { readFileSync } from "node:fs"
import { defaultConfig, loadConfig } from "../src/config/schema"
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
let config = defaultConfig()
try {
  if (configPath) {
    config = loadConfig(JSON.parse(readFileSync(configPath, "utf8"))).config
  } else if (process.env.AEGIS_CONFIG_PATH) {
    const external = readExternalConfig()
    if (external.kind !== "loaded") fail("cannot load config")
    config = loadConfig(resolveAuditConfiguration(undefined, external).input).config
  }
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
  const result = new PolicyEngine(config).evaluate(content, {})
  const output = [`decision=${result.decision}`]
  // Only fixed codes are printed; free-form reasons could quote the input.
  if (result.reason && /^[A-Z0-9_]+$/.test(result.reason)) output.push(`reason=${result.reason}`)
  if (result.parserDiagnostic) {
    output.push(`stage=${result.parserDiagnostic.stage}`, `offset=${result.parserDiagnostic.offset}`)
  }
  console.log(output.join(" "))
} catch {
  fail("cannot inspect file")
}
