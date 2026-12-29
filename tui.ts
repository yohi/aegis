import type { Plugin as TuiPlugin } from "@opencode/plugin/tui"
import { createBlockConsole } from "./src/tui-console"
import { findLatestAegisDiagnostic } from "./src/tui-diagnostic"
import { createGuardNotifier } from "./src/tui-notify"

const unavailableMessage = "Diagnostic unavailable for the current session."
const noDiagnosticMessage = "No eligible Aegis block diagnostic was found."
const copyFailureMessage = "OSC 52 clipboard write request failed."
const copySuccessMessage = "OSC 52 write request sent."

function notify(
  context: Parameters<NonNullable<TuiPlugin.Definition["setup"]>>[0],
  message: string,
  variant: "info" | "success" | "error",
): void {
  try {
    context.ui.toast.show({ message, variant })
  } catch {
    // TUI notification failures must not affect the blocked Tool Result.
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

const AegisTuiPlugin: TuiPlugin.Definition = {
  id: "aegis",
  setup(context) {
    const openBlockConsole = createBlockConsole(context)
    context.keymap.layer(() => ({
      mode: "global",
      commands: [{
        id: "aegis-safe-block-diagnostic-copy",
        title: "Copy Block diagnostic candidate",
        description: "Copy the latest complete Block diagnostic candidate from the current session.",
        enabled: true,
        palette: true,
        async run() {
          try {
            const route = context.ui.router.current()
            if (route.type !== "session" || typeof route.sessionID !== "string" || route.sessionID.length === 0) {
              notify(context, unavailableMessage, "info")
              return
            }

            const sessionID = route.sessionID
            const session = record(context.data.session.get(sessionID))
            if (!session || session.id !== sessionID) {
              notify(context, unavailableMessage, "info")
              return
            }

            const messages = context.data.session.message.list(sessionID)
            if (!Array.isArray(messages)) {
              notify(context, unavailableMessage, "info")
              return
            }

            let revertMessageID: string | undefined
            if (Object.hasOwn(session, "revert")) {
              const revert = record(session.revert)
              if (!revert || typeof revert.messageID !== "string" || revert.messageID.length === 0) {
                notify(context, unavailableMessage, "info")
                return
              }
              revertMessageID = revert.messageID
            }

            const diagnostic = findLatestAegisDiagnostic({
              kind: "ready",
              messages,
              ...(revertMessageID === undefined ? {} : { revertMessageID }),
            })
            if (diagnostic.kind === "unavailable") {
              notify(context, unavailableMessage, "info")
              return
            }
            if (diagnostic.kind === "none") {
              notify(context, noDiagnosticMessage, "info")
              return
            }

            try {
              if (typeof context.renderer.isOsc52Supported !== "function" ||
                typeof context.renderer.copyToClipboardOSC52 !== "function" ||
                context.renderer.isOsc52Supported() !== true ||
                context.renderer.copyToClipboardOSC52(diagnostic.text) !== true) {
                notify(context, copyFailureMessage, "error")
                return
              }
            } catch {
              notify(context, copyFailureMessage, "error")
              return
            }
            notify(context, copySuccessMessage, "success")
          } catch {
            notify(context, unavailableMessage, "info")
          }
        },
      }, {
        id: "aegis-block-console",
        title: "Aegis: session block console",
        description: "Browse and inspect this session's Aegis blocks.",
        enabled: true,
        palette: true,
        // With `arguments`, the host keeps the whole "/aegis …" line local.
        slash: { name: "aegis", arguments: true },
        run: () => openBlockConsole(),
      }],
    }))
    return createGuardNotifier(context)
  },
}

export default AegisTuiPlugin
