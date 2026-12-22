# Safe Block Diagnostic Copy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an owner copy the latest safe Aegis block diagnostic already visible in the active OpenCode session.

**Architecture:** A pure extractor validates the public session-message data shape and accepts only a complete diagnostic matching Aegis's fixed inline format. A TUI palette command gets the current session from the public route API, calls the extractor, and copies only on explicit user action through the renderer's OSC 52 API.

**Tech Stack:** TypeScript, Bun tests, OpenCode plugin TUI API 2.5.1, OpenTUI renderer API 0.8.0+.

**Spec:** `docs/superpowers/specs/2026-12-22-safe-block-diagnostic-copy-design.md`

## Global Constraints

- Read only the active session's message data exposed by the public TUI context; do not access private host structures.
- Preserve the text as displayed rather than reconstructing it from untrusted fields.
- If no diagnostic can be identified unambiguously, show a non-sensitive unavailable message and do not copy partial or guessed text.
- Copy only after the user invokes the command, using the public `context.renderer.copyToClipboardOSC52` API. Report unsupported or failed copies without invoking shell commands or alternate channels.
- Do not register a content-bearing RPC method or subscribe to GuardEvent RPC broadcasts for this feature.
- Preserve the existing block enforcement and diagnostic formatting behavior. Clipboard or TUI failures are best-effort UI failures only.
- The marker-only fallback from `formatInlineBlock` is not a complete diagnostic and is not copyable.
- Select the latest diagnostic by Tool Result part completion time, then creation time; use containing-message creation time and transcript/part order to break ties.

## Review Focus

- A tool error stores the diagnostic in `state.error.message`, while a completed tool stores text in `state.content`; both must be handled and malformed variants rejected.
- A forged or embedded Aegis marker could cause arbitrary tool text to be copied; accept only a complete exact-format diagnostic and reject extra/unrecognized text.
- A command invoked outside a session route must not infer a session or access another session's messages.
- OSC 52 support may be absent, return false, or throw; all failure cases must leave enforcement unchanged and avoid fallback channels.
- Multiple valid diagnostics may be present; choose the latest by timestamps with transcript/part order as the final tie-breaker; never combine fragments.

---

## File Map

- `src/tui-diagnostic.ts`: validates public session-message data and extracts one complete diagnostic.
- `tests/tui-diagnostic.test.ts`: covers extraction, ordering, and rejection of malformed or forged content.
- `tui.ts`: registers the current-session palette copy command and reports safe UI failures.
- `types/opencode-plugin-stub.d.ts`: models only the public TUI methods used by `tui.ts`.
- `tests/tui.test.ts`: covers command routing, clipboard outcomes, and non-interference with the blocked result.

### Task 1: Extract only complete inline block diagnostics

**Files:**
- Create: `src/tui-diagnostic.ts`
- Create: `tests/tui-diagnostic.test.ts`

**Interfaces:**
- Produces: `findLatestAegisDiagnostic(messages: readonly unknown[]): string | undefined`
- Returns the full matching diagnostic string or `undefined`; never synthesizes a diagnostic from fields.

- [ ] **Step 1: Write failing extractor tests**

  Add tests named `extracts_completed_tool_result_diagnostic`,
  `extracts_tool_error_diagnostic`, `selects_latest_diagnostic_by_timestamp`,
  `rejects_marker_only_fallback`, `rejects_embedded_or_forged_marker`,
  `rejects_extra_trailing_payload`, `rejects_incomplete_diagnostic`, and
  `ignores_irrelevant_message_shapes`. Assert valid cases return the exact
  diagnostic; rejected cases return `undefined`; and a canary appended to or
  embedded in a candidate is never returned.

- [ ] **Step 2: Run extractor tests and verify they fail**

  Run: `bun test tests/tui-diagnostic.test.ts`
  Expected: FAIL because `findLatestAegisDiagnostic` does not exist.

- [ ] **Step 3: Implement the extractor**

  Match only Aegis inline diagnostics emitted by `formatInlineBlock`:
  exact first line `[AEGIS BLOCKED: sensitive data removed]`, a valid event ID,
  optional reason from the `InspectionReason` union, an optional parser line
  with only the existing JSON/JSONL format, stage, failure, and bounded numeric
  offset values, one allowed `Inspection` status, `Applied Action: BLOCK`,
  `Original content withheld.`, and the exact `Next:` sentence selected by
  `inlineNextStep` for that reason. Reject the marker-only fallback, extra
  text, malformed order, or an incomplete suffix. Rank candidates by Tool
  Result `time.completed`, falling back to part `time.created`, then parent
  message `time.created`; break timestamp ties by input message and part order.
  Return the exact text of the highest-ranked complete match.

- [ ] **Step 4: Run extractor tests**

  Run: `bun test tests/tui-diagnostic.test.ts`
  Expected: PASS for valid completed/error forms and every rejection case.

- [ ] **Step 5: Commit Task 1**

  Commit the extractor and its tests with a Japanese Conventional Commit message.

### Task 2: Wire the copy command to the public TUI context

**Files:**
- Modify: `tui.ts`
- Modify: `types/opencode-plugin-stub.d.ts`
- Modify: `tests/tui.test.ts`

**Interfaces:**
- Consumes: `findLatestAegisDiagnostic(messages: readonly unknown[]): string | undefined` from Task 1.
- Uses the OpenCode 2.5.1 TUI APIs `ui.router.current()`, `data.session.message.list(sessionID)`, `keymap.layer()`, `ui.toast.show()`, and `renderer.isOsc52Supported()` / `renderer.copyToClipboardOSC52(text)`.
- Public declaration references: `https://unpkg.com/@opencode/plugin@2.5.1/dist/tui/context.d.ts`, `https://unpkg.com/@opencode/client@2.5.1/dist/promise/generated/types.d.ts`, and `https://unpkg.com/@opentui/core@0.8.0/renderer.d.ts`.

- [ ] **Step 1: Write failing TUI command tests**

  Add tests named `registers_copy_command`,
  `copies_latest_diagnostic_from_current_session`,
  `does_not_read_messages_outside_session_route`,
  `leaves_clipboard_untouched_without_diagnostic`,
  `reports_osc52_unavailable_or_copy_failure`, and
  `copy_failure_does_not_mutate_blocked_tool_result`. Assert the selected
  message list belongs only to the route's session; failure cases produce a
  safe toast, do not call fallback APIs or RPC, and leave the original blocked
  Tool Result object and its text unchanged.

- [ ] **Step 2: Run TUI tests and verify they fail**

  Run: `bun test tests/tui.test.ts`
  Expected: FAIL because the plugin does not register the command.

- [ ] **Step 3: Add the minimal public TUI stub surface and implement the command**

  Before changing the stubs, verify the route, message, tool-state, timestamp,
  keymap, and renderer signatures against the fixed-version public declaration
  links in this task's Interfaces. If any required public contract differs,
  stop and return to document review; do not invent a local host API.

  Extend the local TUI type stub only for the public methods used by the
  command. Read the current route at invocation time; only a `"session"` route
  may read messages. Copy only the extractor result after an explicit palette
  invocation. Show non-sensitive toasts for no session, no diagnostic,
  unsupported OSC 52, and copy failure.

- [ ] **Step 4: Run focused and full verification**

  Run: `bun test tests/tui-diagnostic.test.ts tests/tui.test.ts`
  Expected: PASS.

  Run: `bun run typecheck`
  Expected: PASS with no type errors.

  Run: `bun test tests`
  Expected: PASS with no regressions.

- [ ] **Step 5: Commit Task 2**

  Commit the TUI wiring, stub types, and tests with a Japanese Conventional Commit message.
