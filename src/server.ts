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

function auditWasRequested(input: unknown): boolean {
  let parsed = input
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return false
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false
  const audit = (parsed as Record<string, unknown>).audit
  return typeof audit === "object" && audit !== null && !Array.isArray(audit) &&
    (audit as Record<string, unknown>).enabled === true
}

const AegisPlugin: OpenCodePlugin.Plugin = {
  id: "aegis",
  async setup(ctx: OpenCodePlugin.Context) {
    const optionsConfig = ctx.options?.config
    const externalConfig = readExternalConfig()
    const rawConfig = optionsConfig ?? externalConfig ?? {}

    const { config, restricted, errors } = loadConfig(rawConfig)

    const auditRequested = auditWasRequested(rawConfig)
    const audit = config.audit.enabled
      ? createAudit(config.audit)
      : auditRequested
        ? { record: () => { throw new Error("Audit unavailable because configuration is invalid") } }
        : createAudit(config.audit)

    if (restricted) {
      try {
        console.error("Aegis is running in Restricted Mode; invalid configuration was replaced with strict defaults.")
        if (auditRequested && !config.audit.enabled) {
          console.error("Aegis audit was requested but is unavailable; HTTP requests will be blocked.")
        }
      } catch {
        // Warning delivery is best-effort; Restricted Mode enforcement is not.
      }
      try {
        audit.record({
          boundary: "tool",
          decision: "BLOCK",
          category: "config",
          ruleId: "config-validation",
          failure: "restricted_mode",
          message: "Invalid configuration; running in restricted mode with default strict policy",
        })
      } catch {
        // Hook registration and strict policy enforcement must continue; HTTP
        // requests will fail closed if required audit storage is unavailable.
      }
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
