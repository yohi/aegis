import { readFileSync } from "node:fs"
import type { Plugin as OpenCodePlugin } from "@opencode/plugin"
import { loadConfig, defaultConfig } from "./config/schema"
import { recordEvidence } from "./utils/evidence"
import { PolicyEngine } from "./policies/engine"
import { createAudit } from "./audit/audit"
import { createToolGuard } from "./hooks/tool"
import { createHttpGuard } from "./hooks/http"
import { createGuardHistory } from "./guard-history"

function readExternalConfig(): unknown {
  const env = process.env.AEGIS_CONFIG_PATH
  if (!env) return undefined
  try {
    return JSON.parse(readFileSync(env, "utf8"))
  } catch {
    return undefined
  }
}

const AegisPlugin: OpenCodePlugin.Plugin = {
  id: "aegis",
  async setup(ctx: OpenCodePlugin.Context) {
    const optionsConfig = ctx.options?.config
    const externalConfig = readExternalConfig()
    const rawConfig = optionsConfig ?? externalConfig ?? {}

    const { config, restricted, errors } = loadConfig(rawConfig)

    const audit = createAudit(config.audit)

    if (restricted) {
      try {
        console.error("Aegis is running in Restricted Mode; invalid configuration was replaced with strict defaults.")
      } catch {
        // Warning delivery is best-effort; Restricted Mode enforcement is not.
      }
      audit.record({
        boundary: "tool",
        decision: "BLOCK",
        category: "config",
        ruleId: "config-validation",
        failure: "restricted_mode",
        message: "Invalid configuration; running in restricted mode with default strict policy",
      })
    }

    const engine = new PolicyEngine(config)
    const history = createGuardHistory()
    const recordEvent = (event: Parameters<typeof history.record>[0]) => {
      try {
        history.record(event)
      } catch {
        history.markHistoryUnavailable()
      }
    }
    const recordInspection = (input: Parameters<typeof history.recordInspection>[0]) => {
      try {
        history.recordInspection(input)
      } catch {
        history.markAccountingUnavailable()
      }
    }

    await ctx.tool.hook("execute.after", async (event: unknown) => {
      const guard = createToolGuard(engine, audit, recordEvent, recordInspection)
      await guard(event as any)
    })
    await ctx.session.hook("http.request", createHttpGuard(engine, audit, recordEvent, recordInspection))
    recordEvidence("plugin", "plugin_loaded")
  },
}

export default AegisPlugin
