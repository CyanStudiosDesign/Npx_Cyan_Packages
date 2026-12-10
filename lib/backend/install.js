const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeJSON } = require('./config');

const RELEASES = 'https://github.com/CyanStudiosDesign/Go-Backend/releases/download';

function platform() {
  if (!['darwin', 'linux'].includes(process.platform) || !['arm64', 'x64'].includes(process.arch)) {
    throw new Error('Backend v1 supports macOS and Linux on arm64 or x64.');
  }
  return `${process.platform}_${process.arch === 'x64' ? 'amd64' : 'arm64'}`;
}

function digest(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }

async function download(url, binary = false) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}. Publish this release or use --binary-dir with a local build.`);
  return binary ? Buffer.from(await response.arrayBuffer()) : response.text();
}

function parseChecksums(text) {
  const sums = new Map();
  for (const line of text.trim().split(/\r?\n/)) {
    const match = line.match(/^([a-f0-9]{64})\s+\*?([^/\\\s]+)$/i);
    if (match) sums.set(match[2], match[1].toLowerCase());
  }
  return sums;
}

async function install(root, { version, binaryDir }) {
  const target = platform();
  if (!/^v\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) throw new Error('Use an explicit backend version such as v0.1.0.');
  const local = binaryDir && path.resolve(binaryDir);
  const sums = local ? null : parseChecksums(await download(`${RELEASES}/${version}/SHA256SUMS`));
  const binaries = [];
  // Verify every artifact before replacing any installed executable.
  for (const name of ['cyan-server', 'cyan-setup']) {
    const asset = `${name}_${target}`;
    const bytes = local ? fs.readFileSync(path.join(local, name)) : await download(`${RELEASES}/${version}/${asset}`, true);
    const sha256 = digest(bytes);
    if (!local && sums.get(asset) !== sha256) throw new Error(`Checksum verification failed for ${asset}.`);
    binaries.push({ name, bytes, sha256 });
  }
  const bin = path.join(root, 'runtime', 'bin');
  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  for (const { name, bytes } of binaries) {
    const temp = path.join(bin, `${name}.tmp`);
    fs.writeFileSync(temp, bytes, { mode: 0o700 });
    fs.chmodSync(temp, 0o700);
    fs.renameSync(temp, path.join(bin, name));
  }
  writeJSON(path.join(root, 'cyan.backend.lock.json'), {
    lockVersion: 1, version, platform: target, source: local ? 'local' : 'github-release',
    binaries: Object.fromEntries(binaries.map(({ name, sha256 }) => [name, sha256])),
  });
}

function verify(root) {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'cyan.backend.lock.json'), 'utf8'));
  if (lock.lockVersion !== 1 || lock.platform !== platform()) throw new Error('Backend runtime platform mismatch. Re-run cyan create backend for this machine.');
  for (const name of ['cyan-server', 'cyan-setup']) {
    const file = path.join(root, 'runtime', 'bin', name);
    if (digest(fs.readFileSync(file)) !== lock.binaries[name]) throw new Error(`Installed ${name} checksum mismatch. Re-run cyan create backend.`);
  }
  return lock;
}

module.exports = { install, verify, digest, parseChecksums, platform };
