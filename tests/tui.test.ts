import { expect, test } from "bun:test"
import AegisTuiPlugin from "../tui"
import { createGuardEvent } from "../src/guard-event"

test("shows safe REDACT and BLOCK diagnostics as session-attributed TUI toasts", () => {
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
    decision: "REDACT",
    action: "redact",
    category: "credential",
    findings: 1,
    sessionID: "ses_0123456789abcdef",
  })
  const blocked = createGuardEvent({
    boundary: "tool",
    decision: "BLOCK",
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

  expect(toasts).toHaveLength(2)
  expect(JSON.stringify(toasts)).toContain("ses_0123456789abcdef")
  expect(JSON.stringify(toasts)).toContain("ses_fedcba9876543210")
  expect(JSON.stringify(toasts)).toContain("REDACT")
  expect(JSON.stringify(toasts)).toContain("BLOCK")
  expect(JSON.stringify(toasts)).toContain("Observed bytes so far: 16777217 (limit: 16777216).")
  expect(JSON.stringify(toasts)).not.toContain(secret)
})
