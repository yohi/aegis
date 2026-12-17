# Aegis Guard Diagnostics & Recovery — Design

- Repository: `yohi/aegis`
- Issue: #18 Guard Observability & UX (OPEN)
- Design basis: v0.2.0, master `db020aa07752a974740b338e5e850629ec3c4dd1` (read-only source snapshot)
- Human Owner decision: C_HYBRID adopted; design approved in chat on 2026-12-17 JST. COUNT excluded.
- This is a faithful text consolidation of the approved chat design, not a verbatim transcript. Implementation details identified as proposals below do not authorize implementation or external writes.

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

On Tool BLOCK, preserve output/content/metadata/error protection and host-compatible shapes; replace original content with fixed, bounded safe diagnostics (boundary, mode, inspection status, decision, applied action, reason, category, findings, event correlation; trusted tool identifier where available). The original payload is withheld. Keep the existing minimal block marker as fallback if diagnostic construction or publication fails. Do not retain original error fields that leak protected data. Distinguish complete policy violation from failed inspection and from failure to apply protection. Never claim an action was applied if host replacement could not be verified.

Illustration only: `[AEGIS BLOCKED: sensitive data removed]` followed by `Inspection: FAILED`, `Reason: NESTED_JSON_PARSE_FAILED`, `Applied Action: BLOCK`, `Original content withheld`. This reason is not an observed cause of the incident. HTTP BLOCK retains its existing JSON error contract and adds event correlation where supported. REDACT preserves sanitized JSON/CSV/MCP shapes; no text appended to provider bodies. Only use native supplemental metadata if verified safe. Inline and HTTP diagnostics undergo normal reinspection; no marker-based scanner bypass or allowlist expansion.

## Safe event contract

Reuse GuardEvent's eventID, timestamp, boundary, mode, inspectionStatus, decision, action, reason, category, findings, observedBytes, limitBytes, sessionID, tool, agent, executionKind. Extend with optional SafeRuleCode: BUILTIN_FIELD_RULE, BUILTIN_CONTENT_PATTERN, CONFIGURED_FIELD_RULE, CONFIGURED_PATH_RULE, CUSTOM_PATTERN, DATABASE_ALLOWLIST, FORMAT_INSPECTION, RESOURCE_LIMIT. Emit only when provenance supports the exact classification; otherwise omit. No raw ruleId, field/path, exception, URL, header, prompt, secret, original body, arbitrary string or untrusted identifier. Host-confirmed session/tool attribution only; syntax checks alone are not authorization. Preserve findings semantics and cap of 1,000,000 per event; overlapping surfaces may count the same value. Unknown fields are omitted or explicitly unknown, never invented. An event is constructed once per enforcement outcome and reused across available channels; do not claim success if enforcement fails.

## Bounded history and summary

Process-local memory ring buffer; no new persistent store. Session maximum 128 events, process maximum 1,024 events, maximum retention 24 hours, oldest first eviction. Preserve REDACT/BLOCK including repeated events; ALLOW silent and not stored. Keep counters separately from toast deduplication (existing 60 seconds / 128 signatures). Provide inspection/event/action/reason counts, and report history eviction/expiry or loss. Never retain unlimited session IDs/counters. Session history may remain after session end until expiry within same process; no restart restoration. Summary is explicitly scoped to retained bounded session accounting; show truncation rather than inventing lifetime counts. An unattributed event must not be assigned to another session. No cross-session disclosure.

## Read-only interface and TUI

Candidate RPC methods under `aegis.guard`: status, history, latest, get, summary. No mutation/control methods. Use bounded queries; server must authorize the requester and session independently of caller-supplied IDs. An event ID is not an access token. Expose only when the actual native host contract supports verified scoping. If absent, leave history RPC unavailable; don't use a global history endpoint as workaround. TUI history (recent, filter by action, detail), summary, status and existing toast; `/aegis` is a candidate command, not a verified SDK contract. Provide safe CLI/stderr diagnostics independent of audit. Do not add new LLM-callable diagnostic tools by default; inline is sufficient for immediate Agent diagnosis. If native UI/authorization cannot be established, report unavailable and deliver inline improvement independently.

## Runtime status

Actual loaded package/build version (or unknown), ENFORCE, observed configuration state, Tool/HTTP hook registration, diagnostic/history availability, storage/retention, COUNT unavailable. Hook registered != protected all routes. Do not confuse requested package pin, build candidate or defaults with verified runtime identity. Configuration status must not claim valid external config when reading/parsing failed or its provenance is unknown.

## Agent recovery contract

Explain format failure, limit, policy violation, allowlist, internal failure or unknown using safe fixed next-step guidance. No raw reread, bypass, resend or automatic policy relaxation. Stop affected/dependent operations; unrelated safe work may continue. Aegis does not authorize resumption or policy changes. A diagnostic marker is untrusted text when read from an arbitrary input.

## Implementation priorities and constraints

1. P0 inline diagnosis + safe event correlation and reinspection.
2. P1 bounded history + session separation + summary.
3. P1 read-only interface/TUI/status, subject to native authorization.
4. Focused verification, native isolated acceptance, package verification.

Preserve v0.2.0 security invariants and issue #16 mixed-format/compaction fixes; maintain COUNT unavailable. Keep diagnostics failure independent of protection. Only synthetic canaries and loopback mock provider; no normal user session/config changes. If Native capabilities are missing, finish safe subset without broad workaround. No automatic review cycle or next task.

## Acceptance criteria

AC-01 Agent can learn BLOCK reason without another Tool. AC-02 distinguish detection/inspection failure. AC-03 same event correlation inline/history/toast when channels available. AC-04 no original sensitive data. AC-05 diagnostic reinspection works for normal supported policy; no guarantee arbitrary custom rules accept any text. AC-06 forged diagnostic cannot bypass scanner. AC-07 dedup does not lose history/counts. AC-08 bounded storage and retention. AC-09 cross-session isolation. AC-10 actual runtime version/mode. AC-11 preserve ENFORCE/fail-closed. AC-12 COUNT remains unavailable. AC-13 isolated Native runtime diagnostics, no mock-as-native claims. AC-14 regression/package verification. Mark unmet criteria explicitly; never declare full C complete if a native requirement is blocked.

## Approval boundary

Design approved; implementation plan preparation authorized. Product code, GitHub writes, commit/push, merge/release, local environment changes and subsequent tasks require separate explicit approval. No implementation begun.
