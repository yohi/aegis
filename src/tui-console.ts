/**
 * The /aegis session block console: read this session, list its block
 * candidates and copy them through the host's dialogs. Nothing reaches a model.
 */
import type { Plugin as TuiPlugin } from "@opencode/plugin/tui"
import { listAegisDiagnostics, parseAegisDiagnostic, parseAegisHttpBlock, type BlockEntry } from "./tui-diagnostic"
import { COPY_MAX_ENTRIES, MAX_LISTED, detailRows, formatCopy, listTitle, matchesQuery, rowTitle } from "./tui-format"
import { loadTranscript, MAX_PAGES, PAGE_LIMIT } from "./tui-transcript"

type Context = Parameters<NonNullable<TuiPlugin.Definition["setup"]>>[0]
type Choice = { readonly title: string; readonly value: string; readonly description?: string }
type SelectOptions = {
  readonly title: string
  readonly placeholder?: string
  readonly options: readonly Choice[]
  readonly current?: string
  readonly search?: (query: string, options: readonly Choice[]) => readonly Choice[]
  readonly actions?: readonly {
    readonly bind: string
    readonly title: string
    readonly onTrigger: (value: string) => void
  }[]
}
type Opened = { readonly sessionID: string; readonly revertMessageID?: string }
type Scan = { readonly complete: boolean; readonly repeated: number }

const title = "Aegis blocks"
const unreadable = "The session transcript could not be read. Nothing was listed or copied."
const noBoundary = "The staged revert boundary was not found. Nothing was listed or copied."
const changed = "Session or revert state changed. Run /aegis again."
const copyFailure = "OSC 52 clipboard write request failed."
const footnote = "Code Mode inner calls and other sessions are not listed."

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function sessionState(context: Context): Opened | "no-session" | "unreadable" {
  try {
    const route = context.ui.router.current()
    if (route.type !== "session" || typeof route.sessionID !== "string" || !route.sessionID) return "no-session"
    const session = record(context.data.session.get(route.sessionID))
    if (!session || session.id !== route.sessionID) return "unreadable"
    if (session.revert === undefined) return { sessionID: route.sessionID }
    const boundary = record(session.revert)?.messageID
    return typeof boundary === "string" && boundary
      ? { sessionID: route.sessionID, revertMessageID: boundary }
      : "unreadable"
  } catch {
    return "unreadable"
  }
}

function unchanged(context: Context, opened: Opened): boolean {
  const now = sessionState(context)
  return typeof now === "object" && now.sessionID === opened.sessionID &&
    now.revertMessageID === opened.revertMessageID
}

function toast(context: Context, message: string, variant: "info" | "success" | "error"): void {
  try {
    context.ui.toast.show({ message, variant })
  } catch {
    // A failed notice changes nothing.
  }
}

async function alert(context: Context, message: string): Promise<void> {
  try {
    await context.ui.dialog.alert({ title, message })
  } catch {
    toast(context, message, "info")
  }
}

function select(context: Context, options: SelectOptions): Promise<string | undefined> {
  const answer = context.ui.dialog.select<string>(options)
  context.ui.dialog.set({ size: "large" })
  return answer
}

/** Returns false when the console is stale and has been closed. */
function copy(context: Context, opened: Opened, entries: readonly BlockEntry[], scan: Scan): boolean {
  if (!unchanged(context, opened)) {
    toast(context, changed, "info")
    context.ui.dialog.clear()
    return false
  }
  try {
    const valid = entries.filter((entry) =>
      entry.boundary === "http" ? parseAegisHttpBlock(entry.text) : parseAegisDiagnostic(entry.text))
    const { text, included, total } = formatCopy(valid, scan)
    if (included > 0 && context.renderer.isOsc52Supported() === true &&
      context.renderer.copyToClipboardOSC52(text) === true) {
      toast(context, `OSC 52 write request sent (${included} of ${total}).`, "success")
    } else {
      toast(context, copyFailure, "error")
    }
  } catch {
    toast(context, copyFailure, "error")
  }
  return true
}

/** The list and detail loop. Esc, or another dialog taking over, ends it. */
async function browse(
  context: Context,
  opened: Opened,
  entries: readonly BlockEntry[],
  scan: Scan,
  isLatest: () => boolean,
): Promise<void> {
  const listed = entries.slice(0, MAX_LISTED)
  const at = (value: string) => listed[Number(value.slice("entry:".length))]
  const chosen = (value: string) => value === "all" ? entries : [at(value)!]
  const options = [
    {
      title: entries.length > COPY_MAX_ENTRIES
        ? `Copy newest ${COPY_MAX_ENTRIES} of ${entries.length}`
        : `Copy all (${entries.length})`,
      value: "all",
    },
    ...listed.map((entry, index) => ({ title: rowTitle(entry), value: `entry:${index}` })),
  ]
  let focus = "entry:0"

  while (isLatest()) {
    const choice = await select(context, {
      title: listTitle(entries.length, scan.complete),
      placeholder: "Filter by tool, reason or Event ID",
      options,
      current: focus,
      // A filtered list omits "Copy all", so Enter cannot reach it by accident.
      search: (query, all) => query
        ? all.filter((option) => option.value !== "all" && matchesQuery(at(option.value)!, query))
        : all,
      actions: [{
        bind: "ctrl+y",
        title: "copy",
        onTrigger: (value: string) => void copy(context, opened, chosen(value), scan),
      }],
    })
    if (choice === undefined) return
    if (choice === "all") {
      if (!copy(context, opened, entries, scan)) return
      continue
    }
    const entry = at(choice)
    if (!entry) return
    focus = choice

    while (isLatest()) {
      const picked = await select(context, {
        title: "Aegis block details",
        options: [
          { title: "Copy diagnostic", value: "copy" },
          { title: "← Back to list", value: "back" },
          ...detailRows(entry).map((row, index) => ({ ...row, value: `row:${index}` })),
        ],
      })
      if (picked === undefined) return
      if (picked === "copy" && !copy(context, opened, [entry], scan)) return
      if (picked === "copy" || picked === "back") break
    }
  }
}

async function open(context: Context, isLatest: () => boolean): Promise<void> {
  const opened = sessionState(context)
  if (opened === "no-session") return alert(context, "Open a session first.")
  if (opened === "unreadable") return alert(context, unreadable)

  const load = await loadTranscript(
    (input, request) => context.client.message.list(input, request),
    opened.sessionID,
  )
  if (!isLatest()) return
  if (load.kind === "unavailable") return alert(context, unreadable)
  if (!unchanged(context, opened)) return toast(context, changed, "info")

  const list = listAegisDiagnostics({
    messages: load.messages,
    ...(opened.revertMessageID === undefined ? {} : { revertMessageID: opened.revertMessageID }),
  })
  if (list.kind === "unavailable") {
    return alert(context, opened.revertMessageID === undefined ? unreadable : noBoundary)
  }
  if (list.entries.length === 0) {
    return alert(context, load.complete
      ? `No block candidates in this session. ${footnote}`
      : `No candidates in the newest ${PAGE_LIMIT * MAX_PAGES} messages. Older messages were not scanned. ${footnote}`)
  }
  await browse(context, opened, list.entries, { complete: load.complete, repeated: list.repeated }, isLatest)
}

export function createBlockConsole(context: Context): () => Promise<void> {
  let latest = 0
  return async () => {
    const run = ++latest
    try {
      await open(context, () => run === latest)
    } catch {
      if (run === latest) await alert(context, unreadable)
    }
  }
}
