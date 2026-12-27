import { expect, test } from "bun:test"
import { formatInlineBlock, createGuardEvent } from "../src/guard-event"
import { findLatestAegisDiagnostic, parseAegisDiagnostic, type TranscriptLookup } from "../src/tui-diagnostic"
import type { ParserEvidence } from "../src/types"

const marker = "[AEGIS BLOCKED: sensitive data removed]"
const defaultText = [
  marker,
  "Event: abcdef12",
  "Inspection: complete",
  "Applied Action: BLOCK",
  "Original content withheld.",
  "Next: inspect the input structure or configured limits; keep protection enabled.",
].join("\n")

function toolPart(
  text: string,
  options: {
    completed?: unknown
    created?: unknown
    content?: unknown[]
    status?: string
    errorMessage?: string
  } = {},
) {
  const state = options.status === "error"
    ? {
        status: "error",
        input: {},
        error: { type: "synthetic-error", message: options.errorMessage ?? text },
        ...(options.content === undefined ? {} : { content: options.content }),
      }
    : {
        status: options.status ?? "completed",
        input: {},
        content: options.content ?? [{ type: "text", text }],
      }
  return {
    type: "tool",
    id: "tool_1",
    name: "synthetic-tool",
    state,
    time: {
      created: options.created ?? 10,
      ...(options.completed === undefined ? {} : { completed: options.completed }),
    },
  }
}

function message(
  parts: unknown[],
  options: { id?: string; created?: unknown; type?: string; omitTime?: boolean } = {},
) {
  return {
    id: options.id ?? "msg_1",
    type: options.type ?? "assistant",
    ...(options.omitTime
      ? {}
      : { time: { created: options.created === undefined ? 1 : options.created } }),
    content: parts,
  }
}

function lookup(messages: readonly unknown[], revertMessageID?: string): TranscriptLookup {
  return {
    kind: "ready",
    messages,
    ...(revertMessageID === undefined ? {} : { revertMessageID }),
  }
}

function candidate(text = defaultText, options: Parameters<typeof toolPart>[1] = {}) {
  return message([toolPart(text, options)])
}

test("returns_normal_completed_formatter_fixture", () => {
  const event = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    eventID: "abcdefgh",
  })
  const text = formatInlineBlock(event)
  expect(findLatestAegisDiagnostic(lookup([candidate(text)])).kind).toBe("found")
  expect(findLatestAegisDiagnostic(lookup([candidate(text)]))).toEqual({ kind: "found", text })
})

test("returns_normal_error_formatter_fixture", () => {
  const part = toolPart(defaultText, { status: "error" })
  expect(findLatestAegisDiagnostic(lookup([message([part])]))).toEqual({ kind: "found", text: defaultText })
})

test("returns_unavailable_for_empty_message_list", () => {
  expect(findLatestAegisDiagnostic(lookup([]))).toEqual({ kind: "unavailable" })
})

test("rejects_tool_parts_missing_or_mistyping_required_fields", () => {
  const missingID = toolPart(defaultText)
  delete (missingID as { id?: string }).id

  const wrongID = { ...toolPart(defaultText), id: 42 }
  const missingName = toolPart(defaultText)
  delete (missingName as { name?: string }).name
  const wrongName = { ...toolPart(defaultText), name: 42 }

  const missingInput = toolPart(defaultText)
  delete (missingInput.state as { input?: unknown }).input

  const wrongInput = {
    ...toolPart(defaultText),
    state: { ...toolPart(defaultText).state, input: "not-a-record" },
  }

  const missingCreated = toolPart(defaultText, { completed: 20 })
  delete (missingCreated.time as { created?: unknown }).created

  for (const part of [missingID, wrongID, missingName, wrongName, missingInput, wrongInput, missingCreated]) {
    expect(findLatestAegisDiagnostic(lookup([message([part])]))).toEqual({ kind: "none" })
  }
})

test("rejects_error_state_missing_or_mistyping_required_fields", () => {
  const missingInput = toolPart(defaultText, { status: "error" })
  delete (missingInput.state as { input?: unknown }).input

  const missingType = {
    ...toolPart(defaultText, { status: "error" }),
    state: {
      ...toolPart(defaultText, { status: "error" }).state,
      error: { message: defaultText },
    },
  }
  const wrongType = {
    ...toolPart(defaultText, { status: "error" }),
    state: {
      ...toolPart(defaultText, { status: "error" }).state,
      error: { type: 42, message: defaultText },
    },
  }
  const missingMessage = {
    ...toolPart(defaultText, { status: "error" }),
    state: {
      ...toolPart(defaultText, { status: "error" }).state,
      error: { type: "synthetic-error" },
    },
  }

  for (const part of [missingInput, missingType, wrongType, missingMessage]) {
    expect(findLatestAegisDiagnostic(lookup([message([part])]))).toEqual({ kind: "none" })
  }
})

test("accepts_reason_and_parser_with_the_exact_reason_specific_next_line", () => {
  const text = [
    marker,
    "Event: abcdef12",
    "Reason: POLICY_BLOCK.",
    "Parser: jsonl / strict_parse / duplicate_keys / offset 16777216",
    "Inspection: failed",
    "Applied Action: BLOCK",
    "Original content withheld.",
    "Next: review the source policy and boundary; keep protection enabled.",
  ].join("\n")
  expect(findLatestAegisDiagnostic(lookup([candidate(text)]))).toEqual({ kind: "found", text })
})

test("parses_optional_closed_parser_evidence_and_offset_basis", () => {
  const text = [
    marker,
    "Event: abcdef12",
    "Reason: NESTED_JSON_PARSE_FAILED.",
    "Parser: json / strict_parse / invalid_json / offset 7945",
    "Parser evidence: inline",
    "Parser offset basis: UTF-16 code units in inspected string",
    "Inspection: failed",
    "Applied Action: BLOCK",
    "Original content withheld.",
    "Next: inspect the input structure or configured limits; keep protection enabled.",
  ].join("\n")

  expect(parseAegisDiagnostic(text)?.parser).toEqual({
    format: "json",
    stage: "strict_parse",
    failure: "invalid_json",
    offset: 7945,
    evidence: "inline",
    offsetBasis: "UTF-16 code units in inspected string",
  })
  expect(findLatestAegisDiagnostic(lookup([candidate(text)]))).toEqual({ kind: "found", text })
  expect(findLatestAegisDiagnostic(lookup([candidate(defaultText)])).kind).toBe("found")
})

test("formatter_omits_missing_or_invalid_parser_evidence", () => {
  const event = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "failed",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    reason: "NESTED_JSON_PARSE_FAILED",
    eventID: "abcdefgh",
  })
  const parser = { format: "json", stage: "strict_parse", failure: "invalid_json", offset: 7 } as const
  const invalid = "AEGIS_FAKE_UNTRUSTED_PARSER_LABEL" as ParserEvidence

  for (const evidence of [undefined, invalid]) {
    const text = formatInlineBlock(event, parser, evidence)
    expect(text).toContain("Parser: json / strict_parse / invalid_json / offset 7")
    expect(text).not.toContain("Parser evidence:")
    expect(text).not.toContain("AEGIS_FAKE_UNTRUSTED_PARSER_LABEL")
  }
})

test("rejects_unknown_or_malformed_parser_evidence_lines", () => {
  const parser = "Parser: json / strict_parse / invalid_json / offset 7945"
  const invalid = [
    `Parser evidence: unknown\nParser offset basis: UTF-16 code units in inspected string`,
    "Parser evidence: inline\nParser offset basis: source bytes",
    "Parser offset basis: UTF-16 code units in inspected string\nParser evidence: inline",
    "Parser evidence: inline\nParser offset basis: UTF-16 code units in inspected string\nExtra: value",
  ]
  for (const lines of invalid) {
    const text = defaultText.replace("Inspection:", `${parser}\n${lines}\nInspection:`)
    expect(findLatestAegisDiagnostic(lookup([candidate(text)])).kind).toBe("none")
  }
})

test("accepts_reason_codes_containing_digits", () => {
  const text = defaultText.replace("Inspection:", "Reason: INVALID_UTF8.\nInspection:")
  expect(findLatestAegisDiagnostic(lookup([candidate(text)]))).toEqual({ kind: "found", text })
})

test("rejects_marker_only_fallback", () => {
  expect(findLatestAegisDiagnostic(lookup([candidate(marker)]))).toEqual({ kind: "none" })
})

test("accepts_full_text_synthetic_counterfeit_as_unverified_candidate", () => {
  const manuallyAuthored = defaultText.replace("Event: abcdef12", "Event: counterfeit_001")
  expect(findLatestAegisDiagnostic(lookup([candidate(manuallyAuthored)]))).toEqual({
    kind: "found",
    text: manuallyAuthored,
  })
})

test("rejects_noncanonical_event_id_and_parser_offset", () => {
  for (const text of [
    defaultText.replace("abcdef12", "abc!ef12"),
    defaultText.replace("abcdef12", "short"),
    defaultText.replace("Inspection:", "Parser: json / strict_parse / invalid_json / offset 16777217\nInspection:"),
    defaultText.replace("Inspection:", "Parser: json / strict_parse / invalid_json / offset 01\nInspection:"),
  ]) {
    expect(findLatestAegisDiagnostic(lookup([candidate(text)]))).toEqual({ kind: "none" })
  }
})

test("rejects_exact_candidate_with_suffix_or_extra_text", () => {
  const invalidTexts = [
    `${defaultText}suffix`,
    `${defaultText}\nextra`,
    `${defaultText} `,
    `${defaultText}${"x".repeat(1025)}`,
  ]
  for (const text of invalidTexts) {
    expect(findLatestAegisDiagnostic(lookup([candidate(text)]))).toEqual({ kind: "none" })
  }
})

test("rejects_overlong_text_before_utf8_encoding", () => {
  const OriginalTextEncoder = globalThis.TextEncoder
  let encoderCalls = 0
  globalThis.TextEncoder = class extends OriginalTextEncoder {
    constructor() {
      super()
      encoderCalls += 1
    }
  }

  try {
    expect(findLatestAegisDiagnostic(lookup([candidate(`${defaultText}${"x".repeat(1025)}`)]))).toEqual({
      kind: "none",
    })
    expect(encoderCalls).toBe(0)
  } finally {
    globalThis.TextEncoder = OriginalTextEncoder
  }
})

test("rejects_extra_file_or_text_and_multiple_content_items", () => {
  const contentCases = [
    [{ type: "text", text: defaultText }, { type: "file", uri: "file://synthetic", mime: "text/plain" }],
    [{ type: "text", text: defaultText }, { type: "text", text: defaultText }],
    [{ type: "text", text: defaultText, extra: "synthetic" }],
  ]
  for (const content of contentCases) {
    expect(findLatestAegisDiagnostic(lookup([message([toolPart(defaultText, { content })])]))).toEqual({
      kind: "none",
    })
  }
})

test("rejects_error_with_optional_content", () => {
  const part = toolPart(defaultText, { status: "error", content: [{ type: "text", text: defaultText }] })
  expect(findLatestAegisDiagnostic(lookup([message([part])]))).toEqual({ kind: "none" })
})

test("selects_latest_part_time_then_parent_and_transcript_order", () => {
  const valid = (id: string) => defaultText.replace("abcdef12", id)
  const first = message([
    toolPart(valid("older_id"), { completed: 8, created: 999 }),
    toolPart(valid("part_later"), { completed: 9, created: 1 }),
  ], { id: "id_z", created: 2 })
  const parentTieEarlier = message([toolPart(valid("parent_old"), { completed: 9 })], { id: "id_y", created: 20 })
  const parentTieLater = message([toolPart(valid("parent_new"), { completed: 9 })], { id: "id_a", created: 21 })
  const transcriptTieLater = message([toolPart(valid("transcript_new"), { completed: 9 })], { id: "id_0", created: 21 })
  const result = findLatestAegisDiagnostic(
    lookup([first, parentTieEarlier, parentTieLater, transcriptTieLater]),
  )
  expect(result).toEqual({ kind: "found", text: valid("transcript_new") })

  const partTie = message([
    toolPart(valid("part_first"), { completed: 9 }),
    toolPart(valid("part_last"), { completed: 9 }),
  ], { created: 21 })
  expect(findLatestAegisDiagnostic(lookup([partTie]))).toEqual({ kind: "found", text: valid("part_last") })
})

test("rejects_invalid_completed_without_created_fallback", () => {
  for (const completed of [Number.NaN, Number.POSITIVE_INFINITY, "10", null]) {
    const result = findLatestAegisDiagnostic(lookup([candidate(defaultText, { completed, created: 10 })]))
    expect(result).toEqual({ kind: "none" })
  }
})

test("uses_created_only_when_completed_is_absent", () => {
  expect(findLatestAegisDiagnostic(lookup([candidate(defaultText, { created: 7 })]))).toEqual({
    kind: "found",
    text: defaultText,
  })
})

test("rejects_when_both_part_times_are_absent", () => {
  const part = toolPart(defaultText)
  delete (part.time as { created?: unknown }).created
  expect(findLatestAegisDiagnostic(lookup([message([part])]))).toEqual({ kind: "none" })
})

test("missing_parent_time_sorts_below_present_parent_time_on_a_part_time_tie", () => {
  const noParent = message([toolPart(defaultText, { completed: 5 })], { omitTime: true })
  const withParent = message([toolPart(defaultText.replace("abcdef12", "withparent1"), { completed: 5 })], {
    created: 1,
  })
  expect(findLatestAegisDiagnostic(lookup([withParent, noParent]))).toEqual({
    kind: "found",
    text: defaultText.replace("abcdef12", "withparent1"),
  })
})

test("rejects_invalid_parent_creation_time", () => {
  const invalidParent = message([toolPart(defaultText, { completed: 5 })], { created: Number.NaN })
  expect(findLatestAegisDiagnostic(lookup([invalidParent]))).toEqual({ kind: "none" })
})

test("excludes_staged_revert_boundary_and_later_messages", () => {
  const before = candidate(defaultText, { completed: 5 })
  const boundary = candidate(defaultText.replace("abcdef12", "boundary12"), { completed: 50 })
  const after = candidate(defaultText.replace("abcdef12", "aftermsg12"), { completed: 100 })
  const messages = [
    { ...before, id: "before" },
    { ...boundary, id: "boundary" },
    { ...after, id: "after" },
  ]
  expect(findLatestAegisDiagnostic(lookup(messages, "boundary"))).toEqual({ kind: "found", text: defaultText })
})

test("returns_unavailable_when_revert_boundary_missing_from_loaded_messages", () => {
  expect(findLatestAegisDiagnostic(lookup([candidate()], "missing"))).toEqual({ kind: "unavailable" })
})

test("returns_unavailable_for_unknown_transcript_state", () => {
  expect(findLatestAegisDiagnostic({ kind: "unavailable" })).toEqual({ kind: "unavailable" })
})

test("returns_none_for_known_transcript_without_candidate", () => {
  expect(findLatestAegisDiagnostic(lookup([message([{ type: "text", text: defaultText }])]))).toEqual({
    kind: "none",
  })
})

test("rejects_throwing_or_malformed_data_safely", () => {
  expect(() => findLatestAegisDiagnostic(lookup([null, {}, message([toolPart(defaultText, { status: "running" })])]))).not.toThrow()
  expect(findLatestAegisDiagnostic(lookup([null, {}]))).toEqual({ kind: "none" })
  const throwingMessages = new Proxy([], { get: () => { throw new Error("synthetic") } })
  expect(findLatestAegisDiagnostic(lookup(throwingMessages))).toEqual({ kind: "unavailable" })
})

test("accepts an error result from the live TUI store, which keeps empty keys", () => {
  // OpenCode 2.5.1 builds the live error state with `content` and `metadata` set to undefined.
  const part = toolPart(defaultText, { status: "error" })
  const live = { ...part, state: { ...part.state, content: undefined, metadata: undefined } }
  expect(findLatestAegisDiagnostic({ kind: "ready", messages: [message([live])] }))
    .toEqual({ kind: "found", text: defaultText })
})
