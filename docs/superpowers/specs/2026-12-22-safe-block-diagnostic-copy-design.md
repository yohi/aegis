# Safe Block Diagnostic Copy — Design

## Intent

Make Aegis block diagnostics easier for the owner to investigate by letting
them copy a safe, already-visible diagnostic from the current OpenCode session
and paste it into the prompt with OpenCode's normal prompt-paste action.

## Goals, non-goals, and anti-goals

- Goal: provide a command-palette action to find and copy a safe Aegis block
  diagnostic from the current session.
- Goal: keep the copied text limited to the diagnostic already returned in the
  blocked Tool Result, without adding original payloads or new identifiers.
- Goal: use the public renderer clipboard API and report unsupported or failed
  copies without a fallback.
- Non-goal: automatically insert or submit text in the prompt.
- Non-goal: retrieve or persist blocked original content, subscribe to
  content-bearing RPC events, or add an Agent-callable read method.
- Anti-goal: expose diagnostics from another session or make block decisions
  depend on UI or clipboard availability.

## Approaches

| Approach | Benefits | Costs |
| --- | --- | --- |
| Read the current session's already-visible inline diagnostics and copy one (recommended) | Adds no server-to-TUI transport and does not broaden data exposure | Depends on reliably identifying diagnostic text in the public TUI session-message data |
| Subscribe to GuardEvent RPC events and retain diagnostics in the TUI | Can offer a structured event list | Caller/session delivery authorization is unverified; duplicates state and can cross session boundaries |
| Automatically put diagnostic text in the prompt | Fewer user actions | No verified public prompt-insertion contract; changes conversation context without an explicit paste action |

The owner approved the first approach in conversation because it adds no
server-to-TUI transport and lets the user control when diagnostic text enters
the prompt. The following are implementation calls, not additional owner
decisions: exclude marker-only fallback output because it is not a complete
diagnostic, and rank complete candidates by the public Tool Result timestamps
with transcript order as a tie-breaker.

## Design

- Register a command-palette action in the Aegis TUI plugin. It reads only the
  active session's message data exposed by the public TUI context.
- Locate the latest complete Aegis inline block diagnostic already present in
  that session's Tool Result content. The diagnostic starts with
  `[AEGIS BLOCKED: sensitive data removed]`; preserve the text as displayed
  rather than reconstructing it from untrusted fields. The marker-only
  fallback is not a complete diagnostic and is not copyable.
- Define "latest" by the Tool Result part's completion timestamp, falling back
  to its creation timestamp; use the containing message's creation timestamp
  and then transcript/part order to break ties. Ignore malformed candidates
  whose required timestamps are unavailable.
- If no diagnostic can be identified unambiguously, show a non-sensitive
  unavailable message and do not copy partial or guessed text.
- Copy only after the user invokes the command, using the public
  `context.renderer.copyToClipboardOSC52` API. Check OSC 52 support and report
  unsupported or failed copies without invoking shell commands or alternate
  channels.
- The owner may then use OpenCode's standard prompt-paste action and decide
  whether to submit the copied diagnostic. Aegis does not modify or submit the
  prompt.
- Do not register a content-bearing RPC method or subscribe to GuardEvent RPC
  broadcasts for this feature. The current documented RPC handler contract
  does not authenticate a TUI caller or bind a response to a session.
- Preserve the existing block enforcement and diagnostic formatting behavior.
  Clipboard or TUI failures are best-effort UI failures only.

## Acceptance criteria

- The palette action is available in a session and copies only the latest
  unambiguous Aegis inline block diagnostic from that active session.
- It never reads or copies another session's diagnostic.
- Missing, malformed, or ambiguous diagnostic data produces a safe UI message
  and leaves the clipboard untouched.
- Unsupported or failed OSC 52 copy is reported without a fallback.
- The copied diagnostic contains no blocked original payload, matched value,
  URL, header, or newly added session identifier.
- Marker-only fallback output is not copied.
- Tests prove that canary payloads cannot appear in the copied diagnostic and
  that clipboard failure leaves the existing blocked Tool Result unchanged
  and does not call or mutate server-side enforcement state.

## Open implementation evidence

The server already formats a bounded inline block diagnostic in
`src/guard-event.ts` and returns it as the replacement Tool Result in
`src/hooks/tool.ts`. `tui.ts` currently has no behavior. OpenCode's public TUI
documentation exposes current-session message data and renderer access, while
its keybind documentation exposes the standard prompt-paste action. The
implementation must verify that the public message data reliably identifies
the rendered Aegis diagnostic without accessing private host structures. If it
cannot, stop and revisit the design rather than adding an unverified RPC
transport or fallback.

The reviewed public declarations are `@opencode/plugin@2.5.1`'s
`dist/tui/context.d.ts` and `@opencode/client@2.5.1`'s
`dist/promise/generated/types.d.ts`, plus `@opentui/core@0.8.0`'s
`renderer.d.ts`. They expose the router, current-session message collection,
message/tool timestamps and states, and OSC 52 renderer methods used by this
design.
