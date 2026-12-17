# Aegis Guard Diagnostics & Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Tool BLOCK reasons immediately available to the Agent, and recent safe Guard Events and runtime status available to the Human Owner without weakening ENFORCE.

**Architecture:** Extend the existing GuardEvent as the shared safe representation; enforce first, correlate diagnostics after verifying the applied action. Store a bounded process-local history before notification deduplication. Expose read-only scoped RPC/TUI only where the native host authorization contract is established.

**Tech Stack:** TypeScript, Bun, OpenCode Native Server/TUI Plugin 2.5.1, bun:test; no new runtime dependency or external storage.

**Spec:** `docs/superpowers/specs/2026-12-17-guard-diagnostics-recovery-design.md`

**Basis:** Issue #18, master `db020aa07752a974740b338e5e850629ec3c4dd1`, v0.2.0. 221 tests passed in the previously verified release CI; not a fresh local baseline. User-reported incident on local 0.2.0, reason still unknown.

## Global Constraints

- This plan is not authorization to execute. Wait for explicit Human Owner approval of implementation and permitted write/run scope. No external write, commit or push merely because the design was approved.
- ENFORCE only; COUNT (#22), approvals, exceptions and policy relaxation excluded. Preserve #16 and all existing parser/budget/DB/fail-closed contracts.
- No original input, raw rule ID, arbitrary identifier, URL, path, exception, key name or credential in diagnostics. Fixed safe vocabulary; optional provenance fields omitted when not verified. No scanner bypass for marker strings, even when diagnostics are forged.
- Output/content/metadata/error.message/error.details and HTTP envelope contracts remain protected. Decision and applied action remain distinct. Do not represent failed application as successful blocking. Diagnostic failures cannot restore protected original data.
- History is process-local: max 128 events/session, 1,024 total, 24h retention; no persistent storage. ALLOW not stored/not notified. Notifications retain existing 60s / 128-signature dedup; history/counts independent.
- Guard RPC must verify caller/session scope from native authority, not caller ID/event ID. No unscoped fallback. Unknown attribution withheld from session views. Native RPC/TUI absence does not stop safe inline delivery.
- Audit independent; real credentials, actual provider egress, normal session changes, APM/dotfiles, core host changes, manual version/release/merge excluded. Existing shared release workflow unchanged. Isolated HOME/XDG/DB/cache/network and loopback synthetic mock only.
- Report unknown/unexecuted/blocked/failure separately. Do not auto-start extra review or correction cycles. Tests must not be weakened to fit new behavior.

## Review Focus

- Redaction application fails after an otherwise successful inspection: actual BLOCK or unverified action, not misleading REDACT (Task 2).
- Diagnostic-like text with a synthetic credential or malformed structured fragment appended: still inspected, not exempt (Task 2).
- Same failure repeated while toast is suppressed, followed by retention eviction: history and counters retain correct semantics (Task 3).
- Unattributed Tool Event or guessed event/session ID from a different session: no history disclosure (Task 4).
- Native RPC/UI unavailable or package identity/config provenance unknown: inline continues; status reports unknown/unavailable, not safe/active claims (Tasks 4–6).

## File map

| File | Responsibility |
|---|---|
| `src/types.ts`, `src/guard-event.ts` | Safe event and fixed reason/rule classification |
| `src/guard-diagnostics.ts` (new, or co-locate in guard-event) | Bounded inline formatting/fallback |
| `src/hooks/tool.ts`, `src/hooks/http.ts` | Apply protection, correlate actual outcome and publish same event |
| `src/guard-history.ts` (new) | Bounded retention and counters |
| `src/runtime-status.ts` (new) | Observed runtime identity/state |
| `src/server.ts`, `src/guard-rpc.ts`, `tui.ts` | History before dedup; verified scoped query and UI adapter |
| `tests/guard-event.test.ts`, `tests/guard-rpc.test.ts`, `tests/server.test.ts`, `tests/tui.test.ts`, `tests/hooks/*` | Existing regression suites and contract tests |
| `tests/guard-diagnostics.test.ts`, `tests/guard-history.test.ts`, `tests/runtime-status.test.ts` | New focused tests |
| `README.md`, `docs/configuration.md`, `docs/known-limitations.md` | User diagnosis, retention, unsupported native cases |

File names for new modules are plan proposals; avoid needless splits. No new dependency. Do not copy or invent SDK APIs; inspect fixed upstream source before binding adapters.

## Task 0 — Establish baseline and Native feasibility

- [ ] Verify repo/branch/HEAD, clean state, `origin/master`, current #18 requirements, installed Bun/OpenCode versions and isolated write capacity. Do not reset unrelated edits. If current master changed, compare only affected paths and report substantive drift.
- [ ] Run existing baseline after execution approval: `bun test tests`, `bun run typecheck`, `bun run build`, `bun run verify:fixtures`, `bash scripts/verify-release-package.sh`; retain exit codes/counts. Distinguish pre-existing failures.
- [ ] Inspect actual OpenCode 2.5.1 source/tag/commit and contracts for Tool/HTTP event session attribution, RPC method schema + handler context + request authority, TUI command/dialog/list lifecycle, event subscription scoping. SDK stub or event shape alone is not proof. Record file/line/commit and evidence for supported/not supported/not verified. Check if an immutable plugin package version is available at runtime; do not use requested config pin.
- [ ] Gate history exposure on verified caller/session authorization and event attribution. If absent, mark history RPC/TUI unavailable; Tasks 1–3 and safe status remain deliverable. No core modification, no ad-hoc auth token, no global history exposure.

## Task 1 — Safe event and formatter (AC-02, 04, 10 partly)

**Files:** `src/types.ts`, `src/guard-event.ts`, `src/guard-diagnostics.ts`, `tests/guard-event.test.ts`, `tests/guard-diagnostics.test.ts`.

**Interfaces:** preserve `createGuardEvent(input: GuardEventInput): GuardEvent | undefined`; add optional `ruleCode?: SafeRuleCode` using the design's exact enum; `formatInlineBlock(event: GuardEvent | undefined): string`. Add a safe event builder that returns undefined on failure, never throws across enforcement. Preserve `formatGuardDiagnostic(event: GuardEvent): string` and update it to show correlation and known safe fields. Rule family should be assigned at trusted detection source or by exact proven provenance, not guessed from user-configurable names. Omit unknown. Existing event action enum stays compatible; failed application is a separate explicit diagnostic state, not `action: block` without proof.

- [ ] Write tests `inline block includes reason and event identity`, `invalid reason/rule and untrusted identifiers cannot enter event`, `inspection failure vs verified policy violation`, `unknown reason fallback`, `applied action differs from decision`, `bounded formatter`. Assert known enums only, original value absent, max findings 1,000,000, bytes retain safe integer range. Example:
  ```ts
  const e = createGuardEvent({boundary:"tool", decision:"BLOCK", action:"block",
    reason:"NESTED_JSON_PARSE_FAILED", inspectionFailed:true, findings:0})!
  expect(formatInlineBlock(e)).toContain(e.eventID)
  expect(formatInlineBlock(e)).toContain("NESTED_JSON_PARSE_FAILED")
  expect(e.inspectionStatus).toBe("failed")
  expect(formatInlineBlock(undefined)).toBe("[AEGIS BLOCKED: sensitive data removed]")
  ```
  Inject a synthetic arbitrary `reason`/`ruleCode` at runtime despite TypeScript casts; assert not present in JSON or formatted diagnostics. A regex-valid credential-shaped identifier without trustworthy provenance must not be rendered inline. Prefer omission over speculative redaction.
- [ ] Run `bun test tests/guard-event.test.ts tests/guard-diagnostics.test.ts`; expect new cases fail before implementation.
- [ ] Implement fixed vocabulary runtime validation, safe provenance, bounded output (proposal: 1 KiB UTF-8 maximum, fallback fixed marker), preserve existing marker as prefix for compatibility, fixed safe next-step guidance. Distinguish unknown inspection status when not established; retain existing complete/failed meanings and explicitly represent unavailable facts without asserting complete. Extend RPC schema/consumers coherently for any changed fields, no arbitrary details object.
- [ ] Rerun focused tests and typecheck; expected PASS. No policy change. Commit by named paths only if separately authorized.

## Task 2 — Inline diagnostics at enforcement boundary (AC-01–06, 11, 12)

**Files:** `src/hooks/tool.ts`, `src/hooks/http.ts`, `src/guard-event.ts`, `tests/hooks/tool.test.ts`, `tests/hooks/tool-failclosed.test.ts`, `tests/hooks/http.test.ts`, `tests/hooks/http-lifecycle.test.ts`, `tests/hooks/compaction.test.ts`, `tests/hooks/mixed-compaction.test.ts`, `tests/hooks/provider-compatibility.test.ts`, new `tests/guard-diagnostics.test.ts`.

**Interfaces:** preserve `createToolGuard(engine: PolicyEngine, audit: Audit, notify?: GuardEventSink)` and `createHttpGuard(...)`. Both publish one authoritative safe event for each confirmed protected outcome. An inline block and HTTP error correlate with that event ID. An unverified apply failure must be a separately labelled failure with no false success claim; maintain existing host short-circuit/fail-closed mechanisms and flag any inability to enforce as blocking for affected scope.

- [ ] Write failing tests for `BLOCK from output/content/metadata`, `error.message/details BLOCK`, `parser failure reason`, `redact apply failure fallback`, `notification throws`, `diagnostic builder throws`, `HTTP blocked response correlates event`, `forged marker still detects`, `diagnostic roundtrip in chat/responses`. Use existing fixtures and canary `AEGIS_FAKE_KEY_123456789`. For a default policy malformed nested JSON case, capture sink in an array; assert one event, event reason equals inline reason, IDs match, all blocked surfaces lack canary/other original data, metadata/output remain safe host-compatible objects. Confirm policy BLOCK is complete and parse failure is failed, even with zero findings. For error replacement assert unknown auxiliary fields do not carry original payload. For REDACT assert safe JSON/CSV bytes/structure preserved without appended diagnostics. For immutable/throwing setter or diagnostic failure assert existing safe replacement remains, or explicit failed/unverified enforcement if no verified replacement possible; never publish successful block when no enforcement occurred. Retain existing test assertions for all protected surfaces, update only expected marker presentation.
- [ ] Run focused hooks tests and diagnostic test; expect new cases fail before change.
- [ ] Implement staged enforcement: install/verify minimal safe BLOCK first; create a single safe event with actual action; enrich only replaced surfaces, never recover original. If enrichment fails, retain safe marker and report correlation unavailable. Do not let audit/notification failure alter enforced outcome. For HTTP preserve existing 400/code/type/size fields and blocked body fallback; attach event_id only to confirmed safe response if compatible. If REDACT application falls back to BLOCK, emit actual action BLOCK and fixed application failure reason, keeping original policy decision if known. Keep inspection result separate from apply failure. Ensure no arbitrary data retained from spreading raw error objects. If SDK refuses all safe replacements, do not silently declare protection; preserve host-enforced stop if verified, otherwise report blocker. No invented Native stop primitive.
- [ ] Feed generated inline diagnostics through the normal parser/engine and outer Chat/Responses envelope with normal default policy and representative supported configured rules. Test forged diagnostic prefix + canary, malformed JSON suffix, and diagnostic embedded in larger untrusted content. Assert no bypass: actual secrets remain redacted/blocked; malformed inputs fail closed; normal generated diagnostics can traverse under tested policy. Do not globally exempt diagnostic fields or change arbitrary custom rules. Report legitimate custom policy conflicts instead of bypassing them.
- [ ] Run `bun test tests/hooks tests/guard-diagnostics.test.ts tests/guard-event.test.ts`, `bun run typecheck`. Verify exact-size 1,583,306-byte mixed compaction and existing 3 MiB case remain successful under baseline fixtures. P0 independently deliverable. Commit only if authorized.

## Task 3 — Bounded history and counters (AC-03, 07–09)

**Files:** `src/guard-history.ts`, `src/server.ts`, `tests/guard-history.test.ts`, `tests/server.test.ts`.

**Interfaces:** proposed internal `createGuardHistory(options?: { now?: () => number }): GuardHistory` with `record(event: GuardEvent): void`, `recordInspection(sessionID: string | undefined): void`, `history(sessionID: string, limit?: number): readonly GuardEvent[]`, `get(sessionID: string, eventID: string): GuardEvent | undefined`, `summary(sessionID: string): GuardSummary`. These are internal calls, not public authorization APIs. Summary includes inspection count (only defined attributable inspection invocation), total recorded Guard Events, BLOCK/REDACT, inspection failures, reason/category counts, retained/evicted counts and completeness. One inspection per observed Tool/HTTP guard invocation with actual evaluation (not per surface); ALLOW counted but not retained. If an invocation cannot be reliably observed/attributed, report unavailable/partial rather than count guessing. Unknown session retained only in bounded internal unattributed accounting, never in a caller's session history.

- [ ] Write tests `128 session cap`, `1024 process cap`, `24h expiry`, `notification suppression independent`, `session isolation`, `unknown session not exposed`, `bounded session accounting`, `duplicate event ID`, `immutable snapshots`. Inject deterministic fake clock. Assert 129th same-session event retains latest 128 and eviction=1; 1,025th event across sessions retains <=1,024; event at age >=86,400,000 ms expires. Two distinct IDs within 60s produce two stored events even when one toast is suppressed. Same ID replay is not another event while tracked. `get(B,eventA)` undefined. ALLOW does not enter history. Counter metadata does not accumulate without bound; cap session accounting records at 1,024 (implementation proposal), expire/evict oldest and mark summary partial after loss. Saturate counters at safe integer and mark saturation; reason/category maps limited to enum buckets. No payload/raw arbitrary fields in any stored snapshot.
- [ ] Run `bun test tests/guard-history.test.ts tests/server.test.ts`; expect new cases fail before implementation.
- [ ] Implement store with injected clock, deterministic insertion order, TTL pruning on read/write, no unbounded timer or session map. Limit default query 50 and hard cap 128 (implementation proposal); newest first. Separate counts and eviction accounting from notification dedup. Keep only normalized safe fields. Store before dedupe; history failure isolated from enforcement and notification. Do not double count a Tool result with several inspected surfaces.
- [ ] Rerun focused tests; verify memory bounds and retention/partial status. Commit only if authorized.

## Task 4 — Runtime status and read-only scoped RPC (AC-03, 09–10)

**Files:** `src/runtime-status.ts`, `src/server.ts`, `src/guard-rpc.ts`, `tests/runtime-status.test.ts`, `tests/guard-rpc.test.ts`, `tests/server.test.ts`, `package.json` or build script only if needed to embed actual package metadata; no manual version bump.

**Interfaces:** proposed `RuntimeStatus` with `version: string | "unknown"`, `mode: "ENFORCE"`, `configuration: "VALID" | "RESTRICTED" | "UNKNOWN"`, tool/http registration state, history availability, retention, `countMode: "UNAVAILABLE"`. Create status from observed initialization state and loaded artifact, not desired config. Read-only candidate methods `status`, `history`, `latest`, `get`, `summary` consume verified native requester/session context and delegate to internal history. Exact native method registration signatures must be derived in Task 0 and documented before implementation; do not add methods based on imagined SDK contract.

- [ ] Write tests `loaded artifact version vs requested pin`, `missing version unknown`, `invalid configuration restricted`, `unreadable config not valid`, `registration unavailable`, `cross-session history denied`, `guessed ID denied`, `missing caller authority denied`, `RPC schema closed`, `no mutation methods`. Use actual adapter test doubles only after verified contract. Assert no raw config/paths in status. If external config unreadable, preserve existing enforcement path and report unknown/restricted according to actual load state; do not silently assert valid.
- [ ] Run focused tests; new requirements fail before implementation.
- [ ] Implement status using observed registration and actual packaged build identity (or unknown). If version embedded, derive from build/package metadata consistently with release verification and test installed artifact identity. Preserve COUNT rejection and report unavailable. Implement RPC queries only if Task 0 established caller/session authorization; bound request size and query limits, strict schemas, reject arbitrary/foreign session IDs. Without proof, leave method unavailable; no global fallback, filesystem dump or tool bypass. Event notifications also must not disclose another session's data to an unauthorized recipient; scope/omit as needed.
- [ ] Run `bun test tests/runtime-status.test.ts tests/guard-rpc.test.ts tests/server.test.ts`, `bun run typecheck`; document native availability per method, not merely stub success. Commit only if authorized.

## Task 5 — TUI history, status, summary and diagnostic display (AC-01, 03, 09–10, 13)

**Files:** `tui.ts`, `src/guard-event.ts`, `tests/tui.test.ts`, `README.md`, `docs/configuration.md`, `docs/known-limitations.md`.

**Interfaces:** existing toast RPC event; read-only Task 4 methods when verified. UI command `/aegis` candidate only; use supported host command registration/disposal or documented supported alternative. No new LLM Tool by default.

- [ ] Write tests `toast includes same event ID`, `history newest first and filter action`, `detail has no payload`, `summary reflects eviction/partial`, `status version unknown and COUNT unavailable`, `session switch invalidates stale async response`, `unavailable RPC safe fallback`, `cleanup subscription`. Verify unknown/unattributed events not assigned to current session; no foreign data in UI. Native API absence tests should assert UI unavailability, not fake implementation success.
- [ ] Run `bun test tests/tui.test.ts tests/server.test.ts`; expect relevant new cases fail.
- [ ] Extend existing toast formatter; implement History/Detail/Summary/Status only using verified native API and authorization. If no safe query/UI contract, keep inline and existing safe notifications, document limitation. Do not add unverified commands or cross-session local cache fallback. Handle errors without changing protection; no raw exception render.
- [ ] Document how to understand inline reason, safe next actions, retention/expiry and non-persistence, dedup vs history, actual version vs config, unknown reasons, and COUNT excluded. No instructions to disable protection/re-read protected input through alternate tools.
- [ ] Rerun focused tests and typecheck; commit only if authorized.

## Task 6 — Focused integrated acceptance and stop (AC-01–14)

**Files:** existing `scripts/runtime-harness.ts` and relevant tests/fixtures if needed; docs and evidence only within approved scope.

- [ ] Run `bun test tests`, `bun run typecheck`, `bun run build`, `bun run verify:fixtures`, `bash scripts/verify-release-package.sh`, `git diff --check`; ShellCheck on touched shell scripts if any. Record exact counts, exits, artifact digest. No assumption of 221 unchanged after new tests.
- [ ] With separate approval of isolated execution, verify real OpenCode 2.5.1 identity, actual package server/TUI loading, isolated HOME/XDG/DB/cache and no external egress (loopback mock only). Establish isolation before running harness (inspect destructive paths). Use synthetic malformed structured result, verified policy violation, REDACT and ALLOW; assert Agent sees safe inline reason without another tool, no original canary reaches provider, same event ID on available toast/history, repeat-event history unaffected by dedup, Session A/B authorization negative cases, loaded version/status, invalid COUNT config still rejected. Verify actual TUI interactive display only if executable and supported. Record native logs without raw payloads. No live Agent Compass protected content or real provider.
- [ ] Classify AC individually: PASS / FAIL / BLOCKED / NOT_RUN / NOT_VERIFIED. AC-03/09/10/13 only PASS for proven scope. If authorization/native UI unsupported, #18 remains partial as appropriate, P0 inline may be proposed for merge; never mark full C accepted. Existing issue #4/#5/#6 limitations unchanged.
- [ ] Produce one concise result: identity, actual changes, regression counts, native evidence, unresolved security impact, supported scope, and independent usable subset. If authorized, commit/push feature branch, create PR referencing #18 (not automatic close), record actual issue status, check CI once; no merge/release or automatic separate review/correction task. If not authorized, stop at local artifacts or plan review.

## Acceptance mapping

| Criteria | Tasks |
|---|---|
| AC-01–02 | 1, 2, 5, 6 |
| AC-03–04 | 1, 2, 3, 4, 5, 6 |
| AC-05–06 | 2, 6 |
| AC-07–08 | 3, 6 |
| AC-09 | 0, 3, 4, 5, 6 |
| AC-10 | 4, 5, 6 |
| AC-11–12 | 2, 4, 6 |
| AC-13–14 | 0, 6 |

## Completion and Human Owner checkpoint

Full C: required native history authorization, interactive evidence and all applicable criteria satisfied. Safe partial: inline diagnostics works and protection preserved, but history exposure/native acceptance unavailable; clearly report what is missing and keep #18 open. Stop if no further safe progress or required authorization is absent. No automatic follow-up Task.

Current deliverable is the plan, not implementation. Suggested execution approach: Native (shared event/enforcement interfaces are tightly coupled, sequential tests are cheaper); owner may choose their existing agent workflow instead. After plan approval, execution permission must specify allowed local operations and external writes. `checkpoint: HUMAN_OWNER_IMPLEMENTATION_DECISION`, `stop_here: true`, `next_task_started: false`.
