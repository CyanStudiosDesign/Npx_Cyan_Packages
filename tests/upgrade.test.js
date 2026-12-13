const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawnSync } = require('node:child_process');
const { install, verify, digest } = require('../lib/backend/install');
const { upgrade, compareVersions, incompleteUpgrade } = require('../lib/backend/upgrade');
const { start, stop, status } = require('../lib/backend/process');
const { writeJSON } = require('../lib/backend/config');

async function freePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

function binaries(directory, edition, failure = false) {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'cyan-server'), `#!${process.execPath}\nconst http = require('node:http'); const server = http.createServer((req,res)=>{res.setHeader('X-Cyan-Instance',process.env.GB_INSTANCE_ID); res.end(${JSON.stringify(edition)});}); server.listen(Number(process.env.GB_PORT),process.env.GB_HOST); process.on('SIGTERM',()=>server.close(()=>process.exit(0)));\n`);
  fs.writeFileSync(path.join(directory, 'cyan-setup'), `#!${process.execPath}\nif(process.argv.includes('--runtime-info')) { console.log(JSON.stringify({upgradeProtocol:1, configVersion:1, postgresMajor:'18'})); process.exit(0); } if(!process.argv.includes('--migrate-only')) process.exit(2); require('node:fs').writeFileSync('data/migration-ran', ${JSON.stringify(edition)}); process.exit(${failure ? 1 : 0});\n`);
}

async function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cyan-upgrade-'));
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../registry/backend/cyan.backend.json')));
  config.server.port = await freePort();
  config.database.port = await freePort();
  writeJSON(path.join(root, 'cyan.backend.json'), config);
  writeJSON(path.join(root, 'data/installation.json'), { initializedAt: 'original' });
  fs.writeFileSync(path.join(root, 'data/records'), 'keep these records');
  const old = path.join(root, 'old-build');
  binaries(old, 'old');
  await install(root, { version: 'v0.1.0', binaryDir: old });
  t.after(async () => { await stop(root); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, config };
}

test('version ordering handles numeric parts and prereleases without allowing downgrades', () => {
  for (const [a, b] of [['v0.10.0', 'v0.2.0'], ['v1.0.0', 'v1.0.0-rc.2'], ['v1.0.0-rc.10', 'v1.0.0-rc.2'], ['v1.0.0-rc', 'v1.0.0-2']]) {
    assert.equal(compareVersions(a, b), 1);
    assert.equal(compareVersions(b, a), -1);
  }
  assert.equal(compareVersions('v1.0.0', 'v1.0.0'), 0);
  for (const version of ['latest', '../v1.0.0', 'v01.0.0', 'v1.0.0-01']) assert.throws(() => compareVersions(version, 'v1.0.0'), /Invalid/);
});

test('running upgrade snapshots data and binaries, applies migrations, and restarts new runtime', async t => {
  const { root, config } = await project(t);
  const previous = verify(root);
  const originalConfig = fs.readFileSync(path.join(root, 'cyan.backend.json'), 'utf8');
  fs.mkdirSync(path.join(root, 'data/postgres'), { mode: 0o700 });
  fs.writeFileSync(path.join(root, 'data/postgres/PG_VERSION'), '18\n');
  const next = path.join(root, 'next-build');
  binaries(next, 'new');
  const before = await start(root, config, 5000);
  const result = await upgrade(root, config, { backendVersion: 'v0.2.0', binaryDir: next, log() {} });
  assert.equal(result.running, true);
  assert.equal((await status(root)).status, 'running');
  assert.notEqual((await status(root)).pid, before.pid);
  assert.equal(await (await fetch(before.url)).text(), 'new');
  assert.equal(verify(root).version, 'v0.2.0');
  assert.equal(fs.readFileSync(path.join(root, 'data/records'), 'utf8'), 'keep these records');
  assert.equal(fs.readFileSync(path.join(root, 'data/migration-ran'), 'utf8'), 'new');
  assert.equal(fs.readFileSync(path.join(result.backup, 'data/records'), 'utf8'), 'keep these records');
  assert.ok(!fs.existsSync(path.join(result.backup, 'data/migration-ran')));
  assert.equal(digest(fs.readFileSync(path.join(result.backup, 'bin/cyan-server'))), previous.binaries['cyan-server']);
  assert.equal(fs.statSync(path.join(result.backup, 'data/postgres')).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(path.join(root, 'cyan.backend.json'), 'utf8'), originalConfig);
  assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /backups\//);
  assert.equal(incompleteUpgrade(root), null);
});

test('stopped upgrades stay stopped; same versions are no-op unless forced; downgrades fail', async t => {
  const { root, config } = await project(t);
  const next = path.join(root, 'next'); binaries(next, 'new');
  const equal = await upgrade(root, config, { backendVersion: 'v0.1.0', binaryDir: next, log() {} });
  assert.equal(equal.changed, false);
  assert.ok(!fs.existsSync(path.join(root, 'backups')));
  await assert.rejects(upgrade(root, config, { backendVersion: 'v0.0.9', binaryDir: next }), /Downgrades/);
  await assert.rejects(upgrade(root, config, { binaryDir: next }), /require --backend-version/);
  const result = await upgrade(root, config, { backendVersion: 'v0.1.0', binaryDir: next, force: true, log() {} });
  assert.equal(result.changed, true);
  assert.equal((await status(root)).status, 'stopped');
});

test('checksum or download failures leave the old running instance untouched', async t => {
  const { root, config } = await project(t);
  const state = await start(root, config, 5000);
  const previousFetch = global.fetch;
  global.fetch = async url => String(url).endsWith('SHA256SUMS')
    ? new Response(`${'0'.repeat(64)}  cyan-server_${process.platform}_${process.arch === 'x64' ? 'amd64' : 'arm64'}\n`)
    : new Response('corrupt executable');
  try { await assert.rejects(upgrade(root, config, { backendVersion: 'v0.2.0', log() {} }), /Checksum verification/); }
  finally { global.fetch = previousFetch; }
  assert.equal((await status(root)).pid, state.pid);
  assert.equal(verify(root).version, 'v0.1.0');
  assert.ok(!fs.existsSync(path.join(root, 'backups')));
});

test('latest release resolves automatically and migrates from verified remote artifacts', async t => {
  const { root, config } = await project(t);
  const next = path.join(root, 'next'); binaries(next, 'remote');
  const target = `${process.platform}_${process.arch === 'x64' ? 'amd64' : 'arm64'}`;
  const files = new Map(['cyan-server', 'cyan-setup'].map(name => [`${name}_${target}`, fs.readFileSync(path.join(next, name))]));
  const sums = [...files].map(([name, data]) => `${digest(data)}  ${name}`).join('\n');
  const previousFetch = global.fetch;
  global.fetch = async url => {
    const filename = String(url).split('/').pop();
    if (filename === 'latest') return Response.json({ tag_name: 'v99.0.0' });
    if (filename === 'SHA256SUMS') return new Response(sums);
    return new Response(files.get(filename), { status: files.has(filename) ? 200 : 404 });
  };
  try { assert.equal((await upgrade(root, config, { log() {} })).version, 'v99.0.0'); }
  finally { global.fetch = previousFetch; }
  assert.equal(verify(root).source, 'github-release');
});

test('failed migrations preserve recovery backup and block normal start until an explicit retry', async t => {
  const { root, config } = await project(t);
  const next = path.join(root, 'broken'); binaries(next, 'partial', true);
  await start(root, config, 5000);
  await assert.rejects(upgrade(root, config, { backendVersion: 'v0.2.0', binaryDir: next, log() {} }), /Upgrade is incomplete/);
  assert.equal((await status(root)).status, 'stopped');
  assert.equal(verify(root).version, 'v0.2.0');
  const failure = incompleteUpgrade(root);
  assert.equal(failure.status, 'failed');
  assert.equal(fs.readFileSync(path.join(failure.backup, 'data/records'), 'utf8'), 'keep these records');
  const cli = spawnSync(process.execPath, [path.join(__dirname, '../bin/index.js'), 'backend', 'start', '--dir', root], { encoding: 'utf8' });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /Previous upgrade is incomplete/);
  await assert.rejects(upgrade(root, config, { backendVersion: 'v0.2.0', binaryDir: next }), /earlier upgrade is incomplete/);
  binaries(next, 'fixed');
  await upgrade(root, config, { backendVersion: 'v0.2.0', binaryDir: next, force: true, log() {} });
  assert.equal(incompleteUpgrade(root), null);
  assert.equal(fs.readFileSync(path.join(root, 'data/migration-ran'), 'utf8'), 'fixed');
});

test('backup failure occurs before activation and resumes the original running runtime', async t => {
  const { root, config } = await project(t);
  const next = path.join(root, 'next'); binaries(next, 'new');
  fs.mkdirSync(path.join(root, 'data/postgres'));
  fs.writeFileSync(path.join(root, 'data/postgres/postmaster.pid'), 'orphan');
  await start(root, config, 5000);
  await assert.rejects(upgrade(root, config, { backendVersion: 'v0.2.0', binaryDir: next, log() {} }), /postmaster.pid/);
  assert.equal((await status(root)).status, 'running');
  assert.equal(verify(root).version, 'v0.1.0');
  assert.equal(incompleteUpgrade(root), null);
});

test('an executable activation failure restores both old executables and their lock', async t => {
  const { root, config } = await project(t);
  const previous = verify(root);
  const next = path.join(root, 'next'); binaries(next, 'new');
  await start(root, config, 5000);
  const rename = fs.renameSync;
  let failed = false;
  fs.renameSync = (from, to) => {
    if (!failed && to === path.join(root, 'cyan.backend.lock.json')) {
      failed = true;
      throw new Error('simulated lock-file installation failure');
    }
    return rename(from, to);
  };
  try { await assert.rejects(upgrade(root, config, { backendVersion: 'v0.2.0', binaryDir: next, log() {} }), /simulated lock-file/); }
  finally { fs.renameSync = rename; }
  assert.ok(failed);
  assert.deepEqual(verify(root), previous);
  assert.equal((await status(root)).status, 'running');
  assert.ok(!fs.existsSync(path.join(root, 'data/migration-ran')));
});

test('incompatible database major versions and unsupported target binaries are rejected before downtime', async t => {
  const { root, config } = await project(t);
  const next = path.join(root, 'next'); binaries(next, 'new');
  fs.mkdirSync(path.join(root, 'data/postgres'));
  fs.writeFileSync(path.join(root, 'data/postgres/PG_VERSION'), '17\n');
  const before = await start(root, config, 5000);
  await assert.rejects(upgrade(root, config, { backendVersion: 'v0.2.0', binaryDir: next, log() {} }), /major-version change/);
  assert.equal((await status(root)).pid, before.pid);
  fs.rmSync(path.join(root, 'data/postgres/PG_VERSION'));
  fs.writeFileSync(path.join(next, 'cyan-setup'), `#!${process.execPath}\nprocess.exit(1);\n`);
  await assert.rejects(upgrade(root, config, { backendVersion: 'v0.2.0', binaryDir: next, log() {} }), /compatibility protocol/);
  assert.equal((await status(root)).pid, before.pid);
  assert.equal(verify(root).version, 'v0.1.0');
});

test('external upgrade requires and preserves a supplied custom-format backup', async t => {
  const { root, config } = await project(t);
  config.database.mode = 'external';
  const previousDSN = process.env.GB_EXTERNAL_DSN;
  process.env.GB_EXTERNAL_DSN = 'host=example.invalid dbname=test';
  t.after(() => { if (previousDSN === undefined) delete process.env.GB_EXTERNAL_DSN; else process.env.GB_EXTERNAL_DSN = previousDSN; });
  const next = path.join(root, 'next'); binaries(next, 'new');
  await assert.rejects(upgrade(root, config, { backendVersion: 'v0.2.0', binaryDir: next }), /require --backup-file/);
  const dump = path.join(root, 'external.dump');
  fs.writeFileSync(dump, 'not a dump');
  await assert.rejects(upgrade(root, config, { backendVersion: 'v0.2.0', binaryDir: next, backupFile: dump }), /custom-format/);
  fs.writeFileSync(dump, 'PGDMP-example-fixture');
  const result = await upgrade(root, config, { backendVersion: 'v0.2.0', binaryDir: next, backupFile: dump, log() {} });
  assert.equal(fs.readFileSync(path.join(result.backup, 'database.dump'), 'utf8'), 'PGDMP-example-fixture');
});
