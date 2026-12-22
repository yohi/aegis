import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAudit } from "../../src/audit/audit"

describe("privacy-preserving audit", () => {
  test("does nothing when disabled", () => {
    const audit = createAudit({ enabled: false })
    expect(() => audit.record({ boundary: "http", decision: "ALLOW" })).not.toThrow()
  })

  test("writes JSONL with no canary value", async () => {
    const root = await mkdtemp(join(tmpdir(), "aegis-audit-"))
    const path = join(root, "audit.jsonl")
    try {
      const audit = createAudit({ enabled: true, path })
      audit.record({ boundary: "http", decision: "REDACT", ruleId: "jwt", category: "secret", count: 1 })
      const lines = (await readFile(path, "utf8")).trim().split("\n")
      expect(lines.length).toBe(1)
      const entry = JSON.parse(lines[0]!)
      expect(entry.boundary).toBe("http")
      expect(entry.decision).toBe("REDACT")
      expect(entry.ruleId).toBe("jwt")
      expect(entry.timestamp).toBeDefined()
      expect(lines[0]).not.toContain("AEGIS_FAKE_KEY_123456789")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("omits invalid parser diagnostic fields while preserving the audit event", async () => {
    const root = await mkdtemp(join(tmpdir(), "aegis-audit-"))
    const path = join(root, "audit.jsonl")
    try {
      const audit = createAudit({ enabled: true, path })
      audit.record({
        boundary: "tool",
        decision: "BLOCK",
        parserFormat: "json",
        parserStage: "strict_parse",
        parserFailure: "exception: sensitive text",
        parserOffset: -1,
      } as never)

      const entry = JSON.parse((await readFile(path, "utf8")).trim())
      expect(entry).toMatchObject({ boundary: "tool", decision: "BLOCK" })
      expect(entry).not.toHaveProperty("parserFormat")
      expect(entry).not.toHaveProperty("parserStage")
      expect(entry).not.toHaveProperty("parserFailure")
      expect(entry).not.toHaveProperty("parserOffset")
      expect(JSON.stringify(entry)).not.toContain("sensitive text")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("sets file permissions to owner read/write only on Unix", async () => {
    const root = await mkdtemp(join(tmpdir(), "aegis-audit-"))
    const path = join(root, "audit.jsonl")
    try {
      const audit = createAudit({ enabled: true, path })
      audit.record({ boundary: "tool", decision: "ALLOW" })
      const info = await stat(path)
      const mode = info.mode & 0o777
      expect(mode & 0o077).toBe(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test("enabled audit write failure is surfaced", async () => {
    const audit = createAudit({ enabled: true, path: "/nonexistent-dir/audit.jsonl" })
    expect(() => audit.record({ boundary: "http", decision: "ALLOW" })).toThrow()
  })

  test("retries initialization after permission setup fails and does not append early", () => {
    let failChmod = true
    const appended: string[] = []
    const audit = createAudit({ enabled: true, path: "/synthetic/audit.jsonl" }, {
      existsSync: () => true,
      chmodSync: () => {
        if (failChmod) throw new Error("synthetic chmod failure")
      },
      statSync: () => ({ size: 0 }),
      renameSync: () => {},
      appendFileSync: (_path, data) => appended.push(data),
    })

    expect(() => audit.record({ boundary: "http", decision: "ALLOW" })).toThrow()
    expect(appended).toHaveLength(0)
    failChmod = false
    audit.record({ boundary: "http", decision: "ALLOW" })

    expect(appended).toHaveLength(1)
  })

  test("does not fail after appending when a later permission change would fail", () => {
    const operations: string[] = []
    const appended: string[] = []
    const audit = createAudit({ enabled: true, path: "/synthetic/audit.jsonl" }, {
      existsSync: () => true,
      chmodSync: () => {
        operations.push("chmod")
        if (appended.length > 0) throw new Error("synthetic post-append chmod failure")
      },
      statSync: () => ({ size: 0 }),
      renameSync: () => {},
      appendFileSync: (_path, data) => {
        operations.push("append")
        appended.push(data)
      },
    })

    expect(() => audit.record({ boundary: "http", decision: "ALLOW" })).not.toThrow()
    expect(operations).toEqual(["chmod", "append"])
    expect(appended).toHaveLength(1)
  })

  test("does not mark initialization complete or append when rotation fails", () => {
    let failRename = true
    const appended: string[] = []
    const audit = createAudit({ enabled: true, path: "/synthetic/rotate.jsonl" }, {
      existsSync: () => true,
      chmodSync: () => {},
      statSync: () => ({ size: 10 * 1024 * 1024 + 1 }),
      renameSync: () => {
        if (failRename) throw new Error("synthetic rotation failure")
      },
      appendFileSync: (_path, data) => appended.push(data),
    })

    expect(() => audit.record({ boundary: "http", decision: "ALLOW" })).toThrow()
    expect(appended).toHaveLength(0)
    failRename = false
    audit.record({ boundary: "http", decision: "ALLOW" })

    expect(appended).toHaveLength(1)
  })

  test("omits the whole target instead of recording a replaced path", () => {
    const appended: string[] = []
    const audit = createAudit({ enabled: true, path: "/synthetic/target.jsonl" }, {
      existsSync: () => false,
      chmodSync: () => {},
      statSync: () => ({ size: 0 }),
      renameSync: () => {},
      appendFileSync: (_path, data) => appended.push(data),
    })
    const paths = [
      "/r/AEGIS_FAKE_x",
      "/r/xAEGIS_FAKE_KEY_123456",
      "/r/AEGIS_FAKE_/a.md",
      "/r/a@example.com_bak",
      "/r/a@example.co2",
    ]

    for (const targetPath of paths) {
      audit.record({ boundary: "tool", tool: "read", targetPath, targetOffset: 2, targetLimit: 5 })
    }

    expect(appended).toHaveLength(paths.length)
    for (const line of appended) {
      const entry = JSON.parse(line)
      expect(entry).toMatchObject({ boundary: "tool", tool: "read" })
      expect(entry).not.toHaveProperty("targetPath")
      expect(entry).not.toHaveProperty("targetOffset")
      expect(entry).not.toHaveProperty("targetLimit")
    }
  })
})
