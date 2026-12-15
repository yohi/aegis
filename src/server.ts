import { readFileSync } from "node:fs"
import type { Plugin, PluginContext } from "@opencode/plugin"
import { loadConfig, defaultConfig } from "./config/schema"
import { recordEvidence } from "./utils/evidence"
import { PolicyEngine } from "./policies/engine"
import { createAudit } from "./audit/audit"
import { createToolGuard } from "./hooks/tool"
import { createHttpGuard } from "./hooks/http"

function readExternalConfig(): unknown {
  const env = process.env.AEGIS_CONFIG_PATH
  if (!env) return undefined
  try {
    return JSON.parse(readFileSync(env, "utf8"))
  } catch {
    return undefined
  }
}

const AegisPlugin: Plugin = {
  id: "aegis",
  async setup(ctx: PluginContext) {
    const optionsConfig = ctx.options?.config
    const externalConfig = readExternalConfig()
    const rawConfig = optionsConfig ?? externalConfig ?? {}

    const { config, restricted, errors } = loadConfig(rawConfig)

    const audit = createAudit(config.audit)

    if (restricted) {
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

    await ctx.tool.hook("execute.after", async (event: unknown) => {
      const guard = createToolGuard(engine, audit)
      await guard(event as any)
    })
    await ctx.session.hook("http.request", createHttpGuard(engine, audit))
    recordEvidence("plugin", "plugin_loaded")
  },
}

export default AegisPlugin
