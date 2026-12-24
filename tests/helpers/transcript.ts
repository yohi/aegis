/** Synthetic OpenCode transcript shapes shared by the TUI tests. */
import { createGuardEvent, formatInlineBlock } from "../../src/guard-event"
import type { createHttpGuard } from "../../src/hooks/http"
import type { PolicyEngine } from "../../src/policies/engine"
import type { InspectionReason, ParserDiagnostic } from "../../src/types"

export function toolBlockText(eventID: string, reason?: InspectionReason, parser?: ParserDiagnostic): string {
  return formatInlineBlock(createGuardEvent({
    boundary: "tool",
    inspectionStatus: reason ? "failed" : "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    eventID,
    ...(reason ? { reason } : {}),
  }), parser)
}

export function toolMessage(id: string, text: string, options: { time?: number; name?: string } = {}) {
  const time = options.time ?? 10
  return {
    id,
    type: "assistant",
    time: { created: 1 },
    content: [{
      type: "tool",
      id: `call_${id}`,
      name: options.name ?? "read",
      state: { status: "completed", input: {}, content: [{ type: "text", text }] },
      time: { created: time, completed: time },
    }],
  }
}

export function httpMessage(id: string, eventID: string, options: { time?: number; compaction?: boolean } = {}) {
  const time = options.time ?? 10
  const error = {
    type: "provider.invalid-request",
    message: `Request blocked by Aegis inspection: NESTED_JSON_PARSE_FAILED; location: messages[1].content; items: 2; role: tool; tool: read; event: ${eventID}`,
  }
  return options.compaction
    ? { id, type: "compaction", status: "failed", error, time: { created: time } }
    : { id, type: "assistant", content: [], error, time: { created: 1, completed: time } }
}

export async function httpBlockMessage(engine: PolicyEngine, create: typeof createHttpGuard): Promise<string> {
  const guard = create(engine, { record: () => {} })
  const event = {
    sessionID: "ses_synthetic01", agent: "synthetic", model: "synthetic", kind: "primary",
    request: new Request("http://127.0.0.1/v1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [
        { role: "user", content: "go" },
        { role: "assistant", content: null, tool_calls: [
          { id: "call_1", type: "function", function: { name: "read", arguments: "{}" } },
        ] },
        { role: "tool", tool_call_id: "call_1", content: 'result {"note": opaque}' },
      ] }),
    }),
    response: undefined as Response | undefined,
  }
  await guard(event)
  return ((await event.response!.json()) as { error: { message: string } }).error.message
}
