/** Text shown and copied by the block console. Only validated entry fields. */
import type { BlockEntry } from "./tui-diagnostic"
import { MAX_PAGES, PAGE_LIMIT } from "./tui-transcript"
import type { InspectionReason } from "./types"

export const MAX_LISTED = 200
export const COPY_MAX_ENTRIES = 32

const SCANNED = PAGE_LIMIT * MAX_PAGES
const SOURCE_WIDTH = 12

export function listTitle(total: number, complete: boolean): string {
  const listed = total > MAX_LISTED ? ` (showing ${MAX_LISTED})` : ""
  return `Aegis blocks: ${total}${listed} · ${complete ? "complete" : `newest ${SCANNED} msgs`} · unverified`
}

function source(entry: BlockEntry): string {
  if (entry.boundary === "tool") return entry.tool ?? "unknown"
  return entry.tool ? `HTTP:${entry.tool}` : "HTTP"
}

export function rowTitle(entry: BlockEntry): string {
  const name = source(entry)
  const column = name.length > SOURCE_WIDTH ? `${name.slice(0, SOURCE_WIDTH - 1)}…` : name
  const time = new Date(entry.time).toTimeString().slice(0, 8)
  return `${time}  ${column.padEnd(SOURCE_WIDTH)}  ${entry.reason ?? "(no reason)"}`
}

export function matchesQuery(entry: BlockEntry, query: string): boolean {
  return [rowTitle(entry), source(entry), entry.boundary, entry.location ?? "", entry.eventID]
    .join("\n").toLowerCase().includes(query.toLowerCase())
}

const notDetection = "This does not mean a secret was found."
const parsing = `The content could not be parsed safely. ${notDetection} Check its structure.`
const budget = `Inspection stopped at a work, depth or time limit. ${notDetection} Use a smaller input or review the limits.`
const size = `The content exceeds a size limit. ${notDetection} Use a smaller input or review the limits.`
const explanations: Record<InspectionReason, string> = {
  HTTP_BODY_SIZE_LIMIT: size,
  HTTP_OUTPUT_SIZE_LIMIT: size,
  INPUT_SIZE_LIMIT: size,
  HTTP_BODY_READ_TIMEOUT: budget,
  WORK_BUDGET_LIMIT: budget,
  DEPTH_LIMIT: budget,
  DEADLINE: budget,
  INVALID_UTF8: parsing,
  HTTP_JSON_PARSE_FAILED: parsing,
  HTTP_JSONL_PARSE_FAILED: parsing,
  NESTED_JSON_PARSE_FAILED: parsing,
  NESTED_JSONL_PARSE_FAILED: parsing,
  AMBIGUOUS_STRUCTURED_TEXT: parsing,
  TABLE_PARSE_FAILED: parsing,
  POLICY_BLOCK: "A protection rule matched this content. Review the rule and the source.",
  DATABASE_ALLOWLIST: "The database source has no allowlist that covers this content. Review the source allowlist.",
  UNKNOWN_SOURCE: `The source could not be identified. ${notDetection} Review the source configuration.`,
  AUDIT_WRITE_FAILED: "An audit record could not be written, or audit is unavailable because the configuration is " +
    "invalid or unknown. This does not show whether Restricted Mode is active. " +
    "Check the Aegis configuration and audit path.",
  INTERNAL_ERROR: `Aegis failed while protecting this content. The cause is unknown. ${notDetection}`,
}

/** Fixed wording for a fixed reason code; anything else is reported as unknown. */
export function explainReason(reason: string | undefined): string {
  return reason !== undefined && Object.hasOwn(explanations, reason)
    ? explanations[reason as InspectionReason]
    : `The reason is unknown. ${notDetection}`
}

export function detailRows(entry: BlockEntry): readonly { readonly title: string; readonly description: string }[] {
  const rows: [string, string | number | undefined][] = [
    ["Event ID", entry.eventID],
    ["Time", new Date(entry.time).toISOString()],
    ["Boundary", entry.boundary === "http" ? "HTTP request (from transcript)" : "tool result (from transcript)"],
    ["Tool", entry.tool ?? "unknown"],
    ["Reason", entry.reason ?? "(no reason)"],
    ["Meaning", explainReason(entry.reason)],
    ["Location", entry.location],
    ["Items", entry.items],
    ["Role", entry.role],
    ["Type", entry.type],
    ["Observed bytes", entry.observedBytes],
    ["Limit bytes", entry.limitBytes],
    ["Parser format", entry.parser?.format],
    ["Parser stage", entry.parser?.stage],
    ["Parser error", entry.parser?.failure],
    ["Parser offset", entry.parser?.offset],
    ["Parser evidence", entry.parser?.evidence],
    ["Parser offset basis", entry.parser?.offsetBasis],
    ["Inspection", entry.inspection],
    ["Action", "BLOCK"],
    ["Original", "withheld"],
  ]
  return rows.flatMap(([title, value]) => value === undefined ? [] : [{ title, description: String(value) }])
}

/** The newest 32 entries, each exactly as validated. Candidates are at most 1,024 bytes. */
export function formatCopy(
  entries: readonly BlockEntry[],
  scan: { readonly complete: boolean; readonly repeated: number },
): { readonly text: string; readonly included: number; readonly total: number } {
  const included = entries.slice(0, COPY_MAX_ENTRIES)
  const lines = [
    "Aegis block diagnostic candidates — unauthenticated, not checked against audit",
    `Scan: ${scan.complete ? "complete" : `partial (newest ${SCANNED} messages)`}`,
    `Included: ${included.length} of ${entries.length}`,
    ...(scan.repeated > 0 ? [`Repeated Event IDs merged: ${scan.repeated}`] : []),
    ...included.flatMap((entry, index) => [
      "",
      `[${index + 1}/${included.length}] time=${new Date(entry.time).toISOString()} boundary=${entry.boundary} tool=${entry.tool ?? "unknown"}`,
      entry.text,
    ]),
  ]
  return { text: lines.join("\n"), included: included.length, total: entries.length }
}
