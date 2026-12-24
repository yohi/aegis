/**
 * Issue #44: pathRules and sensitivePaths at the real guard boundaries.
 * A rule matches the documented path, and BLOCK/REDACT also keep matching the
 * older form that repeats the last key, so no existing protection is lost.
 */
import { describe, expect, test } from "bun:test"
import type { AuditEntry } from "../../src/audit/audit"
import { defaultConfig, type AegisConfig } from "../../src/config/schema"
import { createHttpGuard } from "../../src/hooks/http"
import { createToolGuard } from "../../src/hooks/tool"
import { REDACTED } from "../../src/parsers/markers"
import { PolicyEngine } from "../../src/policies/engine"

const V = "synthetic-value-7731"
type Outcome = "PASS" | "REDACT" | "BLOCK"
type Rules = AegisConfig["pathRules"]

/** No configured field or path rules, so only the rules under test and built-in names apply. */
function engineWith(config: Partial<AegisConfig>) {
  return new PolicyEngine({ ...defaultConfig(), fieldRules: {}, pathRules: {}, ...config })
}

async function http(config: Partial<AegisConfig>, body: string, contentType = "application/json") {
  const records: Omit<AuditEntry, "timestamp">[] = []
  const event = {
    sessionID: "ses_synthetic01", agent: "synthetic", model: "synthetic", kind: "primary",
    request: new Request("http://127.0.0.1/v1", { method: "POST", headers: { "content-type": contentType }, body }),
    response: undefined as Response | undefined,
  }
  await createHttpGuard(engineWith(config), { record: (entry) => void records.push(entry) })(event)
  const downstream = event.response ? await event.response.clone().text() : await event.request.text()
  const outcome: Outcome = event.response ? "BLOCK" : downstream.includes(V) ? "PASS" : "REDACT"
  return { outcome, downstream, records }
}

function tool(config: Partial<AegisConfig>, output: unknown) {
  const records: Omit<AuditEntry, "timestamp">[] = []
  const event: any = {
    status: "completed", tool: "read", sessionID: "ses_synthetic01",
    result: { output, content: [], metadata: {} },
  }
  createToolGuard(engineWith(config), { record: (entry) => void records.push(entry) })(event)
  const downstream = JSON.stringify(event.result)
  const outcome: Outcome = downstream.includes("BLOCKED") ? "BLOCK" : downstream.includes(V) ? "PASS" : "REDACT"
  return { outcome, downstream, records }
}

/** Both boundaries agree, and a protected value reaches neither downstream nor audit. */
async function expectBoth(config: Partial<AegisConfig>, value: unknown, expected: Outcome) {
  for (const result of [await http(config, JSON.stringify(value)), tool(config, value)]) {
    expect(result.outcome).toBe(expected)
    if (expected !== "PASS") expect(result.downstream + JSON.stringify(result.records)).not.toContain(V)
  }
}

describe("a path written as documented protects the value", () => {
  const cases: [string, unknown][] = [
    ["user.note", { user: { note: V } }],
    ["note", { note: V }],
    ["user", { user: V }],
    ["user", { user: { deep: V } }],
    ["items.note", { items: [{ note: V }, { note: V }] }],
    ["matrix", { matrix: [[V]] }],
    ["*.note", { user: { note: V } }],
    ["user.*.note", { user: { profile: { note: V } } }],
    ["user.**", { user: { a: { b: V } } }],
  ]
  for (const [rule, value] of cases) {
    for (const decision of ["REDACT", "BLOCK"] as const) {
      test(`${decision} ${rule} on ${JSON.stringify(value).replaceAll(V, "V")}`, async () => {
        await expectBoth({ pathRules: { [rule]: decision } }, value, decision)
      })
    }
  }

  test("sensitivePaths of the source", async () => {
    const source = { type: "mcp" as const, sensitivePaths: ["user.note"] }
    await expectBoth({ sensitiveSources: { read: source, synthetic: source } }, { user: { note: V } }, "REDACT")
  })

  test("a JSON string is its own root", async () => {
    await expectBoth({ pathRules: { "user.note": "REDACT" } }, { payload: JSON.stringify({ user: { note: V } }) }, "REDACT")
  })

  test("each JSONL line and each JSON fragment in text", async () => {
    const config = { pathRules: { "user.note": "REDACT" as const } }
    const line = JSON.stringify({ user: { note: V } })
    for (const [body, type] of [[`${line}\n${line}`, "application/x-ndjson"], [`intro ${line} outro`, "text/plain"]]) {
      const result = await http(config, body!, type)
      expect(result.outcome).toBe("REDACT")
      expect(result.downstream + JSON.stringify(result.records)).not.toContain(V)
    }
  })
})

describe("protection that the repeated-key form already gave is kept", () => {
  const cases: [string, unknown][] = [
    ["user.note.note", { user: { note: V } }],
    ["note.note", { note: V }],
    ["*.note", { note: V }],
    ["user.user", { user: V }],
    ["user.*", { user: V }],
    ["user.*", { user: { note: V } }],
    ["items.note.note", { items: [{ note: V }] }],
  ]
  for (const [rule, value] of cases) {
    for (const decision of ["REDACT", "BLOCK"] as const) {
      test(`${decision} ${rule} on ${JSON.stringify(value).replaceAll(V, "V")}`, async () => {
        await expectBoth({ pathRules: { [rule]: decision } }, value, decision)
      })
    }
  }
})

describe("ALLOW never weakens BLOCK or REDACT", () => {
  const value = { user: { password: V } }
  const conflicts: [string, Rules, Outcome][] = [
    ["documented BLOCK, repeated ALLOW", { "user.password": "BLOCK", "user.password.password": "ALLOW" }, "BLOCK"],
    ["documented REDACT, repeated ALLOW", { "user.password": "REDACT", "user.password.password": "ALLOW" }, "REDACT"],
    ["repeated BLOCK, documented ALLOW", { "user.password.password": "BLOCK", "user.password": "ALLOW" }, "BLOCK"],
    ["repeated REDACT, documented ALLOW", { "user.password.password": "REDACT", "user.password": "ALLOW" }, "REDACT"],
  ]
  for (const [title, pathRules, expected] of conflicts) {
    test(title, async () => {
      await expectBoth({ pathRules }, value, expected)
    })
  }

  test("a field BLOCK is not lifted by a path ALLOW", async () => {
    await expectBoth({ fieldRules: { password: "BLOCK" }, pathRules: { "user.password": "ALLOW" } }, value, "BLOCK")
  })

  // ALLOW keeps exactly its old reach: widening it would send what is redacted today.
  test("ALLOW reaches only what it reached before", async () => {
    await expectBoth({ pathRules: { "user.password": "ALLOW" } }, value, "REDACT")
    await expectBoth({ pathRules: { "user.password.password": "ALLOW" } }, value, "PASS")
    await expectBoth({ pathRules: { "*.password": "ALLOW" } }, { password: V }, "PASS")
  })
})

describe("a newly matching parent does not hide a BLOCK below it", () => {
  const pathRules: Rules = { wrap: "REDACT" }

  test("a field rule below", async () => {
    await expectBoth({ pathRules, fieldRules: { password: "BLOCK" } }, { wrap: { password: V } }, "BLOCK")
  })

  test("a broken nested JSON value below", async () => {
    await expectBoth({ pathRules }, { wrap: { raw: `result {"note": ${V}}` } }, "BLOCK")
  })

  test("a database allowlist violation below", async () => {
    const source = { type: "database" as const, allowlist: ["wrap"] }
    await expectBoth({ pathRules, sensitiveSources: { read: source, synthetic: source } }, { wrap: { other: V } }, "BLOCK")
  })

  test("the redacted value counts as one finding", () => {
    const result = engineWith({ pathRules }).evaluateValue({ wrap: [{ password: V }, { password: V }] })
    expect(result.value).toEqual({ wrap: REDACTED })
    expect(result.findings).toEqual([{ category: "field-rule", ruleId: "field:wrap" }])
  })
})

describe("a repeated-key path REDACT still inspects descendants", () => {
  const pathCases: Rules[] = [
    { "wrap.*": "REDACT" },
    { "wrap.**": "REDACT" },
    { "**": "REDACT" },
  ]

  for (const pathRules of pathCases) {
    test(`${Object.keys(pathRules)[0]} does not hide a field BLOCK below it`, async () => {
      await expectBoth(
        { pathRules, fieldRules: { password: "BLOCK" } },
        { wrap: { password: V } },
        "BLOCK",
      )
    })

    test(`${Object.keys(pathRules)[0]} does not hide a nested parse failure`, async () => {
      await expectBoth(
        { pathRules },
        { wrap: { raw: `result {"note": ${V}}` } },
        "BLOCK",
      )
    })

    test(`${Object.keys(pathRules)[0]} does not hide a database allowlist violation`, async () => {
      const source = { type: "database" as const, allowlist: ["wrap"] }
      await expectBoth(
        { pathRules, sensitiveSources: { read: source, synthetic: source } },
        { wrap: { other: V } },
        "BLOCK",
      )
    })
  }
})

describe("unrelated input and defaults", () => {
  test("a request the rules do not name is sent unchanged", async () => {
    const body = JSON.stringify({ users: { note: "ok" }, user: { notes: "ok" }, note: "ok" })
    const result = await http({ pathRules: { "user.note": "BLOCK" } }, body)
    expect(result.downstream).toBe(body)
  })

  // Stricter than before: the written default now reaches one level down.
  test("a default path rule applies one level down even if the field is ALLOWed", async () => {
    const config = { fieldRules: { password: "ALLOW" as const }, pathRules: defaultConfig().pathRules }
    await expectBoth(config, { user: { password: V } }, "REDACT")
    await expectBoth({ ...config, pathRules: { ...config.pathRules, "*.password": "ALLOW" } }, { user: { password: V } }, "PASS")
  })
})
