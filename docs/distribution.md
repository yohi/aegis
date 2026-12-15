# Distribution and release

Status: release infrastructure preparation; no package publication or production installation is authorized by this change.

## Artifact and registry

- Package: `@yohi/aegis`; registry: `https://npm.pkg.github.com`.
- Version: `0.1.0` initially; package and Release Please manifest must agree.
- Artifact: `release-artifacts/aegis.tgz` from the read-only Bun CI job. It contains only the bundled server, package metadata, README and license. No source fixtures, reports, logs or credentials.
- `./server` and root package exports resolve to the bundled server. Local source checkout still exposes `server.ts`.
- Host compatibility target: OpenCode V2.5.1 only. Importing the bundle is not evidence of native plugin discovery, hook reachability or coexistence.

Run `bash scripts/verify-release-package.sh` after a locked, script-disabled dependency install. The verifier runs existing checks, packs without lifecycle scripts, checks archive entries and metadata, compares the bundled bytes, imports the packed entrypoint and emits a SHA-256 digest. The artifact is reused by both shared publish and release-assets jobs.

## Owner-controlled release

All five reusable workflows are pinned to `yohi/.github@78636db892a33ef3fb832828618701b0d5172fad`. PRs and ordinary master pushes run CI; publication is disabled when repository variable `AEGIS_RELEASE_ENABLED` is absent or not exactly `true`.

First release (separate approval required):
1. Confirm the actual master commit, passing CI and package verification; explicitly authorize GitHub Release and GitHub Packages publication of version 0.1.0.
2. The Owner checks the package namespace in the authenticated Owner account (not
   the repository-scoped token's access-filtered view), including any deleted
   package that could affect first publication. Confirm that `@yohi/aegis` has
   never been distributed and no conflicting package/version exists. If this
   cannot be established, stop. A registry HTTP 404 alone is not evidence.
3. Use a same-repository pull request targeting protected `master`. Wait for
   its CI and inspect the full PR diff. The Owner approves the exact PR number,
   current master base SHA, reviewed PR head SHA, and reviewed head Git tree
   SHA. Before merging, set `AEGIS_BOOTSTRAP_VERSION=0.1.0` and
   `AEGIS_BOOTSTRAP_APPROVAL` to a JSON object with exactly these keys:
   `{"pr":42,"base":"<base SHA>","head":"<head SHA>","tree":"<tree SHA>"}`
   (42 and placeholders are examples, not valid approval values). Obtain the
   tree SHA from the reviewed Git commit, not from the PR merge preview.
   Set `AEGIS_RELEASE_ENABLED=true` last, only after the Owner confirms
   namespace absence and authorizes publication of that PR. Do not set the
   retired `AEGIS_BOOTSTRAP_ABSENCE_SHA`; it cannot authorize release.
4. The Owner merges the exact PR using **Create a merge commit**. Do not use
   squash/rebase, bypass the ruleset, or push directly to master. The resulting
   master push must start from the approved base; its exact commit must have
   exactly two parents (approved base, approved head, in that order), and the
   merge tree and reviewed head tree must match the approved tree. The
   read-only PR API must confirm that the approved same-repository PR was
   merged to master with that exact merge SHA and head. API errors, mismatched
   parents/tree, changed PR, wrong event, or missing evidence block bootstrap.
   Bootstrap also requires empty tag/release inventories, registry 404, passing
   CI and a current master SHA match. It does not fabricate a baseline tag.
5. Check the release, registry version, artifact digest and publication jobs.
   Remove `AEGIS_BOOTSTRAP_VERSION` and `AEGIS_BOOTSTRAP_APPROVAL` after the
   authorized attempt, whether successful or not; remove any retired absence
   SHA variable if present. On partial or unknown results disable
   `AEGIS_RELEASE_ENABLED` and stop. Do not retry automatically.

Before any release mutation, the read-only release-state check verifies the
exact `v0.1.0` Git tag and published, non-draft, non-prerelease GitHub Release;
the `@yohi/aegis@0.1.0` registry metadata; and the uploaded `aegis.tgz` asset.
It resolves the tag to a commit, checks the release tag and package name/version,
and verifies that the downloaded asset and published package tarball have
matching bytes and registry integrity.

The check reports one of four states:

- `NOT_INITIALIZED`: empty repository tag and release inventories were
  verified and the Owner supplied package-absence evidence bound to the
  authorized first master PR merge. A registry 404 is never proof by itself.
- `INITIALIZED`: the initial release, package and asset evidence is complete
  and consistent. Ordinary master-push Release Please processing is allowed;
  manual dispatch is allowed only in this state.
- `PARTIAL`: evidence is missing or identities/content disagree. All release mutations are blocked.
- `UNKNOWN`: an API, authentication, permission or response error prevents a
  reliable conclusion, including registry 404 without independent Owner
  absence evidence. All release mutations are blocked.

For `PARTIAL` or `UNKNOWN`, workflow logs contain only a safe reason and the
missing evidence categories. Stop and ask the Human Owner to inspect the
existing release state. Do not recreate or overwrite a tag, release, package
version or asset automatically. Ordinary CI remains independent of this check.
Same-repository pull requests also run the read-only inspection with
`contents: read`, `packages: read` and `pull-requests: read` to observe registry access; the event
cannot authorize any mutation, and the bootstrap attestation is not passed.
GitHub's [authentication documentation](https://docs.github.com/en/rest/authentication/authenticating-to-the-rest-api)
and [package list documentation](https://docs.github.com/en/rest/packages/packages#list-packages-for-a-user)
explain why a 404 or access-filtered list is not authoritative absence.
The Owner assertion is a separate trust boundary, not an automated registry
proof; concurrent out-of-band publication is not covered.
After the baseline is initialized, later version updates continue to use the
pinned shared Release Please and version guard; they do not require each later
version to pre-exist before its release is created.

The shared publish/asset workflows require a trusted default-branch push and
exact release tag/commit match. Manual dispatch is for updating an existing
authorized label-driven Release PR only after the initial distribution is
verified, not for first publication. Approve Release PR merges separately.
Stable releases use `latest`, prereleases `next`.

Creating the bootstrap adaptation PR does not authorize or activate release.
The Owner may separately authorize its exact merge as the initial trigger
only after its CI succeeds. No other PR or future push inherits that approval. If the first release or publish partially fails, the
next release attempt is blocked as `PARTIAL` or `UNKNOWN`; stop and inspect the
missing evidence rather than recreating tags or overwriting an immutable
version.

## Initial v0.1.0 release trigger

This documentation-only change is the intended PR trigger for the first
`@yohi/aegis@0.1.0` distribution. It changes neither the package nor the
release implementation. The Owner must separately authorize the exact PR,
base, head and tree, set the bootstrap variables above, and merge with
**Create a merge commit**. A merge without that authorization does not
constitute successful publication. No direct push or ruleset bypass is needed.

## Before limited use (Issue #8)

Pin the exact package version or verified release tarball; configure the `@yohi` registry through the package manager and keep any authentication outside the repository. Registry/APM resolution and native host installation have not been verified by this PR.

Use a separate HOME/XDG/session directory and loopback mock with no external network. Verify the installed artifact's native plugin load evidence, actual intended provider hook reachability and captured-body redaction/block, and coexistence with the actual Justice/Freedom/Superpowers configuration. Use synthetic data only. No real provider calls. Preserve the previous settings and version before enabling; rollback is removal of the new plugin entry and restoration of the previous settings/version, followed by restart and verification. Disable sensitive operations when protection is absent.

Production Ready remains false. Do not use confidential data on unverified paths. Session persistence (#4), WebSocket (#5), plugin-not-loaded/background output (#6), and audit constraints (#9) remain open. APM and dotfiles-ai changes require separate approval.
