import { afterEach, describe, expect, spyOn, test } from "bun:test"
import * as guardEvents from "../../src/guard-event"
import { createHttpGuard } from "../../src/hooks/http"
import { createToolGuard } from "../../src/hooks/tool"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"

const BROKEN = 'note {"k": tru}'
const NOTICE = /Event: ([0-9a-f-]{36})/
let spy: ReturnType<typeof spyOn> | undefined
afterEach(() => spy?.mockRestore())

function eventCreationFails() {
  spy = spyOn(guardEvents, "createGuardEvent").mockReturnValue(undefined)
}

describe("audit records when the guard event cannot be created", () => {
  test("tool: the block is still recorded, under the notice id if one is shown", () => {
    eventCreationFails()
    const records: Record<string, any>[] = []
    const guard = createToolGuard(new PolicyEngine(defaultConfig()), {
      record: (entry: any) => void records.push(entry),
    } as any)
    const event: Record<string, any> = {
      tool: "read",
      sessionID: "ses_abcdefgh12345678",
      status: "completed",
      input: { path: "/repo/notes.md" },
      result: { output: BROKEN, content: BROKEN, metadata: {} },
    }
    guard(event as any)
    expect(spy).toHaveBeenCalled()
    const blocks = records.filter((record) => record.action === "block")
    expect(blocks).toHaveLength(1)
    const noticeID = NOTICE.exec(JSON.stringify(event.result))?.[1]
    // Holds with and without an id in the notice.
    expect(blocks[0]!.eventID).toBe(noticeID as string)
  })

  test("http: the block is still recorded, under the notice id if one is shown", async () => {
    eventCreationFails()
    const records: Record<string, any>[] = []
    const guard = createHttpGuard(new PolicyEngine(defaultConfig()), {
      record: (entry: any) => void records.push(entry),
    } as any)
    const event: Record<string, any> = {
      sessionID: "ses_abcdefgh12345678",
      request: new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: BROKEN }] }),
      }),
    }
    const surfaces: string[] = []
    await guard(event as any).catch((error: unknown) => surfaces.push(String(error)))
    for (const message of [event.request, event.response]) {
      if (message && !message.bodyUsed) surfaces.push(await message.clone().text())
    }
    expect(spy).toHaveBeenCalled()
    const hits = records.filter((record) => record.failure === "NESTED_JSON_PARSE_FAILED")
    expect(hits).toHaveLength(1)
    const noticeID = NOTICE.exec(surfaces.join("\n"))?.[1]
    expect(hits[0]!.eventID).toBe(noticeID as string)
  })
})
