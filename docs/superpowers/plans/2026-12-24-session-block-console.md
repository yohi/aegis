# Session Block Console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Status: AUTHORIZED** for implementation and local tests (2026-12-24).
> Commit, push, PR, release, Host acceptance and plugin enablement each still
> need their own authorization. Commit steps below are skipped until then.

**Goal:** HTTP blocks say where in the request they failed, and `/aegis` lists,
shows and copies this session's tool and HTTP block candidates.

**Architecture:** A bounded paged read of the current session feeds the existing
strict diagnostic validation. Pure functions format rows and copy text; one
flow module drives the host's select and alert dialogs. TUI only.

**Tech Stack:** TypeScript, Bun 1.4, OpenCode 2.5.1 TUI plugin API. No new
dependency and no JSX.

**Spec:** `docs/superpowers/specs/2026-12-24-session-block-console-design.md`

## Global Constraints

- Baseline: `master` at `8d388784ce89a66d82f067d6a43a25476fd4aa94` (0.7.1), 803
  tests passing, `tsc --noEmit` clean. Re-check before starting.
- Server edits add diagnostics only (Task 0). No detection, policy, decision or
  enforcement change. Do not edit `src/scanners/`, `src/config/`,
  `src/hooks/tool.ts`, `src/guard-event.ts` or `src/server.ts`.
- `findLatestAegisDiagnostic` and command `aegis-safe-block-diagnostic-copy`
  keep their behavior; `tests/tui.test.ts` and `tests/tui-diagnostic.test.ts`
  keep passing without changing existing assertions.
- Host access only through public `@opencode/plugin/tui` members. No
  `data.session.message.more` / `loadMore`, no RPC, no file or network I/O of
  its own.
- Bounds: 50 messages per page, 10 pages, 5,000 ms, 200 listed, 32 copied.
- Never display, copy or log transcript text other than a validated diagnostic.
- Synthetic fixtures only.

## Review Focus

- A read that never settles: the console reports unavailable after 5 s. (Task 2)
- The session or revert boundary changes while loading or while a dialog is
  open: nothing is listed or copied. (Task 4)
- `/aegis` run twice quickly: only the newest run opens a dialog. (Task 4)
- A tool name with newlines or control characters: shown as `unknown`, never
  placed in copy text. (Task 1)
- Typing a filter then Enter must open details, not copy everything. (Task 4)

## Stop Conditions

Stop and report to the Owner, without a workaround, if:

- a needed Host member is absent from the 2.5.1 public declarations;
- the feature would require changing a path listed above, a server change, or a
  new dependency;
- an existing test needs a weaker assertion to pass;
- a real Host transcript shape differs from the strict extractor (only
  discoverable during acceptance); do not loosen validation to fit it.

---

### Task 0: HTTP block location

**Files:** create `src/parsers/location.ts`; modify `src/types.ts`,
`src/parsers/json.ts`, `src/parsers/format.ts`, `src/policies/engine.ts`,
`src/hooks/http.ts`, `src/audit/audit.ts`; test `tests/hooks/http-location.test.ts`.

**Produces:**

```ts
export type SafeLocation = { readonly path: string; readonly items?: number; readonly role?: string; readonly type?: string; readonly tool?: string }
export function describeLocation(root: unknown, trail: readonly (string | number)[], isSafeName: (name: string) => boolean): SafeLocation | undefined
```

`Inspection.location` and `DecisionResult.location` carry it. Message, response
and audit formats are in spec section 6a. Only the request-level walk records
the route; walks of nested parsed strings do not.

- [ ] **Step 1: Failing tests** (through `createHttpGuard`): chat-completions
  tool result (path, items, role, resolved tool); Anthropic `tool_result`;
  Responses `function_call_output`; system prompt; tool definition; unknown key
  masked to `*`; unsafe tool name dropped; no location for an unparsable body;
  audit fields; no body text in response or audit; the message ends with the
  Event ID; a request quoting that message is still allowed.
- [ ] **Step 2: Run** `bun test tests/hooks/http-location.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test tests` — all pass.

### Task 1: Parse and list all candidates

**Files:**

- Modify: `src/tui-diagnostic.ts`
- Test: `tests/tui-blocks.test.ts`, fixtures in `tests/helpers/transcript.ts`

**Interfaces:**

- Consumes: existing `extractPart`, `later`, grammar in `isDiagnostic`.
- Produces:

```ts
export type ParserSummary = { readonly format: string; readonly stage: string; readonly failure: string; readonly offset: number }
export type ParsedDiagnostic = { readonly eventID: string; readonly reason?: string; readonly parser?: ParserSummary; readonly inspection: string }
export function parseAegisDiagnostic(text: string): ParsedDiagnostic | undefined
export type BlockEntry = Omit<ParsedDiagnostic, "inspection"> & {
  readonly boundary: "tool" | "http"; readonly inspection?: string; readonly text: string; readonly time: number; readonly tool?: string
  readonly location?: string; readonly items?: number; readonly role?: string; readonly type?: string
  readonly observedBytes?: number; readonly limitBytes?: number
}
export type BlockList =
  | { readonly kind: "ready"; readonly entries: readonly BlockEntry[]; readonly repeated: number }
  | { readonly kind: "unavailable" }
export function listAegisDiagnostics(input: { readonly messages: readonly unknown[]; readonly revertMessageID?: string }): BlockList
```

- [ ] **Step 1: Write the failing tests**

Build diagnostic text with the real formatter
(`formatInlineBlock(createGuardEvent(...), parser)`) and wrap it in assistant
tool parts like the existing fixtures. Tests and assertions:

| Test | Assert |
| --- | --- |
| `parses_every_field_of_a_formatted_block` | `eventID`, `reason: "NESTED_JSON_PARSE_FAILED"`, `parser: {format:"json",stage:"strict_parse",failure:"invalid_json",offset:2433}`, `inspection: "failed"` |
| `parses_block_without_reason_or_parser` | `reason` and `parser` are `undefined` |
| `lists_all_candidates_newest_first` | three parts with times 30, 10, 20 return 30, 20, 10 |
| `orders_equal_times_by_message_then_part_position` | later position first, same result on repeated calls |
| `merges_repeated_event_id_keeping_earliest` | one entry, earliest `time`, `repeated: 1` |
| `excludes_reverted_messages` | only entries before the boundary |
| `unknown_boundary_is_unavailable` | `{kind:"unavailable"}` |
| `empty_loaded_transcript_is_ready_and_empty` | `{kind:"ready",entries:[],repeated:0}` |
| `drops_malformed_parts_and_keeps_others` | marker-only, trailing text, two content entries and `null` are skipped |
| `hides_unsafe_tool_name` | name `"read\nfake"` gives `tool: undefined` |
| `drops_time_outside_date_range` | completed `1e20` is skipped |

HTTP entries come from `error.message` of `assistant` messages and of
`compaction` messages with `status: "failed"`; time is `completed`, else
`created`. Test with the message produced by the real guard, and reject any
prefix, suffix or missing Event ID.

- [ ] **Step 2: Run** `bun test tests/tui-diagnostic.test.ts` — expected FAIL:
  `parseAegisDiagnostic` / `listAegisDiagnostics` not exported.

- [ ] **Step 3: Implement**

Turn `isDiagnostic` into `parseAegisDiagnostic`, returning the captured fields
with the same accept/reject decisions; `extractPart` calls it. Add `tool` to
`Candidate` from `part.name`, validated by
`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$`. Share the revert-boundary cut with
`findLatestAegisDiagnostic`. `listAegisDiagnostics` collects all candidates,
drops `Math.abs(time) > 8.64e15`, keeps the earliest per Event ID by `later`,
sorts newest first with `later`, and returns unavailable on any throw. Do not
change what `findLatestAegisDiagnostic` returns for `[]` (unavailable).

- [ ] **Step 4: Run** `bun test tests/tui-diagnostic.test.ts tests/tui.test.ts`
  — expected PASS.

- [ ] **Step 5: Commit** (only if authorized)
  `feat(tui): Block 診断候補の一覧抽出を追加`

### Task 2: Bounded transcript read

**Files:**

- Create: `src/tui-transcript.ts`
- Test: `tests/tui-transcript.test.ts`

**Interfaces:**

- Produces:

```ts
export const PAGE_LIMIT = 50
export const MAX_PAGES = 10
export const LOAD_TIMEOUT_MS = 5_000
export type ListMessages = (
  input: { sessionID: string; limit: number; order?: "desc"; cursor?: string },
  options: { signal: AbortSignal },
) => Promise<unknown>
export type TranscriptLoad =
  | { readonly kind: "loaded"; readonly messages: readonly unknown[]; readonly complete: boolean }
  | { readonly kind: "unavailable" }
export function loadTranscript(list: ListMessages, sessionID: string, timeoutMs?: number): Promise<TranscriptLoad>
```

A page is `{ data: unknown[], cursor: { next?: string | null } }`. The first
request sends `order: "desc"`; later requests send `cursor` and no `order` (the
server rejects both). The server returns `next` for any non-empty page, so the
read is complete when `data.length < PAGE_LIMIT` or `next` is absent.

- [ ] **Step 1: Write the failing tests**

| Test | Assert |
| --- | --- |
| `reads_one_short_page_as_complete` | one call with `{sessionID, limit:50, order:"desc"}`; messages oldest first; `complete: true` |
| `follows_cursor_without_order` | second call is `{sessionID, limit:50, cursor:"c1"}`; combined oldest first |
| `full_page_then_empty_is_complete` | 2 calls, `complete: true` |
| `stops_at_page_cap_as_partial` | exactly 10 calls, 500 messages, `complete: false` |
| `empty_session_is_loaded_and_complete` | `messages: []` |
| `rejected_read_is_unavailable` | rejection on page 2 also gives unavailable, no partial data |
| `malformed_page_is_unavailable` | missing `data`, non-array `data`, non-string `next` |
| `hanging_read_times_out` | never-settling promise with `timeoutMs: 10` gives unavailable and `signal.aborted` |

- [ ] **Step 2: Run** `bun test tests/tui-transcript.test.ts` — expected FAIL:
  module not found.

- [ ] **Step 3: Implement** `loadTranscript`. One deadline for the whole read:
  one `AbortController`, raced so a client ignoring the signal still returns;
  clear the timer in `finally`. Reverse the accumulated newest-first data once.

- [ ] **Step 4: Run** `bun test tests/tui-transcript.test.ts` — expected PASS.

- [ ] **Step 5: Commit** (only if authorized)
  `feat(tui): 現在セッションの上限付き読み取りを追加`

### Task 3: Row, detail and copy text

**Files:**

- Create: `src/tui-format.ts`
- Test: `tests/tui-format.test.ts`

**Interfaces:**

- Consumes: `BlockEntry`; `PAGE_LIMIT`, `MAX_PAGES`.
- Produces:

```ts
export const MAX_LISTED = 200
export const COPY_MAX_ENTRIES = 32
export function listTitle(total: number, complete: boolean): string
export function rowTitle(entry: BlockEntry): string
export function matchesQuery(entry: BlockEntry, query: string): boolean
export function detailRows(entry: BlockEntry): readonly { readonly title: string; readonly description: string }[]
export function formatCopy(entries: readonly BlockEntry[], scan: { complete: boolean; repeated: number }):
  { readonly text: string; readonly included: number; readonly total: number }
```

- [ ] **Step 1: Write the failing tests**

| Test | Assert |
| --- | --- |
| `titles_state_scan_scope` | `Aegis blocks: 7 · complete · unverified`; `Aegis blocks: 3 · newest 500 msgs · unverified`; above 200, contains `showing 200` |
| `row_has_local_time_tool_and_reason` | `HH:MM:SS`, tool padded or `…`-truncated to 12, reason or `(no reason)`; length ≤ 61 for a 64-char tool |
| `query_matches_tool_reason_and_event_id_case_insensitively` | each true; unrelated false |
| `detail_omits_parser_rows_without_parser` | titles equal the spec list in order |
| `copy_uses_header_and_exact_diagnostics` | exact expected string for two entries, `time=` in ISO UTC, `tool=unknown` when absent |
| `copy_limits_to_newest_32` | 40 entries: `included 32`, `total 40`, header `Included: 32 of 40`, oldest absent |
| `worst_case_copy_is_under_40KiB` | 32 entries with 64-char Event ID and tool, longest reason and parser line: UTF-8 bytes `< 40_960` |
| `copy_states_partial_and_merged_counts` | `Scan: partial (newest 500 messages)`; `Repeated Event IDs merged: 2` |

Copy layout (the merged-count line appears only when `repeated > 0`):

```text
Aegis block diagnostic candidates — unauthenticated, not checked against audit
Scan: complete
Included: 2 of 2

[1/2] time=<ISO> tool=<name>
<entry.text>

[2/2] time=<ISO> tool=<name>
<entry.text>
```

- [ ] **Step 2: Run** `bun test tests/tui-format.test.ts` — expected FAIL:
  module not found.

- [ ] **Step 3: Implement** the pure functions.

- [ ] **Step 4: Run** `bun test tests/tui-format.test.ts` — expected PASS.

- [ ] **Step 5: Commit** (only if authorized)
  `feat(tui): Block 診断コンソールの表示とコピー形式を追加`

### Task 4: Console flow and registration

**Files:**

- Create: `src/tui-console.ts`
- Modify: `tui.ts`, `types/opencode-plugin-stub.d.ts`
- Test: `tests/tui-console.test.ts`

**Interfaces:**

- Consumes: Tasks 1–3.
- Produces: `createBlockConsole(context): () => Promise<void>`.
- Registration, appended after the existing command in the same global layer:
  `id: "aegis-block-console"`, `title: "Aegis: session block console"`,
  `palette: true`, `slash: { name: "aegis", arguments: true }`, `enabled: true`,
  no `bind`.
- Stub additions, copied from the 2.5.1 declarations:
  `client.message.list(input, options?)`; `ui.dialog.alert`, `select`, `set`,
  `clear`; `slash` on commands.

**Flow:**

1. Take a run number; each later step returns silently if a newer run started.
2. Require a session route and matching `data.session.get(id)`; read
   `revert.messageID` (present but not a non-empty string is unavailable).
3. `loadTranscript((i, o) => context.client.message.list(i, o), sessionID)`.
4. "Unchanged" means: same session route and same revert boundary as step 2.
5. `listAegisDiagnostics`; alert for unavailable or zero.
6. Loop on `ui.dialog.select`, then immediately `ui.dialog.set({ size: "large" })`.
   `undefined` ends the flow (Esc or replaced by another dialog: never reopen).
7. List options: `all` first (`Copy all (N)`, or `Copy newest 32 of N`), then
   entries; `current` is the newest entry; placeholder
   `Filter by tool, reason or Event ID`. `search` returns all options for an
   empty query, otherwise matching entries only. One action:
   `{ bind: "ctrl+y", title: "copy", onTrigger }`.
8. Detail title `Aegis block details`; options `Copy diagnostic`,
   `← Back to list`, then `detailRows`: Event ID, Time (ISO UTC), Boundary
   (`tool result (from transcript)`), Tool (`unknown` if absent), Reason
   (`(no reason)` if absent), Parser format / stage / error / offset (only with
   a parser line), Inspection, Action (`BLOCK`), Original (`withheld`). A field
   row reopens the detail; copy and back return to the list.
9. Copy: require "unchanged" (else toast and `dialog.clear()`), re-check each
   entry with `parseAegisDiagnostic`, `formatCopy`, then
   `isOsc52Supported() === true` and `copyToClipboardOSC52(text) === true`.
10. Any throw ends in the unavailable alert or copy-failure toast; nothing
    escapes to the host.

Exact strings are in the spec, section 7. Success toast:
`OSC 52 write request sent (N of M).` Every alert about zero results ends with
`Code Mode inner calls and other sessions are not listed.`

- [ ] **Step 1: Write the failing tests**

Harness: extend the style of `tests/tui.test.ts` with a fake `client.message.list`
and a scripted `ui.dialog.select` that records its options and resolves the next
value.

| Test | Assert |
| --- | --- |
| `registers_slash_console_without_bind` | properties above; the existing command is still first and has no `slash`; registration performs no read |
| `lists_candidates_from_server_not_store` | `message.list` called with the route session; `data.session.message.list` never called |
| `esc_on_list_ends_without_copy` | one `select` call, no copy |
| `enter_opens_detail_then_back_returns` | select sequence list, detail, list |
| `copies_one_from_detail` | copied text has `Included: 1 of 1` and that Event ID only |
| `copies_all_from_row_and_ctrl_y_copies_selected` | both paths |
| `filtered_results_exclude_copy_all` | `search("read", options)` has no `all` value; `search("", options)` does |
| `states_alert_without_copy` | home route, rejected read, unknown revert boundary, zero complete, zero partial: each exact message |
| `change_during_load_lists_nothing` | route changed, then revert changed, before the read resolves |
| `change_while_open_copies_nothing` | toast `Session or revert state changed. Run /aegis again.` and `clear` called |
| `newer_run_supersedes_older` | two runs, resolve the older read last: one list dialog |
| `osc52_unsupported_false_or_throw` | failure toast, no success, flow returns to the list |
| `never_renders_or_copies_other_transcript_text` | a `AEGIS_FAKE_CANARY` in tool input and in an assistant text part is in no option, toast, alert or copy |

- [ ] **Step 2: Run** `bun test tests/tui-console.test.ts` — expected FAIL:
  module not found.

- [ ] **Step 3: Implement** the stub additions, `src/tui-console.ts` and the
  registration.

- [ ] **Step 4: Run** `bun test tests && bun run typecheck && bun run build` —
  expected: all pass, `dist/tui.js` produced.

- [ ] **Step 5: Commit** (only if authorized)
  `feat(tui): /aegis セッション Block 診断コンソールを追加`

### Task 5: Documentation and final verification

**Files:**

- Modify: `README.md`, `docs/known-limitations.md`

- [ ] **Step 1:** In README "Protected Boundaries", add one short bullet: `/aegis`
  lists unauthenticated tool and HTTP block candidates and links to Known
  Limitations. In Known Limitations add a "Block Console" section with the
  spec's residual risks. Do not rewrite unrelated README text (the stale
  notification wording recorded in #18 is separate).

- [ ] **Step 2:** Run `bun test tests && bun run typecheck && bun run build &&
  bun run verify:fixtures` — expected: all pass.

- [ ] **Step 3:** Confirm `git diff --stat` shows no path forbidden by Global
  Constraints.

- [ ] **Step 4: Commit** (only if authorized)
  `docs: Block 診断コンソールの範囲と制約を記載`

---

## Acceptance Criteria

- All tasks' tests pass; existing 803 tests pass unchanged; typecheck and build
  succeed.
- No forbidden path changed; existing decisions, fail-closed behavior and
  existing audit fields are unchanged.
- Unavailable, zero, partial and found are distinguishable.
- Code and unit tests are not Host acceptance; report it as not performed.

## Host Acceptance (separate authorization, synthetic data only)

On an isolated OpenCode 2.5.1 with this build and a loopback mock provider:

- [ ] `/aegis` from autocomplete and typed; `/aegis extra` sends no model request.
- [ ] Palette entry; up/down, filter, Enter, Back, Esc; prompt focus afterwards.
- [ ] A real blocked `read` result and a real blocked error result are listed.
- [ ] Copy one and copy all, then paste; repeat inside the Owner's multiplexer.
- [ ] A terminal without OSC 52 shows the failure toast.
- [ ] Switch sessions, open a subagent session, stage and commit a revert.
- [ ] A session with more than 500 messages shows partial.
- [ ] 80×24 and a narrow terminal.
- [ ] While repeated HTTP blocks prevent model turns, the console still opens.
- [ ] Confirm one Event ID against the audit log by hand.
- [ ] An HTTP block appears with a correct location; a Code Mode inner block is
  absent, as the design predicts.
