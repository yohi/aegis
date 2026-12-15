# Aegis MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (native execution in this session) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a working OpenCode V2.5.1 Native Plugin product that deterministically redacts/blocks secrets in Tool Results and HTTP egress payloads.

**Architecture:** Lightweight synchronous scanner with source-specific hybrid policy; reusable fixtures and isolated runtime harness from `poc/` are migrated into product tests and verification.

**Tech Stack:** TypeScript, Bun, OpenCode V2.5.1 Plugin SDK types. No new runtime npm dependencies.

**Spec:** `docs/superpowers/specs/2026-12-15-aegis-mvp-design.md`

## Global Constraints

- OpenCode V2.5.1 Native Plugin only; no V1 compatibility layer.
- Tool Result protection via `tool.execute.after`; HTTP egress protection via `session.http.request`.
- Deterministic detection only; no LLM-based judgment; no external resident service.
- No Gitleaks/Presidio; no OS sandbox; no GUI/TUI-only screens.
- Fail-closed on parser failure, scanner failure, invalid policy/config, size/depth limit exceeded, unsupported sensitive payload, unexpected internal error.
- Redaction marker: fixed `[AEGIS_REDACTED]`, non-recoverable.
- Never log secret values, original payloads, Authorization headers, raw env, raw DB records, or exceptions containing secret values.
- Use synthetic fixtures only; no real credentials; no external providers in verification.
- Keep existing `poc/` artifacts intact and reuse them for runtime regression.

## Review Focus

- Safe regexes: IC-01 requires ReDoS-safe patterns even when size limits exist.
- Full-surface tool result replacement: IC-02 requires BLOCK to clean output, content, metadata, and error simultaneously.
- Restricted mode on invalid config: IC-03 requires hooks to stay alive with a conservative fallback policy.
- HTTP body streaming size limit: IC-04 requires no full body buffering before size check.
- Source authority: IC-05 requires never trusting tool/LLM `source` hints for allowlist decisions.
- Audit confidentiality and safety: IC-06 requires no secret leakage plus file permissions/failure handling/log rotation.
- Session DB attribution: IC-07 requires distinguishing tool-result vs prompt persistence in runtime regression.

---

### Task 1: Project scaffold and TypeScript build

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `.gitignore`
- Create: `src/types.ts`
- Test: `tests/build.test.ts`

**Interfaces:**
- Produces: buildable TypeScript project; `src/types.ts` exports `Inspection`, `Boundary`, `Decision`, `SourceHint`.

- [ ] **Step 1: Write failing build test**

```ts
import { test, expect } from "bun:test"
import type { Inspection } from "../src/types"

test("types are importable and build passes", () => {
  const i: Inspection = { decision: "ALLOW", value: "ok", findings: 0, boundary: "http" }
  expect(i.decision).toBe("ALLOW")
})
```

- [ ] **Step 2: Run to verify failure**

Run: `bun install && bun test tests/build.test.ts`
Expected: FAIL — `src/types.ts` not found.

- [ ] **Step 3: Create scaffold files**

`package.json`: name `aegis`, scripts `build`, `typecheck`, `test`, `verify:runtime`. Add `@opencode/plugin` as a dev/peer reference via local path only if needed; otherwise use ambient type imports and avoid adding it as a runtime dependency.
`tsconfig.json`: strict, target ES2022, module ESNext, outDir `dist`.
`.gitignore`: `node_modules`, `dist`, `.DS_Store`, `*.log`, `.aegis-*`.
`src/types.ts`: export `Decision = "ALLOW" | "REDACT" | "BLOCK"`, `Boundary = "tool" | "http"`, `Inspection<T>`.

- [ ] **Step 4: Run to verify pass**

Run: `bun test tests/build.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add package.json tsconfig.json .gitignore src/types.ts tests/build.test.ts`
`git commit -m "chore: aegis mvp project scaffold"`

---

### Task 2: Configuration schema and validation

**Files:**
- Create: `src/config/schema.ts`
- Create: `src/config/validate.ts`
- Create: `src/config/loader.ts`
- Test: `tests/config/schema.test.ts`

**Interfaces:**
- Produces: `AegisConfig` type, `defaultConfig()`, `loadConfig(input: unknown): { config: AegisConfig; restricted: boolean }`, `validateConfig(input: unknown): { valid: boolean; errors: string[] }`.
- Consumes: none.

- [ ] **Step 1: Write failing config tests**

Tests assert:
- `defaultConfig()` has `enabled: true`, tool/http guards enabled, default size 262144 bytes, depth 64.
- `validateConfig({ enabled: true, toolResult: { enabled: true } })` returns valid with merged defaults.
- `validateConfig({ enabled: "yes" })` returns invalid.
- `loadConfig` returns `restricted: false` for valid config, `restricted: true` for invalid config but still returns a valid fallback config with all guards enabled.

- [ ] **Step 2: Run to verify failure**

Run: `bun test tests/config/schema.test.ts`
Expected: FAIL — functions not defined.

- [ ] **Step 3: Implement schema, defaults, and loader**

`AegisConfig` fields: `enabled`, `toolResult.enabled`, `http.enabled`, `sensitiveSources`, `fieldRules`, `pathRules`, `columnRules`, `allowlist`, `customPatterns`, `limits.maxBytes`, `limits.maxDepth`, `limits.maxDurationMs`, `failure.defaultDecision`, `audit.enabled`, `audit.path`.
Default `failure.defaultDecision` is `"BLOCK"`.
Invalid config sets `restricted: true` but the returned config is the strictest valid default (all guards enabled, empty allowlist means block for sensitive sources).

- [ ] **Step 4: Run to verify pass**

Run: `bun test tests/config/schema.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/config tests/config`
`git commit -m "feat: typed configuration schema with restricted fallback"`

---

### Task 3: Safe regex patterns and detection rules

**Files:**
- Create: `src/scanners/patterns.ts`
- Create: `src/scanners/rules.ts`
- Test: `tests/scanners/patterns.test.ts`

**Interfaces:**
- Produces: `unsafeRegex(pattern: string | RegExp): boolean`, `CREDENTIAL_RULES: Rule[]`, `SENSITIVE_FIELD_RULES: FieldRule[]`.
- Rule shape: `{ id, category, pattern: RegExp, description }` where patterns are ReDoS-safe (no nested quantifiers with backtracking, bounded alternatives).

- [ ] **Step 1: Write failing pattern tests**

Tests assert:
- JWT pattern matches `eyJ...` but not arbitrary strings.
- AWS key pattern matches `AKIA...`.
- GitHub token pattern matches `ghp_...`.
- `unsafeRegex` rejects `(a+)+$` and accepts bounded patterns.
- All built-in patterns pass a 1ms ReDoS smoke test with repetitive input.

- [ ] **Step 2: Run to verify failure**

Run: `bun test tests/scanners/patterns.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement safe patterns and rule registry**

Patterns (anchored or bounded):
- Password / hash: case-insensitive field detection only; no value regex.
- Access/refresh token, API key, authorization, cookie/session token, private key: field/path/column detection plus bounded value patterns.
- AWS credential: `AKIA[0-9A-Z]{16}`.
- GitHub token: `gh[pousr]_[A-Za-z0-9_]{36}`.
- JWT: `eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*`.
- Database connection credential: field-based detection.
- Custom patterns from config are validated by `unsafeRegex`; unsafe patterns are rejected at load time and the config becomes restricted.

- [ ] **Step 4: Run to verify pass**

Run: `bun test tests/scanners/patterns.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/scanners tests/scanners`
`git commit -m "feat: ReDoS-safe secret detection rules"`

---

### Task 4: Structured data parsers with limits

**Files:**
- Create: `src/parsers/format.ts`
- Create: `src/parsers/json.ts`
- Create: `src/parsers/table.ts`
- Create: `src/parsers/text.ts`
- Test: `tests/parsers/all.test.ts`

**Interfaces:**
- Produces: `detectFormat(text: string): Format`, `walkJson(value, path, findings, config): unknown`, `inspectTable(text, options): Inspection<string>`, `inspectText(text, options): Inspection<string>`.
- Format values: `json`, `jsonl`, `csv`, `sql-table`, `text`, `shell`, `mcp`.

- [ ] **Step 1: Write failing parser tests**

Tests assert:
- JSON fixture redacts `api_key` value.
- JSONL fixture redacts password per line.
- CSV fixture redacts email and token columns.
- SQL-table fixture redacts email and api_key columns.
- Shell text redacts `password=...`.
- MCP structured JSON redacts nested secret inside `content[].text`.
- Oversized input returns BLOCK without full parse.
- Malformed JSON returns BLOCK.
- Circular object in `walkJson` is handled via depth limit.

- [ ] **Step 2: Run to verify failure**

Run: `bun test tests/parsers/all.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement parsers**

`detectFormat`: trim, check first chars, line structure, delimiters, MCP shape.
`walkJson`: recursive with path tracking; on sensitive key redact; on string run credential patterns; enforce `maxDepth` and `maxBytes` (via input size pre-check).
`inspectTable`: parse first line as headers; detect delimiter (`|` or `,`); for each sensitive column index redact cells; return joined table.
`inspectText`: run credential regex replacements; detect shell `KEY=VALUE` patterns.
All return `Inspection<string>` with status derived from findings count.

- [ ] **Step 4: Run to verify pass**

Run: `bun test tests/parsers/all.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/parsers tests/parsers`
`git commit -m "feat: structured data parsers with size and depth limits"`

---

### Task 5: Policy engine and source-specific hybrid policy

**Files:**
- Create: `src/policies/engine.ts`
- Create: `src/policies/source.ts`
- Test: `tests/policies/engine.test.ts`

**Interfaces:**
- Produces: `PolicyEngine` class with `evaluate(payload, ctx): DecisionResult`.
- `SourceContext` includes `toolName?: string`, `ownerHint?: string`, `contentType?: string`, `kind?: string`.
- Decision priority: explicit sensitive-source BLOCK > allowlist ALLOW > pattern/field/path/column REDACT > unknown sensitive source BLOCK > default decision.

- [ ] **Step 1: Write failing policy tests**

Tests assert:
- Database source with allowlist allows only listed columns; missing columns in sensitive source are BLOCKed.
- JSON source with sensitive field redacts.
- Unknown source with no allowlist and sensitive field detection redacts.
- Unknown source that is marked sensitive but unparseable is BLOCKed.
- Custom pattern in config triggers REDACT.
- Decision priority prevents a generic ALLOW from overriding sensitive-source allowlist failure.

- [ ] **Step 2: Run to verify failure**

Run: `bun test tests/policies/engine.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement policy engine**

`determineSource(ctx)`: only trusts `toolName` or `ownerHint` from authoritative plugin/owner configuration, never from payload content or LLM description.
`DatabasePolicy`: if source identified as database, require allowlist; any column not in allowlist for sensitive tables → BLOCK.
`JsonPolicy`: field/path rules → REDACT.
`TablePolicy`: column rules → REDACT.
`TextPolicy`: pattern detection → REDACT.
`McpPolicy`: treat as structured JSON + source-specific rules.
Merge: if any rule says BLOCK → BLOCK; if any says REDACT and none says BLOCK → REDACT; else ALLOW.

- [ ] **Step 4: Run to verify pass**

Run: `bun test tests/policies/engine.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/policies tests/policies`
`git commit -m "feat: source-specific hybrid policy engine"`

---

### Task 6: Tool result guard (all surfaces)

**Files:**
- Create: `src/hooks/tool.ts`
- Test: `tests/hooks/tool.test.ts`

**Interfaces:**
- Produces: `createToolGuard(engine, audit): (event: ToolExecuteAfterEvent) => void`.
- Handles `status === "completed"` (result.output, .content, .metadata) and `status === "error"` (error).
- On BLOCK, replaces every surface with safe values, never leaving original secret in any field.

- [ ] **Step 1: Write failing tool guard tests**

Tests assert:
- Redacts `result.output.api_key`.
- Redacts `result.content[].text`.
- Redacts `result.metadata.token`.
- On error with `error.message` containing secret, redacts message.
- On BLOCK, `output`, `content`, `metadata` (or `error`) all become safe markers and no canary remains.
- On scanner failure, BLOCK and replace all surfaces.

- [ ] **Step 2: Run to verify failure**

Run: `bun test tests/hooks/tool.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement tool guard**

For `status === "completed"`:
- Inspect `output`, `content`, `metadata` separately with source context derived from `event.tool` and `event.info`.
- If decision is BLOCK, set `event.result.output = safeBlockedOutput()`, `event.result.content = safeBlockedContent()`, `event.result.metadata = { ...event.result.metadata, aegis: "BLOCKED" }` cleaned of any secret.
- If REDACT, replace each surface with redacted value.
For `status === "error"`:
- Inspect `error.message` and `error.details`; on BLOCK/REDACT replace with safe error object.
Always audit with boundary `"tool"` and no secret values.

- [ ] **Step 4: Run to verify pass**

Run: `bun test tests/hooks/tool.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/hooks/tool.ts tests/hooks/tool.test.ts`
`git commit -m "feat: tool result guard covering output content metadata error"`

---

### Task 7: HTTP egress guard with streaming size limit

**Files:**
- Create: `src/hooks/http.ts`
- Test: `tests/hooks/http.test.ts`

**Interfaces:**
- Produces: `createHttpGuard(engine, audit): (event: SessionHttpRequestEvent) => Promise<void>`.
- Reads request body with a byte cap before full materialization; if cap exceeded → BLOCK without sending original.
- Replaces body for REDACT; sets `event.response` for BLOCK.

- [ ] **Step 1: Write failing HTTP guard tests**

Tests assert:
- Redacts secret in JSON body.
- Blocks oversized body (> maxBytes) and response status is 400.
- After BLOCK, the original request is not used (simulate by checking `event.request` is replaced or response is set).
- Does not mask Authorization header value.
- Handles empty body cleanly.
- Handles non-JSON body with text redaction.

- [ ] **Step 2: Run to verify failure**

Run: `bun test tests/hooks/http.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement HTTP guard**

`readBodyWithLimit(request, maxBytes)`: stream through `request.body` and accumulate up to `maxBytes + 1`; throw/over-limit if exceeded.
Parse body string; run policy engine with boundary `"http"`.
REDACT: build new `Request` with redacted body and same method/headers/url.
BLOCK: set `event.response = Response.json({ error: { message: "Request blocked by Aegis", type: "aegis_blocked" } }, { status: 400 })`.
Audit: record boundary `"http"`, decision, rule ids, count, failure category, source id. Never log body.

- [ ] **Step 4: Run to verify pass**

Run: `bun test tests/hooks/http.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/hooks/http.ts tests/hooks/http.test.ts`
`git commit -m "feat: http egress guard with streaming size limit"`

---

### Task 8: Privacy-preserving audit

**Files:**
- Create: `src/audit/audit.ts`
- Test: `tests/audit/audit.test.ts`

**Interfaces:**
- Produces: `createAudit(config): Audit` with `record(entry: AuditEntry): void`.
- `AuditEntry` fields: timestamp, boundary, sourceId?, ruleId?, category, count, decision, failure?, message? (message must be a fixed safe string, never secret-bearing).

- [ ] **Step 1: Write failing audit tests**

Tests assert:
- `record` writes JSONL line with no canary value.
- File permissions are set to `0o600` (owner read/write only) on Unix.
- Write failure is caught and does not throw.
- When path is unset, audit is a no-op.
- Log rotation: if file exceeds 10 MiB, append `.1` and start fresh (simple rename).

- [ ] **Step 2: Run to verify failure**

Run: `bun test tests/audit/audit.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement audit**

Use `node:fs/promises` appendFile. On first write, `chmod` to `0o600`. Wrap all writes in try/catch and swallow errors (audit must not change protection decision). Rotation: before append, stat file; if > 10 MiB, rename to `.1` and overwrite.
Sanitize: before serializing, assert that none of the allowed fields contain known canary-like substrings; if so, drop the offending field. (Defensive: all callers are already safe; this is the audit's own guard.)

- [ ] **Step 4: Run to verify pass**

Run: `bun test tests/audit/audit.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add src/audit tests/audit`
`git commit -m "feat: privacy-preserving audit with permissions and rotation"`

---

### Task 9: Native plugin entrypoint

**Files:**
- Create: `server.ts`
- Create: `src/server.ts`
- Test: `tests/server.test.ts`

**Interfaces:**
- Produces: `AegisPlugin` object exported as default from `server.ts`, with `id: "aegis"` and async `setup(ctx)`.
- Registers `tool.execute.after` and `session.http.request` only (WebSocket hook registered but documented as no-protection-guarantee).
- Reads config from `ctx.options` or `process.env.AEGIS_CONFIG_PATH`.

- [ ] **Step 1: Write failing server test**

Tests assert:
- `setup` registers both `tool.execute.after` and `session.http.request`.
- On invalid config, hooks still register (restricted mode) and use default BLOCK policy.
- Plugin ID is `"aegis"`.

- [ ] **Step 2: Run to verify failure**

Run: `bun test tests/server.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement plugin entrypoint**

`src/server.ts`:
- `loadConfig(ctx.options ?? env)`.
- Build `PolicyEngine`, `Audit`.
- `ctx.tool.hook("execute.after", createToolGuard(...))`.
- `ctx.session.hook("http.request", createHttpGuard(...))`.
- Optionally register `experimental.ws.send` with best-effort redaction but no fail-closed guarantee.
- If config restricted, audit a `config.restricted` entry and continue with default strict policy.

`server.ts` (repo root): re-export default from `src/server.ts` to match directory plugin convention.

- [ ] **Step 4: Run to verify pass**

Run: `bun test tests/server.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add server.ts src/server.ts tests/server.test.ts`
`git commit -m "feat: opencode v2 native plugin entrypoint"`

---

### Task 10: Runtime regression harness (product plugin)

**Files:**
- Create: `scripts/runtime-harness.ts`
- Create: `scripts/mock-provider.ts`
- Create: `scripts/runtime-config.ts`
- Modify: `package.json` scripts
- Test: none new; this is the isolated runtime verification.

**Interfaces:**
- Produces: `scripts/runtime-harness.ts` reuses `poc/` Mock Provider logic but points OpenCode config at `server.ts` directory instead of `poc/native-plugin`.
- Distinguishes tool-result vs prompt DB canary via separate runs or fixture inspection.

- [ ] **Step 1: Create harness files by adapting poc/**

Copy/adapt `poc/mock-provider.ts` into `scripts/mock-provider.ts` with identical behavior.
Copy/adapt `poc/runtime-config.ts` into `scripts/runtime-config.ts`; plugin path points to repository root (where `server.ts` lives) when running inside Docker.
Copy/adapt `poc/runtime-harness.ts` into `scripts/runtime-harness.ts` and add:
- `tool-result-session-db` case that includes a synthetic tool result with canary.
- `prompt-session-db` case that includes canary in user prompt text.
- Compare both cases for baseline vs protected DB canary presence.

- [ ] **Step 2: Add runtime scripts to package.json**

```json
{
  "scripts": {
    "verify:runtime": "bun scripts/runtime-harness.ts",
    "verify:fixtures": "bun poc/verify-fixtures.ts"
  }
}
```

- [ ] **Step 3: Run unit + integration tests**

Run: `bun test`
Expected: all pass.

- [ ] **Step 4: Run fixture verification**

Run: `bun run verify:fixtures`
Expected: all fixtures redact/block as expected, no canary output.

- [ ] **Step 5: Run isolated runtime regression**

Run inside Docker with `--network none` using the same invocation from Phase 0 but pointing plugin to repo root.
Expected: baseline canary observed, protected canary not observed, non-sensitive marker preserved, tool-result DB canary absent in protected case but present in baseline; prompt DB canary behavior recorded separately.

- [ ] **Step 6: Commit**

`git add scripts package.json`
`git commit -m "test: isolated runtime regression harness for product plugin"`

---

### Task 11: README and known limitations

**Files:**
- Create: `README.md`
- Create: `docs/known-limitations.md`
- Create: `docs/configuration.md`
- Test: `tests/readme-sanity.test.ts`

**Interfaces:**
- Produces: user-facing README with install/config examples using only synthetic values; limitations doc; configuration reference.

- [ ] **Step 1: Write failing sanity test**

Test asserts README exists and contains required sections: Installation, Configuration, Protected Boundaries, Unverified Boundaries, Safety Notes.

- [ ] **Step 2: Run to verify failure**

Run: `bun test tests/readme-sanity.test.ts`
Expected: FAIL.

- [ ] **Step 3: Write docs**

`README.md`:
- What Aegis is and what MVP covers.
- Installation: add plugin directory to OpenCode config.
- Quick config example with fake values.
- Protected boundaries: Tool result output/content/metadata/error; HTTP request body to provider.
- Unverified / out-of-scope boundaries: WebSocket, background shell files, pre-hook persistence, plugin-not-loaded.
- Safety notes: synthetic-only fixtures, no real credentials, deterministic detection.

`docs/known-limitations.md`: list Session persistence partial coverage, WebSocket no-guarantee, background shell, plugin not loaded, unknown credential forms, allowlist misconfiguration risk.

`docs/configuration.md`: full config schema with default values.

- [ ] **Step 4: Run to verify pass**

Run: `bun test tests/readme-sores sanity.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

`git add README.md docs/configuration.md docs/known-limitations.md tests/readme-sanity.test.ts`
`git commit -m "docs: readme and known limitations"`

---

### Task 12: Final verification and report

**Files:**
- Modify: any remaining lint/type issues.
- Create: `docs/reports/2026-12-15-mvp-final-report.md`

**Interfaces:**
- Produces: final report matching section 13 of the task spec.

- [ ] **Step 1: Run full verification suite**

Run:
```bash
bun install
bun run build
bun run typecheck
bun test
bun run verify:fixtures
bun run verify:runtime
```

Capture outputs as evidence.

- [ ] **Step 2: Write final report**

Fill in the section 13 template: task, overall_result, checkpoint, identity, implementation checklist, acceptance criteria, runtime evidence, tests, security, changed_files, observed_failures, residual_risks, publication flags.

- [ ] **Step 3: Commit report**

`git add docs/reports/`
`git commit -m "docs: final mvp verification report"`

- [ ] **Step 4: Stop at HUMAN_OWNER_MVP_ACCEPTANCE_DECISION**

Report completion in chat, present final report path and key evidence, and wait for owner decision. Do not push, PR, merge, or release.

---

## Spec Coverage Check

| Spec Section | Task |
|---|---|
| MVP-01 Native Plugin | Task 9 |
| MVP-02 Tool Result Protection | Task 6 |
| MVP-03 Structured Data | Task 4 |
| MVP-04 Secret Detection | Task 3 |
| MVP-05 Source-specific Hybrid | Task 5 |
| MVP-06 Policy Engine | Task 5 |
| MVP-07 HTTP Egress | Task 7 |
| MVP-08 Fail-Closed | Tasks 2, 4, 5, 6, 7 |
| MVP-09 Configuration | Task 2 |
| MVP-10 Privacy Audit | Task 8 |
| MVP-11 Session Persistence | Task 10 (observation), Task 11 (docs) |
| IC-01 Safe regex | Task 3 |
| IC-02 Full surface block | Task 6 |
| IC-03 Restricted mode | Tasks 2, 9 |
| IC-04 HTTP body size limit | Task 7 |
| IC-05 Source authority | Task 5 |
| IC-06 Audit safety | Task 8 |
| IC-07 Session DB attribution | Task 10 |
