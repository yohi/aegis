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
| `fileAccess.enabled` | boolean | `true` | Reject direct reads of protected files before they run. See [Protected files](#protected-files). |
| `fileAccess.deny` | string[] | `[]` | Path patterns protected in addition to the built-in ones. |
| `fileAccess.allow` | string[] | `[]` | Explicit exceptions to the built-in and configured patterns. |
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

A verified block's audit record carries the Event ID when available. In HTTP,
the applied response's `error.event_id` is retained even if constructing
the GuardEvent fails. Tool records also name the validated tool and session
ID when available. The restricted-mode startup record has no Event ID.
An unavailable audit sink can still prevent a record from being retained.

The fixed inspection `reason` and distinct `applicationReason` (when present)
are recorded for the block or an application failure. The legacy `failure`
field remains compatible: for Tool Results it prefers an application failure
if present; for HTTP blocks it holds the inspection reason. Use `reason` to
correlate the inspection cause and `applicationReason` for an application
failure instead of treating `failure` alone as both.

Target fields appear only in blocked Tool records for `read` and `grep`; HTTP
audit records never contain them, and the omission rules below do not apply to
HTTP. For `read` and `grep`, the audit may record the **requested** `targetPath` and,
for `read`, the supplied numeric `targetOffset` and `targetLimit`. These do
not identify a resolved file or actual returned range. Relative paths require
the original working directory; an omitted grep path may use a host default.
File paths are written to the private audit log only if the literal string
can be completely inspected with no finding, failure or transformation.
Structured syntax, control characters, excessive length, skipped/unavailable
inspection or a finding omit the entire target (including the range). The
target is also omitted when the audit writer's own redaction would replace the
path, so `[redacted]` is never recorded as a `targetPath`.
This is conservative and is not proof that a path contains no possible secret.
File content, command arguments and grep patterns are not collected as
trace fields; the path and range are never added to GuardEvent,
notifications or RPC.

To diagnose a blocked file read, run from a checkout of the matching Aegis
version:

```sh
bun scripts/reproduce-block.ts <file> [--config <plugin-options.json>]
```

It inspects the current file as one `read` Tool Result string, using the same
source-specific rules and structured-value work budget as the Tool hook.
It prints fixed decision/reason codes, parser stage and offset only (and
`inspection=not_inspected` for skipped evaluation). A skipped result is not
evidence of successful inspection or reproduction. Without `--config` it
reads `AEGIS_CONFIG_PATH` when configured, otherwise default rules. The script
cannot see the actual plugin options; pass the original valid options with
`--config` if used. Explicit options take precedence; a selected invalid or
unreadable configuration yields a fixed error rather than a claimed replay.

This is a single-string diagnosis, not restoration of the original Host
event or a release/runtime acceptance test. An unchanged whole file and
matching configuration can help reproduce a parser error, but ranges, line
numbers, truncated or reformatted result strings, other surfaces (including
metadata or errors), changed files, and the original execution context can
produce different decisions or offsets. Directory/grep, shell and API
output cannot be replayed by this script.

## Protected files

A direct `read`, or a `grep` whose `path` names the file, is rejected before the
file is opened when it matches a protected pattern.

A `grep` over a directory still runs. Lines from protected files are removed
from its result before the model sees it, without a notice, and recorded as
`REDACT`. A result whose matches cannot be read is withheld entirely.

**Supported on Linux.** It has not been verified on a macOS machine. It is **not
supported on Windows**: backslash paths are not matched. Aegis writes a startup
warning to the plugin's standard error there, but OpenCode may not show it.

**Upgrading:** files such as `.env` could previously be read, with recognized
values redacted. They are now refused before reading. To keep reading one, add it
to `fileAccess.allow`.

Built-in patterns: `.env`, `.env.*`, `id_rsa`, `id_dsa`, `id_ecdsa`,
`id_ecdsa_sk`, `id_ed25519`, `id_ed25519_sk`, `*.pem`, `*.key`, `*.p12`,
`*.pfx`, `*.jks`, `*.keystore`.

Built-in exceptions: `.env.example`, `.env.sample`, `.env.template`. They narrow
the built-in patterns only, never your own `deny`. An
exception only skips the pre-deny check. It does not mark the file as free of
secrets; its content is inspected as any other result.

`*.pem` and `*.key` also match public certificates and unrelated files. Add an
exception for those you need to read.

```json
{ "fileAccess": { "deny": ["secrets/**", "*.vault"], "allow": ["certs/ca.pem"] } }
```

Pattern rules:

- A pattern without `/` matches the file name in any directory. It does not
  protect the contents of a directory with that name; use `name/**` for that.
- A pattern starting with `/` matches the absolute path only.
- A pattern starting with `**/` matches anywhere.
- Any other pattern with `/` (such as `secrets/**` or `./certs/ca.pem`) matches
  only below the project location.
- `*` and `?` stay within one segment; `**` spans segments.
- Matching ignores case.
- Precedence, highest first: your `allow`, your `deny`, the built-in
  exceptions, the built-in patterns.
- The requested path and its symlink target are judged separately. An exception
  for a link name does not cover a protected target.
- A path that cannot be resolved for a reason other than not existing is
  rejected.
- Not supported, and reported as a configuration error: a leading `~` or `!`, a
  trailing `/` (use `dir/**`), `..` segments, backslashes, `{a,b}` braces,
  `[` and `]` (character classes are not available; write `?` to match a literal
  bracket in a name such as `app/?id?/key`), and a pattern with no name in it.

### Invalid `fileAccess`

Any invalid setting starts Restricted Mode, and in this state every provider
request that passes the HTTP hook is blocked (`AUDIT_WRITE_FAILED`), so a
configuration error usually surfaces there first. In addition, when part of `deny`
cannot be read (an unsupported or over-limit entry, a non-array, a non-object
`fileAccess`, or an unknown key under it), Aegis cannot know what you meant to
protect. The same holds for an unknown top-level key, because it may be a
misspelt `fileAccess`. **Every direct `read` and every `grep` is refused** until
it is fixed, which also covers transports that bypass the HTTP hook. The refusal
says that the configuration is invalid and never includes the value.

The same applies when a supplied configuration cannot be read at all: an
`AEGIS_CONFIG_PATH` file that is missing or not a JSON object, or a plugin option
that is not an object. No configuration at all is not an error, and a broken file
that is ignored because plugin options take precedence has no effect.

The denial message, audit record (`ruleId: "file-access-deny"`) and guard event
never include the path. In Restricted Mode the check stays on, the valid `deny`
patterns are kept and `allow` is dropped.

This is not an operating system access control or a DLP system. See
[Known Limitations](known-limitations.md#protected-file-pre-deny). Versions of
Aegis without `fileAccess` treat the key as unknown and start in Restricted Mode.

## Rules

- `fieldRules`: map of field name to decision (`REDACT` / `BLOCK` / `ALLOW`).
- `pathRules`: map of JSON path pattern to decision; see [Path patterns](#path-patterns).
- `columnRules`: map of table column name to decision.
  `fieldRules` also apply to columns: `BLOCK` wins over `REDACT`, and either
  wins over `ALLOW`. To let a column through, neither map may redact or block
  its name; the default `fieldRules` redact names such as `password`.
  The same applies to a comma or pipe table that follows other text, when every
  header cell is one word, a quoted CSV cell or a configured name, one of them
  is protected, and the next row has as many cells. A quoted CSV cell may
  contain commas and line breaks. A Markdown table with a separator row may
  have header cells of several words. A next row with another column count blocks
  when it reads as values: no unquoted cell contains a space, and a CSV row has
  no space around its commas.
  In text that is a table as a whole, a header after a blank line also protects
  its columns in the rows below it. Any row after a blank line that names a
  protected column counts as such a header, even with spaces in its cells, so a
  data row there can cause extra redaction or blocking.
- `allowlist`: per-source allowlist of permitted column/field names.
- `customPatterns`: map of named regex patterns with a category.

### Path patterns

`pathRules` and `sensitivePaths` name a value by the keys from the root of a
JSON value, joined with `.`, ignoring case. Array elements add no segment, so
`items.note` covers every element. `*` matches exactly one key; `**` as the
last segment matches one or more. The root is the HTTP request body or each
inspected Tool Result surface; a JSON string nested inside a value, a JSONL line
or a JSON fragment in text is its own root.

```jsonc
{ "pathRules": { "user.note": "BLOCK", "messages.content.ssn": "REDACT" } }
```

Rules also match a path whose last key is repeated, which was the only form
that took effect up to 0.7.1: `*.note` therefore still covers a top-level
`note`. `BLOCK` and `REDACT` apply through either form. `ALLOW` applies only
through the repeated form, as before, so it cannot newly expose a value.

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

Mixed text is scanned for recognizable balanced JSON objects/arrays and explicitly fenced JSON/JSONL/CSV. Those fragments are inspected using the same field rules and shared work/depth/deadline budgets; malformed candidates are blocked. An inline candidate stays text only when a supported non-JSON grammar (simple JavaScript/Python literals, TypeScript type bodies, shell tests, wiki links or DOT graphs) consumes it completely and its names and values pass the same structured inspection without findings, and only when the surrounding text has no sensitive name before `:` or `=`; a failed JSON parse alone never qualifies. Ordinary code/prose outside fragments still passes through the existing content scanner. Newly admitted bracketed prose with ambiguous loose fields, unquoted arrays or sensitive unmarked table headers is blocked rather than silently accepted. Embedded fragments cannot authorize mixed data from an authoritative database source. This is a bounded heuristic, not a general Markdown, code, YAML, or arbitrary mixed-format parser; unusual ambiguous input may still block. Neither transport budgets nor protection defaults are weakened.

For nested parsing failures, the HTTP BLOCK response also carries a `parser` object with fixed codes: boundary, format, stage, failure, `candidate` (`strict` or `heuristic`), `evidence` (`whole_text`, `explicit_fence`, `source_fence` or `inline`) and `candidate_offset`. The offset counts UTF-16 code units within the containing string; it is unrelated to `observed_bytes`.

For a JSON request body, `error.location` and the end of `error.message` also
say which value failed: `path` (known envelope keys and array indices, any
other key shown as `*`), and when available `items` (length of the top-level
array), `role`, `type` and `tool`. `tool` is omitted when a field or path rule
redacts or blocks the name or a field above it. Resource-limit, unparsable-body, JSONL and
text failures have no location. Audit records carry the same values as
`location`, `locationItems`, `locationRole`, `locationType` and
`locationTool`. The message ends with `; event: <Event ID>`.

The fixed reason codes distinguish outer-body and nested parsing failures; they never include the failed field, path, input value, or parser exception. The previous generic JSON_PARSE_FAILED is replaced by the more specific codes.
