import { expect, test } from "bun:test"
import AegisTuiPlugin from "../tui"
import { httpMessage, toolBlockText, toolMessage } from "./helpers/transcript"

type Choice = string | undefined | ((dialog: any) => string | undefined | Promise<string | undefined>)

const messagesNewestFirst = [
  httpMessage("m2", "event-000002", { time: 20 }),
  toolMessage("m1", toolBlockText("event-000001"), { time: 10 }),
]

function harness(options: {
  route?: unknown
  choices?: Choice[]
  messages?: unknown[]
  list?: (input: unknown, request: unknown) => Promise<unknown>
  session?: () => unknown
  supported?: boolean
  copyResult?: boolean | "throw"
} = {}) {
  let commands: any[] = []
  let route: unknown = options.route ?? { type: "session", sessionID: "ses_current" }
  const choices = [...(options.choices ?? [])]
  const dialogs: any[] = []
  const alerts: { title: string; message: string }[] = []
  const toasts: string[] = []
  const copies: string[] = []
  const reads: unknown[] = []
  const storeReads: string[] = []
  const state = { cleared: 0 }
  const context = {
    keymap: { layer: (factory: () => any) => { commands = factory().commands } },
    data: { session: {
      get: (id: string) => options.session ? options.session() : { id },
      message: { list: (id: string) => { storeReads.push(id); return [] } },
    } },
    client: { message: { list: (input: unknown, request: unknown) => {
      reads.push(input)
      return options.list?.(input, request) ??
        Promise.resolve({ data: options.messages ?? messagesNewestFirst, cursor: {} })
    } } },
    renderer: {
      isOsc52Supported: () => options.supported ?? true,
      copyToClipboardOSC52: (text: string) => {
        if (options.copyResult === "throw") throw new Error("synthetic")
        copies.push(text)
        return options.copyResult ?? true
      },
    },
    ui: {
      router: { current: () => route },
      toast: { show: (toast: { message: string }) => toasts.push(toast.message) },
      dialog: {
        alert: async (alert: { title: string; message: string }) => { alerts.push(alert) },
        select: async (dialog: any) => {
          dialogs.push(dialog)
          const choice = choices.shift()
          return typeof choice === "function" ? choice(dialog) : choice
        },
        set: () => {},
        clear: () => { state.cleared += 1 },
      },
    },
  }
  AegisTuiPlugin.setup(context as any)
  const command = () => commands.find((entry) => entry.id === "aegis-block-console")
  return {
    commands: () => commands, command, run: () => command().run(),
    setRoute: (next: unknown) => { route = next },
    dialogs, alerts, toasts, copies, reads, storeReads, state,
  }
}

const values = (dialog: any) => dialog.options.map((option: any) => option.value)
const footnote = "Code Mode inner calls and other sessions are not listed."

test("registers /aegis in the palette without a key, after the existing command", () => {
  const h = harness()
  expect(h.commands().map((command) => command.id)).toEqual(["aegis-safe-block-diagnostic-copy", "aegis-block-console"])
  expect(h.command()).toMatchObject({ palette: true, slash: { name: "aegis", arguments: true } })
  expect(h.command().bind).toBeUndefined()
  expect(h.commands()[0].slash).toBeUndefined()
  expect(h.reads).toEqual([])
})

test("lists server messages newest first and Esc ends without copying", async () => {
  const h = harness()
  await h.run()
  expect(h.reads).toEqual([{ sessionID: "ses_current", limit: 50, order: "desc" }])
  expect(h.storeReads).toEqual([])
  expect(h.dialogs).toHaveLength(1)
  expect(h.dialogs[0].title).toBe("Aegis blocks: 2 · complete · unverified")
  expect(values(h.dialogs[0])).toEqual(["all", "entry:0", "entry:1"])
  expect(h.dialogs[0].options[0].title).toBe("Copy all (2)")
  expect(h.dialogs[0].current).toBe("entry:0")
  expect(h.dialogs[0].options[1].title).toContain("HTTP:read")
  expect(h.copies).toEqual([])
})

test("Enter opens details and Back returns to the list", async () => {
  const h = harness({ choices: ["entry:0", "back"] })
  await h.run()
  expect(h.dialogs.map((dialog) => dialog.title)).toEqual([
    "Aegis blocks: 2 · complete · unverified", "Aegis block details", "Aegis blocks: 2 · complete · unverified",
  ])
  expect(h.dialogs[1].options.slice(0, 2).map((option: any) => option.title)).toEqual(["Copy diagnostic", "← Back to list"])
  expect(h.dialogs[1].options.find((option: any) => option.title === "Location")?.description).toBe("messages[1].content")
  expect(h.dialogs[2].current).toBe("entry:0")
})

test("a detail field row keeps the detail open", async () => {
  const h = harness({ choices: ["entry:0", "row:0"] })
  await h.run()
  expect(h.dialogs.map((dialog) => dialog.title).at(-1)).toBe("Aegis block details")
  expect(h.dialogs).toHaveLength(3)
})

test("copies one entry from details", async () => {
  const h = harness({ choices: ["entry:1", "copy"] })
  await h.run()
  expect(h.copies).toHaveLength(1)
  expect(h.copies[0]).toContain("Included: 1 of 1")
  expect(h.copies[0]).toContain("event-000001")
  expect(h.copies[0]).not.toContain("event-000002")
  expect(h.toasts).toEqual(["OSC 52 write request sent (1 of 1)."])
})

test("copies all from the row, and ctrl+y copies the selected item", async () => {
  const h = harness({ choices: [
    "all",
    (dialog) => {
      const action = dialog.actions[0]
      expect(action.bind).toBe("ctrl+y")
      action.onTrigger("entry:0")
      return undefined
    },
  ] })
  await h.run()
  expect(h.copies[0]).toContain("Included: 2 of 2")
  expect(h.copies[1]).toContain("event-000002")
  expect(h.copies[1]).not.toContain("event-000001")
})

test("filtering hides Copy all so Enter cannot trigger it", async () => {
  const h = harness()
  await h.run()
  const { search, options } = h.dialogs[0]
  expect(search("", options).map((option: any) => option.value)).toEqual(["all", "entry:0", "entry:1"])
  expect(search("event-000001", options).map((option: any) => option.value)).toEqual(["entry:1"])
})

test("unavailable and empty states alert without copying", async () => {
  const cases = [
    [{ route: { type: "home" } }, "Open a session first."],
    [{ list: () => Promise.reject(new Error("synthetic")) }, "The session transcript could not be read. Nothing was listed or copied."],
    [{ session: () => ({ id: "ses_current", revert: { messageID: "missing" } }) }, "The staged revert boundary was not found. Nothing was listed or copied."],
    [{ session: () => ({ id: "ses_other" }) }, "The session transcript could not be read. Nothing was listed or copied."],
    [{ messages: [] }, `No block candidates in this session. ${footnote}`],
    [{ list: () => Promise.resolve({ data: Array.from({ length: 50 }, () => null), cursor: { next: "more" } }) },
      `No candidates in the newest 500 messages. Older messages were not scanned. ${footnote}`],
  ] as const
  for (const [options, message] of cases) {
    const h = harness(options as any)
    await h.run()
    expect(h.alerts.map((alert) => alert.message)).toEqual([message])
    expect(h.dialogs).toEqual([])
    expect(h.copies).toEqual([])
  }
})

test("a session or revert change during loading lists nothing", async () => {
  for (const change of ["route", "revert"]) {
    let release!: (value: unknown) => void
    let revert: unknown
    const h = harness({
      list: () => new Promise((resolve) => { release = resolve }),
      session: () => ({ id: "ses_current", ...(revert ? { revert } : {}) }),
    })
    const running = h.run()
    if (change === "route") h.setRoute({ type: "home" })
    else revert = { messageID: "m1" }
    release({ data: messagesNewestFirst, cursor: {} })
    await running
    expect(h.dialogs).toEqual([])
    expect(h.toasts).toEqual(["Session or revert state changed. Run /aegis again."])
  }
})

test("a change while the console is open copies nothing and closes it", async () => {
  let h: ReturnType<typeof harness>
  h = harness({ choices: [() => { h.setRoute({ type: "home" }); return "all" }] })
  await h.run()
  expect(h.copies).toEqual([])
  expect(h.state.cleared).toBe(1)
  expect(h.toasts).toEqual(["Session or revert state changed. Run /aegis again."])
  expect(h.dialogs).toHaveLength(1)
})

test("a newer run supersedes an older read", async () => {
  const releases: ((value: unknown) => void)[] = []
  const h = harness({ list: () => new Promise((resolve) => { releases.push(resolve) }) })
  const older = h.run()
  const newer = h.run()
  releases[1]!({ data: messagesNewestFirst, cursor: {} })
  await newer
  releases[0]!({ data: messagesNewestFirst, cursor: {} })
  await older
  expect(h.dialogs).toHaveLength(1)
})

test("a stale run does not alert after its dialog rejects", async () => {
  let rejectDialog!: (reason: Error) => void
  let markDialogStarted!: () => void
  const dialogStarted = new Promise<void>((resolve) => { markDialogStarted = resolve })
  const h = harness({ choices: [
    () => new Promise<string | undefined>((_resolve, reject) => {
      rejectDialog = reject
      markDialogStarted()
    }),
    undefined,
  ] })
  const older = h.run()
  await dialogStarted
  const newer = h.run()
  await newer
  rejectDialog(new Error("synthetic"))
  await older
  expect(h.alerts).toEqual([])
})

test("clipboard failures report safely and return to the list", async () => {
  for (const options of [{ supported: false }, { copyResult: false }, { copyResult: "throw" as const }]) {
    const h = harness({ ...options, choices: ["all"] })
    await h.run()
    expect(h.toasts).toEqual(["OSC 52 clipboard write request failed."])
    expect(h.dialogs).toHaveLength(2)
  }
})

test("never renders or copies other transcript text", async () => {
  const canary = "AEGIS_FAKE_CANARY"
  const message = toolMessage("m1", toolBlockText("event-000001"))
  const part = message.content[0]!
  const h = harness({ choices: ["all", "entry:0", "copy"], messages: [
    { ...message, content: [{ ...part, state: { ...part.state, input: { path: canary } } }, { type: "text", text: canary }] },
    { id: "u1", type: "user", text: canary },
  ] })
  await h.run()
  expect(h.copies).toHaveLength(2)
  expect(JSON.stringify([h.dialogs, h.alerts, h.toasts, h.copies])).not.toContain(canary)
})

test("does not compete with the latest-copy command in a palette search", () => {
  // The host also searches descriptions, so "Copy Block" must not match this one.
  const { title, description } = harness().command()
  expect(`${title} ${description}`.toLowerCase()).not.toContain("copy")
})

test("a candidate with words outside the contract is neither shown nor copied", async () => {
  const message = "Request blocked by Aegis inspection: POLICY_BLOCK; location: syntheticToken123; role: synthetic; event: event-000001"
  const h = harness({ choices: ["all"], messages: [
    { id: "m1", type: "assistant", content: [], error: { message }, time: { created: 1, completed: 2 } },
  ] })
  await h.run()
  expect(h.dialogs).toEqual([])
  expect(h.copies).toEqual([])
  expect(JSON.stringify([h.alerts, h.toasts])).not.toContain("syntheticToken123")
})
