import { validateGuardEvent, type GuardCategory, type GuardEvent } from "./guard-event"
import type {
  InspectionAccountingInput,
  InspectionReason,
  InspectionStatus,
} from "./types"

const SESSION_LIMIT = 128
const PROCESS_EVENT_LIMIT = 1_024
const ACCOUNTING_RECORD_LIMIT = 1_024
const RETENTION_MS = 86_400_000
const DEFAULT_QUERY_LIMIT = 50
const UNATTRIBUTED = "\0unattributed"
const SESSION_ID = /^ses_[A-Za-z0-9]{8,64}$/
const INSPECTION_STATUSES = new Set<InspectionStatus>(["complete", "failed", "not_inspected", "unknown"])
const EVALUATIONS = new Set(["performed", "not_performed", "unknown"])
const REASONS: readonly InspectionReason[] = [
  "HTTP_BODY_SIZE_LIMIT", "HTTP_OUTPUT_SIZE_LIMIT", "HTTP_BODY_READ_TIMEOUT", "INVALID_UTF8", "AUDIT_WRITE_FAILED",
  "INPUT_SIZE_LIMIT", "WORK_BUDGET_LIMIT", "DEPTH_LIMIT", "DEADLINE",
  "HTTP_JSON_PARSE_FAILED", "HTTP_JSONL_PARSE_FAILED", "NESTED_JSON_PARSE_FAILED",
  "NESTED_JSONL_PARSE_FAILED", "AMBIGUOUS_STRUCTURED_TEXT", "TABLE_PARSE_FAILED",
  "POLICY_BLOCK", "DATABASE_ALLOWLIST", "UNKNOWN_SOURCE", "INTERNAL_ERROR",
]
const REASON_SET = new Set<string>(REASONS)
const CATEGORIES: readonly GuardCategory[] = ["credential", "policy", "allowlist", "inspection-failure", "other"]

interface Counters {
  observedInvocations: number
  inspections: number
  inspectionFailures: number
  notInspected: number
  unknownStatus: number
  unknownEvaluation: number
  eventCount: number
  blocks: number
  redactions: number
  applicationFailures: number
  applicationUnknown: number
  evictedEvents: number
}

interface AccountingRecord {
  readonly key: string
  readonly epochStart: number
  readonly epochEnd: number
  readonly counters: Counters
  readonly reasonCounts: Map<InspectionReason, number>
  readonly categoryCounts: Map<GuardCategory, number>
  coverage: "observed_epoch" | "partial"
  historyTruncated: boolean
}

interface StoredEvent {
  readonly event: GuardEvent
  readonly recordedAt: number
  readonly key: string
  readonly insertionOrder: bigint
  // Evictions belong to the accounting epoch that accepted this event.
  readonly accountingRecord: AccountingRecord
}

export interface GuardSummary {
  readonly observedInvocations?: number
  readonly inspections?: number
  readonly inspectionFailures?: number
  readonly notInspected?: number
  readonly unknownStatus?: number
  readonly unknownEvaluation?: number
  readonly eventCount?: number
  readonly blocks?: number
  readonly redactions?: number
  readonly applicationFailures?: number
  readonly applicationUnknown?: number
  readonly evictedEvents?: number
  readonly retainedEvents: number
  readonly reasonCounts?: Readonly<Partial<Record<InspectionReason, number>>>
  readonly categoryCounts?: Readonly<Partial<Record<GuardCategory, number>>>
  readonly accountingCoverage: "observed_epoch" | "partial" | "unavailable"
  readonly historyTruncated: boolean
  readonly epochStart?: string
  readonly epochEnd?: string
}

export interface GuardHistory {
  record(event: GuardEvent): void
  recordInspection(input: InspectionAccountingInput): void
  markHistoryUnavailable(): void
  markAccountingUnavailable(): void
  history(sessionID: string, limit?: number): readonly GuardEvent[]
  get(sessionID: string, eventID: string): GuardEvent | undefined
  summary(sessionID: string): GuardSummary
}

export function createGuardHistory(options: { readonly now?: () => number } = {}): GuardHistory {
  const now = options.now ?? Date.now
  const events = new Map<string, StoredEvent[]>()
  const accounting = new Map<string, AccountingRecord>()
  let totalEvents = 0
  let nextInsertionOrder = 0n
  let accountingLoss = false
  let historyLoss = false

  function currentTime(): number {
    try {
      const value = now()
      return Number.isFinite(value)
        ? Math.max(0, Math.min(8_640_000_000_000_000 - RETENTION_MS, Math.floor(value)))
        : Date.now()
    } catch {
      accountingLoss = true
      historyLoss = true
      return Date.now()
    }
  }

  function validSession(sessionID: unknown): sessionID is string {
    return typeof sessionID === "string" && SESSION_ID.test(sessionID)
  }

  function recordFor(key: string, time: number): AccountingRecord | undefined {
    const existing = accounting.get(key)
    if (existing) return existing
    if (accounting.size >= ACCOUNTING_RECORD_LIMIT) {
      const oldest = accounting.keys().next().value
      if (oldest !== undefined) accounting.delete(oldest)
      accountingLoss = true
    }
    const record: AccountingRecord = {
      key,
      epochStart: time,
      epochEnd: time + RETENTION_MS,
      counters: {
        observedInvocations: 0,
        inspections: 0,
        inspectionFailures: 0,
        notInspected: 0,
        unknownStatus: 0,
        unknownEvaluation: 0,
        eventCount: 0,
        blocks: 0,
        redactions: 0,
        applicationFailures: 0,
        applicationUnknown: 0,
        evictedEvents: 0,
      },
      reasonCounts: new Map(),
      categoryCounts: new Map(),
      coverage: accountingLoss ? "partial" : "observed_epoch",
      historyTruncated: historyLoss,
    }
    accounting.set(key, record)
    return record
  }

  function increment(record: AccountingRecord, counter: keyof Counters, amount = 1): void {
    const before = record.counters[counter]
    if (before >= Number.MAX_SAFE_INTEGER - amount) {
      record.counters[counter] = Number.MAX_SAFE_INTEGER
      record.coverage = "partial"
      accountingLoss = true
      return
    }
    record.counters[counter] = before + amount
  }

  function countEnum<K extends string>(map: Map<K, number>, key: K, record: AccountingRecord): void {
    const previous = map.get(key) ?? 0
    if (previous >= Number.MAX_SAFE_INTEGER) {
      map.set(key, Number.MAX_SAFE_INTEGER)
      record.coverage = "partial"
      accountingLoss = true
      return
    }
    map.set(key, previous + 1)
  }

  function markHistoryLoss(record: AccountingRecord): void {
    historyLoss = true
    record.historyTruncated = true
    increment(record, "evictedEvents")
  }

  function removeStoredEvent(key: string, index: number): void {
    const list = events.get(key)
    if (!list || index < 0 || index >= list.length) return
    const [stored] = list.splice(index, 1)
    totalEvents -= 1
    if (list.length === 0) events.delete(key)
    if (stored) markHistoryLoss(stored.accountingRecord)
  }

  function prune(time: number): void {
    for (const [key, list] of events) {
      for (let index = list.length - 1; index >= 0; index -= 1) {
        if (time - list[index]!.recordedAt >= RETENTION_MS) removeStoredEvent(key, index)
      }
    }
    for (const [key, record] of accounting) {
      if (record.epochEnd <= time) {
        accounting.delete(key)
        accountingLoss = true
      }
    }
  }

  function findOldestEvent(): { key: string; index: number } | undefined {
    let oldest: StoredEvent | undefined
    let location: { key: string; index: number } | undefined
    for (const [key, list] of events) {
      for (let index = 0; index < list.length; index += 1) {
        if (!oldest ||
          list[index]!.recordedAt < oldest.recordedAt ||
          (list[index]!.recordedAt === oldest.recordedAt &&
            list[index]!.insertionOrder < oldest.insertionOrder)) {
          oldest = list[index]
          location = { key, index }
        }
      }
    }
    return location
  }

  function duplicate(eventID: string): boolean {
    for (const list of events.values()) {
      if (list.some((item) => item.event.eventID === eventID)) return true
    }
    return false
  }

  function storeEvent(eventInput: GuardEvent): void {
    const time = currentTime()
    prune(time)
    const event = validateGuardEvent(eventInput)
    if (!event) {
      historyLoss = true
      accountingLoss = true
      return
    }
    if (duplicate(event.eventID)) return
    const key = validSession(event.sessionID) ? event.sessionID : UNATTRIBUTED
    const record = recordFor(key, time)
    if (!record) return
    const list = events.get(key) ?? []
    list.push({ event, recordedAt: time, key, insertionOrder: nextInsertionOrder++, accountingRecord: record })
    events.set(key, list)
    totalEvents += 1
    increment(record, "eventCount")
    if (event.action === "block") increment(record, "blocks")
    if (event.action === "redact") increment(record, "redactions")
    if (event.applicationStatus === "fallback_applied" ||
      event.applicationStatus === "host_stopped" ||
      event.applicationStatus === "failed") increment(record, "applicationFailures")
    if (event.applicationStatus === "unknown") increment(record, "applicationUnknown")
    if (event.reason && REASON_SET.has(event.reason)) countEnum(record.reasonCounts, event.reason, record)
    if (event.category && CATEGORIES.includes(event.category)) countEnum(record.categoryCounts, event.category, record)

    while ((events.get(key)?.length ?? 0) > SESSION_LIMIT) {
      removeStoredEvent(key, 0)
    }
    while (totalEvents > PROCESS_EVENT_LIMIT) {
      const oldest = findOldestEvent()
      if (!oldest) break
      removeStoredEvent(oldest.key, oldest.index)
    }
  }

  function storeInspection(input: InspectionAccountingInput): void {
    const time = currentTime()
    prune(time)
    const valid = input !== null && typeof input === "object" &&
      (input.boundary === "tool" || input.boundary === "http") &&
      INSPECTION_STATUSES.has(input.status) &&
      EVALUATIONS.has(input.evaluation)
    if (!valid) {
      accountingLoss = true
      return
    }
    const key = validSession(input.sessionID) ? input.sessionID : UNATTRIBUTED
    const record = recordFor(key, time)
    if (!record) return
    increment(record, "observedInvocations")
    if (input.evaluation === "performed") increment(record, "inspections")
    if (input.status === "failed") increment(record, "inspectionFailures")
    if (input.status === "not_inspected") increment(record, "notInspected")
    if (input.status === "unknown") {
      increment(record, "unknownStatus")
      record.coverage = "partial"
    }
    if (input.evaluation === "unknown") {
      increment(record, "unknownEvaluation")
      record.coverage = "partial"
    }
  }

  function record(event: GuardEvent): void {
    try {
      storeEvent(event)
    } catch {
      historyLoss = true
      accountingLoss = true
    }
  }

  function recordInspection(input: InspectionAccountingInput): void {
    try {
      storeInspection(input)
    } catch {
      accountingLoss = true
    }
  }

  function markHistoryUnavailable(): void {
    historyLoss = true
  }

  function markAccountingUnavailable(): void {
    accountingLoss = true
  }

  function sessionHistory(sessionID: string, limit?: number): readonly GuardEvent[] {
    const time = currentTime()
    prune(time)
    if (!validSession(sessionID)) return Object.freeze([])
    const requested = limit === undefined || !Number.isSafeInteger(limit) || limit < 1
      ? DEFAULT_QUERY_LIMIT
      : Math.min(limit, SESSION_LIMIT)
    const list = events.get(sessionID) ?? []
    return Object.freeze(list.slice(-requested).reverse().map((item) => item.event))
  }

  function get(sessionID: string, eventID: string): GuardEvent | undefined {
    const time = currentTime()
    prune(time)
    if (!validSession(sessionID) || typeof eventID !== "string") return undefined
    return events.get(sessionID)?.find((item) => item.event.eventID === eventID)?.event
  }

  function summary(sessionID: string): GuardSummary {
    const time = currentTime()
    prune(time)
    if (!validSession(sessionID)) {
      return Object.freeze({
        retainedEvents: 0,
        accountingCoverage: "unavailable",
        historyTruncated: historyLoss,
      })
    }
    const record = accounting.get(sessionID)
    const retainedEvents = events.get(sessionID)?.length ?? 0
    const truncated = historyLoss || record?.historyTruncated === true
    if (!record) {
      return Object.freeze({
        retainedEvents,
        accountingCoverage: "unavailable",
        historyTruncated: truncated,
      })
    }
    const reasonCounts = Object.freeze(Object.fromEntries(record.reasonCounts))
    const categoryCounts = Object.freeze(Object.fromEntries(record.categoryCounts))
    const coverage = accountingLoss || record.coverage === "partial" ? "partial" : "observed_epoch"
    return Object.freeze({
      ...record.counters,
      retainedEvents,
      reasonCounts,
      categoryCounts,
      accountingCoverage: coverage,
      historyTruncated: truncated,
      epochStart: new Date(record.epochStart).toISOString(),
      epochEnd: new Date(record.epochEnd).toISOString(),
    })
  }

  return Object.freeze({
    record,
    recordInspection,
    markHistoryUnavailable,
    markAccountingUnavailable,
    history: sessionHistory,
    get,
    summary,
  })
}
