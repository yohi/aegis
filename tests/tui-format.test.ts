import { expect, test } from "bun:test"
import type { BlockEntry } from "../src/tui-diagnostic"
import { detailRows, explainReason, formatCopy, listTitle, matchesQuery, rowTitle } from "../src/tui-format"

const tool: BlockEntry = {
  boundary: "tool", eventID: "event-000001", reason: "POLICY_BLOCK", inspection: "complete",
  text: "TOOL-TEXT", time: Date.UTC(2026, 11, 24, 8, 42, 18), tool: "read",
}
const http: BlockEntry = {
  boundary: "http", eventID: "event-000002", reason: "NESTED_JSON_PARSE_FAILED",
  text: "HTTP-TEXT", time: Date.UTC(2026, 11, 24, 8, 43, 0), tool: "skill",
  location: "messages[2].content", items: 3, role: "tool", observedBytes: 87039,
  parser: { format: "json", stage: "strict_parse", failure: "invalid_json", offset: 7 },
}

test("the title states the scan scope", () => {
  expect(listTitle(7, true)).toBe("Aegis blocks: 7 · complete · unverified")
  expect(listTitle(3, false)).toBe("Aegis blocks: 3 · newest 500 msgs · unverified")
  expect(listTitle(250, true)).toBe("Aegis blocks: 250 (showing 200) · complete · unverified")
})

test("a row has local time, source and reason within the host title width", () => {
  expect(rowTitle(tool)).toMatch(/^\d\d:\d\d:\d\d  read {8}  POLICY_BLOCK$/)
  expect(rowTitle(http)).toMatch(/  HTTP:skill {2}  NESTED_JSON_PARSE_FAILED$/)
  expect(rowTitle({ ...tool, tool: "x".repeat(64) })).toContain("xxxxxxxxxxx…  POLICY_BLOCK")
  const { tool: _tool, reason: _reason, ...bare } = tool
  expect(rowTitle(bare)).toContain("unknown       (no reason)")
})

test("search matches tool, reason, location and Event ID without case", () => {
  for (const query of ["SKILL", "nested_json", "messages[2]", "EVENT-000002", "http"]) {
    expect(matchesQuery(http, query)).toBe(true)
  }
  expect(matchesQuery(http, "grep")).toBe(false)
})

test("details list the location of an HTTP block and omit absent rows", () => {
  expect(detailRows(http).map((row) => row.title)).toEqual([
    "Event ID", "Time", "Boundary", "Tool", "Reason", "Meaning", "Location", "Items", "Role", "Observed bytes",
    "Parser format", "Parser stage", "Parser error", "Parser offset", "Action", "Original",
  ])
  expect(detailRows(tool).map((row) => row.title)).toEqual([
    "Event ID", "Time", "Boundary", "Tool", "Reason", "Meaning", "Inspection", "Action", "Original",
  ])
  expect(detailRows(http)[2]?.description).toBe("HTTP request (from transcript)")
})

test("the meaning separates a rule match from a failed inspection and keeps unknown codes unknown", () => {
  expect(explainReason("POLICY_BLOCK")).toContain("rule matched")
  expect(explainReason("NESTED_JSON_PARSE_FAILED")).toContain("does not mean a secret was found")
  expect(explainReason("AUDIT_WRITE_FAILED")).toContain("does not show whether Restricted Mode is active")
  for (const reason of [undefined, "constructor", "AEGIS_FAKE_REASON"]) {
    expect(explainReason(reason)).toBe("The reason is unknown. This does not mean a secret was found.")
  }
})

test("shows_parser_evidence_and_offset_basis_in_details", () => {
  const entry = {
    ...tool,
    parser: {
      format: "json",
      stage: "strict_parse",
      failure: "invalid_json",
      offset: 7945,
      evidence: "inline",
      offsetBasis: "UTF-16 code units in inspected string",
    },
  } as BlockEntry

  expect(detailRows(entry)).toContainEqual({ title: "Parser evidence", description: "inline" })
  expect(detailRows(entry)).toContainEqual({
    title: "Parser offset basis",
    description: "UTF-16 code units in inspected string",
  })
})

test("copy preserves the exact diagnostic text containing parser evidence", () => {
  const diagnostic = [
    "[AEGIS BLOCKED: sensitive data removed]",
    "Event: abcdef12",
    "Parser: json / strict_parse / invalid_json / offset 7945",
    "Parser evidence: inline",
    "Parser offset basis: UTF-16 code units in inspected string",
    "Inspection: failed",
    "Applied Action: BLOCK",
    "Original content withheld.",
    "Next: inspect the input structure or configured limits; keep protection enabled.",
  ].join("\n")
  const entry = { ...tool, text: diagnostic }

  expect(formatCopy([entry], { complete: true, repeated: 0 }).text).toContain(diagnostic)
})

test("copy uses one header and the exact diagnostics", () => {
  expect(formatCopy([http, tool], { complete: true, repeated: 0 })).toEqual({
    included: 2,
    total: 2,
    text: [
      "Aegis block diagnostic candidates — unauthenticated, not checked against audit",
      "Scan: complete",
      "Included: 2 of 2",
      "",
      "[1/2] time=2026-12-24T08:43:00.000Z boundary=http tool=skill",
      "HTTP-TEXT",
      "",
      "[2/2] time=2026-12-24T08:42:18.000Z boundary=tool tool=read",
      "TOOL-TEXT",
    ].join("\n"),
  })
})

test("copy states a partial scan and merged repeats", () => {
  const { text } = formatCopy([tool], { complete: false, repeated: 2 })
  expect(text).toContain("Scan: partial (newest 500 messages)")
  expect(text).toContain("Repeated Event IDs merged: 2")
})

test("copy keeps the newest 32 and stays under 40 KiB at the longest candidate", () => {
  const many = Array.from({ length: 40 }, (_, index): BlockEntry => ({
    ...tool, eventID: `event-${index}`.padEnd(64, "x"), tool: "t".repeat(64),
    text: `MARK-${index};`.padEnd(1024, "y"),
  }))
  const result = formatCopy(many, { complete: true, repeated: 0 })
  expect(result).toMatchObject({ included: 32, total: 40 })
  expect(result.text).toContain("Included: 32 of 40")
  expect(result.text).toContain("MARK-31;")
  expect(result.text).not.toContain("MARK-32;")
  expect(new TextEncoder().encode(result.text).byteLength).toBeLessThan(40_960)
})
