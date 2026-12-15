import { inspectPayload, inspectToolResult } from "./guard.ts"
import { appendFile } from "node:fs/promises"

const blockedResponse = () =>
  Response.json(
    { error: { message: "Request blocked by Aegis inspection", type: "aegis_blocked" } },
    { status: 400 },
  )

async function recordEvidence(hook: string, decision: string) {
  const path = process.env.AEGIS_EVIDENCE_PATH
  if (!path) return
  try {
    await appendFile(path, `${JSON.stringify({ hook, decision })}\n`)
  } catch {
    // Evidence failure must not change the protection decision.
  }
}

export const AegisPlugin = {
  id: "aegis.initial-feasibility",
  async setup(ctx: any) {
    await recordEvidence("plugin", "plugin_loaded")
    await ctx.tool.hook("execute.after", async (event: any) => {
      try {
        if (event.status === "error") {
          const inspection = inspectToolResult(event.error)
          if (inspection.status !== "clean") event.error = inspection.value
          await recordEvidence("tool.execute.after", inspection.status)
          return
        }
        const inspection = inspectToolResult(event.result)
        if (inspection.status !== "clean") event.result = inspection.value
        await recordEvidence("tool.execute.after", inspection.status)
      } catch {
        if (event.status === "error") {
          event.error = { message: "[AEGIS BLOCKED: inspection failed]" }
        } else {
          event.result = { content: "[AEGIS BLOCKED: inspection failed]" }
        }
        await recordEvidence("tool.execute.after", "blocked")
      }
    })

    await ctx.session.hook("http.request", async (event: any) => {
      try {
        const body = await event.request.clone().text()
        const inspection = inspectPayload(body)
        if (inspection.status === "blocked") {
          event.response = blockedResponse()
          await recordEvidence("session.http.request", "blocked")
          return
        }
        if (inspection.status === "redacted") {
          event.request = new Request(event.request, {
            body: inspection.value,
            duplex: "half",
          })
        }
        await recordEvidence("session.http.request", inspection.status)
      } catch {
        event.response = blockedResponse()
        await recordEvidence("session.http.request", "blocked")
      }
    })

    await ctx.session.hook("experimental.ws.send", async (event: any) => {
      try {
        const inspection = inspectPayload(event.frame)
        if (inspection.status === "blocked") {
          event.frame = JSON.stringify({ type: "error", error: "aegis_blocked" })
        } else if (inspection.status === "redacted") {
          event.frame = inspection.value
        }
        await recordEvidence("experimental.ws.send", inspection.status)
      } catch {
        event.frame = JSON.stringify({ type: "error", error: "aegis_blocked" })
        await recordEvidence("experimental.ws.send", "blocked")
      }
    })
  },
}

export default AegisPlugin
