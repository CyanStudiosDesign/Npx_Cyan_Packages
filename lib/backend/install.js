const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { platform, executables, assetName } = require('./platform');
const { writeJSON, DEFAULT_VERSION } = require('./config');

const RELEASES = 'https://github.com/CyanStudiosDesign/Go-Backend/releases/download';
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

async function prepare({ version, binaryDir }) {
  const target = platform();
  if (!/^v\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) throw new Error('Use an explicit backend version such as v0.1.0.');
  const local = binaryDir && path.resolve(binaryDir);
  const sums = local ? null : parseChecksums(await download(`${RELEASES}/${version}/SHA256SUMS`));
  const binaries = [];
  // Verify every artifact before replacing any installed executable.
  for (const name of executables()) {
    const asset = assetName(name, target);
    if (!local && !sums.has(asset)) throw new Error(`Release ${version} has no verified ${target} artifact (${asset}). Choose a supported release or use --binary-dir.`);
    const bytes = local ? fs.readFileSync(path.join(local, name)) : await download(`${RELEASES}/${version}/${asset}`, true);
    const sha256 = digest(bytes);
    if (!local && sums.get(asset) !== sha256) throw new Error(`Checksum verification failed for ${asset}.`);
    binaries.push({ name, bytes, sha256 });
  }
  const minimumCliVersion = require("./runtime-info").checkPrepared(binaries, version);
  return {
    binaries,
    lock: {
      lockVersion: 1, version, platform: target, source: local ? 'local' : 'github-release',
      ...(minimumCliVersion ? { minimumCliVersion } : {}),
      binaries: Object.fromEntries(binaries.map(({ name, sha256 }) => [name, sha256])),
    },
  };
}

function activate(root, prepared) {
  const bin = path.join(root, 'runtime', 'bin');
  const stage = path.join(root, 'runtime', `install-${crypto.randomUUID()}`);
  fs.mkdirSync(stage, { recursive: true, mode: 0o700 });
  // Keep a rollback copy until both executables and their lock are installed.
  const oldLock = path.join(root, 'cyan.backend.lock.json');
  const lockBytes = fs.existsSync(oldLock) ? fs.readFileSync(oldLock) : null;
  let moved = false;
  let installed = false;
  let settled = false;
  try {
    const next = path.join(stage, 'next');
    fs.mkdirSync(next, { mode: 0o700 });
    for (const { name, bytes } of prepared.binaries) {
      fs.writeFileSync(path.join(next, name), bytes, { mode: 0o700 });
    }
    if (fs.existsSync(bin)) { fs.renameSync(bin, path.join(stage, 'previous')); moved = true; }
    fs.renameSync(next, bin);
    installed = true;
    writeJSON(oldLock, prepared.lock);
    settled = true;
  } catch (error) {
    if (installed) fs.rmSync(bin, { recursive: true, force: true });
    if (moved) fs.renameSync(path.join(stage, 'previous'), bin);
    if (lockBytes) fs.writeFileSync(oldLock, lockBytes, { mode: 0o600 });
    else fs.rmSync(oldLock, { force: true });
    settled = true;
    throw error;
  } finally {
    // If filesystem recovery itself fails, keep the previous files for inspection.
    if (settled) fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function install(root, options) {
  activate(root, await prepare(options));
}

async function latestVersion() {
  const response = await fetch('https://api.github.com/repos/CyanStudiosDesign/Go-Backend/releases/latest', {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'cyan-cli' },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Cannot find the latest backend release (${response.status}). Use --backend-version or a local build.`);
  const release = await response.json();
  if (typeof release.tag_name !== 'string' || !/^v\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(release.tag_name)) throw new Error('Latest release has no valid backend version tag.');
  return release.tag_name;
}

// Existing installations remain pinned, including when repairing missing binaries.
async function installationVersion(options = {}, previous = null) {
  return options.backendVersion || previous?.version || (options.binaryDir ? DEFAULT_VERSION : await latestVersion());
}

function verify(root) {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'cyan.backend.lock.json'), 'utf8'));
  if (lock.lockVersion !== 1 || lock.platform !== platform()) throw new Error('Backend runtime platform mismatch. Re-run cyan create backend for this machine.');
  for (const name of executables()) {
    const file = path.join(root, 'runtime', 'bin', name);
    if (digest(fs.readFileSync(file)) !== lock.binaries[name]) throw new Error(`Installed ${name} checksum mismatch. Re-run cyan create backend.`);
  }
  return lock;
}

module.exports = { installationVersion, install, prepare, activate, latestVersion, verify, digest, parseChecksums, platform };
