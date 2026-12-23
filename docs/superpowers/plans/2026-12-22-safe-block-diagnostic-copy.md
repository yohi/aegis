# Safe Block Diagnostic Copy — Implementation Plan

> **Status: IMPLEMENTATION AUTHORIZED WITH LIMITED ADOPTION.** The Owner
> explicitly accepts unverified Aegis provenance and possible acceptance of a
> complete grammar-matching synthetic counterfeit as an unauthenticated
> candidate. Human/Palette-origin and terminal-focus proof are not required.
> The Owner accepts that another Host dispatch path may invoke the run handler.
> Aegis-initiated automatic invocation, automatic paste, and automatic
> submission remain prohibited. This decision clears the residual-risk
> implementation HOLD only; it does not authorize Host acceptance, commits,
> pushes, GitHub writes, merges, releases, or work beyond the listed scope.

**Goal:** Let an owner explicitly copy one complete, safe-looking Aegis block
diagnostic candidate from the current route's loaded, active transcript and
paste it using OpenCode's ordinary paste action. The candidate's provenance is
not authenticated by public message data or text format.

**Architecture:** A pure extractor accepts only exact complete strings matching
the bounded current `formatInlineBlock` grammar, from unambiguous public Tool
Result shapes in the active session's loaded transcript. It excludes messages
at and after a known staged-revert boundary, ranks eligible candidates using
part timestamps and deterministic transcript order, and returns found/none/
unavailable. A global, palette-discoverable TUI command rechecks route and
session state when run and sends the exact candidate only via explicit OSC 52
copy request.

**Tech stack:** TypeScript; Bun tests. Target Host: OpenCode v2.5.1 with
OpenTUI v0.9.13. The v0.8.0 declaration is not the Host version.

**Spec:** `docs/superpowers/specs/2026-12-22-safe-block-diagnostic-copy-design.md`

## Global constraints

- This plan records the limited Owner authorization stated above; it does not
  authorize work beyond the listed files, tests, and boundaries.
- Use only the active route session's public data APIs; no private Host
  structures, extra synchronization, another-session search, or fallback
  inference.
- “Latest” is only within the currently loaded and active transcript, not the
  full session history.
- Respect `session.get(sessionID).revert.messageID`: no boundary means all
  loaded messages are eligible; a known boundary excludes the boundary message
  and all later transcript entries. Missing boundary ID, unknown/unloaded
  revert state, failed route/session fetch, or malformed required data returns
  unavailable. Never compare IDs lexically.
- The public `data.session.message.list(sessionID)` API can return an empty
  array before transcript data is loaded and exposes no separate loaded-state
  signal. Treat every empty response as unavailable with no copy. A non-empty
  list with no eligible candidate is none. A genuinely empty Session cannot be
  distinguished from unloaded state and is also unavailable. Do not add sync
  or inspect private cache state.
- Exact candidate grammar, message shapes, timestamp ranking, result type,
  Owner residual-risk decision, and test cases are specified in the design and
  repeated below where needed. Do not improvise.
- Aegis must not invoke the command automatically. `run` is reached when the
  Host invokes the registered command, then rechecks the current route. Do not
  claim that this proves a Human/Palette origin or terminal focus: the public
  keymap has `dispatch(id, input?)` and `run` has no required origin argument.
  If either proof is required, implementation stays HOLD until an approved,
  verifiable public contract is identified.
- A full-text synthetic counterfeit that matches the grammar is
  indistinguishable through existing public APIs. Do not claim text validation
  authenticates Aegis provenance or rejects all forgeries.
- Palette registration must use a fixed unique ID, `mode: "global"`,
  `palette: true`, and no `bind`; do not add a slash command, assign a key, or
  paste automatically. Keep the command discoverable without session reads in
  `enabled`; recheck current route and session eligibility when run.
- Check `isOsc52Supported()` before calling `copyToClipboardOSC52(text)`.
  `true` is acceptance of a write request, not OS clipboard readback. Never
  read back or fallback to another copy channel.
- Preserve existing Block enforcement and formatter behavior; TUI failures
  must not mutate the blocked Tool Result or server enforcement state.
- Use synthetic fixtures only; never use real sensitive data.
- Host API claims and stubs must be checked against pinned public declarations
  for OpenCode v2.5.1 and OpenTUI v0.9.13 before implementation.

## Review focus

- Distinguish format-candidate matching from Aegis-origin authentication.
- Reject marker-only, partial, malformed, oversized, or extra-text candidates;
  intentionally accept a synthetic counterfeit that is a full grammar match
  only as an unauthenticated candidate.
- Enforce the exact `assistant.content[] → type: "tool" → state.status`
  discriminant. Completed state has exactly one text content item and no extra
  content; error state uses the entire `state.error.message` and rejects
  optional `state.content`. Do not concatenate or extract from other fields.
- Exclude staged-reverted messages, fail closed for unknown boundaries, and
  never use message ID order.
- If `part.time.completed` is present but invalid/non-finite, reject without
  falling back. Only when it is absent may finite `part.time.created` be used.
  If both are absent, reject. Parent message creation time is only a
  tie-breaker.
- Ensure route/session errors, unsupported/false/throw OSC 52 outcomes, or
  missing diagnostics yield safe notifications without fallback.
- Keep the full-text counterfeit residual risk explicit as an Owner-accepted
  limitation; do not describe a matching candidate as authenticated.

---

## File map (authorized implementation scope)

- `src/tui-diagnostic.ts`: pure public-data parser and candidate selection.
- `tests/tui-diagnostic.test.ts`: synthetic fixtures for grammar, shapes,
  transcript boundary, and ordering.
- `tui.ts`: palette action, route/session recheck, safe notices, OSC 52 request.
- `types/opencode-plugin-stub.d.ts`: minimum verified public API surface only.
- `tests/tui.test.ts`: command registration, route gates, clipboard outcomes,
  and enforcement non-interference.

The implementation plan has two logical commit boundaries. The current Owner
request prohibits creating either commit.

### Task 1: Extract complete diagnostic candidates from active transcript data

**Files:**

- Create: `src/tui-diagnostic.ts`
- Create: `tests/tui-diagnostic.test.ts`

**Input/output contract:**

```ts
type TranscriptLookup =
  | { kind: "ready"; messages: readonly unknown[]; revertMessageID?: string }
  | { kind: "unavailable" }

type DiagnosticLookup =
  | { kind: "found"; text: string }
  | { kind: "none" }
  | { kind: "unavailable" }

function findLatestAegisDiagnostic(input: TranscriptLookup): DiagnosticLookup
```

`ready` with no `revertMessageID` means there is no staged-revert boundary.
When an ID is present, find its exact entry in the returned transcript order
and consider only earlier messages. If the ID is absent, return unavailable.
`unavailable` input returns unavailable. Do not infer whether missing state
means no revert; the caller must provide a known ready state.

**Candidate grammar:**

- Full text only, UTF-8 length at most 1,024 bytes, with LF separators and no
  trimming, normalization, concatenation, suffix extraction, or reconstruction.
- Required lines in order: exact Aegis marker; Event ID; optional Reason;
  optional Parser; Inspection; `Applied Action: BLOCK`; exact
  `Original content withheld.`; exact Next line.
- Event ID is exactly 8–64 ASCII `[A-Za-z0-9_-]`.
- Reason is absent or one exact current `InspectionReason` literal.
- Parser is absent or has exact format `json|jsonl`, stage
  `candidate_balance|strict_parse|fence`, failure
  `unclosed_container|mismatched_closer|invalid_json|duplicate_keys|unclosed_fence`,
  and canonical decimal integer offset 0–16,777,216 inclusive.
- Inspection is exactly `complete|failed|not_inspected|unknown`.
- Next text depends on Reason: `DATABASE_ALLOWLIST` selects
  `review the configured source allowlist; keep protection enabled.`;
  `POLICY_BLOCK` selects
  `review the source policy and boundary; keep protection enabled.`; all
  other or absent reasons select
  `inspect the input structure or configured limits; keep protection enabled.`
- Reject blank/extra lines, leading/trailing whitespace, extra fields, suffixes,
  malformed order, marker-only fallback, and incomplete strings.

**Accepted data shape:**

- The outer value is an assistant message with `content` array.
- Candidate is one `type: "tool"` content part with a recognized state status.
- `completed`: `state.content` has exactly one item, exactly `type: "text"`,
  with a string equal to the whole candidate. Additional content items,
  additional/contradictory content fields, or another part to concatenate are
  rejected.
- `error`: `state.error.message` is the whole candidate string and
  `state.content` is absent. Error plus content is ambiguous and rejected.
- Any malformed discriminant, non-text content, file content, extra payload
  that makes the shape ambiguous, or candidate found in another field is
  rejected.
- These rules reflect the reviewed v2.5.1 schema and Aegis's current Tool
  Result replacement contract; they do not attest that this text came from
  Aegis.

**Ordering:**

- If `part.time.completed` is present, require it to be finite numeric; reject
  the candidate if it is invalid/non-finite, without fallback.
- Only if `part.time.completed` is absent, use finite numeric
  `part.time.created`. If both fields are absent, or the selected value is
  invalid/non-finite, reject the candidate.
- If parent `message.time.created` is supplied but not a finite number, reject
  candidate. It is a tie-breaker only, never a fallback.
- Sort ascending by selected part timestamp, then parent creation timestamp
  when available, then message transcript order, then part order; select the
  greatest tuple. Missing parent time does not invalidate otherwise valid
  part-time data and sorts below a present parent time on a part-time tie.
- Never use message IDs as timestamps or tie-breakers.

- [ ] **Step 1: Write failing extractor tests**

  Add synthetic fixtures and assert exact `DiagnosticLookup` outputs:

  - `returns_normal_completed_formatter_fixture`: current normal formatter
    text in a completed single-text Tool Result returns found with byte-exact
    text.
  - `returns_normal_error_formatter_fixture`: exact text in `error.message`
    with no `state.content` returns found.
  - `rejects_marker_only_fallback`: returns none.
  - `accepts_full_text_synthetic_counterfeit_as_unverified_candidate`: every
    line is syntactically valid but manually authored; returns found. This is
    the explicit proof that grammar match is not origin authentication.
  - `rejects_noncanonical_event_id_and_parser_offset`: invalid Event ID
    character/length and offset above 16,777,216 or noncanonical number each
    returns none.
  - `rejects_exact_candidate_with_suffix_or_extra_text`: exact candidate plus
    suffix, extra line, or whitespace returns none.
  - `rejects_extra_file_or_text_and_multiple_content_items`: file, second text
    item, or other extra content returns none; no concatenation occurs.
  - `rejects_error_with_optional_content`: error message plus content returns
    none.
  - `selects_latest_part_time_then_parent_and_transcript_order`: verifies
    completed-before-created selection, parent-only tie-break, message order,
    and part order.
  - `rejects_invalid_completed_without_created_fallback`: present NaN,
    Infinity, string, or null completion time rejects even when creation time
    is finite.
  - `uses_created_only_when_completed_is_absent`: missing completion with
    finite creation time uses creation time.
  - `rejects_when_both_part_times_are_absent`: neither completion nor creation
    time is eligible.
  - `excludes_staged_revert_boundary_and_later_messages`: candidate before
    boundary is eligible; boundary and after are excluded.
  - `returns_unavailable_when_revert_boundary_missing_from_loaded_messages`:
    returns unavailable without considering candidates.
  - `returns_unavailable_for_unknown_transcript_state`: does not infer absent
    revert state.
  - `returns_none_for_known_transcript_without_candidate`: distinguishes
    known no-candidate from unavailable.
  - `rejects_throwing_or_malformed_data_safely`: returns unavailable or skips
    malformed candidate without throwing or leaking fields.

  No fixture contains real confidential data or payload-like canaries.

- [ ] **Step 2: Run extractor tests and verify RED**

  Run: `bun test tests/tui-diagnostic.test.ts`

  Expected: fail because the extractor is not implemented. If tests pass before
  implementation, investigate fixture wiring instead of treating that as RED.

- [ ] **Step 3: Implement the pure extractor**

  Implement the exact `TranscriptLookup`/`DiagnosticLookup` signatures,
  candidate grammar, content shape, staged-revert boundary, and ranking above.
  Use no Host APIs, RPC, persistence, or server changes. Candidate validation
  must not claim or infer provenance authentication.

- [ ] **Step 4: Run extractor tests and verify GREEN**

  Run: `bun test tests/tui-diagnostic.test.ts`

  Expected: all listed fixtures pass with exact result kinds and text.

- [ ] **Step 5: Commit Task 1 (only after authorization)**

  Commit extractor and tests with a Japanese Conventional Commit message.
  This commit is prohibited by the current Owner request.

### Task 2: Register Palette-available OSC 52 copy command

**Files:**

- Modify: `tui.ts`
- Modify: `types/opencode-plugin-stub.d.ts`
- Modify: `tests/tui.test.ts`

**Host contracts to verify before coding:**

- Verify against OpenCode v2.5.1 public declarations:
  `ui.router.current()`, `data.session.get(sessionID)`,
  `data.session.message.list(sessionID)`, route shape, session revert shape,
  assistant/tool message and timestamp types, keymap registration, and toast.
  In `packages/plugin/src/tui/context.ts`, verify the optional
  `KeymapCommand.run(input?, event?)` and public `keymap.dispatch(id, input?)`
  contract; neither proves Palette or Human origin.
- Verify against the actual Host's OpenTUI v0.9.13 declaration:
  `isOsc52Supported()` and `copyToClipboardOSC52(text)`.
  The supplied `packages/core/src/renderer.ts` evidence describes terminal
  focus as private; do not add a focus gate based on private state or assume
  focus/blur notifications prove initial focus or command origin.
  Do not rely on OpenTUI v0.8.0 as the Host version.
- Stub only the exact public surface consumed. If the actual declaration
  differs, stop and return to document review; do not invent an API.

**Registration and runtime contract:**

- Register one `keymap.layer` with fixed unique ID
  `aegis-safe-block-diagnostic-copy`, `mode: "global"`, and `palette: true`.
  Register a named command in that layer; omit `bind` entirely so no key is
  assigned. Its `enabled` check must not read session data or cache route
  eligibility; the run handler rechecks all route/session state. Add no slash
  command.
- Command `enabled` may report discoverability, but must not cache route
  eligibility or session data. At `run`, re-read `ui.router.current()` and
  proceed only for a current `"session"` route with a valid session ID.
- In the same route session, fetch `data.session.get(sessionID)` and
  `data.session.message.list(sessionID)`; derive known revert state and pass
  it to `findLatestAegisDiagnostic`. No other session ID, additional sync,
  fallback lookup, or ID-order approximation is allowed.
- Route/session throw, missing session/message data, unknown revert state, or
  absent boundary ID, or an empty message-list response maps to a fixed safe
  unavailable toast and no copy.
  Known transcript with no candidate maps to a fixed no-diagnostic toast and
  no copy.
- Check OSC 52 support, then call `copyToClipboardOSC52(text)` once. Unsupported,
  missing, false, or thrown outcomes map to a fixed safe failure toast and no
  fallback. `true` can be described only as “OSC 52 write request sent”; do not
  assert OS clipboard contents or paste success.
- Never put candidate text, message contents, session ID, or exception detail
  in a toast. Do not change server state or the Tool Result object.
- Do not claim the public run handler proves Human or Palette origin; the Host
  may dispatch by ID and the run callback has no required origin argument.
  This plan checks only that Aegis does not auto-invoke and that a Host run
  rechecks the current session route. No terminal-focus gate is specified.

- [ ] **Step 1: Write failing command tests**

  Add synthetic public-context tests:

  - `registers_unique_global_palette_command_without_bind`: asserts exact
    fixed ID, `mode: "global"`, `palette: true`, no bind, and no slash action.
  - `copies_latest_visible_diagnostic_from_current_route_session`: route
    session ID is used for both public reads; exact candidate is passed once.
  - `registration_does_not_invoke_command`: registration by itself does not
    read session data, call the renderer, or copy.
  - `run_requires_current_session_route`: a Host run outside a session route
    performs no session read or copy; a session route is rechecked at run time.
  - `rechecks_route_at_run_time`: route changes after registration; command
    does not use stale route/session state.
  - `respects_staged_revert_and_never_reads_another_session`: only the current
    route session and pre-boundary transcript entries affect selection.
  - `reports_unavailable_for_route_session_or_revert_lookup_failure`: missing,
    malformed, or thrown lookups safely stop before copy.
  - `leaves_clipboard_untouched_without_candidate`: none/unavailable do not
    call renderer copy.
  - `treats_empty_host_message_list_as_unavailable`: empty list response
    reports unavailable and does not copy; a known non-empty list without a
    candidate reports no diagnostic.
  - `reports_missing_false_and_throw_osc52_safely`: unsupported, false return,
    missing method, and throw produce a fixed non-sensitive toast and no
    fallback.
  - `reports_true_only_as_write_request_acceptance`: does not claim clipboard
    readback or successful paste.
  - `copy_failure_does_not_mutate_blocked_tool_result`: original blocked
    Tool Result identity and text are unchanged; no server mutation occurs.

- [ ] **Step 2: Run command tests and verify RED**

  Run: `bun test tests/tui.test.ts`

  Expected: fail because the palette command is not registered. A passing test
  before implementation must be investigated rather than counted as RED.

- [ ] **Step 3: Add verified public stubs and wire command**

  First verify all listed Host contracts at the pinned versions. Extend only
  `types/opencode-plugin-stub.d.ts` with those verified shapes. Implement
  command registration and the run-time route/session/data/revert checks
  exactly as specified. Use fixed safe toast strings. Do not modify source
  enforcement or formatter code.

- [ ] **Step 4: Run focused and full verification**

  Run:

  ```sh
  bun test tests/tui-diagnostic.test.ts tests/tui.test.ts
  bun run typecheck
  bun test tests
  ```

  Expected: all checks pass. The current Owner request authorizes these tests.

- [ ] **Step 5: Separate manual Host acceptance (future separate authorization)**

  On an explicitly authorized OpenCode v2.5.1 / OpenTUI v0.9.13 Host, verify
  Palette discoverability and that the explicit OSC 52 request can be used
  with ordinary paste. Verify unsupported/denied OSC 52 produces only a safe
  notice and no fallback. This is not covered by unit tests and has not been
  performed. Do not use real sensitive content.

- [ ] **Step 6: Commit Task 2 (only after authorization)**

  Commit TUI wiring, verified stubs, and tests with a Japanese Conventional
  Commit message. This commit is prohibited by the current Owner request.

## Implementation gate

**HOLD CLEARED FOR THE LISTED IMPLEMENTATION AND TESTS.** The Owner approved
limited adoption: unverified Aegis provenance and possible acceptance of a
complete grammar-matching synthetic counterfeit are accepted residual risks;
Human/Palette-origin proof and terminal-focus proof are not required. A Host
dispatch path other than the Palette may invoke `run`, but Aegis must not
invoke it automatically. Automatic paste and submission remain prohibited.
Candidate matching must never be described as provenance authentication or a
safety guarantee.

Pinned public contracts for OpenCode v2.5.1 and OpenTUI v0.9.13 must be
confirmed before Task 2 implementation. Implementation and the listed tests
are authorized by the Owner's request. Manual Host acceptance remains
**NOT_RUN** and is not authorized. Commits, pushes, GitHub writes, merges, and
releases are prohibited. Stop after the listed implementation and verification;
do not start another task.
