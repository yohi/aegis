/** A bounded, read-only copy of one session's newest messages. */
export const PAGE_LIMIT = 50
export const MAX_PAGES = 10
export const LOAD_TIMEOUT_MS = 5_000

export type ListMessages = (
  input: { sessionID: string; limit: number; order?: "desc"; cursor?: string },
  options: { signal: AbortSignal },
) => Promise<unknown>

export type TranscriptLoad =
  | { readonly kind: "loaded"; readonly messages: readonly unknown[]; readonly complete: boolean }
  | { readonly kind: "unavailable" }

function parsePage(value: unknown): { data: unknown[]; next?: string } | undefined {
  const page = value as { data?: unknown; cursor?: { next?: unknown } | null } | null | undefined
  if (!page || !Array.isArray(page.data) || typeof page.cursor !== "object" || page.cursor === null) return undefined
  const next = page.cursor.next
  if (next !== undefined && next !== null && typeof next !== "string") return undefined
  return { data: page.data, ...(next ? { next } : {}) }
}

async function readPages(list: ListMessages, sessionID: string, signal: AbortSignal): Promise<TranscriptLoad> {
  const newestFirst: unknown[] = []
  let cursor: string | undefined
  let complete = false
  for (let read = 0; read < MAX_PAGES && !complete && !signal.aborted; read += 1) {
    // The server rejects a cursor combined with an order.
    const response = await list(
      { sessionID, limit: PAGE_LIMIT, ...(cursor === undefined ? { order: "desc" as const } : { cursor }) },
      { signal },
    )
    if (signal.aborted) return { kind: "unavailable" }
    const page = parsePage(response)
    if (!page) return { kind: "unavailable" }
    newestFirst.push(...page.data)
    cursor = page.next
    // A cursor is returned for every non-empty page, so a short page is the end.
    complete = page.data.length < PAGE_LIMIT || cursor === undefined
  }
  if (signal.aborted) return { kind: "unavailable" }
  return { kind: "loaded", messages: newestFirst.reverse(), complete }
}

/** One deadline covers every page, even if the client ignores the signal. */
export async function loadTranscript(
  list: ListMessages,
  sessionID: string,
  timeoutMs = LOAD_TIMEOUT_MS,
): Promise<TranscriptLoad> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<TranscriptLoad>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve({ kind: "unavailable" })
    }, timeoutMs)
  })
  try {
    return await Promise.race([readPages(list, sessionID, controller.signal), deadline])
  } catch {
    return { kind: "unavailable" }
  } finally {
    clearTimeout(timer)
  }
}
