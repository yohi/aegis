import { describe, expect, test } from "bun:test"
import { createHttpGuard } from "../../src/hooks/http"
import { PolicyEngine } from "../../src/policies/engine"
import { defaultConfig } from "../../src/config/schema"

const BROKEN = 'note {"k": tru}'

async function run(body: string) {
  const records: Record<string, any>[] = []
  const events: Record<string, any>[] = []
  const guard = createHttpGuard(
    new PolicyEngine(defaultConfig()),
    { record: (entry: any) => void records.push(entry) } as any,
    ((event: any) => void events.push(event)) as any,
  )
  const hookEvent: Record<string, any> = {
    sessionID: "ses_abcdefgh12345678",
    request: new Request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }),
  }
  await guard(hookEvent as any)
  expect(hookEvent.response.status).toBe(400)
  const noticeID = (await hookEvent.response.clone().json()).error.event_id
  return { records, events, noticeID }
}

const nested = JSON.stringify({ messages: [{ role: "user", content: BROKEN }] })

describe("http audit traceability", () => {
  for (const [name, body, reason] of [
    ["a nested parse failure", nested, "NESTED_JSON_PARSE_FAILED"],
    ["an unparsable request body", "{ broken", "HTTP_JSON_PARSE_FAILED"],
  ] as const) {
    test(`${name} is traceable by the event id`, async () => {
      const { records, events, noticeID } = await run(body)
      const eventID = events.find((event) => event.action === "block")?.eventID
      expect(eventID).toBeDefined()
      expect(noticeID).toBeDefined()
      expect(noticeID).toBe(eventID)
      const hits = records.filter((record) => record.eventID === eventID)
      expect(hits).toHaveLength(1)
      expect(hits[0]).toMatchObject({ boundary: "http", failure: reason, reason, sessionID: "ses_abcdefgh12345678" })
      expect(hits[0].targetPath).toBeUndefined()
      expect(JSON.stringify(records)).not.toContain("broken")
    })
  }
})

describe("http audit ordering", () => {
  test("the record is written even when the notification sink throws", async () => {
    const records: Record<string, any>[] = []
    const guard = createHttpGuard(
      new PolicyEngine(defaultConfig()),
      { record: (entry: any) => void records.push(entry) } as any,
      (() => {
        throw new Error("sink down")
      }) as any,
    )
    const hookEvent: Record<string, any> = {
      sessionID: "ses_abcdefgh12345678",
      request: new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: nested,
      }),
    }
    await guard(hookEvent as any)
    const noticeID = (await hookEvent.response.clone().json()).error.event_id
    expect(noticeID).toBeDefined()
    const hits = records.filter((record) => record.failure === "NESTED_JSON_PARSE_FAILED")
    expect(hits).toHaveLength(1)
    expect(hits[0].eventID).toBe(noticeID)
  })
})
