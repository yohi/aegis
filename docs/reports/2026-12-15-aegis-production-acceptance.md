# Aegis Production Acceptance Report

Date: 2026-12-15
Task: AEGIS_PR10_LIMITED_CORRECTION
Repository: https://github.com/yohi/aegis
Issue: https://github.com/yohi/aegis/issues/3
Pull Request: https://github.com/yohi/aegis/pull/10
Mode: Production Acceptance / Limited Correction
Human Owner: yohi

```yaml
task: AEGIS_PR10_LIMITED_CORRECTION
overall_result: COMPLETED_WITH_LIMITATIONS
checkpoint: HUMAN_OWNER_MERGE_DECISION
stop_here: true
next_task_started: false
```

## Identity

```yaml
identity:
  repository: yohi/aegis
  branch: feat/issue-3-production-acceptance
  starting_head: 50bb06c26a3d563a34b04f32caaf49dc1180d5eb
  final_head: 50bb06c26a3d563a34b04f32caaf49dc1180d5eb
  base_head: 8df183dcb0a25148487c5561b1dfe5f25c6129ae
  upstream_version: "2.5.1"
  upstream_commit: d98c6c183c72d0f9aa66108721b2a27c04936df2
  product_code_sha256: af4533dd172a5452a67a43a8f5d5791bb82c8288155e9090e222e98487211a15
```

`product_code_sha256` is computed from every committed `.ts` file under `src/` only (see `scripts/runtime-harness.ts`). Commit metadata, Markdown files, CI workflows, and test files do not affect it.

```yaml
inherited_runtime_evidence:
  status: CONDITIONAL
  product_hash_match: true
  hash_difference_cause: null
  current_product_runtime_verified: false
  note: |
    The current src/ product hash matches the hash recorded in the prior
    runtime verification report. The previous claim that merge and
    documentation commits caused a hash difference was incorrect, because
    productCodeHash() only hashes files under src/. The prior runtime
    evidence is therefore attributable to the same product code state.
    The native runtime harness was not rerun in this environment.
```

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
| `openai` | OpenCode built-in (assumed OpenAI-compatible) | HTTP (SSE) | DIRECT_HOOK_PAYLOAD_VERIFIED (inherited R-03/R-07 runtime) | P0 |
| `cloudflare-ai-gateway-custom` | `@opencode/ai/providers/openai-compatible` | HTTP (SSE) | DIRECT_HOOK_PAYLOAD_VERIFIED (mock protocol) | P0 |
| `cloudflare-ai-gateway-octg` | `@opencode/ai/providers/openai/responses` | HTTP (SSE) | DIRECT_HOOK_PAYLOAD_VERIFIED (mock protocol) | P0 |
| `cloudflare-ai-gateway` | `@opencode/ai/providers/openai-compatible` | HTTP (SSE) | Covered by equivalence to `cloudflare-ai-gateway-custom` (payload shape only) | P1 |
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
| PA-01 | 最新masterのIdentityと製品検証 | PASS | HEAD `50bb06c` on `feat/issue-3-production-acceptance`; `src/` product hash matches prior runtime report; typecheck/test/build/verify:fixtures/benchmark all pass |
| PA-02 | 利用予定Provider / Transportの特定 | PASS | Environment inventory completed; P0/P1/P2 scope defined |
| PA-03 | 対象HTTP Protocolの直接Hook Payload検証 | PASS | OpenAI Chat Completions, OpenAI Responses, OpenAI-compatible payload shapes verified via `tests/hooks/provider-compatibility.test.ts` (direct guard call, no native SDK/runtime hook reachability) |
| PA-04 | 正常データ維持・Fail-Closed | PASS | Public marker preserved in all tests; oversized/deep/malformed blocked |
| PA-05 | 既存Pluginとの共存 | NOT_TESTED | Runtime co-load not possible without OpenCode source checkout; code-level analysis shows no stale-canary leak to subsequent hook reads |
| PA-06 | DB / JSON / Shell / MCPの代表的保護 | PASS | Existing fixtures + new protocol tests cover all categories |
| PA-07 | 性能・メモリ・誤検知の評価 | PASS | Synthetic benchmark measured; no baseline approved, values reported only |
| PA-08 | Auditの安全性と既知の制約 | INHERITED_VERIFIED | Audit never logs secrets; Session Persistence (#4) and Audit Rotation (#9) remain out of scope |
| PA-09 | 最小CI Workflowの整備 | PASS | `.github/workflows/ci.yml` created and locally verified |
| PA-10 | 未保護経路と利用制限の明確化 | PASS | WebSocket, background shell, built-in providers, retry/fallback, native SDK hook reachability documented as unverified/limited |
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
  direct_hook_payload_verified:
    - openai (HTTP SSE, OpenAI-compatible; inherited runtime harness R-03/R-07 + direct guard payload shape)
    - cloudflare-ai-gateway-custom (HTTP SSE, OpenAI-compatible; direct guard call with synthetic request)
    - cloudflare-ai-gateway-octg (HTTP SSE, OpenAI Responses; direct guard call with synthetic request)
  covered_by_equivalence:
    - cloudflare-ai-gateway (payload shape only, by equivalence to cloudflare-ai-gateway-custom)
    - opencode-go, ollama-cloud, Command Code GOAT (models exposed through cloudflare-ai-gateway-custom)
  payload_shape_verified:
    - OpenAI Chat Completions body shape
    - OpenAI Responses body shape (input + function_call_output)
    - Anthropic Messages body shape (protocol-agnostic JSON redaction)
  unverified:
    - opencode built-in provider (transport/SDK unknown, no mock available)
    - google (P2)
    - WebSocket frames (experimental.ws.send registered best-effort only)
    - Native SDK/runtime hook reachability for any provider
    - Real provider behavior over the public internet
    - Plugin coexistence runtime
  prohibited:
    - Sending verification traffic to real providers or using real credentials
```

All provider tests were run against in-memory mock servers using synthetic payloads only. `tests/hooks/provider-compatibility.test.ts` calls the Aegis HTTP guard directly with synthetic `SessionHttpRequestEvent` objects; it does **not** send traffic to a mock HTTP server, exercise the OpenCode native SDK hook path, or communicate with real providers. Real credentials were not used and real providers were not contacted.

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
  retention: Issue #8
```

## Performance

```yaml
performance:
  methodology: Synthetic benchmark via scripts/benchmark.ts; Bun 1.4.2; local machine; no real workload. Pre-benchmark checks verify the expected decision for every measured case; mismatches abort the benchmark.
  latency:
    http_small_allow: 0.062 ms/op
    http_medium_redact: 0.456 ms/op
    http_large_allow: 0.631 ms/op
    http_oversize_block: 0.240 ms/op
    http_deep_block: 0.198 ms/op
    tool_small_allow: 0.007 ms/op
    tool_medium_redact: 0.251 ms/op
    tool_error_redact: 0.002 ms/op
  memory:
    http_small_allow: n/a
    http_medium_redact: +3.29 MiB
    http_large_allow: +8.88 MiB
    http_oversize_block: n/a
    http_deep_block: +0.28 MiB
    tool_small_allow: +0.12 MiB
    tool_medium_redact: +4.58 MiB
    tool_error_redact: +0.04 MiB
  expected_decisions_verified_before_measurement: true
  throughput: Not measured end-to-end; per-operation latency values above are reported only.
  observations:
    - Small and medium JSON/tool results are processed in sub-millisecond to low-millisecond range.
    - Oversize payloads are blocked early without fully materializing the oversized body.
    - Deep payloads fail-closed quickly due to depth-limit enforcement. The depth-limit input is generated from `config.limits.maxDepth + 5`, so it deterministically exceeds the default limit.
    - The "large" HTTP case uses a 100 KiB nested string plus a public marker; the Aegis engine budgets the raw payload once and each nested string leaf once, so 200 KiB nested strings exceed the default `maxBytes` (256 KiB) after double-counting. The benchmark was corrected to use an input that is actually ALLOWed.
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
  benchmark: PASS (bun scripts/benchmark.ts: pre-benchmark decision checks OK)
  runtime: BLOCKED_BY_ENVIRONMENT (OpenCode source checkout not available)
  ci_workflow: CREATED (.github/workflows/ci.yml)
  ci_execution: EXECUTED_ON_GITHUB_ACTIONS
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
    - Retry/fallback identification in the native runtime (guard independence per request is verified only)
    - Provider-bound image or attachment payloads
    - Built-in OpenCode providers whose SDK path is unknown (opencode, google)
    - Plugin-not-loaded state
    - Native SDK/runtime hook reachability for any provider
  residual_risks:
    - Plugin not loaded: Aegis cannot protect what it does not see.
    - Subsequent plugin reassigns event.request after Aegis with new secrets.
    - Unknown or obfuscated credential forms.
    - WebSocket or other non-HTTP transports.
    - Session persistence of prompts/tool inputs before the hook runs (#4).
    - Audit log rotation and permission timing (#9).
    - Evidence path permissions or environment-variable propagation mistakes that hide plugin load failures.
  observed_failures: []
```

## Limited Usage Profile

```yaml
limited_usage:
  recommended: true under the conditions below
  allowed_scope:
    - Provider candidates for integration verification: openai, cloudflare-ai-gateway-custom, cloudflare-ai-gateway-octg, cloudflare-ai-gateway
    - Models exposed through those providers, including custom-ollama-cloud/*, custom-opencode-go/*, custom-command-code/*
    - Transport: HTTP with SSE streaming
    - Boundaries: Tool Result and HTTP request bodies as implemented
    - Audit: enabled with a writable, non-secret log path
    - Evidence: enabled with a private, user-owned directory (0700) and file (0600)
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
    - Audit log path writable, private (0600), and rotated externally (#9)
    - AEGIS_EVIDENCE_PATH writable, directory private (0700), file private (0600), and cleared or rotated per run
    - Target OpenCode process inherits AEGIS_EVIDENCE_PATH
    - Real credentials and real provider traffic kept out of verification fixtures
    - Built-in providers opencode/google verified separately before production use
    - Provider hook reachability and captured-body protection verified in an isolated mock environment before confidential use
  installation_ready: procedure documented; runtime load must be verified in the target OpenCode environment before confidential use
  rollback_ready: true (remove plugin from OpenCode config, restart the service, and remove evidence/audit paths)
  production_ready: false without explicit Human Owner acceptance of residual risks
```

## Installation and Rollback

1. **Pick a fixed asset**
   - Use the commit recorded in this report or a built `dist/server.js` from `bun run build`.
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

5. **Prepare runtime evidence directory**
   - Aegis writes `plugin_loaded` and hook decisions to `AEGIS_EVIDENCE_PATH`, not to the audit log. The audit log and runtime evidence have separate destinations.
   - Choose a user-private directory, e.g. `$HOME/.local/share/aegis/evidence`. Create it with mode `0700`:
     ```bash
     install -d -m 0700 "$HOME/.local/share/aegis/evidence"
     ```
   - Set `AEGIS_EVIDENCE_PATH` to a file inside that directory before starting the target OpenCode process:
     ```bash
     export AEGIS_EVIDENCE_PATH="$HOME/.local/share/aegis/evidence/aegis.jsonl"
     ```
   - To avoid confusing old evidence with the current run, use a fresh filename per verification run (e.g., include the target Aegis commit) and remove or rotate it beforehand.

6. **Verify load and hook reachability in the target OpenCode process**
   - Ensure the environment variable from step 5 is inherited by the OpenCode process that loads Aegis. How variables propagate depends on your OpenCode launcher (shell, systemd unit, launchd plist, etc.).
   - Start OpenCode with Aegis in the plugin list.
   - After the process initializes, inspect `AEGIS_EVIDENCE_PATH`. You should see lines such as:
     ```jsonl
     {"hook":"plugin","decision":"plugin_loaded"}
     ```
   - Trigger a tool call and an HTTP request that are routed through Aegis (e.g., a request to a configured provider). Inspect the same file for lines such as:
     ```jsonl
     {"hook":"tool.execute.after","decision":"allow"}
     {"hook":"session.http.request","decision":"redact"}
     ```
   - Evidence of `plugin_loaded` and hook decisions alone does **not** prove that the final provider-bound request was protected. Audit and evidence do not contain the actual request bodies.

7. **Verify protection in an isolated mock sender (do not use real providers)**
   - Point the target OpenCode process at a local mock HTTP server that captures the outgoing request body, or use a sandboxed OpenCode configuration that cannot reach the public internet.
   - Send a synthetic request containing `AEGIS_FAKE_KEY_123456789` and `AEGIS_PUBLIC_STATUS_7F31`.
   - Confirm the captured request body does not contain `AEGIS_FAKE_KEY_123456789` and does contain `AEGIS_PUBLIC_STATUS_7F31`.
   - If you cannot verify the captured body in isolation, do not begin handling confidential data through Aegis.

8. **Scope check**
   - Confirm the active provider is in `allowed_scope`.
   - Do not rely on Aegis for WebSocket, background shell files, or unlisted built-in providers.
   - Confirm that no co-loaded plugin reassigns `event.request` after Aegis with new secret-bearing content.

9. **Disable / rollback**
   - Remove the Aegis entry from the OpenCode plugin list and restart OpenCode.
   - Delete or rename `aegis.json`.
   - Remove or rotate `AEGIS_EVIDENCE_PATH` and the audit log path.
   - Restore the previous OpenCode configuration from your version control.

## Changed Files in PR #10

- `tests/hooks/provider-compatibility.test.ts` (new)
- `scripts/benchmark.ts` (new)
- `.github/workflows/ci.yml` (new)
- `docs/reports/2026-12-15-aegis-production-acceptance.md` (new)

No product code changes were made. This report was corrected during the limited review correction task; the only file edits were to this report and to `scripts/benchmark.ts`.

## Human Owner Decisions

The following decisions are pending from yohi:

1. Accept the **BLOCKED_BY_ENVIRONMENT** status of the Docker native runtime harness, or provide an OpenCode source checkout so it can be rerun.
2. Accept the **NOT_TESTED** runtime plugin-coexistence result, or schedule a multi-plugin runtime test once the source checkout is available.
3. Confirm whether `opencode` and `google` built-in providers need verification before being used with Aegis.
4. Decide whether the measured performance and residual risks are acceptable for limited production use.
5. Authorize merge of PR #10 once the corrected evidence is reviewed.

## Publication

```yaml
publication:
  committed: true
  pushed: true
  pull_request: 10
  issue_updated: true
  released: false
  installed_in_production: false
```

---

## Readiness Semantics

```yaml
readiness:
  product_code_changed: false
  direct_hook_payload_verification: VERIFIED
  native_runtime_verification: NOT_VERIFIED
  plugin_coexistence: NOT_TESTED
  installation_procedure_documented: true
  installation_runtime_verified: false
  integration_preparation: CAN_PROCEED
  sensitive_production_usage: HOLD
  production_ready: false
```

## Conclusion

Aegis MVP passes product verification and the new protocol-specific direct-hook tests confirm the guard correctly handles the P0 HTTP provider payload shapes (OpenAI Chat Completions, OpenAI Responses, and the OpenAI-compatible gateway used by Ollama Cloud, OpenCode Go, and Command Code GOAT). The current `src/` product hash matches the hash recorded in the prior runtime verification report, so the inherited runtime evidence is attributable to the same product code state.

The main unclosed gaps are not product-code defects; they are verification gaps that require the target OpenCode environment:

- Native runtime hook reachability for the configured providers.
- Plugin coexistence runtime (Issue #8).
- Captured-body protection confirmation in an isolated mock sender.

The recommendation remains **limited integration preparation** under the conditions and scope documented above. Sensitive production usage requires Human Owner acceptance of residual risks and completion of the unverified runtime checks.
