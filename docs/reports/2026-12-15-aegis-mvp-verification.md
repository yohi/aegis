# Aegis MVP Verification Report

Date: 2026-12-15
Repository: `yohi/aegis`
Commit under test: `master` (after implementation)
OpenCode version: 2.5.1 (`d98c6c183c72d0f9aa66108721b2a27c04936df2`)
Runtime: Bun 1.4.2 (Docker `oven/bun:1.4.2`)

## Scope

This report verifies the Aegis MVP implementation against the approved design spec and implementation constraints IC-01..IC-07.

## Verification Commands and Results

### 1. Type checking

```bash
bun run typecheck
```

Result: exit 0, no errors.

### 2. Product unit / integration tests

```bash
bun test tests
```

Result:

```
50 pass
0 fail
149 expect() calls
Ran 50 tests across 10 files.
```

### 3. Build

```bash
bun run build
```

Result:

```
Bundled 15 modules in 4ms
server.js  31.59 KB  (entry point)
```

### 4. Synthetic fixture redaction verification

```bash
bun run verify:fixtures
```

Result:

```
sample.json: redacted; findings=2; canaries=absent
sample.jsonl: redacted; findings=1; canaries=absent
query-result.sql: redacted; findings=2; canaries=absent
export.csv: redacted; findings=4; canaries=absent
shell-output.txt: redacted; findings=1; canaries=absent
mcp-result.json: redacted; findings=1; canaries=absent
```

### 5. Dockerized OpenCode V2.5.1 runtime regression harness

```bash
docker run --rm --network none \
  -v /tmp/opencode-v2.5.1:/opencode:ro \
  -v "$PWD":/aegis:ro \
  -v /tmp/aegis-native-runtime-host:/tmp/aegis-native-runtime \
  -e AEGIS_OPENCODE_ROOT=/opencode \
  -e AEGIS_AEGIS_ROOT=/aegis \
  -e AEGIS_UPSTREAM_COMMIT=d98c6c183c72d0f9aa66108721b2a27c04936df2 \
  -e AEGIS_EVIDENCE_PATH=/tmp/aegis-evidence.jsonl \
  oven/bun:1.4.2 \
  bun /aegis/scripts/runtime-harness.ts
```

Acceptance results:

| ID | Description | Result |
|---|---|---|
| R-01 | Plugin loads and hooks are invoked when enabled | PASS |
| R-02 | Baseline (no plugin) tool output reaches provider | PASS |
| R-03 | Protected tool output is redacted before provider | PASS |
| R-04 | Non-sensitive public status is preserved | PASS |
| R-05 | Oversized HTTP egress is blocked | PASS |
| R-06 | Prompt canary persistence in Session DB is observed as out-of-scope | PASS |
| R-07 | Prompt canary is redacted from HTTP egress by the guard | PASS |

Runtime identity captured by the harness:

- OpenCode version: 2.5.1
- Commit: `d98c6c183c72d0f9aa66108721b2a27c04936df2`
- Bun version: 1.4.2
- Transport: OpenAI-compatible HTTP with streaming
- External network access: false
- Real credentials used: false
- Fixture SHA-256: `1fb5870a914e30b586d767347254ee883cc99d981e78b60d9352b80feca20272`

## Conclusion

All verification commands passed. The MVP meets the approved design requirements and implementation constraints for deterministic redaction/blocking of sensitive data in Tool Results and HTTP egress payloads.

## Stop Condition

Per the implementation plan, this work stops at `HUMAN_OWNER_MVP_ACCEPTANCE_DECISION`. No push, PR, merge, or release will be performed without explicit separate approval.

---

## Remediation Re-Verification (PR #2 Review Findings F-001..F-008)

Date: 2026-12-15 (remediation of PR #2 review findings)
Repository state: branch `feature/aegis-mvp`, base HEAD `cee1785f96e4754837b5e585d1984adc49120787` (approved commit), remediation uncommitted at re-verification time
OpenCode version: 2.5.1 (`d98c6c183c72d0f9aa66108721b2a27c04936df2`, commit re-read from the mounted checkout, not from environment self-report)

### Observed results

| Command | Result |
|---|---|
| `bun run typecheck` | exit 0, no errors |
| `bun test tests` | 96 pass, 0 fail (276 expect calls, 17 files; includes new F-001..F-008 regression tests) |
| `bun test poc/*.test.ts` | 10 pass, 0 fail (PoC regression, independent copy) |
| `bun run build` | exit 0; `server.js 47.30 KB` |
| `bun run verify:fixtures` | exit 0; all 6 fixtures `PASS REDACT`, canaries absent; now runs the product parser (`src/parsers`) instead of the PoC copy |
| `git diff --check` | exit 0, no whitespace errors |
| Docker runtime harness (`--network none`, isolated) | exit 0; R-01..R-07 all PASS |

### Docker runtime harness (remediation run)

- Command as above, plus `-v <tmp>/rt-cases:/tmp/aegis-native-runtime`, `-v <tmp>/rt-reports:/reports`, `-e AEGIS_REPORT_PATH=/reports/report.json`.
- `AEGIS_UPSTREAM_COMMIT` cross-checked: harness read `.git/HEAD` from the mounted checkout and failed-closed on mismatch; environment self-report alone is no longer accepted (F-007).
- Harness records `productCodeSha256` (SHA-256 over sorted `src/**/*.ts`) and `commitObserved` so results are attributable to an exact code state (F-007).
- Harness exits nonzero when any acceptance criterion FAILs (F-007).

Observed identity: version 2.5.1, `commitObserved d98c6c183c72d0f9aa66108721b2a27c04936df2`, `productCodeSha256 af4533dd172a5452a67a43a8f5d5791bb82c8288155e9090e222e98487211a15`, Bun 1.4.2, external network access false, real credentials false.

Acceptance: R-01..R-07 all PASS. Protected cases: provider never observed any canary (`canaryDetected: false`), `nonSensitivePreserved: true`, tool redaction evidence observed. Oversized case: HTTP guard blocked before the provider (0 provider requests).

### Regression tests added (per review finding)

- F-001: `tests/policies/allowlist.test.ts` (allowlist missing/empty, violation, satisfied, unverifiable, source-hint distrust)
- F-002: `tests/config/restricted.test.ts` (weakening values dropped, ALLOW failure decision rejected, invalid limits/audit dropped, valid config unaffected)
- F-003: `tests/config/custom-rules.test.ts` (custom pattern removal, ReDoS rejection, path/field/column rules effective and precedence, unknown keys rejected, key normalization)
- F-004: `tests/parsers/structured.test.ts` (nested JSON/JSONL, MCP `content[].text`, shell, malformed nested formats)
- F-005: `tests/hooks/http-lifecycle.test.ts` (fresh readable bodies, preserved identity, consistent Content-Length, streaming size limit, abort signal, shared-Response regression)
- F-006: `tests/hooks/tool-failclosed.test.ts` (error message/details coverage, all-surface replacement on BLOCK, real injected failures: circular refs and throwing getters)
- F-008: `tests/parsers/strict-table.test.ts` (quoted delimiters/newlines/escaped quotes, count mismatch, duplicate headers, invalid quotes, unnamed columns)
- F-009: recorded as backlog only ([Issue #9](https://github.com/yohi/aegis/issues/9)), no code change

### Notes

- F-007 fix rewires `poc/verify-fixtures.ts` to the product parser; the PoC runtime assets themselves were not modified.
- Production Ready remains **false**.

