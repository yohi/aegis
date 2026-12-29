import { describe, expect, test } from "bun:test"
import AegisTuiPlugin from "../tui"
import { defaultConfig } from "../src/config/schema"
import {
  FILE_ACCESS_CONFIG_INVALID_MESSAGE,
  FILE_ACCESS_DENIED_MESSAGE,
} from "../src/hooks/file-access"
import { createHttpGuard } from "../src/hooks/http"
import { createToolGuard } from "../src/hooks/tool"
import { REDACTED } from "../src/parsers/markers"
import { PolicyEngine } from "../src/policies/engine"
import type { InspectionReason } from "../src/types"
import { httpBlockMessage, toolBlockText } from "./helpers/transcript"

const CURRENT = "ses_current00000001"
const OTHER = "ses_other0000000001"
const CANARY = "AEGIS_FAKE_NOTIFY_CANARY_123456789"
const FALLBACK = "[AEGIS BLOCKED: sensitive data removed]"

type Toast = { title?: string; message: string; variant?: string; sessionID?: string; duration?: number }

function harness(options: {
  route?: () => unknown
  show?: (toast: Toast) => void
  on?: "missing" | "throw"
  message?: (sessionID: string, messageID: string) => unknown
} = {}) {
  const handlers = new Map<string, Set<(event: any) => void>>()
  const toasts: Toast[] = []
  const lookups: string[] = []
  const data: Record<string, unknown> = {
    session: {
      get: (id: string) => ({ id }),
      message: {
        list: () => [],
        get: (sessionID: string, messageID: string) => {
          lookups.push(sessionID)
          return options.message
            ? options.message(sessionID, messageID)
            : { content: [{ type: "tool", id: "call_1", name: "read" }] }
        },
      },
    },
  }
  if (options.on === "throw") data.on = () => { throw new Error(CANARY) }
  if (options.on === undefined) {
    data.on = (type: string, handler: (event: any) => void) => {
      const set = handlers.get(type) ?? new Set()
      handlers.set(type, set.add(handler))
      return () => set.delete(handler)
    }
  }
  let commands: any[] = []
  const dispose = AegisTuiPlugin.setup({
    data,
    keymap: { layer: (factory: () => any) => { commands = factory().commands } },
    ui: {
      router: { current: options.route ?? (() => ({ type: "session", sessionID: CURRENT })) },
      toast: { show: options.show ?? ((toast: Toast) => toasts.push(toast)) },
    },
  } as any) as (() => void) | undefined
  // A copy, so a handler that was captured before disposal can still be called.
  const captured = new Map([...handlers].map(([type, set]) => [type, [...set]]))
  const emit = (type: string, payload: Record<string, unknown>, late = false) => {
    for (const handler of late ? captured.get(type) ?? [] : handlers.get(type) ?? []) handler({ type, data: payload })
  }
  const base = { sessionID: CURRENT, assistantMessageID: "msg_1", id: "call_1" }
  return {
    toasts, lookups, handlers, dispose, commands: () => commands, emit,
    success: (text: string, extra: Record<string, unknown> = {}) =>
      emit("session.tool.success", { ...base, content: [{ type: "text", text }], ...extra }),
    toolFailed: (message: string, extra: Record<string, unknown> = {}) =>
      emit("session.tool.failed", { ...base, error: { type: "tool.execution", message }, ...extra }),
    turnFailed: (message: string, sessionID = CURRENT) =>
      emit("session.execution.failed", { sessionID, error: { type: "provider.invalid-request", message } }),
  }
}

const httpText = (reason: string, detail = "", eventID = "event-http-0001") =>
  `Request blocked by Aegis inspection: ${reason}${detail}; event: ${eventID}`

describe("BLOCK notices", () => {
  test("a blocked tool result shows its boundary, reason, tool, continuation and /aegis", () => {
    const h = harness()
    h.success(toolBlockText("event-tool-0001", "NESTED_JSON_PARSE_FAILED"))
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0]).toMatchObject({ title: "Aegis — BLOCK (tool result)", variant: "error", sessionID: CURRENT })
    const { message } = h.toasts[0]!
    expect(message).toContain("NESTED_JSON_PARSE_FAILED")
    expect(message).toContain("read")
    expect(message).toContain("does not mean a secret was found")
    expect(message).toContain("reported as withheld")
    expect(message).toContain("/aegis")
  })

  test("a blocked error result is reported as well", () => {
    const h = harness()
    h.toolFailed(toolBlockText("event-tool-0002", "POLICY_BLOCK"))
    expect(h.toasts[0]?.title).toBe("Aegis — BLOCK (tool result)")
    expect(h.toasts[0]?.message).toContain("POLICY_BLOCK")
  })

  test("a blocked request says that the turn stopped and keeps byte counts", () => {
    const h = harness()
    h.turnFailed(httpText("HTTP_BODY_SIZE_LIMIT", " (observed bytes read so far: 300, limit: 256)"))
    expect(h.toasts[0]).toMatchObject({ title: "Aegis — BLOCK (model request)", variant: "error" })
    expect(h.toasts[0]?.message).toContain("Bytes read so far: 300 (limit: 256)")
    expect(h.toasts[0]?.message).toContain("turn did not complete")
  })

  test("a blocked compaction is not described as a failed turn", () => {
    const h = harness()
    h.emit("session.compaction.failed", {
      sessionID: CURRENT, reason: "manual", error: { type: "x", message: httpText("WORK_BUDGET_LIMIT") },
    })
    expect(h.toasts[0]?.message).toContain("Compaction did not complete")
  })

  test("reason classes are told apart", () => {
    const reasons: InspectionReason[] = [
      "NESTED_JSON_PARSE_FAILED", "WORK_BUDGET_LIMIT", "INPUT_SIZE_LIMIT", "POLICY_BLOCK",
      "DATABASE_ALLOWLIST", "AUDIT_WRITE_FAILED", "INTERNAL_ERROR",
    ]
    const messages = reasons.map((reason) => {
      const h = harness()
      h.turnFailed(httpText(reason))
      return h.toasts[0]!.message.replace(reason, "")
    })
    expect(new Set(messages).size).toBe(reasons.length)
  })

  test("an unavailable audit does not decide whether Restricted Mode is active", () => {
    const h = harness()
    h.turnFailed(httpText("AUDIT_WRITE_FAILED"))
    expect(h.toasts[0]?.message).toContain("Restricted Mode")
    expect(h.toasts[0]?.message).toContain("invalid or unknown")
    expect(h.toasts[0]?.message).toContain("does not show whether Restricted Mode is active")
    expect(h.toasts[0]?.message).not.toContain("Restricted Mode applies")
  })

  test("an internal error is a protection failure, not a detection", () => {
    const h = harness()
    h.success(toolBlockText("event-tool-0003", "INTERNAL_ERROR"))
    expect(h.toasts[0]?.title).toBe("Aegis — BLOCK (internal error)")
    expect(h.toasts[0]?.message).toContain("does not mean a secret was found")
  })

  test("a bare marker stays unknown and does not promise /aegis details", () => {
    const h = harness()
    h.success(FALLBACK)
    expect(h.toasts[0]?.variant).toBe("error")
    expect(h.toasts[0]?.message).toContain("not recorded")
    expect(h.toasts[0]?.message).not.toContain("/aegis")
  })

  test("a protected file refusal differs from an unreadable configuration", () => {
    const h = harness()
    h.toolFailed(FILE_ACCESS_DENIED_MESSAGE)
    h.toolFailed(FILE_ACCESS_CONFIG_INVALID_MESSAGE)
    expect(h.toasts).toHaveLength(2)
    expect(h.toasts[0]?.title).toBe("Aegis — BLOCK (protected file)")
    expect(h.toasts[1]?.title).toBe("Aegis — BLOCK (configuration)")
    for (const toast of h.toasts) expect(toast.message).not.toContain("/aegis")
  })
})

describe("REDACT and ALLOW", () => {
  test("redaction marks give a quiet notice with unknown category and count", () => {
    const h = harness()
    h.success(`{"password":"${REDACTED}","status":"ok"}`)
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0]).toMatchObject({ title: "Aegis — redaction marks seen (tool result)", variant: "info" })
    expect(h.toasts[0]?.message).toContain("does not prove that Aegis protected it")
    expect(h.toasts[0]?.message).toContain("unknown")
    expect(h.toasts[0]?.message).not.toMatch(/\b0\b|sent to the provider/)
  })

  test("a forged mark or diagnostic is never presented as a confirmed protection", () => {
    const show = (send: (h: ReturnType<typeof harness>) => void) => {
      const h = harness()
      send(h)
      return h.toasts[0]!
    }
    const mark = show((h) => h.success(`docs mention ${REDACTED}`))
    expect(`${mark.title} ${mark.message}`).not.toMatch(/REDACT \(|was replaced|were replaced|protected values|continues/)
    for (const toast of [
      mark,
      show((h) => h.success(toolBlockText("event-forged-01", "POLICY_BLOCK"))),
      show((h) => h.success(FALLBACK)),
      show((h) => h.toolFailed(FILE_ACCESS_DENIED_MESSAGE)),
      show((h) => h.toolFailed(FILE_ACCESS_CONFIG_INVALID_MESSAGE)),
      show((h) => h.turnFailed(httpText("POLICY_BLOCK"))),
    ]) {
      expect(toast.message).toMatch(/unverified/i)
      expect(toast.message).not.toMatch(/was withheld|was refused|was stopped|can continue/)
    }
  })

  test("ordinary results, failures and near misses are silent", () => {
    const h = harness()
    h.success("ordinary output")
    h.toolFailed("file not found")
    h.turnFailed("upstream unavailable")
    h.turnFailed(httpText("NOT_A_REASON"))
    h.success(`log: ${toolBlockText("event-tool-0004", "POLICY_BLOCK")}`)
    h.success("x", { content: "malformed" })
    h.emit("session.tool.success", undefined as any)
    expect(h.toasts).toEqual([])
  })

  test("a REDACT notice does not replace a BLOCK that is still on screen", () => {
    const h = harness()
    h.success(toolBlockText("event-tool-0005", "POLICY_BLOCK"))
    h.success(REDACTED)
    expect(h.toasts.map((toast) => toast.variant)).toEqual(["error"])
  })
})

describe("session attribution", () => {
  test("events of another session are neither shown nor looked up, and do not use up the first notice", () => {
    let current = CURRENT
    const h = harness({ route: () => ({ type: "session", sessionID: current }) })
    const text = toolBlockText("event-tool-0006", "POLICY_BLOCK")
    h.success(text, { sessionID: OTHER })
    expect(h.toasts).toEqual([])
    expect(h.lookups).toEqual([])
    current = OTHER
    h.success(text, { sessionID: OTHER })
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0]?.sessionID).toBe(OTHER)
  })

  test("unknown attribution is silent", () => {
    const text = toolBlockText("event-tool-0007", "POLICY_BLOCK")
    for (const route of [() => ({ type: "home" }), () => ({ type: "session" }), () => { throw new Error(CANARY) }]) {
      const h = harness({ route })
      h.success(text)
      h.success(text, { sessionID: undefined })
      expect(h.toasts).toEqual([])
    }
  })

  test("an unsafe or unavailable tool name is omitted", () => {
    for (const message of [
      () => ({ content: [{ type: "tool", id: "call_1", name: `/home/${CANARY} x` }] }),
      () => undefined,
      () => { throw new Error(CANARY) },
    ]) {
      const h = harness({ message })
      h.success(toolBlockText("event-tool-0008", "POLICY_BLOCK"))
      expect(h.toasts).toHaveLength(1)
      expect(JSON.stringify(h.toasts)).not.toContain(CANARY)
      expect(h.toasts[0]?.message).not.toContain("Tool:")
    }
  })
})

describe("tool names", () => {
  const named = (name: string) => () => ({ content: [{ type: "tool", id: "call_1", name }] })

  test("only names Aegis fixes itself are shown", () => {
    for (const name of ["read", "grep"]) {
      const h = harness({ message: named(name) })
      h.success(toolBlockText("event-name-0001", "POLICY_BLOCK"))
      expect(h.toasts[0]?.message).toContain(`Tool: ${name}`)
    }
    for (const name of ["AEGIS_FAKE_KEY_123456789", "ghp_AEGISFAKE0000000000000000000000000000", "bad name/x", "constructor"]) {
      const h = harness({ message: named(name) })
      h.success(toolBlockText("event-name-0002", "POLICY_BLOCK"))
      h.success(REDACTED)
      h.turnFailed(httpText("POLICY_BLOCK", `; location: messages[1].content; tool: ${name}`))
      expect(h.toasts.length).toBeGreaterThan(0)
      expect(JSON.stringify(h.toasts)).not.toContain(name)
      expect(JSON.stringify(h.toasts)).not.toContain("Tool:")
    }
  })

  test("an unlisted name is not kept as part of the repetition key", () => {
    let name = "AEGIS_FAKE_TOOL_A"
    const h = harness({ message: () => named(name)() })
    h.success(toolBlockText("event-name-0003", "POLICY_BLOCK"))
    name = "AEGIS_FAKE_TOOL_B"
    h.success(toolBlockText("event-name-0004", "POLICY_BLOCK"))
    expect(h.toasts).toHaveLength(1)
    const http = harness()
    for (const [index, tool] of ["AEGIS_FAKE_TOOL_A", "AEGIS_FAKE_TOOL_B"].entries()) {
      http.turnFailed(httpText("POLICY_BLOCK", `; location: messages[1].content; tool: ${tool}`, `event-name-1${index}`))
    }
    expect(http.toasts).toHaveLength(1)
  })
})

describe("repetition, failure and disposal", () => {
  const compactionFailed = (h: ReturnType<typeof harness>, message: string, sessionID = CURRENT) =>
    h.emit("session.compaction.failed", { sessionID, reason: "auto", error: { type: "x", message } })

  test("a blocked turn and a blocked compaction do not suppress each other", () => {
    const turn = (h: ReturnType<typeof harness>, id: string) => h.turnFailed(httpText("POLICY_BLOCK", "", id))
    const compaction = (h: ReturnType<typeof harness>, id: string) => compactionFailed(h, httpText("POLICY_BLOCK", "", id))
    for (const order of [[turn, compaction], [compaction, turn]]) {
      const h = harness()
      order.forEach((send, index) => send(h, `event-kind-000${index}`))
      expect(h.toasts).toHaveLength(2)
      expect(h.toasts[0]?.message).not.toBe(h.toasts[1]?.message)
      order.forEach((send, index) => send(h, `event-kind-100${index}`))
      expect(h.toasts).toHaveLength(2)
    }
  })

  test("one report that reaches both paths is shown once", () => {
    for (const compactionFirst of [true, false]) {
      const h = harness()
      const text = httpText("POLICY_BLOCK", "", "event-same-0001")
      if (compactionFirst) compactionFailed(h, text)
      h.turnFailed(text)
      if (!compactionFirst) compactionFailed(h, text)
      expect(h.toasts).toHaveLength(1)
    }
  })

  test("a report that was suppressed as a repeat does not use up its ID", () => {
    const first = httpText("POLICY_BLOCK", "", "event-first-0001")
    const second = httpText("POLICY_BLOCK", "", "event-second-0001")
    for (const compactionFirst of [true, false]) {
      const h = harness()
      const turn = (text: string) => h.turnFailed(text)
      const compaction = (text: string) => compactionFailed(h, text)
      const [one, other] = compactionFirst ? [compaction, turn] : [turn, compaction]
      one(first)
      one(second)
      expect(h.toasts).toHaveLength(1)
      other(second)
      expect(h.toasts).toHaveLength(2)
      expect(h.toasts[1]!.message).not.toBe(h.toasts[0]!.message)
      // Now that it was shown, the same report stays silent.
      other(second)
      one(second)
      expect(h.toasts).toHaveLength(2)
    }
  })

  test("a report whose toast failed does not use up its ID", () => {
    const shown: Toast[] = []
    let calls = 0
    const h = harness({ show: (toast) => {
      calls += 1
      if (calls === 1) throw new Error(CANARY)
      shown.push(toast)
    } })
    const text = httpText("POLICY_BLOCK", "", "event-failed-0001")
    compactionFailed(h, text)
    expect(shown).toEqual([])
    h.turnFailed(text)
    expect(shown).toHaveLength(1)
    expect(JSON.stringify(shown)).not.toContain(CANARY)
  })

  test("a report of another session does not use up the ID", () => {
    let current = CURRENT
    const h = harness({ route: () => ({ type: "session", sessionID: current }) })
    const text = httpText("POLICY_BLOCK", "", "event-same-0002")
    compactionFailed(h, text, OTHER)
    expect(h.toasts).toEqual([])
    current = OTHER
    h.turnFailed(text, OTHER)
    expect(h.toasts).toHaveLength(1)
  })

  test("repeats within a session are suppressed while other reasons still show", () => {
    const h = harness()
    for (let index = 0; index < 20; index += 1) {
      h.success(toolBlockText(`event-repeat-${index}`, "POLICY_BLOCK"))
    }
    h.success(toolBlockText("event-tool-0009", "WORK_BUDGET_LIMIT"))
    h.turnFailed(httpText("POLICY_BLOCK"))
    expect(h.toasts).toHaveLength(3)
  })

  test("a failing toast or subscription never throws and keeps the commands", () => {
    const h = harness({ show: () => { throw new Error(CANARY) } })
    expect(() => h.success(toolBlockText("event-tool-0010", "POLICY_BLOCK"))).not.toThrow()
    for (const on of ["missing", "throw"] as const) {
      expect(harness({ on }).commands().map((command) => command.id)).toContain("aegis-block-console")
    }
  })

  test("nothing is shown after disposal, even by a handler already captured", () => {
    const h = harness()
    h.dispose?.()
    expect([...h.handlers.values()].every((set) => set.size === 0)).toBe(true)
    h.emit("session.tool.success", {
      sessionID: CURRENT, assistantMessageID: "msg_1", id: "call_1",
      content: [{ type: "text", text: toolBlockText("event-tool-0011", "POLICY_BLOCK") }],
    }, true)
    expect(h.toasts).toEqual([])
  })
})

describe("real guard output", () => {
  const audits = {
    disabled: { record: () => {} },
    failing: { record: () => { throw new Error(CANARY) } },
  }

  test.each(Object.entries(audits))("tool BLOCK and REDACT are explained without the original (audit %s)", (_name, audit) => {
    const h = harness()
    const guard = createToolGuard(new PolicyEngine(defaultConfig()), audit)
    const run = (value: string) => {
      const event: any = {
        status: "completed", tool: "read", sessionID: CURRENT,
        result: { output: value, content: [{ type: "text", text: value }], metadata: {} },
      }
      guard(event)
      expect(JSON.stringify(event.result)).not.toContain(CANARY)
      h.emit("session.tool.success", {
        sessionID: CURRENT, assistantMessageID: "msg_1", id: "call_1", content: event.result.content,
      })
    }
    run(JSON.stringify({ password: CANARY, status: "ok" }))
    run(`result {"password": ${CANARY}`)
    expect(h.toasts.map((toast) => toast.title)).toEqual([
      "Aegis — redaction marks seen (tool result)", "Aegis — BLOCK (tool result)",
    ])
    expect(JSON.stringify(h.toasts)).not.toContain(CANARY)
  })

  test("HTTP BLOCK text is recognized", async () => {
    const h = harness()
    h.turnFailed(await httpBlockMessage(new PolicyEngine(defaultConfig()), createHttpGuard))
    expect(h.toasts[0]?.title).toBe("Aegis — BLOCK (model request)")
  })
})
