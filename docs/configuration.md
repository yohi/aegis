# Configuration Reference

Configuration is loaded from OpenCode plugin options (`ctx.options.config`) or from the file at `AEGIS_CONFIG_PATH`. When both are present, plugin options take precedence; the external file is not used to alter or invalidate the selected options.

If the selected source cannot be read or parsed, or its configuration is
invalid, HTTP forwarding fails closed because the audit requirement cannot be
established safely. An omitted `audit.enabled` uses the existing
disabled-by-default behavior; an explicit `false` also disables auditing. A
valid `true` requires `audit.path` and a successful audit write before
forwarding. Invalid lower-priority external configuration does not override
valid plugin options.

## Top-level fields

| Field | Type | Default | Description |
|---|---|---|---|
| `enabled` | boolean | `true` | Master switch for Aegis protection. |
| `toolResult.enabled` | boolean | `true` | Enable Tool Result protection. |
| `http.enabled` | boolean | `true` | Enable HTTP egress protection. |
| `limits.maxBytes` | integer | `8388608` (8 MiB) | Maximum HTTP input and reconstructed output bytes; also caps the cumulative structured tool-surface budget. Hard ceiling 16 MiB. |
| `limits.maxWorkBytes` | integer | `33554432` | Independent cumulative inspection work units; hard ceiling 64 MiB-equivalent units. |
| `limits.maxDepth` | integer | `64` | Maximum nesting depth, including nested encoded JSON. Hard ceiling 128. |
| `limits.maxDurationMs` | integer | `5000` | Per-phase body-read and inspection deadline; hard ceiling 30000 ms. Inspection checks are cooperative, not preemptive. |
| `failure.defaultDecision` | `REDACT` \| `BLOCK` | `BLOCK` | Decision used when inspection fails. `ALLOW` is rejected because inspection failures must not fail open. |
| `audit.enabled` | boolean | `false` | Enable required audit logging. When `true`, `audit.path` must be a non-empty string. |
| `audit.path` | string | `undefined` | Audit log file path. A write failure blocks an HTTP request before it is forwarded. |

When audit is enabled, Tool Result and HTTP inspection failures caused by
nested JSON include fixed parser format/stage/failure codes and a UTF-16
code-unit offset in the JSONL audit record. The input, snippets, parser
exception text, and content hashes are not recorded. Audit is disabled by
default; configure both `audit.enabled: true` and a writable `audit.path`
before an incident to retain these diagnostics. Enabled audit write failures
are surfaced and prevent an HTTP request from being forwarded. Enabling audit
later cannot recover past events.

### Tracing a block

A record for a `block` carries the `eventID` shown in the block notice, the
same reason code in `failure`, and the host session ID when available. Tool
records also name the `tool`. Restricted-mode blocks show no Event ID, so their
records have none.

For `read` and `grep`, the record also holds `targetPath`, and for `read` the
`targetOffset` and `targetLimit` arguments when given. **File paths are
therefore written to the audit log.** A path is left out when inspecting the
path string itself produces a finding. Content, commands and search patterns
are never recorded.

To reproduce a blocked file read, run:

```sh
bun scripts/reproduce-block.ts <file> [--config <plugin-options.json>]
```

It prints only the decision, reason code, parser stage and offset. Without
`--config` it reads `AEGIS_CONFIG_PATH`, and otherwise applies the default
rules. The script cannot see plugin options, so pass them with `--config` if
you use them. Reproduction needs an unchanged file and the whole-file read;
ranged reads and reformatted results can report another offset. Shell and API
output cannot be replayed, and a `grep` record identifies only the searched
path.

## Rules

- `fieldRules`: map of field name to decision (`REDACT` / `BLOCK` / `ALLOW`).
- `pathRules`: map of JSON path pattern to decision.
- `columnRules`: map of table column name to decision.
- `allowlist`: per-source allowlist of permitted column/field names.
- `customPatterns`: map of named regex patterns with a category.

## Sensitive sources

`sensitiveSources` maps an authoritative source identifier to a policy:

| Field | Type | Description |
|---|---|---|
| `type` | `database` \| `json` \| `jsonl` \| `csv` \| `sql-table` \| `shell` \| `mcp` \| `unknown` | Source classification. |
| `allowlist` | string[] | Permitted columns/fields for database sources. |
| `sensitiveColumns` | string[] | Columns considered sensitive for source-specific policy. |
| `sensitivePaths` | string[] | JSON paths considered sensitive. |
| `sensitiveFields` | string[] | Field names considered sensitive. |

For `database` sources, an allowlist is mandatory. If the allowlist cannot be verified, the payload is blocked.


## Large contexts and BLOCK diagnostics (Issue #16)

HTTP reads use the validated maxBytes limit; there is no separate fixed 256 KiB cap. Byte counts are UTF-8, not model tokens. The parser separately charges work units for raw input bytes, decoded string/key bytes, JSON traversal (16 units per node), and table cell bookkeeping (64 units per cell). Nested decoding consumes the shared budget and depth; the budget is an approximation of work, not a bound on exact heap usage or CPU time. The tool-value budget is the smaller of maxBytes and maxWorkBytes because tool objects have no wire size. Configured smaller limits remain effective. Limits must be positive integers within the hard ceilings; invalid configurations enter Restricted Mode with limits capped at defaults. HTTP body reads are bounded and cancel on overflow or timeout. Regex and JSON parsing are synchronous; a cooperative inspection deadline cannot interrupt an individual expensive operation.

The HTTP guard returns a fresh HTTP 400 response with type `aegis_blocked` and a fixed `error.code`:
- HTTP_BODY_SIZE_LIMIT / HTTP_OUTPUT_SIZE_LIMIT / INPUT_SIZE_LIMIT: input or reconstructed output exceeds its byte cap.
- WORK_BUDGET_LIMIT: accumulated inspection work exceeds the independent work budget.
- DEPTH_LIMIT / DEADLINE / HTTP_BODY_READ_TIMEOUT: resource limit or stalled body.
- INVALID_UTF8 / HTTP_JSON_PARSE_FAILED / HTTP_JSONL_PARSE_FAILED: invalid UTF-8 or outer structured body.
- NESTED_JSON_PARSE_FAILED / NESTED_JSONL_PARSE_FAILED: invalid or ambiguous nested structured content.
- AMBIGUOUS_STRUCTURED_TEXT / TABLE_PARSE_FAILED: fields or table layout that cannot be safely interpreted.
- POLICY_BLOCK / DATABASE_ALLOWLIST / UNKNOWN_SOURCE / INTERNAL_ERROR: policy refusal or inspection failure.

`observed_bytes` is the observed input byte count (a lower bound when a stream is stopped early), or output count for HTTP_OUTPUT_SIZE_LIMIT. `limit_bytes` is present for byte-limit failures. The message exposes the fixed reason and available numeric counts, not raw payloads, field names, URLs, headers, or exception strings. HTTP audit BLOCK entries also use fixed codes; diagnosis does not require audit logging. A whole-payload REDACT fallback on inspection failure is blocked at HTTP rather than sent as an invalid provider envelope. Tool failure handling remains configurable.

Bracketed prose is recognized by a bounded label/continuation grammar (including Markdown links, numbered lines, timestamps, and arbitrary agent labels), not a name whitelist or a failed JSON parse. Exact Aegis markers remain ordinary scanned text. Valid whole JSON/JSONL and declared structured formats remain strict.

Mixed text is scanned for recognizable balanced JSON objects/arrays and explicitly fenced JSON/JSONL/CSV. Those fragments are inspected using the same field rules and shared work/depth/deadline budgets; malformed candidates are blocked. Ordinary code/prose outside fragments still passes through the existing content scanner. Newly admitted bracketed prose with ambiguous loose fields, unquoted arrays or sensitive unmarked table headers is blocked rather than silently accepted. Embedded fragments cannot authorize mixed data from an authoritative database source. This is a bounded heuristic, not a general Markdown, code, YAML, or arbitrary mixed-format parser; unusual ambiguous input may still block. Neither transport budgets nor protection defaults are weakened.

The fixed reason codes distinguish outer-body and nested parsing failures; they never include the failed field, path, input value, or parser exception. The previous generic JSON_PARSE_FAILED is replaced by the more specific codes.
