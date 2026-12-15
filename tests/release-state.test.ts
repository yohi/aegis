import { expect, test } from "bun:test"
import { createHash } from "node:crypto"

const releaseStateModule: string = "../scripts/release-state.mjs"
const releaseState = await import(releaseStateModule).catch(() => ({}))

const classify = (evidence: unknown) =>
  typeof releaseState.classifyReleaseState === "function"
    ? releaseState.classifyReleaseState(evidence)
    : undefined

const actionFor = (state: string, event: string, approvedVersion = "") =>
  typeof releaseState.releaseActionFor === "function"
    ? releaseState.releaseActionFor({ state, event, approvedVersion })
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

test("T-01: uninitialized release without explicit approval is rejected", () => {
  const evidence = {
    tag: { status: "missing" },
    release: { status: "missing" },
    package: { status: "missing" },
  }
  expect(classify(evidence)?.state).toBe("NOT_INITIALIZED")
  expect(actionFor("NOT_INITIALIZED", "push")).toBe("NONE")
})

test("T-02: uninitialized release bootstraps only with the approved version", () => {
  expect(actionFor("NOT_INITIALIZED", "push", "0.1.0")).toBe("BOOTSTRAP")
  expect(actionFor("NOT_INITIALIZED", "push", "0.2.0")).toBe("NONE")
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
  expect(actionFor("NOT_INITIALIZED", "workflow_dispatch", "0.1.0")).toBe("NONE")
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

const approvedBase = "a".repeat(40)
const approvedHead = "b".repeat(40)
const approvedTree = "c".repeat(40)
const mergeSha = "d".repeat(40)
const approvedPr = { pr: 42, base: approvedBase, head: approvedHead, tree: approvedTree }
const firstPush = {
  owner: "yohi",
  repo: "aegis",
  token: "mock-read-token",
  event: "push",
  ref: "refs/heads/master",
  headSha: mergeSha,
  beforeSha: approvedBase,
  approvedVersion: "0.1.0",
  approval: JSON.stringify(approvedPr),
}

const json = (value: unknown) => new Response(JSON.stringify(value))
const mergedCommit = {
  sha: mergeSha, tree: { sha: approvedTree },
  parents: [{ sha: approvedBase }, { sha: approvedHead }],
}
const reviewedCommit = { sha: approvedHead, tree: { sha: approvedTree } }
const mergedPr = {
  number: 42, state: "closed", merged: true, merge_commit_sha: mergeSha,
  base: { ref: "master", repo: { full_name: "yohi/aegis" } },
  head: { sha: approvedHead, repo: { full_name: "yohi/aegis" } },
}

function emptyRepository404(input: string | URL | Request) {
  const url = String(input)
  if (url.endsWith("/tags?per_page=1") || url.endsWith("/releases?per_page=1")) {
    return new Response("[]")
  }
  if (url.endsWith("/git/commits/" + mergeSha)) return json(mergedCommit)
  if (url.endsWith("/git/commits/" + approvedHead)) return json(reviewedCommit)
  if (url.endsWith("/pulls/42")) return json(mergedPr)
  return new Response(null, { status: 404 })
}

test("registry 404 and empty repository inventories do not prove package absence", async () => {
  const outcome = await inspect({ ...firstPush, approval: "", fetchImpl: async (input: string | URL | Request) => emptyRepository404(input) })
  expect(outcome?.state).toBe("UNKNOWN")
  expect(actionFor(outcome?.state, "push", "0.1.0")).toBe("NONE")
})

test("Owner absence evidence is specific to the approved PR merge on master", async () => {
  const fetchImpl = async (input: string | URL | Request) => emptyRepository404(input)
  const outcome = await inspect({ ...firstPush, fetchImpl })
  expect(outcome?.state).toBe("NOT_INITIALIZED")
  expect(outcome?.reason).toBe("owner_attested_package_absence")
  expect(actionFor(outcome?.state, "push", "0.1.0")).toBe("BOOTSTRAP")
  for (const mismatch of [
    { approval: "not-json" }, { approval: "" }, { headSha: "" }, { approvedVersion: "" },
    { event: "workflow_dispatch" }, { event: "pull_request" }, { ref: "refs/heads/other" },
    { repo: "other" }, { beforeSha: approvedHead }, { headSha: approvedHead },
    { approval: JSON.stringify({ ...approvedPr, pr: 43 }) },
    { approval: JSON.stringify({ ...approvedPr, head: "e".repeat(40) }) },
    { approval: JSON.stringify({ ...approvedPr, tree: "e".repeat(40) }) },
    { approval: JSON.stringify({ ...approvedPr, base: "e".repeat(40) }) },
  ]) {
    expect((await inspect({ ...firstPush, ...mismatch, fetchImpl }))?.state).toBe("UNKNOWN")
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
    expect(actionFor(outcome?.state, "push", "0.1.0")).toBe("NONE")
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

test("bootstrap refuses squash, rebase, unexpected parents and altered merge trees", async () => {
  for (const commit of [
    { ...mergedCommit, parents: [{ sha: approvedBase }] },
    { ...mergedCommit, parents: [{ sha: approvedHead }, { sha: approvedBase }] },
    { ...mergedCommit, parents: [{ sha: approvedBase }, { sha: "e".repeat(40) }] },
    { ...mergedCommit, parents: [...mergedCommit.parents, { sha: "e".repeat(40) }] },
    { ...mergedCommit, tree: { sha: "e".repeat(40) } },
    { ...mergedCommit, sha: "e".repeat(40) },
  ]) {
    const outcome = await inspect({
      ...firstPush,
      fetchImpl: async (input: string | URL | Request) =>
        String(input).endsWith("/git/commits/" + mergeSha) ? json(commit) : emptyRepository404(input),
    })
    expect(outcome?.state).toBe("UNKNOWN")
    expect(actionFor(outcome?.state, "push", "0.1.0")).toBe("NONE")
  }
})

test("bootstrap refuses an unmerged, different or foreign pull request", async () => {
  for (const pr of [
    { ...mergedPr, merged: false },
    { ...mergedPr, state: "open" },
    { ...mergedPr, number: 43 },
    { ...mergedPr, merge_commit_sha: "e".repeat(40) },
    { ...mergedPr, base: { ...mergedPr.base, ref: "other" } },
    { ...mergedPr, base: { ...mergedPr.base, repo: { full_name: "other/aegis" } } },
    { ...mergedPr, head: { ...mergedPr.head, sha: "e".repeat(40) } },
    { ...mergedPr, head: { ...mergedPr.head, repo: { full_name: "other/aegis" } } },
  ]) {
    const outcome = await inspect({
      ...firstPush,
      fetchImpl: async (input: string | URL | Request) =>
        String(input).endsWith("/pulls/42") ? json(pr) : emptyRepository404(input),
    })
    expect(outcome?.state).toBe("UNKNOWN")
  }
})

test("bootstrap refuses inconsistent reviewed-head tree or inaccessible merge evidence", async () => {
  for (const url of ["/git/commits/" + mergeSha, "/git/commits/" + approvedHead, "/pulls/42"]) {
    for (const response of [() => new Response(null, { status: 403 }), () => new Response(null, { status: 404 }), () => json({})]) {
      const outcome = await inspect({
        ...firstPush,
        fetchImpl: async (input: string | URL | Request) =>
          String(input).endsWith(url) ? response() : emptyRepository404(input),
      })
      expect(outcome?.state).toBe("UNKNOWN")
    }
  }
  expect((await inspect({
    ...firstPush,
    fetchImpl: async (input: string | URL | Request) =>
      String(input).endsWith("/git/commits/" + approvedHead)
        ? json({ ...reviewedCommit, tree: { sha: "e".repeat(40) } })
        : emptyRepository404(input),
  }))?.state).toBe("UNKNOWN")
})

test("an initialized distribution does not require bootstrap PR approval", async () => {
  for (const event of ["push", "workflow_dispatch"]) {
    const outcome = await inspect({
      ...firstPush, event, approval: "",
      fetchImpl: async (input: string | URL | Request) => responseForInspector(String(input)),
    })
    expect(outcome?.state).toBe("INITIALIZED")
    expect(actionFor(outcome?.state, event)).toBe("RELEASE")
  }
})

test("bootstrap approval accepts exactly the four own keys in any order", async () => {
  const fetchImpl = async (input: string | URL | Request) => emptyRepository404(input)
  const reordered = { tree: approvedTree, head: approvedHead, pr: 42, base: approvedBase }
  const accepted = await inspect({ ...firstPush, approval: JSON.stringify(reordered), fetchImpl })
  expect(accepted?.state).toBe("NOT_INITIALIZED")
  expect(actionFor(accepted?.state, "push", "0.1.0")).toBe("BOOTSTRAP")

  for (const invalid of [
    { pr: 42, head: approvedHead, tree: approvedTree },
    { ...approvedPr, extra: true },
    { pr: 42, base: approvedBase, head: approvedHead, other: approvedTree },
    { pr: 42, base: approvedBase, head: approvedHead, "tree,extra": approvedTree },
    JSON.parse('{"pr":42,"base":"' + approvedBase + '","head":"' + approvedHead + '","__proto__":{"tree":"' + approvedTree + '"}}'),
    [42, approvedBase, approvedHead, approvedTree],
    null,
  ]) {
    const rejected = await inspect({ ...firstPush, approval: JSON.stringify(invalid), fetchImpl })
    expect(rejected?.state).toBe("UNKNOWN")
    expect(actionFor(rejected?.state, "push", "0.1.0")).toBe("NONE")
  }
})
