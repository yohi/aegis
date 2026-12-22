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

  for (const mode of ["undefined", "throw"] as const) {
    test(`http: the verified response ID remains traceable when event creation returns ${mode}`, async () => {
      if (mode === "undefined") eventCreationFails()
      else spy = spyOn(guardEvents, "createGuardEvent").mockImplementation(() => {
        throw new Error("synthetic event failure")
      })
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
      await guard(event as any)
      expect(spy).toHaveBeenCalled()
      expect(event.response.status).toBe(400)
      const noticeID = (await event.response.clone().json()).error.event_id
      expect(typeof noticeID).toBe("string")
      const hits = records.filter((record) => record.eventID === noticeID)
      expect(hits).toHaveLength(1)
      expect(hits[0]).toMatchObject({ action: "block", failure: "NESTED_JSON_PARSE_FAILED", reason: "NESTED_JSON_PARSE_FAILED" })
    })
  }
})
