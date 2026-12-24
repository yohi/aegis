import { expect, test } from "bun:test"
import { loadTranscript, type ListMessages } from "../src/tui-transcript"

const page = (from: number, count: number, next?: string) => ({
  data: Array.from({ length: count }, (_, index) => ({ id: from - index })),
  cursor: next ? { next } : {},
})
const ids = (load: Awaited<ReturnType<typeof loadTranscript>>) =>
  load.kind === "loaded" ? load.messages.map((message) => (message as { id: number }).id) : undefined

function pages(...responses: unknown[]) {
  const calls: unknown[] = []
  const list: ListMessages = async (input) => {
    calls.push(input)
    const response = responses[Math.min(calls.length, responses.length) - 1]
    if (response instanceof Error) throw response
    return response
  }
  return { list, calls }
}

test("reads one short page as complete, oldest first", async () => {
  const { list, calls } = pages(page(3, 3, "c1"))
  const load = await loadTranscript(list, "ses_current")
  expect(calls).toEqual([{ sessionID: "ses_current", limit: 50, order: "desc" }])
  expect(ids(load)).toEqual([1, 2, 3])
  expect(load).toMatchObject({ kind: "loaded", complete: true })
})

test("follows the cursor without an order", async () => {
  const { list, calls } = pages(page(52, 50, "c1"), page(2, 2, "c2"))
  const load = await loadTranscript(list, "ses_current")
  expect(calls[1]).toEqual({ sessionID: "ses_current", limit: 50, cursor: "c1" })
  expect(ids(load)?.slice(0, 3)).toEqual([1, 2, 3])
  expect(load).toMatchObject({ complete: true })
})

test("stops at the page cap as partial", async () => {
  const { list, calls } = pages(page(50, 50, "more"))
  const load = await loadTranscript(list, "ses_current")
  expect(calls).toHaveLength(10)
  expect(ids(load)).toHaveLength(500)
  expect(load).toMatchObject({ complete: false })
})

test("an empty session is loaded and complete", async () => {
  const { list } = pages({ data: [], cursor: {} })
  expect(await loadTranscript(list, "ses_current")).toEqual({ kind: "loaded", messages: [], complete: true })
})

test("a failed or malformed read is unavailable with no partial data", async () => {
  for (const second of [new Error("synthetic"), {}, { data: 1, cursor: {} }, { data: [], cursor: { next: 1 } }, null]) {
    const { list } = pages(page(50, 50, "c1"), second)
    expect(await loadTranscript(list, "ses_current")).toEqual({ kind: "unavailable" })
  }
})

test("a read that never settles times out", async () => {
  let signal: AbortSignal | undefined
  const list: ListMessages = (_input, options) => {
    signal = options.signal
    return new Promise(() => {})
  }
  expect(await loadTranscript(list, "ses_current", 10)).toEqual({ kind: "unavailable" })
  expect(signal?.aborted).toBe(true)
})

test("does not fetch another page after an in-flight page times out", async () => {
  let release!: (value: unknown) => void
  const calls: unknown[] = []
  const list: ListMessages = (input) => {
    calls.push(input)
    return new Promise((resolve) => { release = resolve })
  }
  expect(await loadTranscript(list, "ses_current", 10)).toEqual({ kind: "unavailable" })
  release(page(50, 50, "next"))
  await Promise.resolve()
  await Promise.resolve()
  expect(calls).toHaveLength(1)
})
