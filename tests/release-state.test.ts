import { expect, test } from "bun:test"
import { createHash } from "node:crypto"

const releaseStateModule: string = "../scripts/release-state.mjs"
const releaseState = await import(releaseStateModule).catch(() => ({}))

const classify = (evidence: unknown) =>
  typeof releaseState.classifyReleaseState === "function"
    ? releaseState.classifyReleaseState(evidence)
    : undefined

const actionFor = (state: string, event: string) =>
  typeof releaseState.releaseActionFor === "function"
    ? releaseState.releaseActionFor({ state, event })
    : undefined
const inspect = (input: unknown) =>
  typeof releaseState.inspectReleaseState === "function"
    ? releaseState.inspectReleaseState(input)
    : undefined

const artifact = new TextEncoder().encode("verified aegis artifact")
const matchingEvidence = () => ({
  tag: { status: "present", name: "v0.1.0", commit: "a".repeat(40) },
  release: {
    status: "present",
    tag_name: "v0.1.0",
    draft: false,
    prerelease: false,
    published_at: "2026-12-15T08:00:00Z",
    assets: [{ id: 17, name: "aegis.tgz", state: "uploaded", size: artifact.byteLength }],
  },
  package: {
    status: "present",
    name: "@yohi/aegis",
    version: "0.1.0",
    integrity: "sha512-" + createHash("sha512").update(artifact).digest("base64"),
    tarball: artifact,
  },
  asset: { status: "present", name: "aegis.tgz", bytes: artifact },
})

const packageTarballUrl = "https://npm.pkg.github.com/download/%40yohi/aegis/0.1.0/aegis.tgz"

function responseForInspector(url: string) {
  if (url.endsWith("/git/ref/tags/v0.1.0")) {
    return new Response(JSON.stringify({
      ref: "refs/tags/v0.1.0",
      node_id: "REF_kwDO",
      url: "https://api.github.com/repos/yohi/aegis/git/refs/tags/v0.1.0",
      object: {
        sha: "a".repeat(40),
        type: "commit",
        url: "https://api.github.com/repos/yohi/aegis/git/commits/" + "a".repeat(40),
      },
    }))
  }
  if (url.endsWith("/releases/tags/v0.1.0")) {
    return new Response(JSON.stringify({
      id: 11,
      tag_name: "v0.1.0",
      name: "Aegis v0.1.0",
      draft: false,
      prerelease: false,
      published_at: "2026-12-15T08:00:00Z",
      assets: [{
        id: 17,
        name: "aegis.tgz",
        state: "uploaded",
        size: artifact.byteLength,
        digest: "sha256:" + createHash("sha256").update(artifact).digest("hex"),
        browser_download_url: "https://github.com/yohi/aegis/releases/download/v0.1.0/aegis.tgz",
      }],
    }))
  }
  if (url === "https://npm.pkg.github.com/%40yohi%2Faegis") {
    return new Response(JSON.stringify({
      _id: "@yohi/aegis",
      name: "@yohi/aegis",
      "dist-tags": { latest: "0.1.0" },
      versions: {
        "0.1.0": {
          name: "@yohi/aegis",
          version: "0.1.0",
          dist: {
            tarball: packageTarballUrl,
            integrity: "sha512-" + createHash("sha512").update(artifact).digest("base64"),
            shasum: createHash("sha1").update(artifact).digest("hex"),
          },
        },
      },
    }))
  }
  if (url.endsWith("/releases/assets/17") || url === packageTarballUrl) {
    return new Response(artifact, { headers: { "content-type": "application/octet-stream" } })
  }
  return new Response(null, { status: 404 })
}

test("T-01: unknown evidence never authorizes a bootstrap", () => {
  expect(actionFor("UNKNOWN", "push")).toBe("NONE")
})

test("T-02: verified initial absence authorizes bootstrap only on a push", () => {
  expect(actionFor("NOT_INITIALIZED", "push")).toBe("BOOTSTRAP")
  expect(actionFor("NOT_INITIALIZED", "pull_request")).toBe("NONE")
  expect(actionFor("NOT_INITIALIZED", "workflow_dispatch")).toBe("NONE")
})

test("T-03: a tag without the published release is partial", () => {
  expect(classify({
    tag: { status: "present", commit: "a".repeat(40) },
    release: { status: "missing" },
    package: { status: "missing" },
  })?.state).toBe("PARTIAL")
})

test("T-04: a tag and release without the package are partial", () => {
  const evidence = matchingEvidence()
  expect(classify({
    ...evidence,
    release: { ...evidence.release, assets: [] },
    package: { status: "missing" },
    asset: { status: "missing" },
  })?.state).toBe("PARTIAL")
})

test("T-05: a missing package version is partial", () => {
  const evidence = matchingEvidence()
  expect(classify({
    ...evidence,
    package: { status: "missing" },
  })?.state).toBe("PARTIAL")
})

test("T-06: a missing release asset is partial", () => {
  const evidence = matchingEvidence()
  expect(classify({
    ...evidence,
    release: { ...evidence.release, assets: [] },
    asset: { status: "missing" },
  })?.state).toBe("PARTIAL")
})

test("T-07: mismatched package and asset bytes are partial", () => {
  const evidence = matchingEvidence()
  expect(classify({
    ...evidence,
    asset: { status: "present", name: "aegis.tgz", bytes: new TextEncoder().encode("different artifact") },
  })?.state).toBe("PARTIAL")
})

test("T-07: mismatched release tag or package identity is partial", () => {
  const evidence = matchingEvidence()
  expect(classify({
    ...evidence,
    release: { ...evidence.release, tag_name: "v0.2.0" },
  })?.state).toBe("PARTIAL")
  expect(classify({
    ...evidence,
    package: { ...evidence.package, name: "@yohi/other" },
  })?.state).toBe("PARTIAL")
})

test("T-07: a missing tag commit identity is not verified", () => {
  const evidence = matchingEvidence()
  expect(classify({
    ...evidence,
    tag: { status: "present", name: "v0.1.0" },
  })?.state).toBe("PARTIAL")
})

test("T-08: matching published initial distribution is initialized", () => {
  expect(classify(matchingEvidence())?.state).toBe("INITIALIZED")
  expect(actionFor("INITIALIZED", "push")).toBe("RELEASE")
})

test("T-09: API or permission failures are unknown, not missing", () => {
  expect(classify({
    tag: { status: "error", statusCode: 403 },
    release: { status: "missing" },
    package: { status: "missing" },
  })?.state).toBe("UNKNOWN")
  expect(classify({
    tag: { status: "missing" },
    release: { status: "missing" },
    package: { status: "error", statusCode: 401 },
  })?.state).toBe("UNKNOWN")
})

test("T-10: an unpublished or prerelease GitHub Release is partial", () => {
  const evidence = matchingEvidence()
  expect(classify({
    ...evidence,
    release: { ...evidence.release, published_at: null },
  })?.state).toBe("PARTIAL")
  expect(classify({
    ...evidence,
    release: { ...evidence.release, draft: true },
  })?.state).toBe("PARTIAL")
  expect(classify({
    ...evidence,
    release: { ...evidence.release, prerelease: true },
  })?.state).toBe("PARTIAL")
})

test("T-11: manual dispatch cannot mutate release state before initialization", () => {
  expect(actionFor("NOT_INITIALIZED", "workflow_dispatch")).toBe("NONE")
  expect(actionFor("PARTIAL", "workflow_dispatch")).toBe("NONE")
  expect(actionFor("UNKNOWN", "workflow_dispatch")).toBe("NONE")
  expect(actionFor("INITIALIZED", "workflow_dispatch")).toBe("RELEASE")
})

test("T-12: partial and unknown states block release actions", () => {
  for (const state of ["PARTIAL", "UNKNOWN"]) {
    expect(actionFor(state, "push")).toBe("NONE")
  }
})

test("T-13: an initialized baseline permits later version release processing", () => {
  expect(actionFor("INITIALIZED", "push")).toBe("RELEASE")
})

test("T-09: the live inspector treats API permission errors as unknown", async () => {
  const outcome = await inspect({
    owner: "yohi",
    repo: "aegis",
    token: "mock-read-token",
    fetchImpl: async () => new Response(null, { status: 403 }),
  })
  expect(outcome?.state).toBe("UNKNOWN")
})

test("T-01: all authenticated 404 responses are ambiguous, not proof of absence", async () => {
  const outcome = await inspect({
    owner: "yohi",
    repo: "aegis",
    token: "mock-read-token",
    fetchImpl: async () => new Response(null, { status: 404 }),
  })
  expect(outcome?.state).toBe("UNKNOWN")
})

test("T-08: the live inspector verifies the matching release, tag, package, and asset", async () => {
  const outcome = await inspect({
    owner: "yohi",
    repo: "aegis",
    token: "mock-read-token",
    fetchImpl: async (input: string | URL | Request) => responseForInspector(String(input)),
  })
  expect(outcome?.state).toBe("INITIALIZED")
  expect(outcome?.reason).toBe("baseline_distribution_verified")
})

test("T-09: malformed successful API responses are unknown", async () => {
  const outcome = await inspect({
    owner: "yohi",
    repo: "aegis",
    token: "mock-read-token",
    fetchImpl: async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith("/git/ref/tags/v0.1.0")) return responseForInspector(url)
      if (url.endsWith("/releases/tags/v0.1.0")) return responseForInspector(url)
      return new Response(JSON.stringify({ name: "@yohi/aegis" }))
    },
  })
  expect(outcome?.state).toBe("UNKNOWN")
})

test("T-09: a package endpoint returning a different package is not treated as absent", async () => {
  const outcome = await inspect({
    owner: "yohi",
    repo: "aegis",
    token: "mock-read-token",
    fetchImpl: async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith("/git/ref/tags/v0.1.0")) return responseForInspector(url)
      if (url.endsWith("/releases/tags/v0.1.0")) return responseForInspector(url)
      return new Response(JSON.stringify({ name: "@yohi/other", versions: {} }))
    },
  })
  expect(outcome?.state).toBe("UNKNOWN")
})

const approvedBase = "afbd48b94fe23f2bc23411712d2152dd7c247806"
const firstPush = {
  owner: "yohi",
  repo: "aegis",
  token: "mock-read-token",
  event: "push",
  ref: "refs/heads/master",
  headSha: "d".repeat(40),
  beforeSha: approvedBase,
}

function emptyRepository404(input: string | URL | Request) {
  const url = String(input)
  if (url.endsWith("/tags?per_page=1") || url.endsWith("/releases?per_page=1")) {
    return new Response("[]")
  }
  return new Response(null, { status: 404 })
}

test("registry 404 and empty repository inventories do not prove package absence", async () => {
  const outcome = await inspect({ ...firstPush, beforeSha: "", fetchImpl: async (input: string | URL | Request) => emptyRepository404(input) })
  expect(outcome?.state).toBe("UNKNOWN")
  expect(actionFor(outcome?.state, "push")).toBe("NONE")
})

test("Owner absence evidence is valid only on the first approved master push", async () => {
  const fetchImpl = async (input: string | URL | Request) => emptyRepository404(input)
  const outcome = await inspect({ ...firstPush, fetchImpl })
  expect(outcome?.state).toBe("NOT_INITIALIZED")
  expect(outcome?.reason).toBe("owner_attested_package_absence")
  expect(actionFor(outcome?.state, "push")).toBe("BOOTSTRAP")
  for (const mismatch of [
    { beforeSha: "" }, { beforeSha: "e".repeat(40) }, { beforeSha: firstPush.headSha },
    { headSha: "" }, { headSha: "0".repeat(40) }, { headSha: approvedBase },
    { event: "workflow_dispatch" }, { event: "pull_request" }, { ref: "refs/heads/other" },
    { owner: "other" }, { repo: "other" },
  ]) {
    const rejected = await inspect({ ...firstPush, ...mismatch, fetchImpl })
    expect(rejected?.state).toBe("UNKNOWN")
    expect(actionFor(rejected?.state, "push")).toBe("NONE")
  }
})

test("Owner absence evidence cannot override an inaccessible or nonempty repository inventory", async () => {
  for (const response of [
    () => new Response(null, { status: 403 }),
    () => new Response(null, { status: 404 }),
    () => new Response(JSON.stringify([{ name: "v0.2.0" }])),
    () => new Response("{}"),
  ]) {
    const outcome = await inspect({
      ...firstPush,
      fetchImpl: async (input: string | URL | Request) =>
        String(input).endsWith("/tags?per_page=1") ? response() : emptyRepository404(input),
    })
    expect(outcome?.state).toBe("UNKNOWN")
  }
})

test("Owner absence evidence cannot override registry authorization or service failures", async () => {
  for (const status of [401, 403, 429, 500]) {
    const outcome = await inspect({
      ...firstPush,
      fetchImpl: async (input: string | URL | Request) =>
        String(input).startsWith("https://npm.pkg.github.com/") ? new Response(null, { status }) : emptyRepository404(input),
    })
    expect(outcome?.state).toBe("UNKNOWN")
  }
})

test("Owner absence evidence cannot override an existing tag, release or package", async () => {
  for (const existing of ["/git/ref/tags/v0.1.0", "/releases/tags/v0.1.0", "https://npm.pkg.github.com/%40yohi%2Faegis"]) {
    const outcome = await inspect({
      ...firstPush,
      fetchImpl: async (input: string | URL | Request) =>
        String(input).endsWith(existing) ? responseForInspector(String(input)) : emptyRepository404(input),
    })
    expect(["PARTIAL", "UNKNOWN"]).toContain(outcome?.state)
    expect(actionFor(outcome?.state, "push")).toBe("NONE")
  }
  const otherVersion = await inspect({
    ...firstPush,
    fetchImpl: async (input: string | URL | Request) =>
      String(input).startsWith("https://npm.pkg.github.com/")
        ? new Response(JSON.stringify({ name: "@yohi/aegis", versions: { "0.2.0": {} } }))
        : emptyRepository404(input),
  })
  expect(otherVersion?.state).toBe("UNKNOWN")
})

test("a 404 for previously identified asset or tarball is ambiguous", async () => {
  for (const missingUrl of ["/releases/assets/17", packageTarballUrl]) {
    const outcome = await inspect({
      ...firstPush,
      fetchImpl: async (input: string | URL | Request) =>
        String(input).endsWith(missingUrl) ? new Response(null, { status: 404 }) : responseForInspector(String(input)),
    })
    expect(outcome?.state).toBe("UNKNOWN")
  }
})

test("an initialized distribution does not require initial-push evidence", async () => {
  for (const event of ["push", "workflow_dispatch"]) {
    const outcome = await inspect({
      ...firstPush, event, beforeSha: "",
      fetchImpl: async (input: string | URL | Request) => responseForInspector(String(input)),
    })
    expect(outcome?.state).toBe("INITIALIZED")
    expect(actionFor(outcome?.state, event)).toBe("RELEASE")
  }
})
