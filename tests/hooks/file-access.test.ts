import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createFileAccessGuard, FILE_ACCESS_DENIED_MESSAGE } from "../../src/hooks/file-access"
import { defaultConfig, loadConfig } from "../../src/config/schema"
import { PolicyEngine } from "../../src/policies/engine"
import type { GuardEvent } from "../../src/guard-event"

let root: string
let home: string

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "aegis-fa-"))
  home = join(root, "home")
  mkdirSync(join(root, "sub"), { recursive: true })
  mkdirSync(join(root, "secrets"), { recursive: true })
  mkdirSync(join(root, "venv", ".env", "lib"), { recursive: true })
  mkdirSync(home, { recursive: true })
  for (const name of [".env", ".env.local", ".env.example", "app.ts", "id_ed25519", "id_ed25519.pub", "secrets/db.yaml"]) {
    writeFileSync(join(root, name), "synthetic\n")
  }
  writeFileSync(join(root, "venv", ".env", "lib", "mod.py"), "x = 1\n")
  symlinkSync(join(root, ".env"), join(root, "innocent.txt"))
  symlinkSync(join(root, ".env"), join(root, "sub", ".env.example"))
  symlinkSync(join(root, "app.ts"), join(root, "sub", ".env"))
  symlinkSync(join(root, "loop-a"), join(root, "loop-b"))
  symlinkSync(join(root, "loop-b"), join(root, "loop-a"))
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

function guard(raw: unknown = {}, sink: { audit: any[]; events: GuardEvent[] } = { audit: [], events: [] }) {
  const { config } = loadConfig(raw)
  return createFileAccessGuard({
    config,
    directory: root,
    home,
    audit: { record: (entry) => { sink.audit.push(entry) } },
    notify: (event) => sink.events.push(event),
  })
}

const call = (tool: string, input: unknown) => ({
  tool,
  input,
  sessionID: "ses_abcdefgh12345678",
  agent: "build",
})

async function denied(tool: string, input: unknown, raw: unknown = {}) {
  try {
    await guard(raw)(call(tool, input))
    return false
  } catch (error) {
    expect((error as Error).message).toBe(FILE_ACCESS_DENIED_MESSAGE)
    return true
  }
}

describe("file access pre-deny", () => {
  test.each([
    ".env",
    ".env.local",
    "./.env",
    "sub/../.env",
    "id_ed25519",
    "certs/server.pem",
    "tls/private.key",
    "store.p12",
    ".ENV",
    "not-created-yet/.env.production",
  ])("denies read of %s", async (path) => {
    expect(await denied("read", { path })).toBe(true)
  })

  test("denies absolute and home paths", async () => {
    expect(await denied("read", { path: join(root, ".env") })).toBe(true)
    expect(await denied("read", { path: "~/.env" })).toBe(true)
  })

  test("denies other-environment paths by name", async () => {
    expect(await denied("read", { path: "gpu:/work/.env" })).toBe(true)
    expect(await denied("read", { path: "local:" + join(root, "innocent.txt") })).toBe(true)
    expect(await denied("read", { path: "gpu:~/.env" })).toBe(true)
  })

  test.each(["app.ts", ".env.example", "id_ed25519.pub", "venv/.env/lib/mod.py", "environment.ts", "missing.txt"])(
    "allows read of %s",
    async (path) => {
      expect(await denied("read", { path })).toBe(false)
    },
  )

  test("allows skill resource URIs", async () => {
    expect(await denied("read", { path: "skill://some-skill/reference.md" })).toBe(false)
  })

  test("denies a symlink that resolves to a protected file", async () => {
    expect(await denied("read", { path: "innocent.txt" })).toBe(true)
    expect(await denied("read", { path: "sub/.env.example" })).toBe(true)
  })

  test("denies a protected name even when it links to an ordinary file", async () => {
    expect(await denied("read", { path: "sub/.env" })).toBe(true)
  })

  test("denies when the path cannot be resolved", async () => {
    expect(await denied("read", { path: "loop-a" })).toBe(true)
    expect(await denied("read", { path: "a\u0000b" })).toBe(true)
    expect(await denied("read", { path: "x".repeat(5000) })).toBe(true)
  })

  test("denies read input without a usable path", async () => {
    expect(await denied("read", {})).toBe(true)
    expect(await denied("read", { path: 7 })).toBe(true)
    expect(await denied("read", "not-an-object")).toBe(true)
  })

  test("denies grep aimed at a protected file but not a directory search", async () => {
    expect(await denied("grep", { pattern: "x", path: ".env" })).toBe(true)
    expect(await denied("grep", { pattern: "x" })).toBe(false)
    expect(await denied("grep", { pattern: "x", path: "sub" })).toBe(false)
  })

  test("leaves other tools alone", async () => {
    expect(await denied("bash", { command: "cat .env" })).toBe(false)
    expect(await denied("write", { path: ".env", content: "x" })).toBe(false)
  })

  test("applies user deny rules, including directory rules", async () => {
    const raw = { fileAccess: { deny: ["secrets/**", "*.vault"] } }
    expect(await denied("read", { path: "secrets/db.yaml" }, raw)).toBe(true)
    expect(await denied("read", { path: join(root, "secrets", "db.yaml") }, raw)).toBe(true)
    expect(await denied("read", { path: "a/b.vault" }, raw)).toBe(true)
    expect(await denied("read", { path: "app.ts" }, raw)).toBe(false)
  })

  test("applies explicit exceptions, without letting them cover a link to another protected file", async () => {
    const raw = { fileAccess: { allow: ["certs/*.pem", ".env.local"] } }
    expect(await denied("read", { path: "certs/ca.pem" }, raw)).toBe(false)
    expect(await denied("read", { path: ".env.local" }, raw)).toBe(false)
    expect(await denied("read", { path: "other/ca.pem" }, raw)).toBe(true)
    expect(await denied("read", { path: "sub/.env.example" }, raw)).toBe(true)
  })

  test("can be disabled explicitly", async () => {
    expect(await denied("read", { path: ".env" }, { fileAccess: { enabled: false } })).toBe(false)
    expect(await denied("read", { path: ".env" }, { enabled: false })).toBe(false)
  })

  test("stays enabled in restricted mode and drops weakening values", async () => {
    const raw = { fileAccess: { enabled: false, allow: [".env"] }, unknownKey: true }
    expect(loadConfig(raw).restricted).toBe(true)
    expect(await denied("read", { path: ".env" }, raw)).toBe(true)
  })

  test("records a fixed diagnostic without the path", async () => {
    const sink = { audit: [] as any[], events: [] as GuardEvent[] }
    await expect(guard({}, sink)(call("read", { path: "sub/.env" }))).rejects.toThrow(FILE_ACCESS_DENIED_MESSAGE)
    expect(sink.audit).toHaveLength(1)
    expect(sink.audit[0]).toMatchObject({ boundary: "tool", decision: "BLOCK", ruleId: "file-access-deny", tool: "read" })
    expect(sink.events[0]).toMatchObject({ decision: "BLOCK", action: "block", reason: "POLICY_BLOCK", tool: "read" })
    expect(JSON.stringify(sink)).not.toContain(".env")
    expect(JSON.stringify(sink)).not.toContain(root)
  })

  test("still denies when audit and notification fail", async () => {
    const run = createFileAccessGuard({
      config: defaultConfig(),
      directory: root,
      home,
      audit: { record: () => { throw new Error("audit down") } },
      notify: () => { throw new Error("sink down") },
    })
    await expect(run(call("read", { path: ".env" }))).rejects.toThrow(FILE_ACCESS_DENIED_MESSAGE)
  })

  test("keeps no state between locations", async () => {
    const other = mkdtempSync(join(tmpdir(), "aegis-fa-other-"))
    writeFileSync(join(other, "innocent.txt"), "plain\n")
    const run = createFileAccessGuard({ config: defaultConfig(), directory: other, home, audit: { record: () => {} } })
    await run(call("read", { path: "innocent.txt" }))
    expect(await denied("read", { path: "innocent.txt" })).toBe(true)
    rmSync(other, { recursive: true, force: true })
  })
})

describe("file access config", () => {
  test.each([
    { fileAccess: "x" },
    { fileAccess: { enabled: "yes" } },
    { fileAccess: { deny: "*.x" } },
    { fileAccess: { allow: [1] } },
    { fileAccess: { deny: [""] } },
    { fileAccess: { deny: ["x".repeat(600)] } },
    { fileAccess: { typo: [] } },
  ])("rejects %j", (raw) => {
    expect(loadConfig(raw).restricted).toBe(true)
  })
})

describe("file access denial in the next request", () => {
  // Observed on an OpenCode 2.5.1 host: the denial is replayed as a tool output in the HTTP body.
  test("does not make HTTP inspection block the conversation", () => {
    const engine = new PolicyEngine(defaultConfig())
    for (const output of [FILE_ACCESS_DENIED_MESSAGE, JSON.stringify({ error: FILE_ACCESS_DENIED_MESSAGE })]) {
      const body = JSON.stringify({ input: [{ type: "function_call_output", call_id: "call_1", output }] })
      const result = engine.evaluate(body, { boundary: "http", format: "json" })
      expect(result.decision).toBe("ALLOW")
    }
  })
})
