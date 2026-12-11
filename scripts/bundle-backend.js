#!/usr/bin/env node
// npm pack/publish always rebuilds the sibling backend, including its dashboard.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { DEFAULT_VERSION } = require('../lib/backend/config');

const root = path.resolve(__dirname, '..');
const backend = path.resolve(root, '../Go-Backend');
if (!fs.existsSync(path.join(backend, 'scripts/release.mjs'))) {
  throw new Error('Publishing requires the sibling Go-Backend checkout. Install dashboard dependencies there with npm ci first.');
}
execFileSync(process.execPath, ['scripts/release.mjs', '--all'], {
  cwd: backend, stdio: ['inherit', 2, 2],
  env: { ...process.env, GOCACHE: process.env.GOCACHE || path.join(os.tmpdir(), 'cyan-go-build') },
});
const output = path.join(root, 'backend-runtime');
fs.mkdirSync(output, { recursive: true });
const manifest = { version: DEFAULT_VERSION, assets: {} };
for (const platform of ['darwin_amd64', 'darwin_arm64', 'linux_amd64', 'linux_arm64']) {
  for (const name of ['cyan-server', 'cyan-setup']) {
    const asset = `${name}_${platform}`;
    const bytes = fs.readFileSync(path.join(backend, 'dist/assets', asset));
    manifest.assets[asset] = crypto.createHash('sha256').update(bytes).digest('hex');
    fs.writeFileSync(path.join(output, `${asset}.gz`), zlib.gzipSync(bytes, { level: 9 }));
  }
}
// Write the manifest last; partial builds cannot pass the package checks below.
fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.error(`Bundled backend ${DEFAULT_VERSION} for all four supported platforms.`);
