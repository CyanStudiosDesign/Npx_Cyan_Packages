const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

test('npm bundle installs without downloads and rejects corrupted binaries', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cyan-bundle-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const lib = path.join(root, 'lib/backend');
  fs.mkdirSync(lib, { recursive: true });
  for (const name of ['install.js', 'config.js', 'env.js']) {
    fs.copyFileSync(path.join(__dirname, '../lib/backend', name), path.join(lib, name));
  }
  const bundle = path.join(root, 'backend-runtime');
  fs.mkdirSync(bundle);
  const installer = require(path.join(lib, 'install.js'));
  const version = require('../lib/backend/config').DEFAULT_VERSION;
  const manifest = { version, assets: {} };
  for (const name of ['cyan-server', 'cyan-setup']) {
    const asset = `${name}_${installer.platform()}`;
    const bytes = Buffer.from(name);
    fs.writeFileSync(path.join(bundle, `${asset}.gz`), zlib.gzipSync(bytes));
    manifest.assets[asset] = crypto.createHash('sha256').update(bytes).digest('hex');
  }
  fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify(manifest));
  const fetchBefore = global.fetch;
  global.fetch = async () => { throw new Error('Network unavailable'); };
  t.after(() => { global.fetch = fetchBefore; });
  const prepared = await installer.prepare({ version });
  assert.equal(prepared.lock.source, 'npm-bundle');
  assert.equal(await installer.latestVersion(), version);
  installer.activate(path.join(root, 'project'), prepared);
  assert.equal(installer.verify(path.join(root, 'project')).version, version);
  fs.writeFileSync(path.join(bundle, `cyan-server_${installer.platform()}.gz`), zlib.gzipSync(Buffer.from('tampered')));
  await assert.rejects(installer.prepare({ version }), /Checksum verification failed/);
});
