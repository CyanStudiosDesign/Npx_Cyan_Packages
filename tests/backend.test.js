const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { install, parseChecksums } = require('../lib/backend/install');
const { load, environment, writeJSON } = require('../lib/backend/config');
const { start, stop, status, fingerprint, exclusive } = require('../lib/backend/process');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cyan-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../registry/backend/cyan.backend.json')));
  config.database.mode = 'external';
  writeJSON(path.join(root, 'cyan.backend.json'), config);
  return { root, config };
}

async function runCLI(args, cwd, env = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, '../bin/index.js'), ...args], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    child.once('exit', code => resolve({ code, output }));
  });
}

test('configuration isolates persistent data and does not store external secrets', t => {
  const { root, config } = project(t);
  const before = process.env.GB_EXTERNAL_DSN;
  delete process.env.GB_EXTERNAL_DSN;
  try { assert.throws(() => environment(root, config), /GB_EXTERNAL_DSN/); }
  finally { if (before !== undefined) process.env.GB_EXTERNAL_DSN = before; }
  config.database.mode = 'embedded';
  const env = environment(root, config);
  assert.equal(env.GB_PG_DATA_PATH, path.join(root, 'data/postgres'));
  assert.equal(env.GB_PG_RUNTIME_PATH, path.join(root, 'runtime/postgres'));
  config.server.port = 70000;
  writeJSON(path.join(root, 'cyan.backend.json'), config);
  assert.throws(() => load(root), /Ports/);
});

test('manifest parser accepts release checksums', () => {
  assert.equal(parseChecksums(`${'a'.repeat(64)}  cyan-server_linux_amd64\n`).get('cyan-server_linux_amd64'), 'a'.repeat(64));
  assert.equal(parseChecksums(`${'b'.repeat(64)}  ../escape`).size, 0);
});

test('lifecycle handles readiness, duplicates, ports, shutdown, and stale PIDs', { timeout: 30000 }, async t => {
  const { root, config } = project(t);
  config.database.mode = 'embedded';
  config.server.port = await freePort();
  config.database.port = await freePort();
  const binaries = path.join(root, 'fixture');
  fs.mkdirSync(binaries);
  const fixture = `#!${process.execPath}\nconst http = require('node:http'); const s = http.createServer((req,res)=>{ res.setHeader('X-Cyan-Instance',process.env.GB_INSTANCE_ID); res.end('ok'); }); s.listen(Number(process.env.GB_PORT),process.env.GB_HOST); process.on('SIGTERM',()=>s.close(()=>process.exit(0)));\n`;
  fs.writeFileSync(path.join(binaries, 'cyan-server'), fixture);
  fs.writeFileSync(path.join(binaries, 'cyan-setup'), `#!${process.execPath}\nprocess.exit(0);\n`);
  await install(root, { version: 'v0.1.0', binaryDir: binaries });
  t.after(async () => { await stop(root); });
  const state = await start(root, config, 5000);
  assert.equal((await status(root)).status, 'running');
  await assert.rejects(start(root, config, 5000), /already running/);
  await assert.rejects(exclusive(root, () => exclusive(root, async () => {})), /Another backend operation/);
  assert.equal(await stop(root), true);
  assert.equal((await status(root)).status, 'stopped');
  assert.equal(await stop(root), false);
  const occupied = net.createServer();
  await new Promise(resolve => occupied.listen(config.server.port, config.server.host, resolve));
  try { await assert.rejects(start(root, config, 5000), /Cannot listen/); }
  finally { await new Promise(resolve => occupied.close(resolve)); }
  // A reused PID must not be signalled merely because it appears in process.json.
  writeJSON(path.join(root, 'runtime/process.json'), { ...state, pid: process.pid, fingerprint: `${fingerprint(process.pid)}-different` });
  assert.equal(await stop(root), false);
  assert.ok(fingerprint(process.pid));
  fs.appendFileSync(path.join(root, 'runtime/bin/cyan-server'), '// modified');
  await assert.rejects(start(root, config, 5000), /checksum mismatch/);
});

test('CLI preserves UI create alias and supports resumable backend initialization', async t => {
  const { root } = project(t);
  fs.rmSync(path.join(root, 'cyan.backend.json'));
  const ui = await runCLI(['create'], root);
  assert.equal(ui.code, 0, ui.output);
  assert.ok(fs.existsSync(path.join(root, 'cyan.config.json')));
  const uiAdd = await runCLI(['add', 'button', '--no-install'], root);
  assert.equal(uiAdd.code, 0, uiAdd.output);
  assert.ok(fs.existsSync(path.join(root, 'src/components/ui/buttons')));
  const binaries = path.join(root, 'binaries');
  fs.mkdirSync(binaries);
  for (const name of ['cyan-server', 'cyan-setup']) {
    fs.writeFileSync(path.join(binaries, name), `#!${process.execPath}\n${name === 'cyan-setup' ? "if (!process.env.GB_ADMIN_PASSWORD) process.exit(1);" : ''}\n`);
  }
  const env = { CYAN_ADMIN_PASSWORD: 'test-password-only' };
  const result = await runCLI(['create', 'backend', '--binary-dir', binaries, '--admin-email', 'test@example.com'], root, env);
  assert.equal(result.code, 0, result.output);
  const configPath = path.join(root, 'backend/cyan.backend.json');
  const saved = fs.readFileSync(configPath, 'utf8');
  assert.ok(!saved.includes(env.CYAN_ADMIN_PASSWORD));
  const again = await runCLI(['create', 'backend'], root);
  assert.equal(again.code, 0, again.output);
  assert.equal(fs.readFileSync(configPath, 'utf8'), saved);
  const dataMarker = path.join(root, 'backend/data/installation.json');
  const marker = fs.readFileSync(dataMarker, 'utf8');
  fs.rmSync(path.join(root, 'backend/runtime'), { recursive: true, force: true });
  const repaired = await runCLI(['create', 'backend', '--binary-dir', binaries], root);
  assert.equal(repaired.code, 0, repaired.output);
  assert.equal(fs.readFileSync(dataMarker, 'utf8'), marker);
  assert.ok(fs.existsSync(path.join(root, 'backend/runtime/bin/cyan-server')));
  const statusResult = await runCLI(['backend', 'status', '--json'], root);
  assert.equal(statusResult.code, 0, statusResult.output);
  assert.equal(JSON.parse(statusResult.output).status, 'stopped');
  const unsafe = await runCLI(['create', 'backend', '--dir', binaries], root, env);
  assert.equal(unsafe.code, 1);
  assert.match(unsafe.output, /not empty/);
});
