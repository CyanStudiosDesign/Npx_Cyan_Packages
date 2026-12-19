const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { CONFIG, writeJSON } = require('./config');
const runtime = require('./process');

const home = path.resolve(process.env.CYAN_STATE_DIR || path.join(os.homedir(), '.cyan'));
const registry = path.join(home, 'projects.json');

function nameOf(value) {
  const name = String(value).trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) {
    throw new Error('Use a project name with 1–63 letters, digits or hyphens.');
  }
  return name;
}

function read() {
  try { return JSON.parse(fs.readFileSync(registry, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function target(name, dir) {
  if (!name) return dir;
  if (dir) throw new Error('Choose a project name or --dir.');
  const project = read().find(entry => entry.name === nameOf(name));
  if (!project) throw new Error('Unknown backend project: ' + name);
  if (!available(project)) throw new Error('Project folder is missing or moved: ' + project.root);
  return project.root;
}

function available(project) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(project.root, CONFIG), 'utf8'));
    return config.project?.id === project.id;
  } catch { return false; }
}

function register(root, requested, config, { relink = false } = {}) {
  const name = nameOf(requested);
  const entries = read();
  const previous = entries.find(entry => entry.name === name);
  if (previous && previous.root !== root &&
      (!relink || available(previous) || previous.id !== config.project?.id)) {
    throw new Error('Project name "' + name + '" is already registered at ' + previous.root);
  }
  if (config.project && config.project.name !== name) {
    throw new Error('This installation is already named ' + config.project.name);
  }
  config.project ||= { name, id: randomUUID() };
  writeJSON(path.join(root, CONFIG), config);
  writeJSON(registry, [...entries.filter(entry => entry.name !== name),
    { ...config.project, root }]);
}

async function list(running) {
  return (await Promise.all(read().map(async project => {
    if (!available(project)) return { ...project, status: 'missing' };
    try {
      const { status } = await runtime.status(project.root);
      return { ...project, status };
    } catch { return { ...project, status: 'unavailable' }; }
  }))).filter(project => !running || project.status === 'running');
}

function portAvailable(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function allocatePorts(root, config) {
  const reserved = new Set([80]);
  for (const entry of read()) {
    if (entry.root === root || !available(entry)) continue;
    const other = JSON.parse(fs.readFileSync(path.join(entry.root, CONFIG), "utf8"));
    reserved.add(other.server.port);
    if (other.database.mode === 'embedded') reserved.add(other.database.port);
  }
  async function allocate(preferred) {
    for (let port = preferred; port <= 65535; port += 1) {
      if (!reserved.has(port) && await portAvailable(port)) {
        reserved.add(port);
        return port;
      }
    }
    throw new Error('No available port at or above ' + preferred);
  }
  config.server.port = await allocate(config.server.port);
  if (config.database.mode === 'embedded') {
    config.database.port = await allocate(config.database.port);
  }
}

async function unregister(value) {
  const name = nameOf(value);
  await runtime.exclusive(home, async () => {
    const entries = read();
    const entry = entries.find(project => project.name === name);
    if (!entry) throw new Error('Unknown backend project: ' + name);
    if (available(entry)) throw new Error('Project folder still exists: ' + entry.root);
    writeJSON(registry, entries.filter(project => project.name !== name));
  });
}

module.exports = { unregister, home, register, target, list, allocatePorts, nameOf };
