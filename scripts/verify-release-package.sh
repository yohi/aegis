#!/usr/bin/env bash
# Build and validate the exact artifact consumed by the shared release jobs.
# No credentials, install lifecycle scripts, tags or publication in this job.
set -euo pipefail
bun run typecheck
bun test tests
bun run build
bun run verify:fixtures

node --input-type=module <<'NODE'
import fs from 'node:fs';
const p = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const m = JSON.parse(fs.readFileSync('.release-please-manifest.json', 'utf8'));
if (p.name !== '@yohi/aegis' || p.version !== m['.'] ||
    p.private !== false || p.license !== 'MIT' ||
    p.publishConfig?.registry !== 'https://npm.pkg.github.com' ||
    Object.keys(p.publishConfig).length !== 1 ||
    p.peerDependencies?.['@opencode/plugin'] !== '2.5.1' ||
    p.main !== './dist/server.js' ||
    p.exports?.['.'] !== './dist/server.js' ||
    p.exports?.['./server'] !== './dist/server.js' ||
    p.exports?.['./tui'] !== './dist/tui.js' ||
    !fs.statSync('dist/server.js').isFile() ||
    !fs.statSync('dist/tui.js').isFile()) process.exit(1);
NODE

pack_dir=$(mktemp -d)
trap 'rm -rf -- "$pack_dir"' EXIT
npm pack --json --ignore-scripts --pack-destination "$pack_dir" > "$pack_dir/pack.json"
shopt -s nullglob
packs=("$pack_dir"/*.tgz)
[[ "${#packs[@]}" -eq 1 ]]
archive="${packs[0]}"
tar -tzf "$archive" | LC_ALL=C sort > "$pack_dir/actual.txt"
printf '%s\n' package/LICENSE package/README.md package/dist/server.js package/dist/tui.js package/package.json | LC_ALL=C sort > "$pack_dir/expected.txt"
diff -u "$pack_dir/expected.txt" "$pack_dir/actual.txt"
# Reject symbolic links and other non-regular archive entries before reading.
tar -tvzf "$archive" | awk 'substr($0,1,1) != "-" { exit 1 }'
tar -xOzf "$archive" package/package.json > "$pack_dir/package.json"
tar -xOzf "$archive" package/dist/server.js > "$pack_dir/server.js"
cmp -- dist/server.js "$pack_dir/server.js"
tar -xOzf "$archive" package/dist/tui.js > "$pack_dir/tui.js"
cmp -- dist/tui.js "$pack_dir/tui.js"
node --input-type=module - "$pack_dir/package.json" <<'NODE'
import fs from 'node:fs';
import assert from 'node:assert/strict';
const source = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const packed = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
for (const key of ['name', 'version', 'private', 'license', 'main', 'exports', 'peerDependencies', 'publishConfig']) {
  assert.deepEqual(packed[key], source[key]);
}
NODE
# Exercise the packed module, not the source tree. This is not native host acceptance.
AEGIS_PACKED_ENTRY="$pack_dir/server.js" bun -e 'import { pathToFileURL } from "node:url"; const { default: plugin } = await import(pathToFileURL(process.env.AEGIS_PACKED_ENTRY).href); if (plugin?.id !== "aegis" || typeof plugin.setup !== "function") process.exit(1);'
AEGIS_PACKED_TUI_ENTRY="$pack_dir/tui.js" bun -e 'import { pathToFileURL } from "node:url"; const { default: plugin } = await import(pathToFileURL(process.env.AEGIS_PACKED_TUI_ENTRY).href); if (plugin?.id !== "aegis" || typeof plugin.setup !== "function") process.exit(1);'
mkdir -p release-artifacts
cp -- "$archive" release-artifacts/aegis.tgz
sha256sum release-artifacts/aegis.tgz
