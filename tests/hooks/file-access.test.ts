import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createFileAccessGuard,
  createFileAccessResultFilter,
  fileAccessWarnings,
  FILE_ACCESS_CONFIG_INVALID_MESSAGE,
  FILE_ACCESS_DENIED_MESSAGE,
} from "../../src/hooks/file-access"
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

  test("lets a grep over an existing directory run even when its name is protected", async () => {
    mkdirSync(join(root, "certs.pem"), { recursive: true })
    mkdirSync(join(home, "keys.key"), { recursive: true })
    symlinkSync(join(root, "certs.pem"), join(root, "sub", ".env.dir"))
    for (const path of ["venv/.env", "certs.pem", join(root, "certs.pem"), "local:" + join(root, "certs.pem"), "~/keys.key", "sub/.env.dir"]) {
      expect(await denied("grep", { pattern: "x", path })).toBe(false)
    }
    expect(await denied("grep", { pattern: "x", path: "secrets" }, { fileAccess: { deny: ["secrets/**"] } })).toBe(false)
  })

  test("still judges a grep by name when the target is not a known local directory", async () => {
    expect(await denied("grep", { pattern: "x", path: "gpu:" + join(root, "venv", ".env") })).toBe(true)
    expect(await denied("grep", { pattern: "x", path: "not-created-yet/.env" })).toBe(true)
    expect(await denied("read", { path: "venv/.env" })).toBe(true)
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
    const raw = { fileAccess: { enabled: false, allow: [".env"] }, limits: { maxBytes: -1 } }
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
    const messages = [FILE_ACCESS_DENIED_MESSAGE, FILE_ACCESS_CONFIG_INVALID_MESSAGE]
    for (const output of messages.flatMap((message) => [message, JSON.stringify({ error: message })])) {
      const body = JSON.stringify({ input: [{ type: "function_call_output", call_id: "call_1", output }] })
      const result = engine.evaluate(body, { boundary: "http", format: "json" })
      expect(result.decision).toBe("ALLOW")
    }
  })
})

describe("precedence between user rules and built-in rules", () => {
  beforeAll(() => {
    writeFileSync(join(root, "secrets", ".env.example"), "synthetic\n")
    symlinkSync(join(root, "secrets", "db.yaml"), join(root, "sub", ".env.sample"))
    symlinkSync(join(root, "app.ts"), join(root, "secrets", ".env.template"))
  })
  const deny = { fileAccess: { deny: ["secrets/**"] } }

  test("an explicit user deny is not undone by a built-in exception", async () => {
    expect(await denied("read", { path: "secrets/.env.example" }, deny)).toBe(true)
    expect(await denied("read", { path: join(root, "secrets", ".env.example") }, deny)).toBe(true)
    expect(await denied("read", { path: ".env.example" }, { fileAccess: { deny: [".env.example"] } })).toBe(true)
  })

  test("the same precedence applies to a link name and to its target", async () => {
    expect(await denied("read", { path: "sub/.env.sample" }, deny)).toBe(true)
    expect(await denied("read", { path: "secrets/.env.template" }, deny)).toBe(true)
  })

  test("a user exception still overrides a user deny", async () => {
    const raw = { fileAccess: { deny: ["secrets/**"], allow: ["secrets/.env.example"] } }
    expect(await denied("read", { path: "secrets/.env.example" }, raw)).toBe(false)
    expect(await denied("read", { path: "secrets/db.yaml" }, raw)).toBe(true)
  })

  test("built-in exceptions still apply where no user rule matches", async () => {
    expect(await denied("read", { path: ".env.example" }, deny)).toBe(false)
  })

  test("a relative exception holds for the real path of a linked location", async () => {
    const link = `${root}-link`
    symlinkSync(root, link)
    const { config } = loadConfig({ fileAccess: { allow: ["venv/.env.local"] } })
    const run = createFileAccessGuard({ config, directory: link, home, audit: { record: () => {} } })
    writeFileSync(join(root, "venv", ".env.local"), "synthetic\n")
    const real = realpathSync(join(root, "venv", ".env.local"))
    await run(call("read", { path: real }))
    await run(call("read", { path: "venv/.env.local" }))
    rmSync(link)
  })

  test("a relative deny holds for a link into a linked location", async () => {
    const link = `${root}-link2`
    symlinkSync(root, link)
    const { config } = loadConfig(deny)
    const run = createFileAccessGuard({ config, directory: link, home, audit: { record: () => {} } })
    symlinkSync(join(realpathSync(root), "secrets", "db.yaml"), join(root, "sub", "notes.txt"))
    await expect(run(call("read", { path: "sub/notes.txt" }))).rejects.toThrow(FILE_ACCESS_DENIED_MESSAGE)
    rmSync(link)
  })

  test("a deny holds for a recovered file name behind a linked directory", async () => {
    writeFileSync(join(root, "secrets", "it\u2019s.txt"), "synthetic\n")
    symlinkSync(join(root, "secrets"), join(root, "alias"))
    expect(await denied("read", { path: "alias/it's.txt" }, deny)).toBe(true)
    expect(await denied("read", { path: "alias/not-created/yet.txt" }, deny)).toBe(true)
    expect(await denied("read", { path: "alias/it's.txt" })).toBe(false)
    expect(await denied("read", { path: "sub/not-created.txt" }, deny)).toBe(false)
  })

  test("matches names that differ only by the space characters read treats as equal", async () => {
    writeFileSync(join(root, "key file.txt"), "synthetic\n")
    const raw = { fileAccess: { deny: ["key file.txt"] } }
    expect(await denied("read", { path: "key\u00a0file.txt" }, raw)).toBe(true)
  })
})

describe("invalid fileAccess configuration", () => {
  async function refusal(raw: unknown, tool: string, input: unknown) {
    try {
      await guard(raw)(call(tool, input))
      return undefined
    } catch (error) {
      return (error as Error).message
    }
  }

  test.each([
    { fileAccess: { deny: ["secrets/**", ""] } },
    { fileAccess: { deny: ["secrets/**", 1] } },
    { fileAccess: { deny: ["secrets/**", "x".repeat(600)] } },
    { fileAccess: { deny: "secrets/**" } },
    { fileAccess: { denied: ["secrets/**"] } },
    { fileAccess: "secrets/**" },
  ])("refuses every direct read rather than lose the protection in %j", async (raw) => {
    expect(await refusal(raw, "read", { path: "secrets/db.yaml" })).toBe(FILE_ACCESS_CONFIG_INVALID_MESSAGE)
    expect(await refusal(raw, "read", { path: "app.ts" })).toBe(FILE_ACCESS_CONFIG_INVALID_MESSAGE)
    expect(await refusal(raw, "grep", { pattern: "x", path: "app.ts" })).toBe(FILE_ACCESS_CONFIG_INVALID_MESSAGE)
    expect(await refusal(raw, "grep", { pattern: "x" })).toBe(FILE_ACCESS_CONFIG_INVALID_MESSAGE)
    expect(await refusal(raw, "bash", { command: "true" })).toBeUndefined()
  })

  test("keeps the valid deny entries beside an invalid one", () => {
    const loaded = loadConfig({ fileAccess: { deny: ["secrets/**", "", "*.vault"] } })
    expect(loaded.restricted).toBe(true)
    expect(loaded.config.fileAccess.deny).toEqual(["secrets/**", "*.vault"])
  })

  test("names the rejected entry by position, never by value", () => {
    const { errors } = loadConfig({ fileAccess: { deny: ["ok", "~/AEGIS_FAKE_DIR/**"], allow: ["AEGIS_FAKE_B/"] } })
    expect(errors.join("\n")).toContain("fileAccess.deny[1]")
    expect(errors.join("\n")).toContain("fileAccess.allow[0]")
    expect(errors.join("\n")).not.toContain("AEGIS_FAKE")
  })

  test("leaves other invalid settings on the normal pre-deny rules", async () => {
    const raw = { limits: { maxBytes: -1 }, fileAccess: { deny: ["secrets/**"] } }
    expect(await refusal(raw, "read", { path: "secrets/db.yaml" })).toBe(FILE_ACCESS_DENIED_MESSAGE)
    expect(await refusal(raw, "read", { path: "app.ts" })).toBeUndefined()
  })

  test.each(["~/vault/**", "~", "secrets/", "*.{pem,key}", "!keep.env", "a/../b", "dir\\file", "/", "."])(
    "rejects the unsupported pattern %s",
    (pattern) => {
      for (const key of ["deny", "allow"]) expect(loadConfig({ fileAccess: { [key]: [pattern] } }).restricted).toBe(true)
    },
  )

  test.each(["secrets/**", "./secrets/*", "/srv/keys/**", "*.vault", "app/?id?.secret", "**/token?"])(
    "accepts the supported pattern %s",
    (pattern) => {
      expect(loadConfig({ fileAccess: { deny: [pattern], allow: [pattern] } }).restricted).toBe(false)
    },
  )
})

describe("platform support warning", () => {
  test("states that pre-deny is unsupported on Windows only", () => {
    const config = defaultConfig()
    expect(fileAccessWarnings(config, "win32").join(" ")).toContain("not supported on Windows")
    expect(fileAccessWarnings(config, "linux")).toEqual([])
    expect(fileAccessWarnings(loadConfig({ fileAccess: { enabled: false } }).config, "win32")).toEqual([])
  })

  test("states that an invalid configuration refuses direct reads", () => {
    const { config } = loadConfig({ fileAccess: { deny: [""] } })
    expect(fileAccessWarnings(config, "linux").join(" ")).toContain("direct reads are refused")
  })
})

describe("path rule meaning (F-047-01)", () => {
  beforeAll(() => {
    mkdirSync(join(root, "config"), { recursive: true })
    mkdirSync(join(root, "..hidden"), { recursive: true })
    writeFileSync(join(root, "config", ".env"), "synthetic\n")
    writeFileSync(join(root, "..hidden", "data.txt"), "synthetic\n")
  })

  test("an absolute exception does not open the project file of the same name", async () => {
    const raw = { fileAccess: { allow: ["/config/.env"] } }
    expect(await denied("read", { path: "config/.env" }, raw)).toBe(true)
    expect(await denied("read", { path: "/config/.env" }, raw)).toBe(false)
  })

  test("a project-relative exception does not open the filesystem file of the same name", async () => {
    const raw = { fileAccess: { allow: ["config/.env", "./.env"] } }
    expect(await denied("read", { path: "/config/.env" }, raw)).toBe(true)
    expect(await denied("read", { path: "/.env" }, raw)).toBe(true)
    expect(await denied("read", { path: "config/.env" }, raw)).toBe(false)
    expect(await denied("read", { path: join(root, "config", ".env") }, raw)).toBe(false)
    expect(await denied("read", { path: ".env" }, raw)).toBe(false)
  })

  test("a directory whose name starts with dots is inside the project", async () => {
    const raw = { fileAccess: { deny: ["..hidden/**"] } }
    expect(await denied("read", { path: "..hidden/data.txt" }, raw)).toBe(true)
    expect(await denied("read", { path: join(root, "..hidden", "data.txt") }, raw)).toBe(true)
  })

  test("a path outside the project does not satisfy a project-relative rule", async () => {
    const raw = { fileAccess: { allow: ["**/.env.local", "certs/ca.pem"] } }
    expect(await denied("read", { path: "../certs/ca.pem" }, raw)).toBe(true)
    // A leading ** means anywhere, and a bare name means that name in any directory.
    expect(await denied("read", { path: "/elsewhere/.env.local" }, raw)).toBe(false)
  })

  test("absolute, anywhere and name rules keep applying as written", async () => {
    const raw = { fileAccess: { deny: ["/elsewhere/keys/**", "**/private/*", "*.vault"] } }
    expect(await denied("read", { path: "/elsewhere/keys/a.txt" }, raw)).toBe(true)
    expect(await denied("read", { path: "private/a.txt" }, raw)).toBe(true)
    expect(await denied("read", { path: "/elsewhere/private/a.txt" }, raw)).toBe(true)
    expect(await denied("read", { path: "/elsewhere/a.vault" }, raw)).toBe(true)
    expect(await denied("read", { path: "keys/a.txt" }, raw)).toBe(false)
  })
})

describe("directory grep results", () => {
  const match = (path: string, text: string, line = 1) => ({
    entry: { path, type: "file" },
    line,
    offset: 0,
    text,
    submatches: [],
  })

  function grepEvent(matches: unknown, options: { truncated?: boolean; asParts?: boolean } = {}) {
    const listed = Array.isArray(matches) ? matches : []
    const text = [
      `Found ${listed.length} matches`,
      ...listed.map((item: any) => `${join(root, item?.entry?.path ?? "")}:\n  Line ${item?.line}: ${item?.text}`),
    ].join("\n")
    return {
      status: "completed" as const,
      tool: "grep",
      sessionID: "ses_abcdefgh12345678",
      input: { pattern: "x" },
      result: {
        output: matches,
        content: options.asParts ? [{ type: "text", text }] : text,
        metadata: { matches: listed.length, truncated: options.truncated ?? false },
      } as { output?: unknown; content?: unknown; metadata?: unknown },
    }
  }

  async function filtered<T extends ReturnType<typeof grepEvent>>(
    event: T,
    raw: unknown = {},
    sink: { audit: any[]; events: GuardEvent[] } = { audit: [], events: [] },
  ) {
    const { config } = loadConfig(raw)
    await createFileAccessResultFilter({
      config,
      directory: root,
      home,
      audit: { record: (entry) => { sink.audit.push(entry) } },
      notify: (item) => sink.events.push(item),
    })(event)
    return event.result
  }

  test("removes the lines of protected files and keeps the others", async () => {
    const result = await filtered(grepEvent([
      match(".env", "DB_PASSWORD=hunter2\n"),
      match("app.ts", "const x = 1\n", 3),
      match("innocent.txt", "LINKED=hunter2\n"),
    ]))
    expect(result.content).toBe(`Found 1 matches\n${join(root, "app.ts")}:\n  Line 3: const x = 1\n`)
    expect(result.output).toEqual([match("app.ts", "const x = 1\n", 3)])
    expect(result.metadata).toEqual({ matches: 1, truncated: false })
    expect(JSON.stringify(result)).not.toContain("hunter2")
  })

  test("applies configured deny rules and keeps the content shape", async () => {
    const result = await filtered(
      grepEvent([match("secrets/db.yaml", "password: hunter2\n")], { asParts: true }),
      { fileAccess: { deny: ["secrets/**"] } },
    )
    expect(result.content).toEqual([{ type: "text", text: "No matches found" }])
    expect(result.output).toEqual([])
  })

  test("leaves a result without protected files untouched", async () => {
    const event = grepEvent([match("app.ts", "const x = 1\n"), match(".env.example", "A=\n")])
    const before = event.result
    expect(await filtered(event)).toBe(before)
  })

  test("records the removal without naming the file", async () => {
    const sink = { audit: [] as any[], events: [] as GuardEvent[] }
    await filtered(grepEvent([match(".env", "A=1\n")]), {}, sink)
    expect(sink.audit[0]).toMatchObject({ boundary: "tool", decision: "REDACT", action: "redact", ruleId: "file-access-deny", tool: "grep" })
    expect(sink.events[0]).toMatchObject({ decision: "REDACT", action: "redact", applicationStatus: "applied", tool: "grep" })
    expect(JSON.stringify(sink)).not.toContain(".env")
  })

  test("keeps every allowed line when the host content is small", async () => {
    const result = await filtered(grepEvent([match(".env", "A=1\n"), match("app.ts", "ok\n")]))
    expect(result.content).toBe(`Found 1 matches\n${join(root, "app.ts")}:\n  Line 1: ok\n`)
    expect(result.metadata).toEqual({ matches: 1, truncated: false })
  })

  test("never grows past the content the host returned", async () => {
    const many = [match(".env", "A=1\n"), ...Array.from({ length: 20 }, (_, index) => match("app.ts", "y".repeat(100), index + 1))]
    const event = grepEvent(many, { truncated: true })
    const content = `Found 21 matches\n${"z".repeat(500)}`
    event.result.content = content
    const result = await filtered(event)
    const text = result.content as string
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(Buffer.byteLength(content))
    expect(text).toContain("Results are truncated")
    expect(text).not.toContain("A=1")
    expect((result.output as unknown[]).length).toBeLessThan(20)
  })

  test.each([
    ["no match list", "a text result"],
    ["a match without a path", [{ line: 1, text: "DB_PASSWORD=hunter2" }]],
  ])("withholds the whole result when it has %s", async (_, output) => {
    const result = await filtered(grepEvent(output))
    expect(JSON.stringify(result)).not.toContain("hunter2")
    expect(JSON.stringify(result)).not.toContain("a text result")
    expect(result.output).toEqual({ aegis: "BLOCKED" })
  })

  test("does nothing when pre-deny is off", async () => {
    const event = grepEvent([match(".env", "A=1\n")])
    const before = event.result
    expect(await filtered(event, { fileAccess: { enabled: false } })).toBe(before)
  })

  test("refuses a grep without a path while the deny rules are unreadable", async () => {
    await expect(guard({ fileAccess: { typo: [] } })(call("grep", { pattern: "x" }))).rejects.toThrow(
      FILE_ACCESS_CONFIG_INVALID_MESSAGE,
    )
  })
})

describe("unsupported character classes", () => {
  test.each(["id_[rd]sa", "*.[pk]em", "secret[0-9].txt", "secret]"])("rejects %s instead of matching it literally", (pattern) => {
    const { config } = loadConfig({ fileAccess: { deny: [pattern] } })
    expect(config.fileAccess.deny).toEqual([])
    expect(config.fileAccess.denyIncomplete).toBe(true)
  })
})

describe("unknown top-level configuration keys", () => {
  // Any of them may be where the deny rules were meant to go.
  test.each([
    ["a misspelt fileAccess", { fileAcess: { deny: ["secrets/**"] } }],
    ["a miscased fileAccess", { FileAccess: { deny: ["secrets/**"] } }],
    ["deny without its fileAccess wrapper", { deny: ["secrets/**"] }],
    ["an unrelated name", { toolReslt: { enabled: true } }],
    ["a JSON string with a misspelt fileAccess", JSON.stringify({ fileAcess: { deny: ["secrets/**"] } })],
  ])("refuses direct reads for %s", async (_name, raw) => {
    await expect(guard(raw)(call("read", { path: "secrets/db.yaml" }))).rejects.toThrow(FILE_ACCESS_CONFIG_INVALID_MESSAGE)
  })

  test("keeps direct reads available for an error under a known key", async () => {
    expect(await denied("read", { path: "app.ts" }, { limits: { maxBytes: -1 } })).toBe(false)
  })
})
