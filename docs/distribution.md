# Distribution and release

Status: first-release activation by Owner-approved merge; publication is not established until verified. Production installation remains unauthorized.

## Artifact and registry

- Package: `@yohi/aegis`; registry: `https://npm.pkg.github.com`.
- Version: `0.1.0` initially; package and Release Please manifest must agree.
- Artifact: `release-artifacts/aegis.tgz` from the read-only Bun CI job. It contains only the bundled server, package metadata, README and license. No source fixtures, reports, logs or credentials.
- `./server` and root package exports resolve to the bundled server. Local source checkout still exposes `server.ts`.
- Host compatibility target: OpenCode V2.5.1 only. Importing the bundle is not evidence of native plugin discovery, hook reachability or coexistence.

Run `bash scripts/verify-release-package.sh` after a locked, script-disabled dependency install. The verifier runs existing checks, packs without lifecycle scripts, checks archive entries and metadata, compares the bundled bytes, imports the packed entrypoint and emits a SHA-256 digest. The artifact is reused by both shared publish and release-assets jobs.

## Owner-controlled release

All five reusable workflows are pinned to
`yohi/.github@78636db892a33ef3fb832828618701b0d5172fad`. The first release is
caller-owned (as in Freedom); subsequent releases use the shared label-driven
Release Please workflow. PR and master CI run independently of release state.

### First release — v0.1.0

The Human Owner has confirmed the absence of conflicting existing/deleted
`@yohi/aegis` packages and explicitly authorized initial v0.1.0 publication.
The reviewed release-flow change records this evidence in
`scripts/release-state.mjs` against the exact pre-merge master commit
`afbd48b94fe23f2bc23411712d2152dd7c247806`. This is Owner evidence, not an inference from registry 404.

1. Review this PR, confirm the current master base and successful CI, and
   merge only when ready to publish v0.1.0. The normal protected-branch merge
   is the activation; no direct push, ruleset bypass, special merge SHA,
   approval JSON, or repository variable setup is required. Use the regular
   **Create a merge commit** action.
2. The master push must have the approved previous SHA and the current
   checkout must still equal master. The read-only inspection requires empty
   repository tag/release inventories and registry HTTP 404 in addition to the
   recorded Owner evidence. Other API errors or existing distribution evidence
   cannot be overridden. Only this push from the recorded base can bootstrap;
   a later push cannot reuse that evidence.
3. Successful same-run build/test and verified source/version/manifest allow
   the caller bootstrap job to create `v0.1.0`. Shared publish and assets jobs
   consume the same-run tarball and validate the exact tag commit.
4. Verify the published tag, package, release asset and matching artifact
   bytes/integrity. If any step is partial or unknown, stop; do not recreate,
   overwrite, or automatically retry immutable distribution objects.

The previous variables `AEGIS_RELEASE_ENABLED`, `AEGIS_BOOTSTRAP_VERSION`,
`AEGIS_BOOTSTRAP_APPROVAL` and `AEGIS_BOOTSTRAP_ABSENCE_SHA` are retired and
have no effect. No variable needs to be set before merging. To pause future
release mutations without interrupting CI, optionally set the repository
variable `AEGIS_RELEASE_PAUSED=true`; unset it to resume normal release
processing. A pause during the one-time initial push does not authorize
bootstrap on a different later push.

### State and integrity

The read-only release-state check verifies the baseline Git tag, published
non-draft/non-prerelease release, registry package metadata and uploaded
`aegis.tgz`. It compares the downloaded asset and registry tarball bytes
and registry integrity.

- `NOT_INITIALIZED`: empty inventories plus the one-time independent Owner
  evidence for the first master push; registry 404 alone is insufficient.
- `INITIALIZED`: matching baseline release, package and asset evidence.
  Normal release processing is allowed.
- `PARTIAL`: missing or inconsistent distribution evidence; no mutations.
- `UNKNOWN`: API, authentication, permission or response uncertainty;
  no mutations.

Same-repository PRs also run read-only inspection (contents/packages read);
they cannot publish. The first bootstrap and subsequent publish jobs use
only the master push; manual dispatch cannot bootstrap. An existing package
or ambiguous access error never authorizes a first publication without
the recorded Owner evidence. Concurrent out-of-band changes remain a risk.
See GitHub's [authentication documentation](https://docs.github.com/en/rest/authentication/authenticating-to-the-rest-api)
and [package list documentation](https://docs.github.com/en/rest/packages/packages#list-packages-for-a-user).

### Normal release — shared label-driven flow

Provision the seven canonical opt-in release labels only for this repository
using the [central label sync workflow](https://github.com/yohi/.github/blob/78636db892a33ef3fb832828618701b0d5172fad/docs/repository-label-sync.md#opt-in-release-labels):
first dry run, then authorized reconciliation. Do not attach release labels
as part of provisioning. The normal flow after the baseline is initialized
is the shared specification in
[common-ci-cd.ja.md](https://github.com/yohi/.github/blob/78636db892a33ef3fb832828618701b0d5172fad/docs/common-ci-cd.ja.md):
master push, Release PR, Owner version/channel label selection, default-branch
workflow_dispatch to update the existing Release PR, successful version
guard/required CI, then Owner merge. Shared publish and asset workflows
require the same-run successful build and exact release tag/SHA. Stable
releases use `latest`, prereleases `next`.

## Before limited use (Issue #8)

Pin the exact package version or verified release tarball; configure the `@yohi` registry through the package manager and keep any authentication outside the repository. Registry/APM resolution and native host installation have not been verified by this PR.

Use a separate HOME/XDG/session directory and loopback mock with no external network. Verify the installed artifact's native plugin load evidence, actual intended provider hook reachability and captured-body redaction/block, and coexistence with the actual Justice/Freedom/Superpowers configuration. Use synthetic data only. No real provider calls. Preserve the previous settings and version before enabling; rollback is removal of the new plugin entry and restoration of the previous settings/version, followed by restart and verification. Disable sensitive operations when protection is absent.

Production Ready remains false. Do not use confidential data on unverified paths. Session persistence (#4), WebSocket (#5), plugin-not-loaded/background output (#6), and audit constraints (#9) remain open. APM and dotfiles-ai changes require separate approval.
