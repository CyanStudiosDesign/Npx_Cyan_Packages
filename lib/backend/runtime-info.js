const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { executable } = require('./platform');
const cliVersion = require('../../package.json').version;

function runtimeInfo(file) {
  try {
    return JSON.parse(execFileSync(file, ['--runtime-info'], {
      encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
    }));
  } catch { return null; }
}

function installedInfo(root) {
  return runtimeInfo(path.join(root, 'runtime', 'bin', executable('cyan-setup')));
}

function compare(left, right) {
  const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  if (!version.test(left) || !version.test(right)) throw new Error('Invalid CLI compatibility version.');
  const a = left.split('.').map(BigInt);
  const b = right.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

function checkPrepared(binaries, backendVersion) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cyan-runtime-'));
  try {
    const name = executable('cyan-setup');
    const file = path.join(temp, name);
    fs.writeFileSync(file, binaries.find(binary => binary.name === name).bytes, { mode: 0o700 });
    const info = runtimeInfo(file);
    const minimum = info?.minimumCliVersion;
    if (minimum !== undefined && compare(cliVersion, minimum) < 0) {
      throw new Error('Harbour ' + backendVersion + ' requires cyanstudios ' + minimum +
        ' or newer. Run npm install -g cyanstudios@latest.');
    }
    return minimum;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

module.exports = { installedInfo, checkPrepared };
