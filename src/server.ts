import { readFileSync } from "node:fs"
import type { Plugin as OpenCodePlugin } from "@opencode/plugin"
import { loadConfig, validateConfig, withUnknownDeny } from "./config/schema"
import { recordEvidence } from "./utils/evidence"
import { PolicyEngine } from "./policies/engine"
import { createAudit } from "./audit/audit"
import { createToolGuard } from "./hooks/tool"
import { createHttpGuard } from "./hooks/http"
import { createFileAccessGuard, createFileAccessResultFilter, fileAccessWarnings } from "./hooks/file-access"
import { createGuardHistory } from "./guard-history"

export type ExternalConfigResult =
  | { readonly kind: "unset" }
  | { readonly kind: "loaded"; readonly value: unknown }
  | { readonly kind: "unreadable" }

export type AuditConfigurationState = "unspecified" | "disabled" | "required" | "invalid"

export interface AuditConfigurationSelection {
  readonly state: AuditConfigurationState
  readonly source: "options" | "external" | "none"
  readonly input?: unknown
}

export function readExternalConfig(): ExternalConfigResult {
  const env = process.env.AEGIS_CONFIG_PATH
  if (!env) return { kind: "unset" }
  try {
    const value: unknown = JSON.parse(readFileSync(env, "utf8"))
    // Only plugin options may arrive as a JSON string. Decoding one from a file again would accept it as an object.
    return typeof value === "string" ? { kind: "unreadable" } : { kind: "loaded", value }
  } catch {
    return { kind: "unreadable" }
  }
}

export function resolveAuditConfiguration(
  optionsConfig: unknown,
  externalConfig: ExternalConfigResult,
): AuditConfigurationSelection {
  let source: AuditConfigurationSelection["source"]
  let input: unknown
  if (optionsConfig !== undefined && optionsConfig !== null) {
    source = "options"
    input = optionsConfig
  } else if (externalConfig.kind === "loaded") {
    source = "external"
    input = externalConfig.value
  } else if (externalConfig.kind === "unreadable") {
    return { state: "invalid", source: "external" }
  } else {
    source = "none"
  }

  if (source === "none") return { state: "unspecified", source }

  let parsed = input
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed)
    } catch {
      return { state: "invalid", source, input }
    }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { state: "invalid", source, input }
  }
  try {
    if (!validateConfig(parsed).valid) return { state: "invalid", source, input }
  } catch {
    return { state: "invalid", source, input }
  }

  const audit = (parsed as Record<string, unknown>).audit
  if (audit === undefined) return { state: "unspecified", source, input }
  if (typeof audit !== "object" || audit === null || Array.isArray(audit)) {
    return { state: "invalid", source, input }
  }
  const enabled = (audit as Record<string, unknown>).enabled
  if (enabled === undefined) return { state: "unspecified", source, input }
  return enabled === true
    ? { state: "required", source, input }
    : enabled === false
      ? { state: "disabled", source, input }
      : { state: "invalid", source, input }
}

const AegisPlugin: OpenCodePlugin.Plugin = {
  id: "aegis",
  async setup(ctx: OpenCodePlugin.Context) {
    const optionsConfig = ctx.options?.config
    const externalConfig = readExternalConfig()
    const auditConfiguration = resolveAuditConfiguration(optionsConfig, externalConfig)
    const rawConfig = auditConfiguration.input ?? {}

    const loaded = loadConfig(rawConfig)
    const { restricted } = loaded
    // A selected source that yielded nothing is not the same as no configuration: its deny rules are unknown.
    const lost = auditConfiguration.source !== "none" && (auditConfiguration.input === undefined || auditConfiguration.input === null)
    const config = lost ? withUnknownDeny(loaded.config) : loaded.config

    const audit = auditConfiguration.state === "invalid"
        ? { record: () => { throw new Error("Audit unavailable because configuration is invalid") } }
        : createAudit(config.audit)

    if (restricted) {
      try {
        console.error("Aegis is running in Restricted Mode; invalid configuration was replaced with strict defaults for every session of this plugin instance.")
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

    if (auditConfiguration.state === "invalid") {
      try {
        console.error("Aegis audit configuration is unavailable; HTTP requests will be blocked.")
      } catch {
        // The HTTP hook remains fail-closed if diagnostic delivery fails.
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

    for (const warning of fileAccessWarnings(config, process.platform)) {
      try {
        console.error(warning)
      } catch {
        // Warning delivery is best-effort; enforcement does not depend on it.
      }
    }
    const fileAccessOptions = {
      config,
      directory: ctx.location?.directory ?? process.cwd(),
      audit,
      notify: recordEvent,
    }
    const fileAccessGuard = createFileAccessGuard(fileAccessOptions)
    const fileAccessResultFilter = createFileAccessResultFilter(fileAccessOptions)
    await ctx.tool.hook("execute.before", async (event: unknown) => {
      await fileAccessGuard(event as Parameters<typeof fileAccessGuard>[0])
    })
    await ctx.tool.hook("execute.after", async (event: unknown) => {
      // Protected files are removed first, so their lines are never inspected, traced or reported.
      await fileAccessResultFilter(event as Parameters<typeof fileAccessResultFilter>[0])
      const guard = createToolGuard(engine, audit, recordEvent, recordInspection)
      await guard(event as any)
    })
    await ctx.session.hook("http.request", createHttpGuard(engine, audit, recordEvent, recordInspection))
    recordEvidence("plugin", "plugin_loaded")
  },
}

export default AegisPlugin
