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
2. The Owner sets repository variables `AEGIS_RELEASE_ENABLED=true` and
   `AEGIS_BOOTSTRAP_VERSION=0.1.0` only after approval. A subsequent authorized
   master push runs CI and bootstrap. Bootstrap is allowed only when read-only
   evidence classifies the initial distribution as `NOT_INITIALIZED`; it also
   checks the current master SHA and absence of Git tags/releases. It does not
   fabricate a baseline tag.
3. Check the release, registry version, artifact digest and publication jobs. Remove the bootstrap variable afterward. To pause all release mutations remove or disable `AEGIS_RELEASE_ENABLED`.

Before any release mutation, the read-only release-state check verifies the
exact `v0.1.0` Git tag and published, non-draft, non-prerelease GitHub Release;
the `@yohi/aegis@0.1.0` registry metadata; and the uploaded `aegis.tgz` asset.
It resolves the tag to a commit, checks the release tag and package name/version,
and verifies that the downloaded asset and published package tarball have
matching bytes and registry integrity.

The check reports one of four states:

- `NOT_INITIALIZED`: no initial tag, Release or package version was found.
  Bootstrap still requires the explicit version approval above and a master
  push.
- `INITIALIZED`: the initial release, package and asset evidence is complete
  and consistent. Ordinary master-push Release Please processing is allowed;
  manual dispatch is allowed only in this state.
- `PARTIAL`: evidence is missing or identities/content disagree. All release mutations are blocked.
- `UNKNOWN`: an API, authentication, permission or response error prevents a reliable conclusion. All release mutations are blocked.

For `PARTIAL` or `UNKNOWN`, workflow logs contain only a safe reason and the
missing evidence categories. Stop and ask the Human Owner to inspect the
existing release state. Do not recreate or overwrite a tag, release, package
version or asset automatically. Ordinary CI remains independent of this check.
After the baseline is initialized, later version updates continue to use the
pinned shared Release Please and version guard; they do not require each later
version to pre-exist before its release is created.

The shared publish/asset workflows require a trusted default-branch push and
exact release tag/commit match. Manual dispatch is for updating an existing
authorized label-driven Release PR only after the initial distribution is
verified, not for first publication. Approve Release PR merges separately.
Stable releases use `latest`, prereleases `next`.

Do not set variables, create a tag, dispatch a release or publish as part of
the infrastructure PR. If the first release or publish partially fails, the
next release attempt is blocked as `PARTIAL` or `UNKNOWN`; stop and inspect the
missing evidence rather than recreating tags or overwriting an immutable
version.

## Before limited use (Issue #8)

Pin the exact package version or verified release tarball; configure the `@yohi` registry through the package manager and keep any authentication outside the repository. Registry/APM resolution and native host installation have not been verified by this PR.

Use a separate HOME/XDG/session directory and loopback mock with no external network. Verify the installed artifact's native plugin load evidence, actual intended provider hook reachability and captured-body redaction/block, and coexistence with the actual Justice/Freedom/Superpowers configuration. Use synthetic data only. No real provider calls. Preserve the previous settings and version before enabling; rollback is removal of the new plugin entry and restoration of the previous settings/version, followed by restart and verification. Disable sensitive operations when protection is absent.

Production Ready remains false. Do not use confidential data on unverified paths. Session persistence (#4), WebSocket (#5), plugin-not-loaded/background output (#6), and audit constraints (#9) remain open. APM and dotfiles-ai changes require separate approval.
