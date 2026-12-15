const { executable } = require('./platform');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { environment, writeJSON } = require('./config');
const { verify } = require('./install');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const statePath = root => path.join(root, 'runtime', 'process.json');

function fingerprint(pid) {
  if (!Number.isInteger(pid) || pid < 2) return null;
  try {
    process.kill(pid, 0);
    if (process.platform === 'win32') {
      const command = `$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'; if ($null -eq $p) { exit 1 }; $p.CreationDate.ToUniversalTime().ToString('o') + '|' + $p.ExecutablePath + '|' + $p.CommandLine`;
      return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
    }
    return execFileSync('ps', ['-p', String(pid), '-o', 'lstart=', '-o', 'command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
}

function readState(root) {
  try { return JSON.parse(fs.readFileSync(statePath(root), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function isOwned(state) {
  return Boolean(state?.fingerprint && fingerprint(state.pid) === state.fingerprint);
}

async function exclusive(root, action) {
  const lock = path.join(root, 'runtime', 'operation.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let previous;
    try { previous = JSON.parse(fs.readFileSync(lock, 'utf8')); }
    catch { throw new Error('Backend operation lock is incomplete. Check no CLI operation is running before removing runtime/operation.lock.'); }
    if (fingerprint(previous.pid)) throw new Error('Another backend operation is running.');
    fs.unlinkSync(lock);
    return exclusive(root, action);
  }
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid }));
  fs.closeSync(fd);
  try { return await action(); } finally { fs.rmSync(lock, { force: true }); }
}

function endpoint(config) {
  let host = config.server.host;
  if (host === '0.0.0.0') host = '127.0.0.1';
  if (host === '::') host = '::1';
  return `http://${host.includes(':') ? `[${host}]` : host}:${config.server.port}`;
}

async function healthy(state) {
  try {
    const response = await fetch(`${state.url}/health`, { signal: AbortSignal.timeout(1000) });
    return response.ok && response.headers.get('x-cyan-instance') === state.instance;
  } catch { return false; }
}

async function assertPortAvailable(host, port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', error => reject(new Error(`Cannot listen on ${host}:${port}: ${error.code}`)));
    server.listen(port, host, () => server.close(resolve));
  });
}

function assertNoIncompleteRestore(root) {
	const restoreJournal = path.join(root,'runtime','restore.json');
	if (fs.existsSync(restoreJournal) && !['restored','aborted'].includes(JSON.parse(fs.readFileSync(restoreJournal,'utf8')).status)) throw new Error('Previous restore is incomplete. Inspect runtime/restore.json and its recovery backup before starting.');
}

async function start(root, config, timeout = 120000, options = {}) {
  assertNoIncompleteRestore(root);
  const previous = readState(root);
  if (isOwned(previous)) throw new Error(`Backend is already running (PID ${previous.pid}).`);
  if (process.platform === "win32" && !fingerprint(process.pid)) throw new Error("Windows process tracking requires PowerShell and Get-CimInstance. No backend was started.");
  const lock = verify(root);
  if(options.build!==false) await require("./extensions").build(root);
  else require("./extensions").production(root);
  const env = environment(root, config);
  await assertPortAvailable(config.server.host, config.server.port);
  if (config.database.mode === 'embedded') await assertPortAvailable('127.0.0.1', config.database.port);
  fs.rmSync(statePath(root), { force: true });
  const logs = path.join(root, 'runtime', 'logs');
  fs.mkdirSync(logs, { recursive: true, mode: 0o700 });
  const logFile = path.join(logs, 'server.log');
  const log = fs.openSync(logFile, 'a', 0o600);
  const instance = crypto.randomUUID();
  const controlToken = crypto.randomBytes(32).toString("hex");
  let child;
  try {
    child = spawn(path.join(root, 'runtime', 'bin', executable('cyan-server')), [], {
      cwd: root, env: { ...env, GB_INSTANCE_ID: instance, GB_CONTROL_TOKEN: controlToken }, detached: true, windowsHide: true,
      stdio: ['ignore', log, log],
    });
  } finally { fs.closeSync(log); }
  let spawnError;
  child.on('error', error => { spawnError = error; });
  let state;
  try {
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    const signature = fingerprint(child.pid);
    if (!signature) throw new Error(`Backend exited during startup. See ${logFile}`);
    state = { controlToken, pid: child.pid, fingerprint: signature, instance, url: endpoint(config), version: lock.version, startedAt: new Date().toISOString() };
    writeJSON(statePath(root), state);
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (!isOwned(state)) throw new Error(`Backend exited during startup. See ${logFile}`);
      if (await healthy(state)) {
        child.unref();
        const { controlToken, ...publicState } = state;
        return publicState;
      }
      await sleep(250);
    }
    throw new Error(`Startup timed out. See ${logFile}`);
  } catch (error) {
    // Only signal the child we created, never a PID from stale state.
    if (state && isOwned(state)) {
      try { await requestShutdown(state); } catch (shutdownError) {
        child.unref();
        throw new Error(`${error.message}. ${shutdownError.message}. Startup process tracking was preserved; retry cyan backend stop when the server is ready.`);
      }
      const deadline = Date.now() + 30000;
      while (isOwned(state) && Date.now() < deadline) await sleep(100);
      if (isOwned(state)) {
        child.unref();
        throw new Error(`${error.message}. Shutdown is still pending; use cyan backend status/stop.`);
      }
    }
    fs.rmSync(statePath(root), { force: true });
    throw error;
  }
}

// Windows process.kill(SIGTERM) is forceful and would orphan embedded Postgres.
async function requestShutdown(state) {
  if (process.platform !== 'win32') { process.kill(state.pid, 'SIGTERM'); return; }
  if (!state.controlToken) throw new Error('Runtime has no graceful Windows control token. Process tracking was preserved; inspect runtime/logs/server.log.');
  const response = await fetch(`${state.url}/_cyan/control/stop`, {
    method: 'POST', headers: { 'X-Cyan-Control': state.controlToken }, signal: AbortSignal.timeout(5000), redirect: 'error',
  });
  if (response.status !== 202) throw new Error('Graceful Windows shutdown was refused. Process tracking was preserved.');
}

async function stop(root, timeout = 30000) {
  const state = readState(root);
  if (!isOwned(state)) {
    fs.rmSync(statePath(root), { force: true });
    return false;
  }
  await requestShutdown(state);
  const deadline = Date.now() + timeout;
  while (isOwned(state) && Date.now() < deadline) await sleep(100);
  if (isOwned(state)) throw new Error('Graceful shutdown timed out. Process tracking was preserved; inspect runtime/logs/server.log.');
  fs.rmSync(statePath(root), { force: true });
  return true;
}

async function status(root) {
  const state = readState(root);
  if (!isOwned(state)) return { status: 'stopped', stale: Boolean(state) };
  const { controlToken, ...publicState } = state;
  return { ...publicState, status: await healthy(state) ? 'running' : 'unhealthy' };
}

module.exports = { exclusive, start, stop, status, readState, isOwned, fingerprint, endpoint,assertNoIncompleteRestore };
