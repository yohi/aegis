import { expect, test } from "bun:test"
import AegisTuiPlugin from "../tui"
import { createGuardEvent } from "../src/guard-event"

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
