# Session Block Console — Design

Status: revised and owner-approved for implementation: HTTP block location
plus console in one change.
Implementation plan: `docs/superpowers/plans/2026-12-24-session-block-console.md`.
Related: #18 (open), #27 (closed 2026-12-24), #8 (open).

## 1. Intent

Blocks became frequent enough that the Owner disabled Aegis. Before it can be
re-enabled, the Owner needs to see which tool results were blocked in a session
and collect evidence for any one of them, without asking the model.

The console is an evidence tool. It does not decide whether a block was a false
positive and does not change protection.

### Goals

- Open a native TUI console with `/aegis` for the current session.
- List tool-result and HTTP block candidates, newest first, with time, source
  and reason.
- For an HTTP block, say which part of the request failed, without its text.
- Show details, copy one, or copy all, without any model request.
- Say plainly what was and was not scanned.

### Non-goals and anti-goals

- No unblocking, policy change, COUNT mode, false-positive verdict, content
  recovery, model-based diagnosis, external transmission or audit dashboard.
- No change to detection, policy or blocking decisions. Server changes only add
  diagnostics. No new RPC, persistence or runtime dependency.
- Anti-goal: showing or copying anything outside the validated diagnostic,
  tool name and time, or presenting a candidate as authenticated.

## 2. Verified baseline

| Item | Value |
| --- | --- |
| Repository | `yohi/aegis`, branch `master` |
| HEAD | `8d388784ce89a66d82f067d6a43a25476fd4aa94` (equals `origin` master) |
| Version | 0.7.1 |
| Host | OpenCode 2.5.1, upstream commit `d98c6c183c72d0f9aa66108721b2a27c04936df2`, OpenTUI 0.9.13 |
| Local checks | `bun test tests`: 803 pass, 0 fail; `tsc --noEmit`: clean |

Existing behavior this design builds on:

- `tui.ts` registers one palette command that copies the latest candidate from
  the TUI store (`data.session.message.list`).
- `src/tui-diagnostic.ts` accepts only a complete, exact inline diagnostic in a
  completed or error tool part, honoring the staged-revert boundary.
- `formatInlineBlock` (`src/guard-event.ts`) emits Event ID, optional reason,
  optional parser line, inspection status and fixed lines. It carries no tool
  name or time; those come from the tool part.
- Audit records carry `eventID`, `tool`, `sessionID` and parser fields when
  audit is enabled (`src/audit/audit.ts`, `src/audit/trace.ts`).

## 3. Host API findings (OpenCode 2.5.1 source)

Paths are relative to the upstream repository at the commit above. These are
source readings; nothing was run on a Host.

| Need | Finding | Evidence |
| --- | --- | --- |
| Slash command | Public: `slash: { name, aliases?, arguments? }` | `packages/plugin/src/tui/context.ts:412-438` |
| Local dispatch of `/aegis …` | Only `arguments: true` commands are dispatched when the line is submitted. Others run only from autocomplete, so a dismissed popup or trailing text sends the line to the model | `packages/tui/src/component/prompt/index.tsx:202-212,1301-1314` |
| Palette | `palette: true` | `context.ts:425-426` |
| Dialogs | Public `ui.dialog.select` (filter, custom `search`, key actions), `alert`, `set({ size })` | `context.ts:360-410`, `packages/tui/src/plugin/api.tsx:359-459` |
| Keyboard | Up/down, page, home/end and Enter are built in. Esc closes the dialog and cannot be told apart from another dialog replacing it | `ui/dialog-select.tsx:487-592`, `ui/dialog.tsx:413-454` |
| Focus | The prompt refocuses itself when the dialog stack empties | `component/prompt/index.tsx:837-846` |
| Session ID, revert | `ui.router.current()`, `data.session.get(id).revert` | `context.ts:147-155,501-505` |
| TUI store transcript | Holds the newest 20 messages plus streamed ones; older pages exist only if scrolled to. `[]` also means "not loaded". `more`/`loadMore` are not in the public type | `packages/client/src/solid/data.ts:95,2164-2320`, `context.ts:84-89` |
| Public transcript read | `context.client.message.list({ sessionID, limit ≤ 200, order, cursor })` returns `{ data, cursor }` | `packages/protocol/src/groups/message.ts:23-42`, `packages/server/src/handlers/message.ts` |
| Tool part shape | Matches the existing strict extractor: completed state is `status, input, content, metadata`; an after-hook error becomes `state.error.message` | `packages/schema/src/session-message.ts:151-186`, `packages/core/src/tool.ts:261-304`, `core/src/session/to-session-error.ts:102-103` |
| HTTP block in transcript | Aegis answers with a 400 whose `error.message` becomes an assistant error; the Event ID is a separate body field that the message omits | `src/hooks/http.ts:33-56`, `packages/ai/src/provider-error.ts`, `core/src/session/to-session-error.ts` |
| Clipboard | `renderer.isOsc52Supported()` / `copyToClipboardOSC52(text)`; `true` means the write was issued | `@opentui/core@0.9.13` `renderer.d.ts` |
| Cleanup | Keymap layers are disposed with the plugin; the console keeps no timer, subscription or storage | `context.ts:468-475` |

## 4. Assessment of the request

The console is feasible natively. These points differ from the request.

1. **HTTP blocks need a server change to be useful.** The old message gave a
   reason and an offset inside an unnamed string, so the cause could not be
   found. Section 6a adds the location. Calls made inside Code Mode
   (`execute`) still do not appear: their results go to the script.
2. **Reusing the TUI store cannot meet the state requirements.** It cannot
   separate "unavailable", "empty" and "partial" (section 3).
3. **`c` and `a` keys are unsuitable.** The host select dialog has a focused
   filter input; bare letters would be taken from it. Use `ctrl+y` for the
   selected item and a "Copy all" row.
4. **"Esc Back" is unsuitable.** Esc closes the dialog. Use a "Back to list" row.
5. **Audit states cannot be observed from the TUI** without reading the audit
   file or adding an RPC. The console therefore says "unverified" and does not
   guess whether audit is on.
6. **Filtering and Event ID search are nearly free** through the dialog's
   `search`, so they are in the MVP.
7. **Delivery is a separate step.** A release and enabling the plugin are
   outside this work.

## 5. Approaches

| Approach | Benefit | Cost | Verdict |
| --- | --- | --- | --- |
| A. Extract from the TUI store | Smallest; no I/O | Sees about 20 recent messages after reopening; cannot report partial or empty honestly | Not sufficient alone |
| **A′. Same extractor, bounded `client.message.list`** | Public API; explicit complete / partial / unavailable; same validation | One read-only local request per 50 messages | **Recommended** |
| B. Read the audit log | Confirmed records, includes HTTP | TUI and server may be separate processes with different config, host and environment; rotation; off by default | Rejected for MVP |
| C. Join A′ and audit by Event ID | Separates confirmed from unconfirmed | Needs B plus an authorized server-to-TUI channel that does not exist | Later extension |
| Smaller: one "copy all candidates" command, no UI | Least code | Cannot choose or inspect; no overview | Fallback if the console is rejected |

A′ remains transcript-based. Only the source of messages changes. The existing
latest-candidate command keeps reading the store and is not changed.

## 6. Architecture

```mermaid
flowchart TD
  S["/aegis or palette"] --> R{session route?}
  R -- no --> U[Unavailable alert]
  R -- yes --> L["loadTranscript<br/>client.message.list, newest first,<br/>≤10 pages × 50, 5 s"]
  L -- error / timeout / bad shape --> U
  L --> C{route and revert<br/>unchanged?}
  C -- no --> X[Toast: run again]
  C -- yes --> E["listAegisDiagnostics<br/>existing strict validation,<br/>revert cut, dedupe by Event ID"]
  E -- revert boundary not found --> U
  E -- none --> Z[Zero-candidate alert]
  E --> LIST[List dialog]
  LIST -- Enter --> D[Detail dialog]
  D -- Back to list --> LIST
  LIST -- ctrl+y / Copy all --> CP
  D -- Copy diagnostic --> CP["recheck session and revert<br/>re-validate text<br/>format, OSC 52"]
```

Audit correlation stays manual in the MVP:

```mermaid
flowchart LR
  T[Transcript candidate] -- Event ID copied by Owner --> O[Owner]
  A[(Audit JSONL<br/>if enabled)] -- search by eventID --> O
  O --> J[Confirmed, or unconfirmed candidate]
```

## 6a. HTTP block location

When inspection of a JSON request body fails, the guard records the route to the
failing value and describes it with fixed words and numbers only:

| Field | Content | Rule |
| --- | --- | --- |
| `path` | `messages[12].content[0].content` | Known envelope keys and array indices; any other key is `*`; at most 16 segments |
| `items` | length of the top-level array | Number |
| `role`, `type` | innermost value on the route | Fixed vocabulary |
| `tool` | tool named by the block, or by the call it answers | Identifier form, no content pattern match, and no field or path rule that redacts or blocks the name or a field above it |

No location is given for resource limits (size, work, deadline, cycle), for an
unparsable outer body or for JSONL or text bodies.

The location and Event ID go into the 400 response (`error.location`,
`error.event_id`), the audit record (`location`, `locationItems`,
`locationRole`, `locationType`, `locationTool`) and the end of the message:

```text
Request blocked by Aegis inspection: NESTED_JSON_PARSE_FAILED (observed bytes read so far: 87039); http parser: json / strict_parse / invalid_json / heuristic inline / offset 7 in containing string; location: messages[12].content; items: 14; role: tool; tool: read; event: <Event ID>
```

OpenCode stores this message as the assistant (or failed compaction) message's
`error.message`. Assistant error text is not replayed to the provider.

### Components

| Unit | Responsibility |
| --- | --- |
| `src/parsers/location.ts` (new) | Describe a route safely |
| `src/tui-diagnostic.ts` (extend) | Parse tool and HTTP diagnostics; list all candidates. Latest lookup unchanged |
| `src/tui-transcript.ts` (new) | Bounded paged read |
| `src/tui-format.ts` (new) | Pure row, detail and copy text |
| `src/tui-console.ts` (new) | Dialog flow and state rechecks |
| `tui.ts` | Register the second command |

## 7. UI

All UI text is English, matching the existing notices. `/aegis` uses
`arguments: true`: from autocomplete the first Enter completes `/aegis ` and the
second runs it. Any argument is ignored and nothing is sent to the model.

### List

```text
Aegis blocks: 7 · complete · unverified                   esc
Filter by tool, reason or Event ID

  Copy all (7)
● 17:42:18  read          NESTED_JSON_PARSE_FAILED
  17:42:12  HTTP:read     NESTED_JSON_PARSE_FAILED
  17:41:53  grep          POLICY_BLOCK
  17:41:21  read          (no reason)

                                                  copy ctrl+y
```

- The cursor starts on the newest candidate.
- Order: tool-part completion time, newest first; ties by message time, message
  position, part position. This is when the call settled, not a recorded Aegis
  decision time.
- While filtering, "Copy all" is hidden so Enter cannot trigger it by accident.
- At most 200 newest candidates are listed; the title says so when exceeded.

### Detail

```text
Aegis block details                                       esc

● Copy diagnostic
  ← Back to list
  Event ID       6f0c2a9e-…
  Time           2026-12-24T08:42:18.000Z
  Boundary       tool result (from transcript)
  Tool           read
  Reason         NESTED_JSON_PARSE_FAILED
  Parser format  json
  Parser stage   strict_parse
  Parser error   invalid_json
  Parser offset  2433
  Inspection     failed
  Action         BLOCK
  Original       withheld
```

Parser rows are omitted when there is no parser detail. An HTTP entry shows
`Boundary  HTTP request (from transcript)` and, when known, Location, Items,
Role, Type and observed bytes.

### Other states

| State | Presentation |
| --- | --- |
| Zero, whole session read | Alert: `No block candidates in this session.` |
| Zero, partial | Alert: `No candidates in the newest 500 messages. Older messages were not scanned.` |
| Either zero state | The alert ends with `Code Mode inner calls and other sessions are not listed.` |
| Partial with candidates | Title: `Aegis blocks: 3 · newest 500 msgs · unverified` |
| Not in a session | Alert: `Open a session first.` |
| Read failed, timed out, malformed | Alert: `The session transcript could not be read. Nothing was listed or copied.` |
| Revert boundary not found | Alert: `The staged revert boundary was not found. Nothing was listed or copied.` |
| Audit disabled / unreachable | Not observable; title keeps `unverified` |
| Copy accepted | Toast: `OSC 52 write request sent (7 of 7).` |
| Copy unsupported or failed | Toast: `OSC 52 clipboard write request failed.` Dialog returns to the list |
| Over the copy limit | Row reads `Copy newest 32 of 40`; output header states the same |
| Session or revert changed | Toast: `Session or revert state changed. Run /aegis again.` Dialog closes |
| After a revert | Reverted messages are absent from the list and count |

### Narrow terminals

The host clamps dialog width to the terminal and clips rows, so the reason may
be cut below about 56 columns; the detail view still shows it. The host shows
`floor(height / 2) - 6` list rows: 6 at 24 lines, none below 14. This is a host
limit to check during acceptance.

## 8. Evidence and safety contract

### Trust boundary

A candidate is text that matches the grammar, in a tool part of this session.
Nothing authenticates it. Any tool that returns exactly that text becomes a
candidate. A matching candidate is never audit evidence.

| Value | Source | Validation |
| --- | --- | --- |
| Diagnostic fields | Entire tool-result text | Existing grammar: 1–1024 UTF-8 bytes, fixed lines, reason allowlist, parser vocabulary and offset range |
| HTTP block | `error.message` of an assistant or failed compaction message | Full-string grammar of section 6a, at most 1,024 bytes; path, role and type checked against the producer's own words and segment limit |
| Tool name | `part.name` | `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$`, else shown as `unknown`. It is what the model called |
| Time | `part.time.completed`, else `created` | Finite and a valid JavaScript date |
| Session | Current route only | `data.session.get(id).id` must equal it |

- Messages, tool input, other metadata and unmatched text are never displayed,
  copied, stored or logged. Fetched pages are released after extraction.
- The console performs one kind of I/O: reading this session's messages from the
  connected OpenCode server. No provider request and no external transmission.
- Failures never touch enforcement: the TUI cannot modify a blocked result.
- Existing fail-closed, inspection, Guard Event and audit code is not edited.

### Session separation

Only the route's session ID is queried. A subagent session is its own session:
open it to see its blocks; the parent does not include them. A forked session
contains the copied history and therefore its blocks.

### Counts

The only number shown is "candidates found in the scanned messages". It is not
the number of audited blocks, of all blocks, of allowed calls or of
inspections. None of those is shown or estimated.

Candidates sharing an Event ID are merged, keeping the earliest (an echo comes
after its original); the number merged is stated in the copy header.

### Copy

```text
Aegis block diagnostic candidates — unauthenticated, not checked against audit
Scan: complete
Included: 2 of 2

[1/2] time=2026-12-24T08:42:18.000Z tool=read
[AEGIS BLOCKED: sensitive data removed]
Event: …
(remaining diagnostic lines, byte for byte)

[2/2] time=… tool=…
…
```

- One and all use the same format. Newest first.
- Every entry is re-validated immediately before the write.
- At most 32 entries. With the 1,024-byte candidate cap and bounded headers, the
  output is under 40 KiB (about 55 KiB base64). Entries are never truncated.
- `Scan:` reads `partial (newest 500 messages)` when the cap was reached.
- A successful call means the request was issued, not that the clipboard holds
  the text.

## 9. Scope

**This change:** HTTP location; `/aegis` and palette entry, list, detail, copy
one, copy all, filter and Event ID search, the states above; unchanged
latest-copy command.

**Later, each needing its own decision:** Code Mode inner blocks; audit
confirmation (approach C); child sessions in the parent's list; scanning beyond
500 messages.

## 10. Residual risks

- Counterfeit or echoed diagnostics can appear and inflate the count.
- Code Mode inner blocks are invisible, so the list can understate the problem.
  Blocked title requests leave no transcript entry.
- A location names the value, not the characters in it; a request with several
  bad values reports the first.
- Marker-only fallback blocks, and error parts that also carry content, are not
  listed (existing extractor behavior).
- Blocks older than 500 messages are not scanned.
- Terminals and multiplexers may drop or limit OSC 52 silently.
- In a client that does not load this TUI plugin, `/aegis` is ordinary prompt
  text and reaches the model. It contains no secret by itself.
- A page read can carry large media; it is bounded by page count and discarded.

## 11. Unverified items

**To check during Host acceptance:** dialog rendering and key handling;
`/aegis` submission; real blocked tool and HTTP entries passing the parsers;
location against real provider request shapes; OSC 52 in the Owner's terminal
and multiplexer; focus after closing; read latency; the built `dist/tui.js`
loading from a package install.

## 12. Owner decisions

Approved on 2026-12-24: add the HTTP location first and finish through the
console in one change. The recommendations for bounded `client.message.list`
reads, two Enters for `/aegis`, and the `ctrl+y` / row-based keys are applied.
