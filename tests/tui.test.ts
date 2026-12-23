import { expect, test } from "bun:test"
import AegisTuiPlugin from "../tui"
import { createGuardEvent, formatInlineBlock } from "../src/guard-event"

test("does not subscribe to session events without a verified recipient authorization contract", () => {
  let receive: ((event: { data: unknown }) => void) | undefined
  const toasts: unknown[] = []
  const cleanup = AegisTuiPlugin.setup({
    client: {
      rpc: () => ({
        events: {
          on: (_name: string, handler: (event: { data: unknown }) => void) => {
            receive = handler
            return () => {}
          },
        },
      }),
    },
    keymap: { layer: () => {} },
    ui: { toast: { show: (toast: unknown) => toasts.push(toast) } },
  } as any)

  const secret = "AEGIS_FAKE_TUI_CANARY"
  const redacted = createGuardEvent({
    boundary: "http",
    inspectionStatus: "complete",
    decision: "REDACT",
    applicationStatus: "applied",
    action: "redact",
    category: "credential",
    findings: 1,
    sessionID: "ses_0123456789abcdef",
  })
  const blocked = createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    reason: "POLICY_BLOCK",
    category: secret,
    findings: 1,
    observedBytes: 16 * 1024 * 1024 + 1,
    limitBytes: 16 * 1024 * 1024,
    sessionID: "ses_fedcba9876543210",
  })
  receive?.({ data: redacted })
  receive?.({ data: blocked })
  if (typeof cleanup === "function") cleanup()

  expect(toasts).toHaveLength(0)
  expect(receive).toBeUndefined()
  expect(secret).toBe("AEGIS_FAKE_TUI_CANARY")
})

const safeText = [
  "[AEGIS BLOCKED: sensitive data removed]",
  "Event: abcdef12",
  "Inspection: complete",
  "Applied Action: BLOCK",
  "Original content withheld.",
  "Next: inspect the input structure or configured limits; keep protection enabled.",
].join("\n")

function activeMessage(text = safeText, id = "message_1") {
  return {
    id,
    type: "assistant",
    time: { created: 10 },
    content: [{
      type: "tool",
      id: "tool_1",
      name: "synthetic-tool",
      state: { status: "completed", input: {}, content: [{ type: "text", text }] },
      time: { created: 20, completed: 30 },
    }],
  }
}

function contextHarness(options: {
  route?: unknown
  session?: unknown
  messages?: unknown
  supported?: boolean
  copyResult?: boolean
  throwOn?: "route" | "session" | "messages" | "support" | "copy"
  omitSupport?: boolean
  omitCopy?: boolean
} = {}) {
  let layerFactory: (() => any) | undefined
  let registeredLayer: any
  let route: unknown = options.route ?? { type: "session", sessionID: "ses_current" }
  const sessionReads: string[] = []
  const messageReads: string[] = []
  const copies: string[] = []
  const toasts: { message: string; variant?: string }[] = []
  const context = {
    keymap: {
      layer: (factory: () => any) => {
        layerFactory = factory
        registeredLayer = factory()
      },
    },
    ui: {
      router: {
        current: () => {
          if (options.throwOn === "route") throw new Error("synthetic route failure")
          return route
        },
      },
      toast: { show: (toast: { message: string; variant?: string }) => toasts.push(toast) },
    },
    data: {
      session: {
        get: (sessionID: string) => {
          sessionReads.push(sessionID)
          if (options.throwOn === "session") throw new Error("synthetic session failure")
          return options.session ?? { id: sessionID }
        },
        message: {
          list: (sessionID: string) => {
            messageReads.push(sessionID)
            if (options.throwOn === "messages") throw new Error("synthetic message failure")
            return options.messages ?? [activeMessage()]
          },
        },
      },
    },
    renderer: {
      ...(options.omitSupport ? {} : {
        isOsc52Supported: () => {
          if (options.throwOn === "support") throw new Error("synthetic support failure")
          return options.supported ?? true
        },
      }),
      ...(options.omitCopy ? {} : {
        copyToClipboardOSC52: (text: string) => {
          copies.push(text)
          if (options.throwOn === "copy") throw new Error("synthetic copy failure")
          return options.copyResult ?? true
        },
      }),
    },
  }
  AegisTuiPlugin.setup(context as any)
  return {
    commands: () => layerFactory?.().commands ?? [],
    layer: () => registeredLayer,
    setRoute: (next: unknown) => { route = next },
    sessionReads,
    messageReads,
    copies,
    toasts,
  }
}

test("registers_unique_global_palette_command_without_bind", () => {
  const harness = contextHarness()
  const command = harness.commands().find((entry: any) => entry.id === "aegis-safe-block-diagnostic-copy")
  expect(harness.layer().mode).toBe("global")
  expect(command).toBeDefined()
  expect(command.palette).toBe(true)
  expect(command.bind).toBeUndefined()
  expect(command.slash).toBeUndefined()
  expect(harness.sessionReads).toEqual([])
  expect(harness.messageReads).toEqual([])
})

test("copies_latest_visible_diagnostic_from_current_route_session", async () => {
  const harness = contextHarness()
  await harness.commands()[0].run()
  expect(harness.sessionReads).toEqual(["ses_current"])
  expect(harness.messageReads).toEqual(["ses_current"])
  expect(harness.copies).toEqual([safeText])
  expect(harness.toasts.at(-1)?.message).toBe("OSC 52 write request sent.")
})

test("registration_does_not_invoke_command", () => {
  const harness = contextHarness()
  expect(harness.copies).toEqual([])
  expect(harness.sessionReads).toEqual([])
  expect(harness.messageReads).toEqual([])
})

test("run_requires_current_session_route", async () => {
  const harness = contextHarness({ route: { type: "home" } })
  await harness.commands()[0].run()
  expect(harness.sessionReads).toEqual([])
  expect(harness.messageReads).toEqual([])
  expect(harness.copies).toEqual([])
})

test("rechecks_route_at_run_time", async () => {
  const harness = contextHarness()
  const command = harness.commands()[0]
  harness.setRoute({ type: "home" })
  await command.run()
  expect(harness.sessionReads).toEqual([])
  expect(harness.copies).toEqual([])
})

test("respects_staged_revert_and_never_reads_another_session", async () => {
  const visible = activeMessage(safeText, "before_boundary")
  const reverted = activeMessage(safeText.replace("abcdef12", "reverted12"), "revert_boundary")
  const harness = contextHarness({
    session: { id: "ses_current", revert: { messageID: "revert_boundary" } },
    messages: [visible, reverted],
  })
  await harness.commands()[0].run()
  expect(harness.sessionReads).toEqual(["ses_current"])
  expect(harness.messageReads).toEqual(["ses_current"])
  expect(harness.copies).toEqual([safeText])
})

test("reports_unavailable_for_route_session_or_revert_lookup_failure", async () => {
  for (const harness of [
    contextHarness({ route: { type: "session" } }),
    contextHarness({ throwOn: "route" }),
    contextHarness({ throwOn: "session" }),
    contextHarness({ session: undefined, messages: undefined, throwOn: "messages" }),
    contextHarness({ session: { id: "ses_other" } }),
    contextHarness({ session: { id: "ses_current", revert: { messageID: "missing" } } }),
  ]) {
    await harness.commands()[0].run()
    expect(harness.copies).toEqual([])
    expect(harness.toasts.at(-1)?.message).toBe("Diagnostic unavailable for the current session.")
  }
})

test("leaves_clipboard_untouched_without_candidate", async () => {
  const harness = contextHarness({ messages: [{ type: "user", content: [] }] })
  await harness.commands()[0].run()
  expect(harness.copies).toEqual([])
  expect(harness.toasts.at(-1)?.message).toBe("No eligible Aegis block diagnostic was found.")
})

test("treats_empty_host_message_list_as_unavailable", async () => {
  const harness = contextHarness({ messages: [] })
  await harness.commands()[0].run()
  expect(harness.copies).toEqual([])
  expect(harness.toasts.at(-1)?.message).toBe("Diagnostic unavailable for the current session.")
})

test("reports_missing_false_and_throw_osc52_safely", async () => {
  const cases: {
    options: Parameters<typeof contextHarness>[0]
    expectedCopies: string[]
  }[] = [
    { options: { supported: false }, expectedCopies: [] },
    { options: { copyResult: false }, expectedCopies: [safeText] },
    { options: { throwOn: "copy" }, expectedCopies: [safeText] },
    { options: { throwOn: "support" }, expectedCopies: [] },
    { options: { omitSupport: true }, expectedCopies: [] },
    { options: { omitCopy: true }, expectedCopies: [] },
  ]
  for (const { options, expectedCopies } of cases) {
    const harness = contextHarness(options)
    await harness.commands()[0].run()
    expect(harness.toasts.at(-1)?.message).toBe("OSC 52 clipboard write request failed.")
    expect(harness.toasts.some(({ message }) => message.includes("abcdef12"))).toBe(false)
    expect(harness.copies).toEqual(expectedCopies)
  }
})

test("reports_true_only_as_write_request_acceptance", async () => {
  const harness = contextHarness({ copyResult: true })
  await harness.commands()[0].run()
  expect(harness.toasts.at(-1)?.message).toBe("OSC 52 write request sent.")
  expect(harness.toasts.at(-1)?.message).not.toContain("clipboard contents")
  expect(harness.toasts.at(-1)?.message).not.toContain("paste succeeded")
})

test("copy_failure_does_not_mutate_blocked_tool_result", async () => {
  const blockedText = formatInlineBlock(createGuardEvent({
    boundary: "tool",
    inspectionStatus: "complete",
    decision: "BLOCK",
    applicationStatus: "applied",
    action: "block",
    eventID: "abcdefgh",
  }))
  const result = activeMessage(blockedText)
  const originalContent = result.content[0].state.content[0]
  const harness = contextHarness({ messages: [result], throwOn: "copy" })
  await harness.commands()[0].run()
  expect(result.content[0].state.content[0]).toBe(originalContent)
  expect(originalContent.text).toBe(blockedText)
  expect(harness.toasts.at(-1)?.message).toBe("OSC 52 clipboard write request failed.")
})
