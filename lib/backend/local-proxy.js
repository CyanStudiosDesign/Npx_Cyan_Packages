const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { executable } = require('./platform');
const { writeJSON } = require('./config');
const { verify } = require("./install");
const { installedInfo } = require('./runtime-info');
const { home } = require('./projects');
const runtime = require('./process');

async function urls(root, config, state) {
  const base = state?.url || runtime.endpoint(config);
  const direct = [base, base + '/api'];
  if (!config.project || !state?.instance || !installedInfo(root)?.localProxy) return direct;
  const { name } = config.project;
  const proxyRoot = path.join(home, 'proxy');
  const configFile = path.join(proxyRoot, 'routes.json');
  try {
    return await runtime.exclusive(proxyRoot, async () => {
      const settings = fs.existsSync(configFile)
        ? JSON.parse(fs.readFileSync(configFile, 'utf8'))
        : { Token: randomUUID(), Routes: {} };
      const web = 'web.' + name + '.localhost';
      const api = 'api.' + name + '.localhost';
      for (const [host, API] of [[web, false], [api, true]]) {
        settings.Routes[host] = { URL: state.url, Instance: state.instance, API };
      }
      writeJSON(configFile, settings);
      const probe = async () => {
        try {
          const response = await fetch('http://127.0.0.1/_cyan/proxy/' + settings.Token,
            { signal: AbortSignal.timeout(300), redirect: 'error' });
          return response.status === 204;
        } catch { return false; }
      };
      if (!await probe()) {
        // Keep the long-lived proxy outside the installation being upgraded.
        const name = executable('cyan-server');
        const checksum = verify(root).binaries[name];
        const binary = path.join(proxyRoot, executable('proxy-' + checksum));
        if (!fs.existsSync(binary)) {
          fs.copyFileSync(path.join(root, 'runtime', 'bin', name), binary, fs.constants.COPYFILE_EXCL);
          fs.chmodSync(binary, 0o700);
        }
        const child = spawn(binary,
          ['--local-proxy', configFile], { detached: true, stdio: 'ignore', windowsHide: true });
        let failed = false;
        child.on('error', () => { failed = true; });
        child.on('exit', () => { failed = true; });
        child.unref();
        for (let attempt = 0; attempt < 12; attempt++) {
          if (failed) break;
          await delay(100);
          if (await probe()) return ['http://' + web, 'http://' + api + '/api'];
        }
        return direct;
      }
      return ['http://' + web, 'http://' + api + '/api'];
    });
  } catch {
    return direct;
  }
}

module.exports = { urls };
