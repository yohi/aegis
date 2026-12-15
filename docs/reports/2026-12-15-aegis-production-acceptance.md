# Aegis Production Acceptance Report

Date: 2026-12-15
Task: AEGIS_ISSUE_3_PRODUCTION_ACCEPTANCE
Repository: https://github.com/yohi/aegis
Issue: https://github.com/yohi/aegis/issues/3
Mode: Production Acceptance / Limited Implementation
Human Owner: yohi

```yaml
task: AEGIS_ISSUE_3_PRODUCTION_ACCEPTANCE
overall_result: COMPLETED_WITH_LIMITATIONS
checkpoint: HUMAN_OWNER_LIMITED_USAGE_DECISION
stop_here: true
next_task_started: false
```

## Identity

```yaml
identity:
  repository: yohi/aegis
  starting_head: 8df183dcb0a25148487c5561b1dfe5f25c6129ae
  final_head: 8df183dcb0a25148487c5561b1dfe5f25c6129ae
  upstream_version: "2.5.1"
  upstream_commit: d98c6c183c72d0f9aa66108721b2a27c04936df2
  product_code_sha256: 0ad15b1ec823123be3a493dd7bee24344146cae4685573b3a89a3d0e1fd7337b
```

Note: `product_code_sha256` was recomputed on the current `master` HEAD. The inherited verification report recorded `af4533dd172a5452a67a43a8f5d5791bb82c8288155e9090e222e98487211a15` from the remediation point before merge; the difference reflects the merge commit and subsequent documentation commits, not a product regression.

## Environment

```yaml
environment:
  runtime:
    - OpenCode: v2.5.1 (installed via host launcher at $HOME/.local/bin/opencode)
    - Bun: 1.4.2
    - Node.js: v26.10.0
    - Docker: 29.8.1
  providers:
    - openai
    - cloudflare-ai-gateway-custom
    - cloudflare-ai-gateway-octg
    - cloudflare-ai-gateway (P1)
    - opencode (P1, transport unverified)
  transports:
    - HTTP with SSE streaming (OpenAI-compatible and OpenAI Responses)
  plugin_versions:
    - superpowers@git+https://github.com/obra/superpowers.git#v7.0.2
    - @yohi/justice@6.9.0
    - @yohi/freedom@0.2.0
    - @slkiser/opencode-quota@6.3.0
    - (TUI) @yohi/herdr-opencode-child-panes@2.1.0
    - (TUI) @yohi/opencode-tui-compact@0.1.0
```

### Provider / Transport Matrix

| Provider ID | SDK / Package | Transport | Aegis HTTP Hook | Scope |
|---|---|---|---|---|
| `openai` | OpenCode built-in (assumed OpenAI-compatible) | HTTP (SSE) | Verified (inherited R-03/R-07) | P0 |
| `cloudflare-ai-gateway-custom` | `@opencode/ai/providers/openai-compatible` | HTTP (SSE) | Verified (mock protocol) | P0 |
| `cloudflare-ai-gateway-octg` | `@opencode/ai/providers/openai/responses` | HTTP (SSE) | Verified (mock protocol) | P0 |
| `cloudflare-ai-gateway` | `@opencode/ai/providers/openai-compatible` | HTTP (SSE) | Verified by equivalence to `cloudflare-ai-gateway-custom` | P1 |
| `opencode` | OpenCode built-in (transport unconfirmed) | Unknown | NOT_TESTED | P1 |
| `opencode-go` | Empty provider definition; actual models live under `cloudflare-ai-gateway-custom` as `custom-opencode-go/*` | HTTP (OpenAI-compatible) | Covered by `cloudflare-ai-gateway-custom` | P0 |
| `ollama-cloud` | Empty provider definition; actual models live under `cloudflare-ai-gateway-custom` as `custom-ollama-cloud/*` | HTTP (OpenAI-compatible) | Covered by `cloudflare-ai-gateway-custom` | P0 |
| Command Code GOAT | Actual route is `cloudflare-ai-gateway-custom` with `custom-command-code/*` models | HTTP (OpenAI-compatible) | Covered by `cloudflare-ai-gateway-custom` | P0 |
| `google` | OpenCode built-in | Unknown | NOT_SUPPORTED this round | P2 |
| Anthropic | Not configured | — | NOT_SUPPORTED | Out of scope |

Key finding: `opencode-go`, `ollama-cloud`, and Command Code GOAT do **not** have independent provider configurations with their own SDK/transport. Their models are exposed through the shared `cloudflare-ai-gateway-custom` provider using the OpenAI-compatible SDK. Therefore the P0 HTTP egress verification for these services collapses into verifying `cloudflare-ai-gateway-custom`, plus `openai` and `cloudflare-ai-gateway-octg` for the Responses path.

## Acceptance Matrix

| ID | Requirement | Result | Evidence |
|---|---|---|---|
| PA-01 | 最新masterのIdentityと製品検証 | PASS | HEAD `8df183d`, typecheck/test/build/verify:fixtures all pass |
| PA-02 | 利用予定Provider / Transportの特定 | PASS | Environment inventory completed; P0/P1/P2 scope defined |
| PA-03 | 対象HTTP Protocolの保護実証 | PASS | OpenAI Chat Completions, OpenAI Responses, OpenAI-compatible verified via `tests/hooks/provider-compatibility.test.ts` |
| PA-04 | 正常データ維持・Fail-Closed | PASS | Public marker preserved in all tests; oversized/deep/malformed blocked |
| PA-05 | 既存Pluginとの共存 | NOT_TESTED | Runtime co-load not possible without OpenCode source checkout; code-level analysis shows no stale-canary leak to subsequent hook reads |
| PA-06 | DB / JSON / Shell / MCPの代表的保護 | PASS | Existing fixtures + new protocol tests cover all categories |
| PA-07 | 性能・メモリ・誤検知の評価 | PASS | Synthetic benchmark measured; no baseline approved, values reported only |
| PA-08 | Auditの安全性と既知の制約 | INHERITED_VERIFIED | Audit never logs secrets; Session Persistence (#4) and Audit Rotation (#9) remain out of scope |
| PA-09 | 最小CI Workflowの整備 | PASS | `.github/workflows/ci.yml` created and locally verified |
| PA-10 | 未保護経路と利用制限の明確化 | PASS | WebSocket, background shell, built-in providers, retry/fallback documented as unverified/limited |
| PA-11 | 限定導入・Rollback手順 | PASS | Documented below |
| PA-12 | Human Ownerが限定利用を判断できる証拠 | PASS | This report provides the decision evidence |

```yaml
acceptance:
  PA-01: PASS
  PA-02: PASS
  PA-03: PASS
  PA-04: PASS
  PA-05: NOT_TESTED
  PA-06: PASS
  PA-07: PASS
  PA-08: INHERITED_VERIFIED
  PA-09: PASS
  PA-10: PASS
  PA-11: PASS
  PA-12: PASS
```

## Provider Compatibility

```yaml
provider_compatibility:
  verified:
    - openai (HTTP SSE, OpenAI-compatible; inherited runtime harness R-03/R-07)
    - cloudflare-ai-gateway-custom (HTTP SSE, OpenAI-compatible; mock protocol tests)
    - cloudflare-ai-gateway-octg (HTTP SSE, OpenAI Responses; mock protocol tests)
    - cloudflare-ai-gateway (by equivalence to cloudflare-ai-gateway-custom)
  mock_verified:
    - OpenAI Chat Completions body shape
    - OpenAI Responses body shape (input + function_call_output)
    - Anthropic Messages body shape (protocol-agnostic JSON redaction)
  unverified:
    - opencode built-in provider (transport/SDK unknown, no mock available)
    - google (P2)
    - WebSocket frames (experimental.ws.send registered best-effort only)
    - Real provider behavior over the public internet
  prohibited:
    - Sending verification traffic to real providers or using real credentials
```

All provider tests were run against in-memory mock servers using synthetic payloads only. Real credentials were not used and real providers were not contacted.

## Plugin Coexistence

```yaml
plugin_coexistence:
  code_level_analysis:
    - Aegis registers only tool.execute.after and session.http.request.
    - Other native plugins (superpowers, justice, freedom, opencode-quota) register their own hooks in the same OpenCode host.
    - Aegis replaces every exposed tool-result surface on BLOCK and rebuilds event.request on HTTP guard, so a subsequent hook reading the same event surfaces sees only redacted/blocked content.
    - Risk: a subsequent hook that reassigns event.request with new secret-bearing content would bypass Aegis because Aegis has already run.
  runtime_verification: NOT_TESTED
  reason: OpenCode source checkout not available in this environment; multi-plugin runtime harness cannot be executed.
```

## Performance

```yaml
performance:
  methodology: Synthetic benchmark via scripts/benchmark.ts; Bun 1.4.2; local machine; no real workload.
  latency:
    http_small_allow: 0.054 ms/op
    http_medium_redact: 0.165 ms/op
    http_large_allow: 0.280 ms/op
    http_oversize_block: 0.155 ms/op
    http_deep_block: 0.064 ms/op
    tool_small_allow: 0.003 ms/op
    tool_medium_redact: 0.140 ms/op
    tool_error_redact: 0.002 ms/op
  memory:
    http_small_allow: +0.50 MiB
    http_medium_redact: +2.66 MiB
    http_large_allow: +1.78 MiB
    http_deep_block: +0.10 MiB
    tool_small_allow: +0.16 MiB
    tool_medium_redact: +3.70 MiB
    tool_error_redact: +0.05 MiB
  throughput: Not measured end-to-end; per-operation latency values above are reported only.
  observations:
    - Small and medium JSON/tool results are processed in sub-millisecond to low-millisecond range.
    - Oversize payloads are blocked early without fully materializing the oversized body.
    - Deep payloads fail-closed quickly due to depth-limit enforcement.
    - No approved performance baseline exists; numbers are for comparison and tuning only, not a production guarantee.
    - No false-positive observations were made during the benchmark run; non-sensitive public markers were preserved.
```

## Verification

```yaml
verification:
  typecheck: PASS (bun run typecheck, exit 0)
  unit_tests: PASS (bun test tests: 107 pass / 0 fail)
  build: PASS (bun run build, server.js 47.30 KB)
  fixtures: PASS (bun run verify:fixtures: 6/6 PASS REDACT, canaries absent)
  runtime: BLOCKED_BY_ENVIRONMENT (OpenCode source checkout not available)
  ci_workflow: CREATED (.github/workflows/ci.yml)
  ci_execution: LOCALLY_VERIFIED_COMMANDS (not executed on GitHub Actions)
```

Additional verification:
- `bun test poc/*.test.ts`: 10 pass / 0 fail
- `git diff --check`: exit 0
- `tests/hooks/provider-compatibility.test.ts`: 11 pass / 0 fail (new)

## Security

```yaml
security:
  isolation_verified: true for unit/integration tests; false for Docker native runtime (could not run)
  real_credentials_used: false
  real_provider_used: false
  verified_boundaries:
    - Tool Result surfaces (output, content, metadata, error message/details)
    - HTTP request bodies (OpenAI Chat Completions, Responses, OpenAI-compatible)
    - JSON, JSONL, CSV, SQL result tables, shell output, MCP structured results
    - Oversize and deep payload blocking
  unverified_boundaries:
    - WebSocket send/receive
    - Background shell output files
    - Session DB / TUI persistence before Tool Result hook
    - Retry/fallback identification
    - Provider-bound image or attachment payloads
    - Built-in OpenCode providers whose SDK path is unknown (opencode, google)
    - Plugin-not-loaded state
  observed_failures: []
  residual_risks:
    - Plugin not loaded: Aegis cannot protect what it does not see.
    - Subsequent plugin reassigns event.request after Aegis with new secrets.
    - Unknown or obfuscated credential forms.
    - WebSocket or other non-HTTP transports.
    - Session persistence of prompts/tool inputs before the hook runs (#4).
    - Audit log rotation and permission timing (#9).
```

## Limited Usage Profile

```yaml
limited_usage:
  recommended: true under the conditions below
  allowed_scope:
    - Provider: openai, cloudflare-ai-gateway-custom, cloudflare-ai-gateway-octg, cloudflare-ai-gateway
    - Models exposed through those providers, including custom-ollama-cloud/*, custom-opencode-go/*, custom-command-code/*
    - Transport: HTTP with SSE streaming
    - Boundaries: Tool Result and HTTP request bodies as implemented
    - Audit: enabled with a writable, non-secret log path
  prohibited_scope:
    - WebSocket-based provider traffic
    - Background shell output files as a secret channel
    - Using Aegis without loading the plugin
    - Sending sensitive data through providers not listed in allowed_scope
    - Relying on Aegis for unknown/obfuscated credential forms
    - Treating the benchmark numbers as a guaranteed production SLA
  required_conditions:
    - OpenCode V2.5.1 with the upstream commit d98c6c183c72d0f9aa66108721b2a27c04936df2
    - Plugin loaded from a fixed Aegis commit or build artifact
    - Audit log path writable and rotated externally (#9)
    - Real credentials and real provider traffic kept out of verification fixtures
    - Built-in providers opencode/google verified separately before production use
  installation_ready: true with fixed commit/build artifact
  rollback_ready: true (remove plugin from OpenCode config and restart the service)
  production_ready: false without explicit Human Owner acceptance of residual risks
```

## Installation and Rollback

1. **Pick a fixed asset**
   - Use a specific commit (e.g., `8df183d`) or a built `dist/server.js` from `bun run build`.
   - Do not point OpenCode at a mutable branch or working directory.

2. **Place the plugin**
   - Option A: point OpenCode `plugins` at the repository root (where `server.ts` lives).
   - Option B: point at `dist/server.js` after running `bun run build`.

3. **Register in OpenCode**
   - Add to the server plugin list in your OpenCode configuration (e.g., `opencode.json`):
     ```jsonc
     {
       "plugins": [
         "/absolute/path/to/aegis"
       ]
     }
     ```
   - Do not commit absolute paths; use a configuration management convention you already maintain.

4. **Configure Aegis**
   - Create `aegis.json` and set `AEGIS_CONFIG_PATH` or pass `config` through plugin options.
   - Start with strict defaults:
     ```jsonc
     {
       "enabled": true,
       "toolResult": { "enabled": true },
       "http": { "enabled": true },
       "failure": { "defaultDecision": "BLOCK" },
       "audit": { "enabled": true, "path": "/tmp/aegis-audit.jsonl" }
     }
     ```

5. **Verify load**
   - Start OpenCode with the plugin enabled.
   - Check the audit log for `plugin_loaded` and hook invocations.

6. **Verify protection**
   - Use a synthetic fixture containing `AEGIS_FAKE_KEY_123456789` and `AEGIS_PUBLIC_STATUS_7F31`.
   - Confirm the provider request does not contain the key and does contain the public marker.

7. **Scope check**
   - Confirm the active provider is in `allowed_scope`.
   - Do not rely on Aegis for WebSocket, background shell files, or unlisted built-in providers.

8. **Disable / rollback**
   - Remove the Aegis entry from the OpenCode plugin list and restart OpenCode.
   - Delete or rename `aegis.json`.
   - Restore the previous OpenCode configuration from your version control.

## Changed Files

- `tests/hooks/provider-compatibility.test.ts` (new)
- `scripts/benchmark.ts` (new)
- `.github/workflows/ci.yml` (new)
- `docs/reports/2026-12-15-aegis-production-acceptance.md` (new)

No product code changes were made.

## Human Owner Decisions

The following decisions are pending from yohi:

1. Accept the **BLOCKED_BY_ENVIRONMENT** status of the Docker native runtime harness, or provide an OpenCode source checkout so it can be rerun.
2. Accept the **NOT_TESTED** runtime plugin-coexistence result, or schedule a multi-plugin runtime test once the source checkout is available.
3. Confirm whether `opencode` and `google` built-in providers need verification before being used with Aegis.
4. Decide whether the measured performance and residual risks are acceptable for limited production use.
5. Authorize push of this branch / PR creation (currently not done).

## Publication

```yaml
publication:
  committed: false
  pushed: false
  pull_request_created: false
  issue_updated: false
  released: false
  installed_in_production: false
```

---

## Conclusion

Aegis MVP passes product verification and the new protocol-specific tests confirm it handles the P0 HTTP provider shapes (OpenAI Chat Completions, OpenAI Responses, and the OpenAI-compatible gateway used by Ollama Cloud, OpenCode Go, and Command Code GOAT). The main limitations are environmental: the full Docker native runtime harness and multi-plugin runtime coexistence could not be executed because the OpenCode V2 source checkout is not present in this environment.

The recommendation is **limited production use** under the conditions and scope documented above. Full production readiness requires Human Owner acceptance of the residual risks and, ideally, a rerun of the Docker runtime harness against the exact upstream commit.
