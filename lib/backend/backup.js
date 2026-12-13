const { executable, executables } = require('./platform');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { writeJSON, load, environment } = require('./config');
const { verify, digest, platform } = require('./install');
const { snapshot, ignoreBackups, externalBackup, incompleteUpgrade } = require('./upgrade');
const runtime = require('./process');

function hashFile(file) {
  const hash=crypto.createHash('sha256'), buffer=Buffer.alloc(1024*1024), fd=fs.openSync(file,'r');
  try { let count; while((count=fs.readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,count));return hash.digest('hex'); }
  finally { fs.closeSync(fd); }
}

function inventory(root, relative = '') {
  const result = {};
  for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const name = path.posix.join(relative, entry.name);
    if (name === 'backup.json') continue;
    if (entry.isSymbolicLink()) throw new Error(`Backup cannot contain symbolic links: ${name}`);
    if (entry.isDirectory()) Object.assign(result, inventory(root, name));
    else if (entry.isFile()) result[name] = hashFile(path.join(root, name));
    else throw new Error(`Unsupported backup entry: ${name}`);
  }
  return result;
}

function connectionOptions(dsn) {
  const result = {};
  if (/^postgres(?:ql)?:\/\//.test(dsn)) {
    const url = new URL(dsn);
    if (url.hostname) result.host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.port) result.port = url.port;
    if (url.username) result.user = decodeURIComponent(url.username);
    if (url.password) result.password = decodeURIComponent(url.password);
    if (url.pathname.length > 1) result.dbname = decodeURIComponent(url.pathname.slice(1));
    for (const [key, value] of url.searchParams) result[key] = value;
  } else {
    let rest = dsn.trim();
    while (rest) {
      const key = /^([a-z_]+)\s*=\s*/i.exec(rest);
      if (!key) throw new Error('Cannot parse GB_EXTERNAL_DSN for PostgreSQL backup tools.');
      rest = rest.slice(key[0].length);
      let value = '', quoted = rest.startsWith("'");
      if (quoted) rest = rest.slice(1);
      let closed = !quoted;
      while (rest) {
        const c = rest[0]; rest = rest.slice(1);
        if (c === '\\') { if (!rest) throw new Error('Invalid DSN escape.'); value += rest[0]; rest = rest.slice(1); }
        else if (quoted && c === "'") { closed = true; break; }
        else if (!quoted && /\s/.test(c)) break;
        else value += c;
      }
      if (!closed) throw new Error('Unterminated DSN value.');
      result[key[1]] = value; rest = rest.trimStart();
    }
  }
  for (const [key, value] of Object.entries(result)) {
    if (!/^[a-z_]+$/i.test(key) || /[\r\n]/.test(value) || value !== value.trim()) throw new Error('DSN contains values unsupported by the backup service file.');
  }
  return result;
}

async function pgTool(root, name, args, options = {}) {
  if (!require('./env').resolved(root).GB_EXTERNAL_DSN) throw new Error('Set GB_EXTERNAL_DSN for external Postgres backup/restore.');
  const directory = path.join(root, 'runtime', `pg-tools-${crypto.randomUUID()}`);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const service = path.join(directory, 'pg_service.conf');
  const pairs = connectionOptions(require('./env').resolved(root).GB_EXTERNAL_DSN);
  fs.writeFileSync(service, '[cyan_cli]\n' + Object.entries(pairs).map(([key,value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600 });
  const pgExecutable = options.pgBin ? path.join(path.resolve(options.pgBin), executable(name)) : executable(name);
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(pgExecutable, ['--no-password', ...(options.connect===false?[]:['--dbname=service=cyan_cli']), ...args], {
        stdio: ['ignore','inherit','inherit'], env: { ...process.env, PGSERVICEFILE: service, PGCONNECT_TIMEOUT: '10' },
      });
      child.once('error', error => reject(new Error(`Cannot run ${name}: ${error.message}. Install compatible PostgreSQL client tools or pass --pg-bin.`)));
      child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${name} failed (${code}); inspect its output.`)));
    });
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

async function restoreExternal(root,dump,options) {
  const directory=path.join(root,'runtime',`restore-sql-${crypto.randomUUID()}`);
  fs.mkdirSync(directory,{mode:0o700});
  try {
    const script=path.join(directory,'database.sql'), preamble=path.join(directory,'prepare.sql');
    await pgTool(root,'pg_restore',['--clean','--if-exists','--no-owner','--no-privileges',`--file=${script}`,dump],{...options,connect:false});
    fs.chmodSync(script,0o600);
    // --clean alone leaves tables created after the backup. Reset Cyan's
    // public schema and apply the archive in the same psql transaction.
    fs.writeFileSync(preamble,'DROP SCHEMA IF EXISTS public CASCADE;\nCREATE SCHEMA public;\n',{mode:0o600});
    await pgTool(root,'psql',['--no-psqlrc','--single-transaction','--set=ON_ERROR_STOP=1',`--file=${preamble}`,`--file=${script}`],options);
  } finally { fs.rmSync(directory,{recursive:true,force:true}); }
}

async function saveStopped(root, config, options = {}) {
  verify(root); ignoreBackups(root);
  const destination = path.join(root, 'backups', `${new Date().toISOString().replace(/[:.]/g,'-')}-${crypto.randomUUID().slice(0,8)}`);
  fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
  const external = config.database.mode === 'external';
  try {
    if (external && !options.backupFile) await pgTool(root, 'pg_dump', ['--format=custom', `--file=${path.join(destination,'database.dump')}`], options);
    snapshot(root, config, destination, external && options.backupFile ? externalBackup(options.backupFile) : null);
    const manifest = { backupVersion: 1, createdAt: new Date().toISOString(), databaseMode: config.database.mode, runtimeVersion: verify(root).version, files: inventory(destination) };
    writeJSON(path.join(destination,'backup.json'),manifest);
    return destination;
  } catch (error) {
    // Partial directories are never accepted by restore (no complete manifest).
    throw new Error(`${error.message} Incomplete backup: ${destination}`);
  }
}

async function backup(root, config, options = {}) {
  return runtime.exclusive(root, async () => {
    runtime.assertNoIncompleteRestore(root);
    if (!fs.existsSync(path.join(root,'data/installation.json'))) throw new Error('Backend is not initialized.');
    if (incompleteUpgrade(root)) throw new Error('Finish or recover the incomplete upgrade before creating a new backup.');
    environment(root,config);
    const running = runtime.isOwned(runtime.readState(root));
    if (running) await runtime.stop(root);
    try { return await saveStopped(root,config,options); }
    finally { if (running) await runtime.start(root,config); }
  });
}

function checkBackup(from) {
  const source = fs.realpathSync(path.resolve(from));
  const manifest = JSON.parse(fs.readFileSync(path.join(source,'backup.json'),'utf8'));
  if (manifest.backupVersion !== 1 || !['embedded','external'].includes(manifest.databaseMode)) throw new Error('Unsupported backup format.');
  const files = inventory(source);
  if (JSON.stringify(Object.entries(files).sort()) !== JSON.stringify(Object.entries(manifest.files || {}).sort())) throw new Error('Backup checksum verification failed; no data was changed.');
  const config = load(source).config;
  if (config.database.mode !== manifest.databaseMode) throw new Error('Backup database mode mismatch.');
  const lock = JSON.parse(fs.readFileSync(path.join(source,'cyan.backend.lock.json'),'utf8'));
  if (lock.platform !== platform()) throw new Error('Restore requires a backup from the same OS and architecture.');
  for (const name of executables()) if (digest(fs.readFileSync(path.join(source,'bin',name))) !== lock.binaries[name]) throw new Error('Backup executable hash mismatch.');
  if (!fs.existsSync(path.join(source,'data/installation.json'))) throw new Error('Backup does not contain initialized data.');
  if (manifest.databaseMode === 'external') externalBackup(path.join(source,'database.dump'));
  return { source, config, lock, manifest };
}

async function restore(root, currentConfig, options) {
  return runtime.exclusive(root, async () => {
    const saved = checkBackup(options.from);
    if (saved.config.database.mode !== currentConfig.database.mode) throw new Error('Restore requires matching database modes.');
    if(currentConfig.database.mode==='embedded') {
      const currentVersion=path.join(root,'data/postgres/PG_VERSION'), savedVersion=path.join(saved.source,'data/postgres/PG_VERSION');
      if(fs.existsSync(currentVersion)&&fs.existsSync(savedVersion)&&fs.readFileSync(currentVersion,'utf8').trim()!==fs.readFileSync(savedVersion,'utf8').trim())throw new Error('Embedded restore requires the same Postgres major version.');
    }
    const { platform } = require('./install');
    if (saved.lock.platform !== platform()) throw new Error('Restore requires binaries for this platform.');
    environment(root,saved.config);
    const wasRunning = runtime.isOwned(runtime.readState(root));
    if (wasRunning) await runtime.stop(root);
    let recovery;
    try { recovery = await saveStopped(root,currentConfig,options); }
    catch (error) { if (wasRunning) await runtime.start(root,currentConfig); throw error; }
    const stage = path.join(root,'runtime',`restore-${crypto.randomUUID()}`);
    fs.mkdirSync(stage,{mode:0o700});
    const journalFile=path.join(root,'runtime','restore.json');
    const journal={status:'restoring',source:saved.source,recovery,startedAt:new Date().toISOString()};
    writeJSON(journalFile,journal);
    let dataMoved=false, dataInstalled=false, binMoved=false, binInstalled=false, externalRestored=false;
    const configPath=path.join(root,'cyan.backend.json'), lockPath=path.join(root,'cyan.backend.lock.json');
    const oldConfig=fs.readFileSync(configPath), oldLock=fs.readFileSync(lockPath);
    try {
      fs.cpSync(path.join(saved.source,'data'),path.join(stage,'next-data'),{recursive:true});
      if (saved.config.database.mode==='embedded') fs.chmodSync(path.join(stage,'next-data','postgres'),0o700);
      fs.cpSync(path.join(saved.source,'bin'),path.join(stage,'next-bin'),{recursive:true});
      if (saved.config.database.mode==='external') {
        await restoreExternal(root,path.join(saved.source,'database.dump'),options);
        externalRestored=true;
      }
      fs.renameSync(path.join(root,'data'),path.join(stage,'previous-data')); dataMoved=true;
      fs.renameSync(path.join(stage,'next-data'),path.join(root,'data')); dataInstalled=true;
      fs.renameSync(path.join(root,'runtime','bin'),path.join(stage,'previous-bin')); binMoved=true;
      fs.renameSync(path.join(stage,'next-bin'),path.join(root,'runtime','bin')); binInstalled=true;
      writeJSON(configPath,saved.config); writeJSON(lockPath,saved.lock); verify(root);
      journal.status='restored'; writeJSON(journalFile,journal);
    } catch (error) {
      try {
        if (dataInstalled) fs.rmSync(path.join(root,'data'),{recursive:true,force:true});
        if (dataMoved) fs.renameSync(path.join(stage,'previous-data'),path.join(root,'data'));
        if (binInstalled) fs.rmSync(path.join(root,'runtime','bin'),{recursive:true,force:true});
        if (binMoved) fs.renameSync(path.join(stage,'previous-bin'),path.join(root,'runtime','bin'));
        fs.writeFileSync(configPath,oldConfig); fs.writeFileSync(lockPath,oldLock);
        if (externalRestored) await restoreExternal(root,path.join(recovery,'database.dump'),options);
        journal.status='aborted'; writeJSON(journalFile,journal);
        if (wasRunning) await runtime.start(root,currentConfig);
      } catch (recoveryError) {
        journal.status='failed'; journal.error=recoveryError.message; writeJSON(journalFile,journal);
        throw new Error(`Restore and recovery failed. Keep the backend stopped. Recovery backup: ${recovery}. ${recoveryError.message}`);
      }
      throw new Error(`Restore aborted; previous installation retained. ${error.message}. Recovery backup: ${recovery}`);
    }
    fs.rmSync(stage,{recursive:true,force:true});
    if (wasRunning) await runtime.start(root,saved.config);
    return { version:saved.lock.version,recovery,running:wasRunning };
  });
}

module.exports={backup,restore,checkBackup,connectionOptions,saveStopped};
