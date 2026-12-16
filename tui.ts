import type { Plugin as TuiPlugin } from "@opencode/plugin/tui"
import { formatGuardDiagnostic, type GuardEvent } from "./src/guard-event"
import { GuardRpc } from "./src/guard-rpc"

const AegisTuiPlugin: TuiPlugin.Definition = {
  id: "aegis",
  setup(context) {
    const rpc = context.client.rpc(GuardRpc)
    return rpc.events.on("guard", (event) => {
      const guard = event.data as unknown as GuardEvent
      context.ui.toast.show({
        title: guard.action === "block" ? "Aegis — BLOCK" : "Aegis — REDACT",
        message: formatGuardDiagnostic(guard),
        variant: guard.action === "block" ? "error" : "warning",
        ...(guard.sessionID ? { sessionID: guard.sessionID } : {}),
      })
    })
  },
}

export default AegisTuiPlugin
