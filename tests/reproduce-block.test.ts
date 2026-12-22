import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PolicyEngine } from "../src/policies/engine"
import { loadConfig } from "../src/config/schema"
import { createToolGuard } from "../src/hooks/tool"

const script = join(import.meta.dir, "..", "scripts", "reproduce-block.ts")
const dir = mkdtempSync(join(tmpdir(), "aegis-reproduce-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function fixture(name: string, content: string): string {
  const path = join(dir, name)
  writeFileSync(path, content)
  return path
}

function run(...args: string[]) {
  return runWith("", ...args)
}

// An explicit value keeps the developer's own AEGIS_CONFIG_PATH out of the tests.
function runWith(externalConfig: string, ...args: string[]) {
  const env = { ...process.env, AEGIS_CONFIG_PATH: externalConfig }
  const result = Bun.spawnSync([process.execPath, script, ...args], { env })
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
}

function inspectReadString(content: string, config: unknown = {}) {
  const records: Record<string, unknown>[] = []
  const guard = createToolGuard(new PolicyEngine(loadConfig(config).config), {
    record: (entry) => { records.push({ ...entry }) },
  })
  guard({
    tool: "read",
    status: "completed",
    result: { output: content },
  })
  expect(records).toHaveLength(1)
  return records[0]!
}

describe("reproduce-block", () => {
  const broken = fixture("broken.txt", 'note {"k": tru}')

  test("prints only the decision, reason, stage and offset", () => {
    const result = run(broken)
    expect(result.stdout).toBe("decision=BLOCK reason=NESTED_JSON_PARSE_FAILED stage=strict_parse offset=5\n")
    expect(result.stderr).toBe("")
    expect(result.code).toBe(0)
  })

  test("prints ALLOW for a clean file", () => {
    const result = run(fixture("clean.txt", "plain words"))
    expect(result.stdout).toBe("decision=ALLOW\n")
    expect(result.code).toBe(0)
  })

  test("applies the options given with --config", () => {
    const config = fixture("options.json", "{}")
    expect(run(broken, "--config", config).stdout).toContain("offset=5")
  })

  test("reports a missing file without naming it", () => {
    const result = run(join(dir, "SENTINEL-missing"))
    expect(result.stderr).toBe("cannot read file\n")
    expect(result.stdout).toBe("")
    expect(result.code).toBe(1)
  })

  test("reports an unusable config without echoing it", () => {
    for (const config of [fixture("bad.json", "SENTINEL {"), join(dir, "absent.json")]) {
      const result = run(broken, "--config", config)
      expect(result.stderr).toBe("cannot load config\n")
      expect(result.stdout).toBe("")
      expect(result.code).toBe(1)
    }
  })

  test("honors AEGIS_CONFIG_PATH like the plugin does", () => {
    const external = fixture("external.json", JSON.stringify({ enabled: false }))
    expect(runWith(external, broken).stdout).toBe("decision=ALLOW inspection=not_inspected\n")
  })

  test("lets --config take precedence over AEGIS_CONFIG_PATH", () => {
    const external = fixture("external.json", JSON.stringify({ enabled: false }))
    const options = fixture("options.json", "{}")
    expect(runWith(external, broken, "--config", options).stdout).toContain("decision=BLOCK")
  })

  test("reports an unusable AEGIS_CONFIG_PATH instead of using default rules", () => {
    const result = runWith(join(dir, "SENTINEL-absent.json"), broken)
    expect(result.stderr).toBe("cannot load config\n")
    expect(result.stdout).toBe("")
    expect(result.code).toBe(1)
  })

  test("classifies whole malformed JSON as a read string leaf", () => {
    const content = '{ "k": tru }'
    const result = run(fixture("whole.json", content))
    expect(inspectReadString(content)).toMatchObject({
      decision: "BLOCK", reason: "NESTED_JSON_PARSE_FAILED", parserStage: "strict_parse", parserOffset: 0,
    })
    expect(result.stdout).toBe("decision=BLOCK reason=NESTED_JSON_PARSE_FAILED stage=strict_parse offset=0\n")
  })

  test("classifies malformed JSONL as a read string leaf", () => {
    const content = '{"k":1}\n{"k":tru}'
    const result = run(fixture("whole.jsonl", content))
    expect(inspectReadString(content)).toMatchObject({
      decision: "BLOCK", reason: "NESTED_JSONL_PARSE_FAILED", parserStage: "strict_parse", parserOffset: 8,
    })
    expect(result.stdout).toBe("decision=BLOCK reason=NESTED_JSONL_PARSE_FAILED stage=strict_parse offset=8\n")
  })

  test("does not discard duplicate JSON keys", () => {
    const content = '{"k":1,"k":2}'
    const result = run(fixture("duplicate.json", content))
    expect(inspectReadString(content)).toMatchObject({
      decision: "BLOCK", reason: "NESTED_JSON_PARSE_FAILED", parserFailure: "duplicate_keys", parserOffset: 0,
    })
    expect(result.stdout).toBe("decision=BLOCK reason=NESTED_JSON_PARSE_FAILED stage=strict_parse offset=0\n")
  })

  test("uses the read source configuration", () => {
    const options = { sensitiveSources: { read: { type: "json", sensitiveFields: ["projectLabel"] } } }
    const config = fixture("source.json", JSON.stringify(options))
    const content = '{"projectLabel":"synthetic"}'
    const file = fixture("source.txt", content)
    expect(inspectReadString(content, options)).toMatchObject({ decision: "REDACT" })
    expect(run(file, "--config", config).stdout).toBe("decision=REDACT\n")
  })

  test("uses the structured tool work budget", () => {
    const options = { limits: { maxBytes: 32, maxWorkBytes: 256 } }
    const config = fixture("budget.json", JSON.stringify(options))
    const content = "a".repeat(24)
    const file = fixture("budget.txt", content)
    expect(inspectReadString(content, options)).toMatchObject({ decision: "BLOCK", reason: "WORK_BUDGET_LIMIT" })
    expect(run(file, "--config", config).stdout).toBe("decision=BLOCK reason=WORK_BUDGET_LIMIT\n")
  })

  test("rejects an invalid selected configuration instead of claiming reproduction", () => {
    const config = fixture("invalid.json", '{"failure":{"defaultDecision":"ALLOW"}}')
    const result = run(broken, "--config", config)
    expect(result.code).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).toBe("cannot load config\n")
  })

  test("prints usage without arguments", () => {
    const result = run()
    expect(result.stderr).toContain("usage:")
    expect(result.code).toBe(1)
  })
})
