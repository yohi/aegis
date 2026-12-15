import { appendFile } from "node:fs/promises";
import { createHash, timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const INITIAL_TAG = "v0.1.0";
const PACKAGE_NAME = "@yohi/aegis";
const PACKAGE_VERSION = "0.1.0";
const ASSET_NAME = "aegis.tgz";
const GITHUB_API = "https://api.github.com";
const GITHUB_PACKAGES = "https://npm.pkg.github.com";

const missing = (name) => ({ status: "missing", name });
const failed = (name, statusCode) => ({ status: "error", name, statusCode });
const hasStatus = (item, status) => item && item.status === status;

function result(state, reason, missingEvidence = []) {
  return { state, reason, missing: missingEvidence };
}

function hasSha512Integrity(integrity, bytes) {
  if (typeof integrity !== "string" || !(bytes instanceof Uint8Array)) return false;

  const expected = createHash("sha512").update(bytes).digest();
  return integrity.split(/\s+/).some((entry) => {
    const match = /^sha512-([A-Za-z0-9+/]+={0,2})$/.exec(entry);
    if (!match) return false;
    const actual = Buffer.from(match[1], "base64");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}

function sameBytes(left, right) {
  if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array) || left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}

/**
 * Classifies evidence for the one-time baseline distribution. Evidence fields
 * are the results of read-only lookups; no network access occurs here.
 */
export function classifyReleaseState(evidence) {
  if (!evidence || typeof evidence !== "object") {
    return result("UNKNOWN", "evidence_invalid", ["baseline_distribution"]);
  }

  const required = ["tag", "release", "package"];
  const failedEvidence = required
    .map((key) => evidence[key])
    .filter((item) => hasStatus(item, "error"));
  if (failedEvidence.length > 0) {
    return result(
      "UNKNOWN",
      "evidence_query_failed",
      failedEvidence.map((item) => `${item.name ?? "baseline_evidence"}:http_${item.statusCode ?? "unknown"}`),
    );
  }

  if (required.some((key) => !hasStatus(evidence[key], "present") && !hasStatus(evidence[key], "missing"))) {
    return result("UNKNOWN", "evidence_invalid", ["baseline_distribution"]);
  }

  if (required.every((key) => hasStatus(evidence[key], "missing"))) {
    return result("NOT_INITIALIZED", "baseline_distribution_absent", [
      "tag:v0.1.0",
      "release:v0.1.0",
      "package:@yohi/aegis@0.1.0",
    ]);
  }

  const missingEvidence = required
    .filter((key) => hasStatus(evidence[key], "missing"))
    .map((key) => evidence[key].name);
  if (missingEvidence.length > 0) {
    return result("PARTIAL", "distribution_evidence_incomplete", missingEvidence);
  }

  const { tag, release, package: publishedPackage, asset } = evidence;
  if (hasStatus(asset, "error")) {
    return result("UNKNOWN", "evidence_query_failed", [
      `${asset.name ?? "asset:aegis.tgz"}:http_${asset.statusCode ?? "unknown"}`,
    ]);
  }
  const assetMetadata = Array.isArray(release.assets)
    ? release.assets.filter((item) => item?.name === ASSET_NAME)
    : [];
  const hasValidAssetMetadata =
    assetMetadata.length === 1 &&
    Number.isSafeInteger(assetMetadata[0].id) &&
    assetMetadata[0].id > 0 &&
    assetMetadata[0].state === "uploaded" &&
    Number.isSafeInteger(assetMetadata[0].size) &&
    assetMetadata[0].size > 0;

  const assetEvidenceMissing = [];
  if (!hasStatus(asset, "present")) assetEvidenceMissing.push("asset:aegis.tgz");
  if (!hasValidAssetMetadata) assetEvidenceMissing.push("release_asset_metadata:aegis.tgz");
  if (assetEvidenceMissing.length > 0) {
    return result("PARTIAL", "distribution_evidence_incomplete", assetEvidenceMissing);
  }

  if (typeof tag.commit !== "string" || !/^[a-f0-9]{40}$/.test(tag.commit)) {
    return result("PARTIAL", "release_identity_mismatch", ["tag_commit:v0.1.0"]);
  }

  const bytesMatch =
    asset.name === ASSET_NAME &&
    asset.bytes instanceof Uint8Array &&
    asset.bytes.byteLength === assetMetadata[0].size &&
    sameBytes(publishedPackage.tarball, asset.bytes);
  const integrityMatches =
    hasSha512Integrity(publishedPackage.integrity, publishedPackage.tarball) &&
    hasSha512Integrity(publishedPackage.integrity, asset.bytes);
  const sha256Matches =
    assetMetadata[0].digest === undefined ||
    assetMetadata[0].digest === null ||
    assetMetadata[0].digest ===
      `sha256:${createHash("sha256").update(asset.bytes).digest("hex")}`;

  if (
    tag.name !== INITIAL_TAG ||
    release.tag_name !== INITIAL_TAG ||
    release.draft !== false ||
    release.prerelease !== false ||
    typeof release.published_at !== "string" ||
    !Number.isFinite(Date.parse(release.published_at)) ||
    publishedPackage.name !== PACKAGE_NAME ||
    publishedPackage.version !== PACKAGE_VERSION ||
    !bytesMatch ||
    !integrityMatches ||
    !sha256Matches
  ) {
    return result("PARTIAL", "release_identity_mismatch", ["tag_release_package_asset_identity"]);
  }

  return result("INITIALIZED", "baseline_distribution_verified");
}

/** Returns the only allowed mutation class for one release event. */
export function releaseActionFor({ state, event, approvedVersion = "" }) {
  if (event === "workflow_dispatch") {
    return state === "INITIALIZED" ? "RELEASE" : "NONE";
  }
  if (event !== "push") return "NONE";
  if (state === "INITIALIZED") return "RELEASE";
  if (state === "NOT_INITIALIZED" && approvedVersion === PACKAGE_VERSION) {
    return "BOOTSTRAP";
  }
  return "NONE";
}

async function readResponse(fetchImpl, url, token, accept, bodyType = "json") {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: {
        Accept: accept,
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "follow",
    });
  } catch {
    return { status: "error", statusCode: "network" };
  }

  if (response.status === 404) return { status: "not_found", statusCode: 404 };
  if (!response.ok) return { status: "error", statusCode: response.status };

  try {
    const body = bodyType === "bytes"
      ? new Uint8Array(await response.arrayBuffer())
      : await response.json();
    return { status: "present", body };
  } catch {
    return { status: "error", statusCode: "invalid_response" };
  }
}

async function resolveTagCommit(fetchImpl, repository, token, reference) {
  if (reference?.ref !== `refs/tags/${INITIAL_TAG}`) {
    return { status: "error", name: "tag:v0.1.0", statusCode: "invalid_response" };
  }
  let object = reference.object;
  for (let depth = 0; depth < 4; depth += 1) {
    if (!object || typeof object.sha !== "string") {
      return { status: "error", name: "tag:v0.1.0", statusCode: "invalid_response" };
    }
    if (object.type === "commit") {
      return { status: "present", name: INITIAL_TAG, commit: object.sha };
    }
    if (object.type !== "tag") {
      return { status: "error", name: "tag:v0.1.0", statusCode: "invalid_response" };
    }
    const tagged = await readResponse(
      fetchImpl,
      `${GITHUB_API}/repos/${repository}/git/tags/${encodeURIComponent(object.sha)}`,
      token,
      "application/vnd.github+json",
    );
    if (tagged.status !== "present") {
      return failed("tag:v0.1.0", tagged.statusCode ?? 404);
    }
    object = tagged.body?.object;
  }
  return { status: "error", name: "tag:v0.1.0", statusCode: "tag_depth" };
}

function getJsonEvidence(response, name) {
  if (response.status !== "present" || !response.body || typeof response.body !== "object") {
    return failed(name, response.statusCode ?? "invalid_response");
  }
  return { status: "present", name, ...response.body };
}

// A direct 404 is ambiguous. For repository resources, require a successful
// empty inventory from the same repository before accepting absence.
async function repositoryEvidence(fetchImpl, token, response, name, inventoryUrl) {
  if (response.status !== "not_found") return getJsonEvidence(response, name);
  const inventory = await readResponse(fetchImpl, inventoryUrl, token, "application/vnd.github+json");
  if (inventory.status !== "present") return failed(name, inventory.statusCode ?? "inventory_unavailable");
  if (!Array.isArray(inventory.body)) return failed(name, "invalid_inventory");
  return inventory.body.length === 0 ? missing(name) : failed(name, "inventory_not_empty");
}

// A repository-scoped token cannot prove namespace absence. The Owner's
// assertion is bound to one reviewed PR and its exact merge result, not to
// an unpredictable future merge SHA or to a mutable branch name.
const isSha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);

function parseBootstrapApproval(value) {
  if (typeof value !== "string" || value.length > 512) return null;
  try {
    const a = JSON.parse(value);
    if (!a || typeof a !== "object" || Array.isArray(a) ||
        Object.keys(a).length !== 4 ||
        !["base", "head", "pr", "tree"].every((key) => Object.hasOwn(a, key)) ||
        !Number.isSafeInteger(a.pr) || a.pr <= 0 ||
        !isSha(a.base) || !isSha(a.head) || !isSha(a.tree) || a.base === a.head) return null;
    return a;
  } catch {
    return null;
  }
}

async function hasOwnerAbsenceEvidence({
  owner, repo, token, fetchImpl, event, ref, headSha, beforeSha,
  approvedVersion, approval,
}) {
  const a = parseBootstrapApproval(approval);
  if (owner !== "yohi" || repo !== "aegis" ||
      event !== "push" || ref !== "refs/heads/master" ||
      approvedVersion !== PACKAGE_VERSION || !isSha(headSha) ||
      !a || beforeSha !== a.base || headSha === a.head || headSha === a.base) return false;

  const api = `${GITHUB_API}/repos/${owner}/${repo}`;
  const get = (path) => readResponse(fetchImpl, api + path, token, "application/vnd.github+json");
  const [mergeResult, headResult, prResult] = await Promise.all([
    get(`/git/commits/${headSha}`),
    get(`/git/commits/${a.head}`),
    get(`/pulls/${a.pr}`),
  ]);
  if ([mergeResult, headResult, prResult].some((r) => r.status !== "present")) return false;
  const merge = mergeResult.body;
  const head = headResult.body;
  const pr = prResult.body;
  // The first parent and push-before bind the actual base even if the API's
  // PR base.sha subsequently moves. The second parent binds the reviewed head.
  // The exact tree prevents conflict resolutions or other content changes.
  return merge?.sha === headSha &&
    Array.isArray(merge.parents) && merge.parents.length === 2 &&
    merge.parents[0]?.sha === a.base && merge.parents[1]?.sha === a.head &&
    merge.tree?.sha === a.tree &&
    head?.sha === a.head && head.tree?.sha === a.tree &&
    pr?.number === a.pr && pr.state === "closed" && pr.merged === true &&
    pr.merge_commit_sha === headSha &&
    pr.base?.ref === "master" && pr.base.repo?.full_name === "yohi/aegis" &&
    pr.head?.repo?.full_name === "yohi/aegis" && pr.head.sha === a.head;
}

/**
 * Reads the baseline Git tag, published release, package metadata and bytes.
 * The injected fetch implementation lets tests exercise failures without
 * contacting GitHub or the package registry.
 */
export async function inspectReleaseState({
  owner, repo, token, fetchImpl = fetch,
  event = "", ref = "", headSha = "", beforeSha = "", approvedVersion = "", approval = "",
}) {
  if (
    typeof owner !== "string" ||
    !/^[A-Za-z0-9-]+$/.test(owner) ||
    typeof repo !== "string" ||
    !/^[A-Za-z0-9._-]+$/.test(repo) ||
    typeof token !== "string" ||
    token.length === 0
  ) {
    return result("UNKNOWN", "inspection_configuration_invalid", ["repository_or_read_token"]);
  }

  const repository = `${owner}/${repo}`;
  const [refResponse, releaseResponse, packageResponse] = await Promise.all([
    readResponse(
      fetchImpl,
      `${GITHUB_API}/repos/${repository}/git/ref/tags/${INITIAL_TAG}`,
      token,
      "application/vnd.github+json",
    ),
    readResponse(
      fetchImpl,
      `${GITHUB_API}/repos/${repository}/releases/tags/${INITIAL_TAG}`,
      token,
      "application/vnd.github+json",
    ),
    readResponse(
      fetchImpl,
      `${GITHUB_PACKAGES}/${encodeURIComponent(PACKAGE_NAME)}`,
      token,
      "application/vnd.npm.install-v1+json",
    ),
  ]);

  const tag =
    refResponse.status === "present"
      ? await resolveTagCommit(fetchImpl, repository, token, refResponse.body)
      : await repositoryEvidence(fetchImpl, token, refResponse, "tag:v0.1.0",
        `${GITHUB_API}/repos/${repository}/tags?per_page=1`);
  const release = await repositoryEvidence(fetchImpl, token, releaseResponse, "release:v0.1.0",
    `${GITHUB_API}/repos/${repository}/releases?per_page=1`);
  let publishedPackage = failed("package:@yohi/aegis@0.1.0", "invalid_response");

  if (
    release.status === "present" &&
    (typeof release.tag_name !== "string" ||
      typeof release.draft !== "boolean" ||
      typeof release.prerelease !== "boolean" ||
      !Array.isArray(release.assets) ||
      (release.published_at !== null && typeof release.published_at !== "string"))
  ) {
    return result("UNKNOWN", "evidence_invalid", ["release:v0.1.0"]);
  }

  if (packageResponse.status === "not_found") {
    // Never turn an ambiguous 404 into absence based on the token or an
    // access-filtered package list. Positive Owner evidence applies only to
    // bootstrap, never to a partial or established distribution.
    if (tag.status === "missing" && release.status === "missing" &&
        await hasOwnerAbsenceEvidence({ owner, repo, token, fetchImpl, event, ref, headSha, beforeSha, approvedVersion, approval })) {
      return result("NOT_INITIALIZED", "owner_attested_package_absence", [
        "tag:v0.1.0", "release:v0.1.0", "package:@yohi/aegis@0.1.0",
      ]);
    }
    publishedPackage = failed("package:@yohi/aegis@0.1.0", "404_absence_unverified");
  } else if (packageResponse.status === "error") {
    publishedPackage = failed("package:@yohi/aegis@0.1.0", packageResponse.statusCode);
  } else if (packageResponse.status === "present") {
    const packument = packageResponse.body;
    if (
      !packument ||
      typeof packument !== "object" ||
      typeof packument.name !== "string" ||
      packument.name !== PACKAGE_NAME ||
      !packument.versions ||
      typeof packument.versions !== "object" ||
      Array.isArray(packument.versions)
    ) {
      publishedPackage = failed("package:@yohi/aegis@0.1.0", "invalid_response");
    } else if (packument.versions[PACKAGE_VERSION] === undefined) {
      // A valid packument proves access, but an existing package namespace
      // is not a pristine first distribution. Never bootstrap over it.
      publishedPackage = failed("package:@yohi/aegis@0.1.0", "existing_package_without_baseline");
    } else {
      const version = packument.versions[PACKAGE_VERSION];
      if (!version || typeof version !== "object" || !version.dist) {
        publishedPackage = failed("package:@yohi/aegis@0.1.0", "invalid_response");
      } else {
        publishedPackage = {
          status: "present",
          name: version.name ?? packument.name,
          version: version.version,
          integrity: version.dist.integrity,
          tarballUrl: version.dist.tarball,
        };
      }
    }
  }

  if (tag.status !== "present" || release.status !== "present" || publishedPackage.status !== "present") {
    return classifyReleaseState({ tag, release, package: publishedPackage });
  }

  const metadata = Array.isArray(release.assets)
    ? release.assets.filter((item) => item?.name === ASSET_NAME)
    : [];
  if (metadata.length !== 1) {
    return classifyReleaseState({
      tag,
      release,
      package: { ...publishedPackage, tarball: new Uint8Array() },
      asset: missing("asset:aegis.tgz"),
    });
  }

  const asset = metadata[0];
  if (!Number.isSafeInteger(asset.id) || asset.id <= 0) {
    return result("UNKNOWN", "evidence_query_failed", ["release_asset_metadata:aegis.tgz"]);
  }

  let packageTarballUrl;
  try {
    packageTarballUrl = new URL(publishedPackage.tarballUrl);
  } catch {
    return result("UNKNOWN", "evidence_query_failed", ["package_tarball_url"]);
  }
  if (packageTarballUrl.origin !== GITHUB_PACKAGES || packageTarballUrl.protocol !== "https:") {
    return result("UNKNOWN", "evidence_query_failed", ["package_tarball_origin"]);
  }

  const [assetResponse, packageTarballResponse] = await Promise.all([
    readResponse(
      fetchImpl,
      `${GITHUB_API}/repos/${repository}/releases/assets/${asset.id}`,
      token,
      "application/octet-stream",
      "bytes",
    ),
    readResponse(
      fetchImpl,
      packageTarballUrl.href,
      token,
      "application/octet-stream",
      "bytes",
    ),
  ]);

  if (assetResponse.status !== "present" || packageTarballResponse.status !== "present") {
    const errors = [];
    if (assetResponse.status !== "present") errors.push(`asset:aegis.tgz:http_${assetResponse.statusCode ?? "unknown"}`);
    if (packageTarballResponse.status !== "present") errors.push(`package_tarball:http_${packageTarballResponse.statusCode ?? "unknown"}`);
    return result("UNKNOWN", "evidence_query_failed", errors);
  }

  return classifyReleaseState({
    tag,
    release,
    package: { ...publishedPackage, tarball: packageTarballResponse.body },
    asset:
      assetResponse.status === "present"
        ? { status: "present", name: asset.name, bytes: assetResponse.body }
        : missing("asset:aegis.tgz"),
  });
}

async function main() {
  const token = process.env.GH_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const [owner, repo] = repository.split("/");
  const inspection = await inspectReleaseState({
    owner, repo, token,
    event: process.env.GITHUB_EVENT_NAME ?? "",
    ref: process.env.GITHUB_REF ?? "",
    headSha: process.env.GITHUB_SHA ?? "",
    approvedVersion: process.env.APPROVED_VERSION ?? "",
    beforeSha: process.env.PUSH_BEFORE_SHA ?? "",
    approval: process.env.BOOTSTRAP_APPROVAL ?? "",
  });
  const action = releaseActionFor({
    state: inspection.state,
    event: process.env.GITHUB_EVENT_NAME ?? "",
    approvedVersion: process.env.APPROVED_VERSION ?? "",
  });
  const output = process.env.GITHUB_OUTPUT;

  if (output) {
    const missingEvidence = JSON.stringify(inspection.missing);
    await appendFile(
      output,
      `state=${inspection.state}\naction=${action}\nreason=${inspection.reason}\nmissing=${missingEvidence}\nbootstrap_sha=${action === "BOOTSTRAP" ? process.env.GITHUB_SHA : ""}\n`,
      "utf8",
    );
  }

  console.log(
    `Initial release state: ${inspection.state}; action=${action}; reason=${inspection.reason}; missing=${JSON.stringify(inspection.missing)}`,
  );
  if (inspection.state === "PARTIAL" || inspection.state === "UNKNOWN") {
    console.log("Human Owner review required; no release mutation attempted.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => {
    console.log("Initial release state: UNKNOWN; reason=evidence_query_failed; missing=[\"baseline_distribution\"]");
    if (process.env.GITHUB_OUTPUT) {
      appendFile(
        process.env.GITHUB_OUTPUT,
        'state=UNKNOWN\naction=NONE\nreason=evidence_query_failed\nmissing=["baseline_distribution"]\n',
        "utf8",
      ).catch(() => {});
    }
  });
}
