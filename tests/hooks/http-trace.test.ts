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
  const surfaces: string[] = []
  try {
    await guard(hookEvent as any)
  } catch (error) {
    surfaces.push(String(error))
  }
  for (const message of [hookEvent.request, hookEvent.response]) {
    if (message && !message.bodyUsed) surfaces.push(await message.clone().text())
  }
  const noticeID = /Event: ([0-9a-f-]{36})/.exec(surfaces.join("\n"))?.[1]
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
      if (noticeID) expect(noticeID).toBe(eventID)
      const hits = records.filter((record) => record.eventID === eventID)
      expect(hits).toHaveLength(1)
      expect(hits[0]).toMatchObject({ boundary: "http", failure: reason, sessionID: "ses_abcdefgh12345678" })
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
    await guard({
      sessionID: "ses_abcdefgh12345678",
      request: new Request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: nested,
      }),
    } as any).catch(() => {})
    const hits = records.filter((record) => record.failure === "NESTED_JSON_PARSE_FAILED")
    expect(hits).toHaveLength(1)
    expect(hits[0].eventID).toBeDefined()
  })
})
