# Aegis

Aegis is an OpenCode V2.5.1 Native Plugin that deterministically redacts or blocks sensitive data before it reaches the LLM provider. It is designed to protect Tool Results and HTTP egress payloads without relying on LLM instruction-following.

## Installation

Add the plugin directory to your OpenCode configuration:

```jsonc
{
  "plugins": ["/path/to/aegis"]
}
```

A local source checkout exposes `server.ts` as its OpenCode plugin entrypoint. No additional npm dependencies are required at runtime.

Distribution is being prepared as `@yohi/aegis` via GitHub Packages. A package version in the repository is not proof of publication. The packaged `./server` entrypoint, registry installation and APM integration must be verified in an isolated OpenCode V2.5.1 host before confidential use. See [Distribution and release](docs/distribution.md).

## Configuration

Create an `aegis.json` file and point `AEGIS_CONFIG_PATH` to it, or pass `config` through OpenCode plugin options:

```jsonc
{
  "enabled": true,
  "toolResult": { "enabled": true },
  "http": { "enabled": true },
  "limits": {
    "maxBytes": 8388608,
    "maxWorkBytes": 33554432,
    "maxDepth": 64,
    "maxDurationMs": 5000
  },
  "failure": { "defaultDecision": "BLOCK" },
  "audit": {
    "enabled": true,
    "path": "/tmp/aegis-audit.jsonl"
  },
  "sensitiveSources": {
    "production_db": {
      "type": "database",
      "allowlist": ["id", "status"]
    }
  }
}
```

All example values above are synthetic and should be replaced with your own source identifiers and allowlists. For large OpenCode contexts and compaction, the default HTTP input/output cap is 8 MiB and the independent inspection work budget is 32 MiB-equivalent units. An explicitly configured older 256 KiB cap remains effective; review it before using large contexts. BLOCK responses now report a fixed reason code (and byte count/limit when applicable), without exposing the request body. See the configuration reference for hard ceilings and limitations.

## Protected Boundaries

- **Protected File Pre-Deny**: `tool.execute.before` rejects a direct `read`
  (or a `grep` naming the file) of `.env`, `.env.*`, common private key and
  keystore names, and configured paths, before the file is opened (Linux;
  not supported on Windows). It is not an
  OS access control: a shell command, an attachment or a copy of the file under
  another name is not stopped by it. A directory `grep` still runs, and lines
  from protected files are removed from its result.
- **Tool Result Protection**: `tool.execute.after` inspects `output`,
  `content`, `metadata`, and `error` (`error.message`/`error.details`
  included). A BLOCK decision or any internal failure replaces every exposed
  surface.
- **HTTP Egress Protection**: `session.http.request` inspects the request body
  before it is sent to the provider. Method, URL, headers, and the abort
  signal are preserved; the delivered request always carries a readable body
  with a consistent `Content-Length`.
- **Structured Data**: JSON, JSONL, CSV, SQL result tables, plain text, shell
  output, and MCP structured results are handled semantically, including the
  same formats nested inside string values. Ambiguous CSV/table layouts
  (quote/row inconsistencies) fail closed. In the arguments of a past tool call
  inside an HTTP request, embedded JSON-like text that cannot be parsed is
  inspected as text (credential patterns and sensitive field names) instead of
  being blocked; structural rules such as path rules do not apply to it. A
  string there that only looks like a table and does not parse as one is treated
  the same way, unless a cell names a sensitive column. A
  source-code object with a sensitive or unverifiable key, or with no
  determinable end, stays strict. A computed, parenthesized or split key is
  matched by the identifiers and joined string literals in it, including in a
  script whose quotes and backslashes are escaped inside strings; a name that is
  only built at run time is not detected. In other text, such a key blocks only
  when a quoted or numeric literal follows it.
- **Secret Detection**: Field names, paths, column names, and credential
  patterns including passwords, tokens, API keys, AWS keys, GitHub tokens, and
  JWTs. Configured `fieldRules`, `pathRules`, `columnRules`, and
  `customPatterns` participate with a deterministic precedence
  (BLOCK > REDACT > ALLOW); custom patterns are compiled with ReDoS safety
  checks.
- **Block Console**: in the TUI, `/aegis` lists this session's tool-result and
  HTTP block candidates, shows where an HTTP request failed, and copies the
  diagnostics without calling a model. Candidates are unauthenticated; see
  [Known Limitations](docs/known-limitations.md#block-console).
- **Guard Diagnostics**: a blocked Tool Result or HTTP request normally carries
  a fixed reason code in the message that replaces it, with or without audit.
  Refused reads of protected files use a fixed message without a code, and a
  fallback block carries only `[AEGIS BLOCKED: sensitive data removed]`, which
  does not by itself mean that a secret was found. When the TUI plugin is
  loaded, a toast also reports a block message, or a Tool Result that contains
  `[AEGIS_REDACTED]` marks, seen in the session on screen. For a block it gives
  the reported reason, its effect and where to look next. A notice is an
  unverified observation of the session text, not proof that a protection was
  applied, and says nothing about what reached the provider.
  Results without such text are silent.
  Notices use fixed wording and validated fields only, never payloads, matched
  values, headers, URLs, or parser messages. A tool is named only when it is
  `read` or `grep`. The same notice is shown once per
  session in 60 seconds (at most 128 signatures are kept); `/aegis` still lists
  every block candidate. Notices never influence a protection decision.
  Redaction inside an HTTP request is **not** announced, and nothing is written
  to stderr per event; see
  [Known Limitations](docs/known-limitations.md#guard-notices).
  HTTP byte counts mean bytes observed up to the decision; a short-circuited
  body read may report a lower bound, not the full request size.

## Unverified / Out-of-Scope Boundaries

The following are **not** guaranteed by this MVP:

- WebSocket transport. Aegis registers no `experimental.ws.*` hook, and
  `session.http.request` is not called for WebSocket frames.
- Reaching a protected file through anything other than a direct `read`, or a
  `grep` that names the file (see [Protected files](docs/configuration.md#protected-files)).
- Background Shell output files.
- Session DB / TUI persistence that happens before the Tool Result hook runs.
- Retry / fallback identification.
- Provider-bound image or attachment payloads.
- Protection when the plugin is not loaded or OpenCode itself is modified.
- Obfuscated, split, or unknown credential forms.
- COUNT Mode. Aegis remains in ENFORCE mode; a `mode` setting does not grant
  approval or weaken enforcement.

## Safety Notes

- Aegis uses only deterministic detection; no LLM is used for policy decisions.
- No Gitleaks, Presidio, or external resident service is required.
- Audit logs never contain secret values, original payloads, or Authorization headers.
- Use synthetic fixtures for testing; never use real credentials in verification.

## Documentation

- [Configuration Reference](docs/configuration.md)
- [Known Limitations](docs/known-limitations.md)
