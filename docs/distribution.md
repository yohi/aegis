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
2. The Owner sets repository variables `AEGIS_RELEASE_ENABLED=true` and `AEGIS_BOOTSTRAP_VERSION=0.1.0` only after approval. A subsequent authorized master push runs CI and bootstrap. The bootstrap checks the current master SHA, absence of tags/releases and package/manifest identity. It does not fabricate a baseline tag.
3. Check the release, registry version, artifact digest and publication jobs. Remove the bootstrap variable afterward. To pause all release mutations remove or disable `AEGIS_RELEASE_ENABLED`.

The shared publish/asset workflows require a trusted default-branch push and exact release tag/commit match. Manual dispatch is for updating an existing authorized label-driven Release PR only, not first publication. Once a baseline release exists, use the shared Release Please and version guard; approve Release PR merges separately. Stable releases use `latest`, prereleases `next`.

Do not set variables, create a tag, dispatch a release or publish as part of the infrastructure PR. If the first release or publish partially fails, stop and inspect existing state rather than recreating tags or overwriting an immutable version.

## Before limited use (Issue #8)

Pin the exact package version or verified release tarball; configure the `@yohi` registry through the package manager and keep any authentication outside the repository. Registry/APM resolution and native host installation have not been verified by this PR.

Use a separate HOME/XDG/session directory and loopback mock with no external network. Verify the installed artifact's native plugin load evidence, actual intended provider hook reachability and captured-body redaction/block, and coexistence with the actual Justice/Freedom/Superpowers configuration. Use synthetic data only. No real provider calls. Preserve the previous settings and version before enabling; rollback is removal of the new plugin entry and restoration of the previous settings/version, followed by restart and verification. Disable sensitive operations when protection is absent.

Production Ready remains false. Do not use confidential data on unverified paths. Session persistence (#4), WebSocket (#5), plugin-not-loaded/background output (#6), and audit constraints (#9) remain open. APM and dotfiles-ai changes require separate approval.
