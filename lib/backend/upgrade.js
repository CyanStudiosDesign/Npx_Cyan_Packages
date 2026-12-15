const { executable, executables } = require('./platform');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { environment, writeJSON } = require('./config');
const { prepare, activate, latestVersion, verify } = require('./install');
const runtime = require('./process');

// Compare SemVer without converting arbitrarily large numeric identifiers to Number.
function versionParts(version) {
  const match = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*))?$/.exec(version);
  if (!match || match[4]?.split('.').some(part => /^\d+$/.test(part) && part.length > 1 && part[0] === '0')) {
    throw new Error(`Invalid backend version ${version}. Use SemVer such as v0.2.0.`);
  }
  return { core: match.slice(1, 4).map(BigInt), pre: match[4]?.split('.') };
}

function compareVersions(left, right) {
  const a = versionParts(left), b = versionParts(right);
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i] ? 1 : -1;
  if (!a.pre || !b.pre) return a.pre ? -1 : b.pre ? 1 : 0;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) return BigInt(x) > BigInt(y) ? 1 : -1;
    if (xn !== yn) return xn ? -1 : 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

function incompleteUpgrade(root) {
  const file = path.join(root, 'data', 'upgrade.json');
  if (!fs.existsSync(file)) return null;
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  return ['complete', 'aborted'].includes(state.status) ? null : state;
}

function externalBackup(file) {
  if (!file) throw new Error('External Postgres upgrades require --backup-file pointing to a recent custom-format pg_dump backup.');
  const resolved = path.resolve(file);
  const fd = fs.openSync(resolved, 'r');
  try {
    const header = Buffer.alloc(5);
    if (fs.readSync(fd, header, 0, 5, 0) !== 5 || header.toString() !== 'PGDMP') {
      throw new Error('External backup must be a custom-format pg_dump archive (pg_dump -Fc).');
    }
  } finally { fs.closeSync(fd); }
  return resolved;
}

function ignoreBackups(root) {
  const file = path.join(root, '.gitignore');
  const content = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!content.split(/\r?\n/).includes('backups/')) fs.appendFileSync(file, `${content && !content.endsWith('\n') ? '\n' : ''}backups/\n`);
}

function snapshot(root, config, destination, suppliedBackup) {
  const pgData = path.join(root, 'data', 'postgres');
  if (config.database.mode === 'embedded' && fs.existsSync(path.join(pgData, 'postmaster.pid'))) {
    throw new Error('Postgres still has a postmaster.pid file. Verify it has stopped before taking an offline backup.');
  }
  const tablespaces = path.join(pgData, 'pg_tblspc');
  if (config.database.mode === 'embedded' && fs.existsSync(tablespaces) && fs.readdirSync(tablespaces).length) {
    throw new Error('Automatic offline backup does not support external Postgres tablespaces. Back up and upgrade this installation manually.');
  }
  fs.cpSync(path.join(root, 'data'), path.join(destination, 'data'), {
    recursive: true, errorOnExist: true, force: false,
    filter: source => source !== path.join(root, 'data', 'upgrade.json'),
  });
  const savedPGData = path.join(destination, 'data', 'postgres');
  if (config.database.mode === 'embedded' && fs.existsSync(savedPGData)) fs.chmodSync(savedPGData, 0o700);
  fs.cpSync(path.join(root, 'runtime', 'bin'), path.join(destination, 'bin'), { recursive: true, errorOnExist: true, force: false });
  for (const name of ['cyan.backend.json', 'cyan.backend.lock.json']) fs.copyFileSync(path.join(root, name), path.join(destination, name));
  if (suppliedBackup) {
    const output = path.join(destination, 'database.dump');
    fs.copyFileSync(suppliedBackup, output);
    fs.chmodSync(output, 0o600);
  }
}

async function migrate(root, config) {
  await new Promise((resolve, reject) => {
    const child = spawn(path.join(root, 'runtime', 'bin', executable('cyan-setup')), ['--migrate-only'], {
      cwd: root, env: environment(root, config), stdio: ['ignore', 'inherit', 'inherit'],
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`Migration setup failed (${signal || code}).`)));
  });
}

function checkCompatibility(root, config, prepared) {
  const probe = path.join(root, 'runtime', `probe-${crypto.randomUUID()}`);
  fs.mkdirSync(probe, { mode: 0o700 });
  try {
    const probeFile = path.join(probe, executable('cyan-setup'));
    fs.writeFileSync(probeFile, prepared.binaries.find(binary => binary.name === executable('cyan-setup')).bytes, { mode: 0o700 });
    let info;
    try {
      info = JSON.parse(execFileSync(probeFile, ['--runtime-info'], {
        cwd: probe, env: environment(root, config), encoding: 'utf8', timeout: 10000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }));
    } catch { throw new Error('Target runtime does not support the upgrade compatibility protocol. Rebuild it with --runtime-info support.'); }
    if (info.upgradeProtocol !== 1 || info.configVersion !== config.configVersion) throw new Error('Target runtime is incompatible with this CLI or project configuration.');
    const manifest=path.join(root,'.harbour/extensions/manifest.json');
    if(fs.existsSync(manifest)&&info.extensionsApi!==JSON.parse(fs.readFileSync(manifest,'utf8')).apiVersion) throw new Error('Target runtime is incompatible with this project extension API; upgrade was not started.');
    const versionFile = path.join(root, 'data', 'postgres', 'PG_VERSION');
    if (config.database.mode === 'embedded' && fs.existsSync(versionFile)) {
      const major = fs.readFileSync(versionFile, 'utf8').trim();
      if (info.postgresMajor !== major) throw new Error(`Embedded Postgres major-version change (${major} → ${info.postgresMajor}) requires a separate database migration; runtime upgrade was not started.`);
    }
  } finally { fs.rmSync(probe, { recursive: true, force: true }); }
}

async function upgrade(root, config, options = {}) {
  return runtime.exclusive(root, async () => {
    runtime.assertNoIncompleteRestore(root);
    if (!fs.existsSync(path.join(root, 'data', 'installation.json'))) throw new Error('Initialize this backend before upgrading.');
    const previous = verify(root);
    const pending = incompleteUpgrade(root);
    if (pending && !options.force) throw new Error(`An earlier upgrade is incomplete. Backup: ${pending.backup}. Inspect it, then retry with --force.`);
    if (options.binaryDir && !options.backendVersion) throw new Error('Local upgrades require --backend-version to label the build explicitly.');
    const version = options.backendVersion || await latestVersion();
    const comparison = compareVersions(version, previous.version);
    if (comparison < 0) throw new Error('Downgrades are not supported: database migrations may be incompatible.');
    if (comparison === 0 && !options.force) return { changed: false, version };
    environment(root, config);
    if (config.database.mode !== 'external' && options.backupFile) throw new Error('--backup-file is only needed for external Postgres. Embedded backups are automatic.');
    const suppliedBackup = config.database.mode === 'external' ? externalBackup(options.backupFile) : null;
    const log = options.log || console.log;
    log(`Preparing backend ${previous.version} → ${version}; verifying both executables before stopping the server…`);
    const prepared = await prepare({ version, binaryDir: options.binaryDir });
    checkCompatibility(root, config, prepared);
    const wasRunning = runtime.isOwned(runtime.readState(root));
    ignoreBackups(root);
    const backup = path.join(root, 'backups', `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`);
    fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
    const journalFile = path.join(root, 'data', 'upgrade.json');
    const state = { from: previous.version, to: version, backup, databaseMode: config.database.mode, wasRunning, status: 'preparing', startedAt: new Date().toISOString() };
    const record = () => { writeJSON(path.join(backup, 'upgrade.json'), state); writeJSON(journalFile, state); };
    record();
    let migrationsStarted = false;
    let activated = false;
    let snapshotComplete = false;
    try {
      if (wasRunning) { log('Stopping backend for backup…'); await runtime.stop(root); }
      snapshot(root, config, backup, suppliedBackup);
      snapshotComplete = true;
      state.status = 'backed-up'; record();
      log(`Backup saved to ${backup}`);
      activate(root, prepared);
      activated = true;
      state.status = 'migrating'; record();
      migrationsStarted = true;
      await migrate(root, config);
      state.status = 'restarting'; record();
      if (wasRunning) await runtime.start(root, config);
      state.status = 'complete'; state.finishedAt = new Date().toISOString(); record();
      return { changed: true, version, backup, running: wasRunning };
    } catch (error) {
      // Once setup has run, database changes may have committed. Never restore old
      // executables automatically against a possibly newer schema.
      if (!migrationsStarted && activated && snapshotComplete) {
        const oldLock = JSON.parse(fs.readFileSync(path.join(backup, 'cyan.backend.lock.json'), 'utf8'));
        activate(root, {
          lock: oldLock,
          binaries: executables().map(name => ({ name, bytes: fs.readFileSync(path.join(backup, 'bin', name)) })),
        });
      }
      state.status = migrationsStarted || pending ? 'failed' : 'aborted';
      state.error = error.message; record();
      if (!migrationsStarted && wasRunning && !runtime.isOwned(runtime.readState(root)) && !pending) {
        try { await runtime.start(root, config); }
        catch (restartError) { throw new Error(`${error.message} Old runtime could not restart: ${restartError.message}. Backup: ${backup}`); }
      }
      throw new Error(`${error.message} ${migrationsStarted ? 'Upgrade is incomplete; do not downgrade executables against this database. Inspect logs and retry upgrade --force with a corrected build, or restore the complete backup.' : 'Upgrade was aborted before migrations.'} Backup: ${backup}`);
    }
  });
}

module.exports = { upgrade, compareVersions, incompleteUpgrade, snapshot, ignoreBackups, externalBackup };
