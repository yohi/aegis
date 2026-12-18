# Aegis Guard Diagnostics & Recovery — Design

- Repository: `yohi/aegis`
- Issue: #18 Guard Observability & UX (OPEN)
- Design basis: v0.2.0, master `db020aa07752a974740b338e5e850629ec3c4dd1` (read-only source snapshot)
- Human Owner decision: C_HYBRID adopted; design approved in chat on 2026-12-17 JST. COUNT excluded.
- This is a faithful text consolidation of the approved chat design, not a verbatim transcript. Implementation details identified as proposals below do not authorize implementation or external writes.
- Limited document correction: F-001–F-005, reviewed HEAD `7c0378a009c8c27800ec3035ea6dd50b566dfbbc`. Original goals, C_HYBRID and AC-01–AC-14 are preserved; implementation approval is NOT_GRANTED.

## Intent, goals and non-goals

When Aegis blocks a Tool Result, an AI Agent must understand the safe reason without executing another diagnostic tool. A Human Owner must be able to inspect recent events after a toast disappears and identify the running Aegis version and mode. The incident motivating this work is AGENT_COMPASS_PR76_LIMITED_CORRECTION: the reported fixed `sensitive data removed` marker did not distinguish actual detection from inspection failure. The user's local version is 0.2.0; the exact cause of that incident remains unknown.

ENFORCE remains the only available mode. Preserve existing scanner decisions, parser budgets, all protected surfaces, redaction and fail-closed behavior. Do not add COUNT (#22), approval/override, dynamic policy changes, external services, persistent history, OpenCode core changes, Justice/Freedom integration or broad scanner redesign. The tentative v0.2.1 release candidate is not a version assignment; existing release automation decides.

## Approaches

A — Inline Diagnostics only: small and immediate, but no post-event history.
B — Diagnostic Interface only: supports history, but the blocked Agent must perform another operation.
C — Hybrid (approved): one safe Guard Event for inline diagnostics, bounded history and notifications. A is independently deliverable if the history interface is not supported. No security compromise to deliver C.

## Architecture and current evidence

Inspection / Policy Engine → Guard Enforcement → Safe Guard Event → Inline Diagnostics, Guard Event Store, Notification (TUI/stderr). Audit remains separate. The event describes the action actually applied, not merely a proposed policy decision. Existing Tool Result markers are constant in `src/hooks/tool.ts`; `src/guard-event.ts` builds events, `src/guard-rpc.ts` has empty `methods`, `src/server.ts` delivers deduplicated events, and `tui.ts` subscribes to toast events. HTTP already supplies fixed reason codes and observed bytes. Package exports `./server` and `./tui`. Native RPC access control, authoritative session attribution and TUI command registration have not been established by this source inspection.

## Inline diagnostics

On Tool BLOCK, preserve output/content/metadata/error protection and host-compatible shapes; replace original content with fixed, bounded safe diagnostics (boundary, mode, inspection status, decision, application status, applied action, reason, application failure reason, category, findings, event correlation; trusted tool identifier where available). Apply the existing minimal safe replacement first, verify it, then enrich only the replaced surfaces. For error replacement construct safe error fields rather than spreading original auxiliary data. Never restore the original content. The final state, including after enrichment, must be verified; a diagnostic build, sink or publication failure cannot undo protection. The fallback is the existing minimal fixed marker only when its safe final state is verified or restored and verified.

### F-001 — Enforcement / stop contract

| Outcome | Tool Result evidence | HTTP Egress evidence | Required disposition |
|---|---|---|---|
| Inspection outcome applied | Verify all exposed result/error surfaces match the selected safe replacement or legitimate ALLOW result; native hook consumption must be established | Verify inspected request or authoritative short-circuit response; native consumption must be established | `applied`, verified action only |
| REDACT application fails, minimal BLOCK succeeds | Verify all original surfaces withheld after fallback | Verify accepted short-circuit or safe replacement of original request body; a placeholder alone is not proof of no outbound request | `fallback_applied`, action `block`, application reason `REDACT_APPLY_FAILED` |
| Minimal BLOCK application fails | Setter rejection, throwing getter, stale value or failed read-back | Response and safe request replacement rejected or unverifiable | Attempt only a confirmed native stop path; do not report BLOCK success from an attempt |
| Host stop confirmed | Verified host contract and observed stop signal/outcome preventing original result delivery | Verified host short-circuit/stop and observed outcome preventing original request delivery | `host_stopped`, action `block`; preserve relevant application failure reason. No inline delivery claim if host stops before it reaches Agent |
| Neither protection nor stop confirmed | Observed failure of all available protection/stop attempts, or final state cannot be verified | Same; assigning a response/request object alone does not establish host consumption | `failed` when failure established, `unknown` when outcome unverified; omit action; affected boundary acceptance HOLD |

`block` means the original protected content was demonstrably withheld, not that every downstream operation stopped. A verified safe HTTP placeholder may still be sent; do not present it as zero provider requests or a confirmed host stop. Task 0 must establish the actual host contract for replacement, short-circuit, hook error propagation/stop and subsequent consumers on each boundary; Task 6 must verify it in isolated runtime. Test doubles/read-back alone prove only local application. If no confirmed host stop exists and safe replacement cannot be verified, report the boundary as HOLD; do not claim Fail-Closed or a leak based on the unknown outcome. No invented stop API, no assume-throw-stops behavior. Safe independent deliverables may proceed only where the protection contract is established.

Illustration only: `[AEGIS BLOCKED: sensitive data removed]` followed by `Inspection: FAILED`, `Reason: NESTED_JSON_PARSE_FAILED`, `Applied Action: BLOCK`, `Original content withheld`. This reason is not an observed cause of the incident. HTTP BLOCK retains its existing JSON error contract and adds event correlation where supported; verify the final response and safe request state against the host contract. REDACT preserves sanitized JSON/CSV/MCP shapes; no text appended to provider bodies. Only use native supplemental metadata if verified safe. Inline and HTTP diagnostics undergo normal reinspection; no marker-based scanner bypass or allowlist expansion.

## Safe event contract

### F-002 — Common state model

Extend existing GuardEvent and GuardEventInput, not a parallel event type. All formatters, history snapshots, RPC JSON Schema and TUI consume the same runtime-validated contract:

```ts
type InspectionStatus = "complete" | "failed" | "not_inspected" | "unknown"
type ApplicationStatus = "applied" | "fallback_applied" | "host_stopped" | "failed" | "unknown"
type ApplicationFailureReason = "REDACT_APPLY_FAILED" | "BLOCK_APPLY_FAILED" |
  "REQUEST_APPLY_FAILED" | "OUTPUT_SIZE_LIMIT" | "DIAGNOSTIC_APPLY_FAILED" |
  "FINAL_STATE_UNVERIFIED"
// Existing GuardAction and Decision literals unchanged.
// Shared state fields on GuardEventInput and GuardEvent:
interface GuardOutcome {
  inspectionStatus: InspectionStatus
  decision?: Decision
  applicationStatus: ApplicationStatus
  action?: GuardAction
  reason?: InspectionReason
  applicationReason?: ApplicationFailureReason
  findings?: number
}
```

`reason` is the existing fixed InspectionReason for inspection/policy results only; retain its vocabulary and HTTP public error code compatibility. Output-size rejection, request assignment failure and diagnostic replacement failure belong to `applicationReason` when they occur after inspection (HTTP response code remains the existing public code, not a substitute for inspection reason). `inspectionStatus=complete` means evaluation completed, not that policy allowed it; `failed` includes observed inspection preparation/processing failures; `not_inspected` means known skipped; `unknown` means evidence insufficient. `decision` is the actual policy decision, omitted if not produced (e.g. HTTP read failure); `findings` is omitted if unknown, zero only when known zero, capped at 1,000,000. Preserve existing overlapping-surface detection semantics. No inference from reason string alone. `applicationStatus` is independently required. `action` is required only for `applied`, `fallback_applied`, `host_stopped`; `fallback_applied` and `host_stopped` require `block`, with application failure reason when applicable. `failed` and `unknown` must omit action and use `BLOCK_APPLY_FAILED` or `FINAL_STATE_UNVERIFIED` as applicable. Fallback after enrichment failure may still be `fallback_applied/block` with `DIAGNOSTIC_APPLY_FAILED`; ordinary safe minimal BLOCK when diagnostics were not constructed does not itself mean enforcement failed. Invalid combinations are rejected, not normalized into success.

| Representative state | Inspection | Decision | Application | Action | Reason / applicationReason |
|---|---|---|---|---|---|
| Verified policy BLOCK | complete | BLOCK | applied | block | POLICY_BLOCK / omitted |
| Parse failure safely withheld | failed | BLOCK | applied | block | NESTED_JSON_PARSE_FAILED / omitted |
| REDACT assignment fails, verified fallback | complete | REDACT | fallback_applied | block | omitted / REDACT_APPLY_FAILED |
| Both replacements fail, host stop confirmed | complete | REDACT | host_stopped | block | omitted / BLOCK_APPLY_FAILED |
| Known failure, no stop | complete | BLOCK | failed | omitted | POLICY_BLOCK / BLOCK_APPLY_FAILED |
| Inspection and final state unknown | unknown | omitted | unknown | omitted | omitted / FINAL_STATE_UNVERIFIED |
| HTTP read fails, verified short-circuit | failed | omitted | host_stopped | block | HTTP_BODY_READ_TIMEOUT / omitted |
| Empty/disabled path, known no evaluation | not_inspected | ALLOW or omitted as observed | applied (if verified) | allow | omitted / omitted |

Normal verified ALLOW stays silent and is not a history event. Non-ALLOW and actual/unknown application failures produce safe events, including failures without action or policy decision. Formatter/TUI must render missing facts as unknown or not applied/verified, not use default BLOCK/REDACT success; use a distinct failure display. Only build inline BLOCK diagnostics from confirmed withholding and authorized delivery; use the safe fixed marker when enrichment fails. History records the final state, including failed/unverified events, rather than silently discarding them. Reserve one event ID for diagnostic preparation; finalize one event only after final verification, reuse that identity across available channels. If enrichment fails or changes the outcome, update the draft before publication and remove any stale success message; no provisional event or second ID. Report inline correlation unavailable if only the fixed fallback or host stop is delivered. GuardEvent creation failure must not prevent protection or accounting.

Reuse eventID, timestamp, boundary, mode, category, observedBytes, limitBytes, sessionID, tool, agent, executionKind and add optional SafeRuleCode. Closed enums are validated at runtime; RPC schema requires inspectionStatus/applicationStatus, accepts optional decision/action/reason/applicationReason/findings and enforces the same allowed combinations (schema or explicit validated adapter before delivery). Formatters/history/TUI validate at trust boundaries. No raw ruleId, field/path, exception, URL, header, prompt, secret, original body, arbitrary string or untrusted identifier. Host-confirmed attribution only; syntax checks alone are not authorization.

### F-005 — Optional SafeRuleCode scope

Allowed values: BUILTIN_FIELD_RULE, BUILTIN_CONTENT_PATTERN, CONFIGURED_FIELD_RULE, CONFIGURED_PATH_RULE, CUSTOM_PATTERN, DATABASE_ALLOWLIST, FORMAT_INSPECTION, RESOURCE_LIMIT. Populate only if existing trusted typed information unambiguously establishes the family (e.g. an authoritative fixed inspection reason for format/limit or DB allowlist); otherwise omit. Do not infer built-in/configured/custom provenance from raw ruleId, configurable name, category or spelling/prefix. No new scanner or engine-wide provenance tracking in this release. Richer provenance is a backlog candidate only if actual need is established. The accounting-only engine observation in F-003 is not provenance tracking.

## Bounded history and summary

Process-local memory ring buffer; no new persistent store. Session maximum 128 events, process maximum 1,024 events (including unattributed), maximum retention 24 hours, oldest first eviction. Preserve REDACT/BLOCK and failed/unverified application events including repeated events; normal verified ALLOW silent and not stored. Keep counters separately from toast deduplication (existing 60 seconds / 128 signatures). Session history may remain after session end until expiry within same process; no restart restoration. No cross-session disclosure.

### F-003 — Independent inspection accounting

`GuardEventSink` intentionally excludes normal ALLOW. Add a separate internal path, not a new public endpoint. Existing engine early returns for disabled/empty inputs share ALLOW with completed evaluation; do not infer inspection from ALLOW or hook entry. A minimal observational return on `DecisionResult` (no scanner/rule change) provides status and whether actual parser/evaluation was entered. Known disabled/empty paths: `not_inspected/not_performed`; unknown-source precheck failure: `failed/not_performed`; actual parser/evaluation completed or failed: `complete/performed` or `failed/performed`; unavailable evidence: `unknown/unknown`. Preserve existing `inspectionFailed` and decisions; observation is not a new decision input.

```ts
type EvaluationObservation = "performed" | "not_performed" | "unknown"
interface InspectionObservation { status: InspectionStatus; evaluation: EvaluationObservation }
// DecisionResult.inspectionObservation?: InspectionObservation (absent => unknown)
interface InspectionAccountingInput extends InspectionObservation {
  boundary: "tool" | "http"
  sessionID?: string // host-confirmed, otherwise omitted
}
type InspectionAccountingSink = (input: InspectionAccountingInput) => void
// internal GuardHistory.recordInspection(input: InspectionAccountingInput): void
```

Producer: Tool/HTTP guard invocation completes through a single finally-style accounting emission (including returns/errors), consumer: server-owned GuardHistory via independent optional accounting sink; it does not depend on GuardEvent creation, notification, or audit. Each invocation contributes once, not per surface or parser fragment. Tool combines actual observations across output/content/metadata/error surfaces: status priority failed > unknown > complete > not_inspected; evaluation performed if any surface proves it, else unknown if any evidence unavailable, else not_performed. A read/getter/HTTP body acquisition failure is failed; if evaluation was not reached it is not_performed. Missing/unobserved evaluation is unknown, not successful. No body/empty/disabled paths known skipped are not_inspected. HTTP body read or precheck failure may be failed/not_performed. An invocation never observed is not counted. Session attribution requires actual host binding; unattributed observations use a bounded private bucket, never assigned to a requested/current session.

Summary distinguishes observed hook invocations, actual inspection invocations (`evaluation=performed`, counted once, including parser failure), inspection failures (`status=failed`, including preparation failures), known skipped (`status=not_inspected`), unknown status/evaluation, event count and verified BLOCK/REDACT, application failures/unverified, reason/category counts, retained/evicted events. These dimensions overlap where specified (e.g. a failed parser is an actual inspection and a failure); never add them as if mutually exclusive. Known non-performed preparation failures are not actual inspections. ALLOW with real evaluation increments accounting but produces no notification/history event. Safe counts saturate at MAX_SAFE_INTEGER and mark partial; enum buckets only.

Cap accounting records at 1,024 total, including unattributed bucket; use fixed per-record accounting epoch at most 24 hours (not extended by activity), bounded timestamps and deterministic oldest-first eviction. When a record expires/is evicted or accounting is lost, summary must indicate partial or unavailable, never a fresh zero as lifetime total. Use bounded process-wide sticky loss indicators (conservative partial for subsequent records if attribution of loss cannot be retained), not unbounded session tombstones. Event eviction/expiry marks history truncated; if counters survive, distinguish history loss from accounting loss. Summaries describe only the retained observed process/epoch, never all-time session totals; process restart means previous accounting unavailable. Unknown evidence marks partial. Store safe event snapshots before notification dedup; no raw input or unbounded timer. Server-owned sinks catch storage/accounting failures and mark bounded channel health partial/unavailable before returning; if health itself cannot be established, do not expose complete summary. Event counts are recorded-event counts, not inferred totals of all detection occurrences.

## Read-only interface and TUI

### F-004 — Channel authorization (applies from P0, not deferred to history RPC)

Task 0 establishes per-channel native authority/recipient evidence, including the existing RPC event delivery and toast routing; Task 2 gates publication before event expansion. Deny an unverified channel, not the unrelated safe internal/inline work. Session ID/Event ID are identifiers, never access tokens.

| Channel | Safe condition and permitted data | If not established |
|---|---|---|
| Inline Diagnostics | Host-bound result/response delivered only to its originating authorized invocation; verified withholding; fixed safe fields, optional host-trusted IDs only | Keep verified minimal existing protection; withhold expanded diagnostics; AC-01 HOLD if delivery unverified |
| Process-local History | Server private bounded safe snapshots; authoritative session attribution or private unattributed bucket; no raw data | Keep private; unknown attribution never assigned or returned to session views |
| History RPC | Native caller authority AND authorization to requested session, including get/latest/summary; bounded read-only result | Do not register/expose affected method; no global history fallback |
| RPC Guard Event | Verified recipient scope at server/transport before send; event belongs to recipient-authorized session | Do not emit session event, even if history RPC is absent; no broadcast then client filtering as security |
| TUI Toast | Authorized RPC receipt plus verified current UI/session destination; discard stale/foreign/unattributed session events | No affected toast; no inference from `sessionID` display option |
| Runtime Status | Verified native host/runtime audience; allowlisted process-level fields only (see below); no session-specific information | No status endpoint on unverified channel; version/state unknown where unobserved |
| stderr | Verified owner-controlled restricted diagnostic sink/authorized audience for event details; no original data or session secrets | Suppress event-specific diagnostic; only non-session startup/status notice where audience safe; no arbitrary log fallback |

P0 standalone uses exactly the same gates as full C. Existing notifications are retained only on verified safe channels; do not increase disclosure based on historical behavior. Transport recipient control is independent of `toast.show({sessionID})`, which is presentation/routing only unless proven otherwise. A session identifier in the message, client filtering, or absence of a query method does not prove authorized event delivery. Unknown channel authorization is NOT_VERIFIED, not a claim that the host is incapable; a confirmed unsupported channel is NOT_SUPPORTED. Keep protection unchanged either way.

Candidate RPC methods under `aegis.guard`: status, history, latest, get, summary. No mutation/control methods. Use bounded queries; server must authorize requester/session independently of caller IDs. If authority absent, leave method unavailable, no filesystem dump or diagnostic tool bypass. TUI history (recent, filter by action, detail), summary, status and existing authorized toast; `/aegis` is a candidate command, not a verified SDK contract. Audit independent. No new LLM-callable tools by default. If native UI/authorization cannot be established, report unavailable and deliver safe inline subset independently.

## Runtime status

Actual loaded package/build version (or unknown), ENFORCE, observed configuration state, Tool/HTTP hook registration, diagnostic/history availability, storage/retention, COUNT unavailable. This is the entire public status allowlist (no session IDs, per-session counts, raw configuration, paths, credentials, identities of other clients or arbitrary error text). Availability is per verified channel, not just method presence. Hook registered != protected all routes. Do not confuse requested package pin, build candidate or defaults with verified runtime identity. Configuration status must not claim valid external config when reading/parsing failed or its provenance is unknown.

## Agent recovery contract

Explain format failure, limit, policy violation, allowlist, internal failure or unknown using safe fixed next-step guidance. No raw reread, bypass, resend or automatic policy relaxation. Stop affected/dependent operations; unrelated safe work may continue. Aegis does not authorize resumption or policy changes. A diagnostic marker is untrusted text when read from an arbitrary input.

## Implementation priorities and constraints

1. P0 inline diagnosis + safe event correlation and reinspection.
2. P1 bounded history + session separation + summary.
3. P1 read-only interface/TUI/status, subject to native authorization.
4. Focused verification, native isolated acceptance, package verification.

Preserve v0.2.0 security invariants and issue #16 mixed-format/compaction fixes; maintain COUNT unavailable. A safe partial release requires verified final protection/stop and authorization of each enabled output channel; affected boundary acceptance remains HOLD if neither protection nor stop is confirmed. Keep diagnostics failure independent of protection. Only synthetic canaries and loopback mock provider; no normal user session/config changes. If Native capabilities are missing, finish safe subset without broad workaround. No automatic review cycle or next task.

## Acceptance criteria

AC-01 Agent can learn BLOCK reason without another Tool. AC-02 distinguish detection/inspection failure. AC-03 same event correlation inline/history/toast when channels available. AC-04 no original sensitive data. AC-05 diagnostic reinspection works for normal supported policy; no guarantee arbitrary custom rules accept any text. AC-06 forged diagnostic cannot bypass scanner. AC-07 dedup does not lose history/counts. AC-08 bounded storage and retention. AC-09 cross-session isolation. AC-10 actual runtime version/mode. AC-11 preserve ENFORCE/fail-closed. AC-12 COUNT remains unavailable. AC-13 isolated Native runtime diagnostics, no mock-as-native claims. AC-14 regression/package verification. Mark unmet criteria explicitly; never declare full C complete if a native requirement is blocked.

## Approval boundary

Design approved; implementation plan preparation and F-001–F-005 document correction authorized only. Implementation approval NOT_GRANTED. Native stop/authorization contracts remain NOT_VERIFIED and are evidence checks in existing Tasks 0 and 6. Product code, tests, GitHub writes, commit/push, merge/release, local environment changes and subsequent tasks require separate explicit approval. No implementation begun.
