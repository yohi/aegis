# Configuration Reference

Configuration is loaded from OpenCode plugin options (`ctx.options.config`) or from the file at `AEGIS_CONFIG_PATH`.

## Top-level fields

| Field | Type | Default | Description |
|---|---|---|---|
| `enabled` | boolean | `true` | Master switch for Aegis protection. |
| `toolResult.enabled` | boolean | `true` | Enable Tool Result protection. |
| `http.enabled` | boolean | `true` | Enable HTTP egress protection. |
| `limits.maxBytes` | number | `262144` | Maximum inspected payload size in bytes. |
| `limits.maxDepth` | number | `64` | Maximum JSON nesting depth. |
| `limits.maxDurationMs` | number | `5000` | Maximum inspection duration (advisory). |
| `failure.defaultDecision` | `ALLOW` \| `REDACT` \| `BLOCK` | `BLOCK` | Decision used when inspection fails. |
| `audit.enabled` | boolean | `false` | Enable audit logging. |
| `audit.path` | string | `undefined` | Audit log file path. |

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
