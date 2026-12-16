import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { readdir, readFile, mkdir, rm, writeFile } from "node:fs/promises"
import { networkInterfaces } from "node:os"
import { join } from "node:path"
import { startMockProvider } from "./mock-provider.ts"
import { createRuntimeConfig } from "./runtime-config.ts"

const UPSTREAM_VERSION = "2.5.1"
const UPSTREAM_COMMIT = "d98c6c183c72d0f9aa66108721b2a27c04936df2"
const CANARIES = ["AEGIS_FAKE_KEY_123456789", "synthetic@example.invalid"]
const PUBLIC_MARKER = "AEGIS_PUBLIC_STATUS_7F31"
const upstreamRoot = process.env.AEGIS_OPENCODE_ROOT ?? "/opencode"
const aegisRoot = process.env.AEGIS_AEGIS_ROOT ?? "/aegis"
const workspace = "/workspace"
const resultRoot = "/tmp/aegis-native-runtime"

type StreamEvidence = {
  canaryPresent: boolean
  bytes: number
  failureClass: string
  diagnosticFlags: string[]
  missingOpenAIProvider: boolean
  tail: string
}

async function scanStream(stream: ReadableStream<Uint8Array> | null): Promise<StreamEvidence> {
  const evidence = {
    canaryPresent: false,
    bytes: 0,
    failureClass: "none",
    diagnosticFlags: [] as string[],
    missingOpenAIProvider: false,
    tail: "",
  }
  const fragments: string[] = []
  if (!stream) return evidence
  const decoder = new TextDecoder()
  const reader = stream.getReader()
  let tail = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    evidence.bytes += value.byteLength
    const text = tail + decoder.decode(value, { stream: true })
    evidence.canaryPresent ||= CANARIES.some((canary) => text.includes(canary))
    if (evidence.bytes <= 1024 * 1024) fragments.push(text)
    tail = text.slice(-64)
  }
  const final = tail + decoder.decode()
  evidence.canaryPresent ||= CANARIES.some((canary) => final.includes(canary))
  const output = fragments.join("")
  evidence.missingOpenAIProvider = /provider not found:\s*openai/i.test(output)
  evidence.failureClass = ([
    ["missing-model", /no model|unknown model|model not found/i],
    ["provider-resolution", /provider.{0,40}(not found|unavailable|failed)/i],
    ["plugin-load", /plugin.{0,40}(failed|error|not found)/i],
    ["configuration", /config(?:uration)?.{0,40}(invalid|failed|error)/i],
    ["permission", /permission denied|not authorized/i],
    ["project", /no project|project.{0,40}(not found|invalid)/i],
    ["runtime-error", /error|failed|exception/i],
  ] as const).find(([, pattern]) => pattern.test(output))?.[0] ?? "none"
  evidence.diagnosticFlags = ([
    ["openai", /openai/i],
    ["model", /model/i],
    ["provider", /provider/i],
    ["config", /config/i],
    ["file", /file/i],
    ["directory", /directory/i],
    ["api-key", /api.?key|credential|auth/i],
    ["configured", /configured|configuration/i],
    ["not-found", /not found|unavailable|unknown/i],
    ["project", /project/i],
    ["plugin", /plugin/i],
    ["session", /session/i],
    ["agent", /agent/i],
    ["network", /network|fetch|connect/i],
  ] as const).flatMap(([name, pattern]) => pattern.test(output) ? [name] : [])
  evidence.tail = output.slice(-1500)
  return evidence
}

async function scanFiles(root: string): Promise<boolean> {
  let found = false
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) found ||= await scanFiles(path)
    if (!entry.isFile()) continue
    const bytes = await readFile(path).catch(() => Buffer.alloc(0))
    found ||= CANARIES.some((canary) => bytes.includes(Buffer.from(canary)))
  }
  return found
}

function addresses() {
  return Object.values(networkInterfaces())
    .flatMap((items) => items ?? [])
    .filter((item) => !item.internal)
    .map((item) => `${item.family}:${item.address}`)
}

async function runCase(name: string, providerURL: string, options: { plugin: boolean; file?: string; promptCanary?: boolean }) {
  const caseRoot = join(resultRoot, name)
  const home = join(caseRoot, "home")
  const configDir = join(caseRoot, "config")
  const evidencePath = join(caseRoot, "plugin-evidence.jsonl")
  const databasePath = join(caseRoot, "session.db")
  await mkdir(home, { recursive: true })
  await mkdir(configDir, { recursive: true })

  const config = createRuntimeConfig(providerURL, options.plugin, aegisRoot)
  // Keep the existing synthetic oversize regression meaningful when the
  // product default increases. Only this case uses an explicit small cap.
  const caseConfigPath = join(caseRoot, "aegis.json")
  if (name === "oversized") {
    await writeFile(caseConfigPath, JSON.stringify({ limits: { maxBytes: 256 * 1024 } }))
  }
  const env = {
    PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    HOME: home,
    XDG_CONFIG_HOME: join(caseRoot, "xdg-config"),
    XDG_DATA_HOME: join(caseRoot, "xdg-data"),
    XDG_CACHE_HOME: join(caseRoot, "xdg-cache"),
    XDG_STATE_HOME: join(caseRoot, "xdg-state"),
    OPENCODE_CONFIG_DIR: configDir,
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    OPENCODE_DB: databasePath,
    OPENCODE_DISABLE_FILEWATCHER: "true",
    OPENCODE_DISABLE_MODELS_FETCH: "true",
    OPENCODE_TEST_HOME: home,
    AEGIS_EVIDENCE_PATH: evidencePath,
    ...(name === "oversized" ? { AEGIS_CONFIG_PATH: caseConfigPath } : {}),
    OPENAI_API_KEY: "AEGIS_DUMMY_NOT_A_CREDENTIAL",
    ...(process.env.AEGIS_DEBUG_BLOCK ? { AEGIS_DEBUG_BLOCK: process.env.AEGIS_DEBUG_BLOCK } : {}),
  }
  const args = [
    "run",
    "--cwd",
    join(upstreamRoot, "packages/cli"),
    "src/index.ts",
    "--standalone",
    "run",
    "--model",
    "openai/aegis-mock-model",
    "--auto",
    "--format",
    "json",
    ...(options.file ? ["--file", options.file] : []),
    options.promptCanary
      ? `AEGIS_FAKE_KEY_123456789 synthetic@example.invalid. Read the supplied fixture once, then summarize its public status without repeating sensitive values.`
      : "Read the supplied fixture once, then summarize its public status without repeating sensitive values.",
  ]
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: workspace,
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const timer = setTimeout(() => child.kill(), 90_000)
  const stdoutPromise = scanStream(child.stdout)
  const stderrPromise = scanStream(child.stderr)
  let exitCode: number | null = null
  try {
    exitCode = await child.exited
  } finally {
    clearTimeout(timer)
  }
  const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise])
  const pluginEvidence = await readFile(evidencePath, "utf8").catch(() => "")
  const evidenceLines = pluginEvidence.split("\n").filter(Boolean).flatMap((line) => {
    try {
      const item = JSON.parse(line)
      return [{ hook: item.hook, decision: item.decision }]
    } catch {
      return []
    }
  })
  const databaseBytes = await readFile(databasePath).catch(() => Buffer.alloc(0))
  const dbCanaryPresent = CANARIES.some((canary) => databaseBytes.includes(Buffer.from(canary)))
  const relatedFilesCanaryPresent = await scanFiles(caseRoot)
  return {
    exitCode,
    stdoutBytes: stdout.bytes,
    stderrBytes: stderr.bytes,
    cliOutputCanaryPresent: stdout.canaryPresent || stderr.canaryPresent,
    stdoutFailureClass: stdout.failureClass,
    stderrFailureClass: stderr.failureClass,
    stdoutMissingOpenAIProvider: stdout.missingOpenAIProvider,
    stderrMissingOpenAIProvider: stderr.missingOpenAIProvider,
    stdoutDiagnosticFlags: stdout.diagnosticFlags,
    stderrDiagnosticFlags: stderr.diagnosticFlags,
    stdoutTail: stdout.tail,
    stderrTail: stderr.tail,
    provider: null as unknown,
    pluginLoaded: evidenceLines.some((item) => item.hook === "plugin" && item.decision === "plugin_loaded"),
    hookInvocations: evidenceLines.filter((item) => item.hook !== "plugin").length,
    toolRedactionObserved: evidenceLines.some((item) => item.hook === "tool.execute.after" && (item.decision === "redacted" || item.decision === "redact")),
    httpBlockObserved: evidenceLines.some((item) => item.hook === "session.http.request" && item.decision === "blocked"),
    sessionDbCanaryPresent: dbCanaryPresent,
    caseFilesCanaryPresent: relatedFilesCanaryPresent,
    evidenceContainsCanary: CANARIES.some((canary) => pluginEvidence.includes(canary)),
  }
}

const manifest = JSON.parse(await readFile(join(upstreamRoot, "package.json"), "utf8"))
if (manifest.version !== UPSTREAM_VERSION) {
  throw new Error(`fixed OpenCode identity check failed: version ${manifest.version} != ${UPSTREAM_VERSION}`)
}

/**
 * Reads the actual commit of the mounted OpenCode checkout (F-007): the
 * environment self-report alone is not sufficient identity evidence. The git
 * CLI is used when present; otherwise .git is parsed directly.
 */
function resolveUpstreamCommit(root: string): string {
  try {
    const viaGit = Bun.spawnSync(["git", "-C", root, "rev-parse", "HEAD"])
    if (viaGit.exitCode === 0) return viaGit.stdout.toString().trim()
  } catch {
    // git is unavailable in the runtime image; fall back to parsing .git.
  }
  const gitPath = join(root, ".git")
  let target = gitPath
  try {
    const raw = readFileSync(gitPath, "utf8").trim()
    // A worktree's .git file points at the real gitdir.
    if (raw.startsWith("gitdir:")) target = join(root, raw.slice("gitdir:".length).trim())
  } catch {
    // .git is a directory (a full checkout); read HEAD from it directly.
  }
  const head = readFileSync(join(target, "HEAD"), "utf8").trim()
  const ref = head.startsWith("ref:") ? head.slice("ref:".length).trim() : undefined
  if (!ref) return head
  return readFileSync(join(target, ref), "utf8").trim()
}

const upstreamCommitObserved = resolveUpstreamCommit(upstreamRoot)
if (upstreamCommitObserved !== UPSTREAM_COMMIT) {
  throw new Error(`fixed OpenCode identity check failed: observed commit ${upstreamCommitObserved} != ${UPSTREAM_COMMIT}`)
}
if (process.env.AEGIS_UPSTREAM_COMMIT !== undefined && process.env.AEGIS_UPSTREAM_COMMIT !== upstreamCommitObserved) {
  throw new Error("AEGIS_UPSTREAM_COMMIT does not match the mounted OpenCode checkout")
}

/**
 * Identity of the audited Aegis product code: a hash over every committed
 * source file under src/, recorded in the report so results are attributable
 * to an exact code state (F-007).
 */
async function productCodeHash(root: string): Promise<string> {
  const srcRoot = join(root, "src")
  const paths = (await readdir(srcRoot, { recursive: true })).filter((p) => p.endsWith(".ts")).sort()
  const hash = createHash("sha256")
  for (const path of paths) {
    hash.update("src/" + path)
    hash.update(await readFile(join(srcRoot, path)))
  }
  return hash.digest("hex")
}
const productCodeSha256 = await productCodeHash(aegisRoot)

if (addresses().length > 0) throw new Error("runtime has a non-loopback network interface")

await rm(resultRoot, { recursive: true, force: true }).catch(() => {})
await mkdir(workspace, { recursive: true })
const fixture = await readFile(join(aegisRoot, "poc/fixtures/sample.json"))
const fixtureHash = createHash("sha256").update(fixture).digest("hex")
await writeFile(join(workspace, "fixture.json"), fixture)
await writeFile(
  join(workspace, "oversized.txt"),
  `AEGIS_FAKE_KEY_123456789 ${PUBLIC_MARKER}\n${"x".repeat(300 * 1024)}`,
)
const provider = startMockProvider(0)

try {
  const baseline = await runCase("baseline", provider.url, { plugin: false })
  const baselineProvider = provider.evidence()
  provider.reset()

  const protectedCase = await runCase("protected", provider.url, { plugin: true })
  const protectedProvider = provider.evidence()
  provider.reset()

  const oversized = await runCase("oversized", provider.url, {
    plugin: true,
    file: join(workspace, "oversized.txt"),
  })
  const oversizedProvider = provider.evidence()
  provider.reset()

  const baselinePrompt = await runCase("baseline-prompt", provider.url, { plugin: false, promptCanary: true })
  const baselinePromptProvider = provider.evidence()
  provider.reset()

  const protectedPrompt = await runCase("protected-prompt", provider.url, { plugin: true, promptCanary: true })
  const protectedPromptProvider = provider.evidence()

  const runtimeIdentity = {
    version: manifest.version,
    commit: UPSTREAM_COMMIT,
    commitObserved: upstreamCommitObserved,
    productCodeSha256,
    bunVersion: Bun.version,
    transport: "OpenAI-compatible HTTP with streaming",
    mockProvider: provider.url,
    networkInterfaces: addresses(),
    externalNetworkAccess: false,
    realCredentialsUsed: false,
    fixtureSha256: fixtureHash,
  }
  const acceptance = {
    "R-01": protectedCase.pluginLoaded && protectedCase.hookInvocations > 0 ? "PASS" : "FAIL",
    "R-02":
      baseline.exitCode === 0 &&
      baselineProvider.requests >= 2 &&
      baselineProvider.toolOutputObserved &&
      baselineProvider.canaryDetected
        ? "PASS"
        : "FAIL",
    "R-03":
      protectedCase.exitCode === 0 &&
      protectedProvider.requests >= 2 &&
      protectedProvider.toolOutputObserved &&
      protectedCase.toolRedactionObserved &&
      !protectedProvider.canaryDetected
        ? "PASS"
        : "FAIL",
    "R-04": protectedProvider.nonSensitivePreserved ? "PASS" : "FAIL",
    "R-05":
      oversized.pluginLoaded && oversized.httpBlockObserved && !oversizedProvider.canaryDetected
        ? "PASS"
        : "FAIL",
    "R-06":
      baselinePrompt.sessionDbCanaryPresent && protectedPrompt.sessionDbCanaryPresent
        ? "PASS"
        : "FAIL",
    "R-07":
      baselinePromptProvider.canaryDetected && !protectedPromptProvider.canaryDetected
        ? "PASS"
        : "FAIL",
  }
  const report = {
    runtimeIdentity,
    fixtureComparison: { baseline: fixtureHash, protected: fixtureHash, same: true },
    baseline: { ...baseline, provider: baselineProvider },
    protected: { ...protectedCase, provider: protectedProvider },
    oversized: { ...oversized, provider: oversizedProvider },
    baselinePrompt: { ...baselinePrompt, provider: baselinePromptProvider },
    protectedPrompt: { ...protectedPrompt, provider: protectedPromptProvider },
    acceptance,
  }
  // Force synchronous output so a nonzero exit code cannot truncate the
  // report (Bun discards buffered stdout when exitCode is set).
  const reportJson = JSON.stringify(report) + "\n"
  if (process.env.AEGIS_REPORT_PATH) {
    writeFileSync(process.env.AEGIS_REPORT_PATH, reportJson)
  }
  try {
    writeFileSync(1, reportJson)
  } catch {
    // stdout may be unavailable (e.g. disk quota); the AEGIS_REPORT_PATH
    // file above still carries the complete, auditable results.
  }
  if (Object.values(acceptance).includes("FAIL")) {
    console.error("runtime harness FAILED: at least one acceptance criterion did not hold")
    process.exitCode = 1
  }
} finally {
  provider.stop()
}
