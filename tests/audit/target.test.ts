import { describe, expect, test } from "bun:test"
import { auditTarget, pathCheck } from "../../src/audit/target"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"

const safe = () => true

describe("auditTarget", () => {
  test("records the path and numeric range of a read", () => {
    expect(auditTarget("read", { path: "/a/b.md", offset: 3, limit: 10 }, safe))
      .toEqual({ targetPath: "/a/b.md", targetOffset: 3, targetLimit: 10 })
  })

  test("accepts filePath like path", () => {
    expect(auditTarget("read", { filePath: "/a/b.md" }, safe)).toEqual({ targetPath: "/a/b.md" })
  })

  test("records only the searched path of a grep", () => {
    expect(auditTarget("grep", { path: "/a", pattern: "SENTINEL", offset: 1, limit: 2 }, safe))
      .toEqual({ targetPath: "/a" })
  })

  test("records nothing for other tools", () => {
    expect(auditTarget("shell", { command: "SENTINEL", path: "/a" }, safe)).toEqual({})
  })

  test("records nothing when the path is unsafe or cannot be checked", () => {
    const args = { path: "/a", offset: 1 }
    expect(auditTarget("read", args, () => false)).toEqual({})
    expect(auditTarget("read", args, () => { throw new Error("SENTINEL") })).toEqual({})
  })

  test("records nothing for an overlong path", () => {
    expect(auditTarget("read", { path: "a".repeat(4097) }, safe)).toEqual({})
  })

  test("records nothing without a string path", () => {
    for (const args of [undefined, null, "/a", {}, { path: 1 }, { path: "" }]) {
      expect(auditTarget("read", args, safe)).toEqual({})
    }
  })

  test("omits a negative or non-integer range", () => {
    expect(auditTarget("read", { path: "/a", offset: -1, limit: 1.5 }, safe)).toEqual({ targetPath: "/a" })
    expect(auditTarget("read", { path: "/a", offset: "3" }, safe)).toEqual({ targetPath: "/a" })
  })

  test("does not throw on a throwing accessor", () => {
    const args = { get path(): string { throw new Error("SENTINEL") } }
    expect(auditTarget("read", args, safe)).toEqual({})
  })
})

describe("pathCheck", () => {
  test("does not certify uninspected paths", () => {
    const engine = new PolicyEngine({ ...defaultConfig(), enabled: false })
    expect(auditTarget("read", { path: "/repo/file", offset: 1 }, pathCheck(engine))).toEqual({})
    expect(auditTarget("read", { path: "   " }, pathCheck(new PolicyEngine(defaultConfig())))).toEqual({})
  })

  test("accepts an inspected literal path but omits structured or control-bearing names", () => {
    const check = pathCheck(new PolicyEngine(defaultConfig()))
    expect(check("/repo/日本語 file.md")).toBe(true)
    for (const path of ['{"k":"safe"}', "/repo/file\nname", "/repo/[name].md", "/repo/~name"]) {
      expect(check(path)).toBe(false)
    }
  })
})
