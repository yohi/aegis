import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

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
    expect(runWith(external, broken).stdout).toBe("decision=ALLOW\n")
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

  test("prints usage without arguments", () => {
    const result = run()
    expect(result.stderr).toContain("usage:")
    expect(result.code).toBe(1)
  })
})
