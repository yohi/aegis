import { describe, expect, test } from "bun:test"
import { createToolGuard } from "../../src/hooks/tool"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"
import { createAudit } from "../../src/audit/audit"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const BROKEN = 'note {"k": tru}'
const SESSION = "ses_abcdefgh12345678"
// Assembled at runtime so the source holds no token-shaped literal.
const TOKEN = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_")

function run(event: Record<string, any>) {
  const records: Record<string, any>[] = []
  const events: Record<string, any>[] = []
  const guard = createToolGuard(
    new PolicyEngine(defaultConfig()),
    { record: (entry: any) => void records.push(entry) } as any,
    ((guardEvent: any) => void events.push(guardEvent)) as any,
  )
  guard(event as any)
  const noticeID = /Event: ([0-9a-f-]{36})/.exec(JSON.stringify([event.result, event.error]))?.[1]
  return { records, events, noticeID }
}

const completed = (extra: Record<string, any> = {}) => ({
  tool: "read",
  sessionID: SESSION,
  status: "completed",
  input: { path: "/repo/notes.md", offset: 2, limit: 5 },
  result: { output: BROKEN, content: BROKEN, metadata: {} },
  ...extra,
})

describe("tool audit traceability", () => {
  test("a blocked result is traceable by the notice event id", () => {
    const { records, noticeID } = run(completed())
    expect(noticeID).toBeDefined()
    const hits = records.filter((record) => record.eventID === noticeID)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({
      action: "block",
      failure: "NESTED_JSON_PARSE_FAILED",
      reason: "NESTED_JSON_PARSE_FAILED",
      tool: "read",
      sessionID: SESSION,
      parserOffset: 5,
      targetPath: "/repo/notes.md",
      targetOffset: 2,
      targetLimit: 5,
    })
    expect(JSON.stringify(records)).not.toContain("tru}")
  })

  test("a failed tool call is traceable too", () => {
    const { records, noticeID } = run(
      completed({ status: "error", result: undefined, error: { message: BROKEN } }),
    )
    expect(noticeID).toBeDefined()
    expect(records.filter((record) => record.eventID === noticeID)).toHaveLength(1)
    expect(JSON.stringify(records)).not.toContain("tru}")
  })

  test("the recorded id matches the notice when applying the block needs recovery", () => {
    const result = { content: BROKEN, metadata: {} }
    Object.defineProperty(result, "output", {
      enumerable: true,
      get: () => BROKEN,
      set: () => { throw new Error("rejected") },
    })
    const { records, noticeID } = run(completed({ result }))
    const recorded = records.filter((record) => record.action === "block").map((record) => record.eventID)
    expect(recorded.length).toBeGreaterThan(0)
    if (noticeID) expect(recorded).toContain(noticeID)
  })

  test("an invalid session id is not recorded", () => {
    const { records } = run(completed({ sessionID: "not a session" }))
    expect(records.length).toBeGreaterThan(0)
    expect(JSON.stringify(records)).not.toContain("not a session")
  })

  test("commands and search patterns are never recorded", () => {
    const shell = run(completed({ tool: "shell", input: { command: "SENTINEL", path: "/repo" } }))
    const grep = run(completed({ tool: "grep", input: { path: "/repo", pattern: "SENTINEL" } }))
    expect(JSON.stringify([shell.records, grep.records])).not.toContain("SENTINEL")
    expect(shell.records.every((record) => record.targetPath === undefined)).toBe(true)
    expect(grep.records.some((record) => record.targetPath === "/repo")).toBe(true)
  })

  test("a path holding a secret is not recorded", () => {
    const { records } = run(completed({ input: { path: `/repo/${TOKEN}` } }))
    expect(records.length).toBeGreaterThan(0)
    expect(JSON.stringify(records)).not.toContain(TOKEN)
    expect(records.every((record) => record.targetPath === undefined)).toBe(true)
  })

  test("an actual JSONL record omits a target with an untrusted structured name", () => {
    const root = mkdtempSync(join(tmpdir(), "aegis-trace-"))
    const path = join(root, "audit.jsonl")
    // A synthetic configured marker, not a real credential.
    const marker = "ZX9-7731-INTERNAL"
    const engine = new PolicyEngine({
      ...defaultConfig(),
      customPatterns: { internal: { pattern: "ZX9-[0-9]+-INTERNAL", category: "internal" } },
    })
    try {
      const guard = createToolGuard(engine, createAudit({ enabled: true, path }))
      // The first duplicate member is discarded by the raw JSON parser;
      // the audit must never persist a name that cannot be inspected literally.
      guard(completed({ input: { path: '{"k":"' + marker + '","k":"safe"}', offset: 2 } }) as any)
      guard(completed({ input: { path: "/repo/" + marker } }) as any)
      guard(completed({ input: { path: "/repo/notes.md", offset: 2, limit: 5 } }) as any)
      const lines = readFileSync(path, "utf8").trim().split("\n")
      const records = lines.map((line) => JSON.parse(line))
      expect(records).toHaveLength(3)
      expect(records[0].eventID).toBeDefined()
      expect(records[0].targetPath).toBeUndefined()
      expect(records[0].targetOffset).toBeUndefined()
      expect(records[1].targetPath).toBeUndefined()
      expect(lines.join("\n")).not.toContain(marker)
      expect(records[2]).toMatchObject({ targetPath: "/repo/notes.md", targetOffset: 2, targetLimit: 5 })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("the target never reaches the guard event", () => {
    const { events } = run(completed())
    expect(events.length).toBeGreaterThan(0)
    expect(JSON.stringify(events)).not.toContain("/repo/notes.md")
  })

  test("an allowed result records no target", () => {
    const { records } = run(completed({ result: { output: "plain", content: "plain", metadata: {} } }))
    expect(records.every((record) => record.targetPath === undefined && record.eventID === undefined)).toBe(true)
  })
})
