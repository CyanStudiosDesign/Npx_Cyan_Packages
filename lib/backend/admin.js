const path = require('node:path');
const { spawn } = require('node:child_process');
const { load, environment } = require('./config');
const { executable } = require('./platform');
const { installedInfo } = require('./runtime-info');
const { target } = require('./projects');
const runtime = require('./process');

function validEmail(value) {
  return typeof value === 'string' &&
    /^[^<>\s@]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(value.trim());
}

async function passwordFor(options) {
  if (options.stdin) {
    let value = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
      value += chunk;
      if (Buffer.byteLength(value) > 74) throw new Error('Admin password must be 8–72 bytes.');
    }
    return value.replace(/\r?\n$/, '');
  }
  if (process.env.CYAN_ADMIN_PASSWORD !== undefined) return process.env.CYAN_ADMIN_PASSWORD;
  if (!process.stdin.isTTY) throw new Error('Use --stdin or set CYAN_ADMIN_PASSWORD for scripted recovery.');
  const answers = await require('prompts')([
    { type: 'password', name: 'password', message: 'New admin password' },
    { type: 'password', name: 'confirm', message: 'Confirm new password' },
  ], { onCancel: () => { throw new Error('Recovery cancelled.'); } });
  if (answers.password !== answers.confirm) throw new Error('Passwords do not match.');
  return answers.password;
}

async function recover(action, options) {
  const { root, config } = load(target(options.project, options.dir));
  if (!installedInfo(root)?.adminRecovery) throw new Error('Upgrade this backend to use admin recovery.');
  const args = ['--admin-action', action];
  if (action !== 'list') {
    if (!/^[1-9]\d*$/.test(options.id)) throw new Error('Use a positive admin ID.');
    args.push('--admin-id', options.id);
  }
  if (action === 'set-email') {
    if (!validEmail(options.email)) throw new Error('Enter a valid admin email address.');
    args.push('--admin-email', options.email.trim().toLowerCase());
  }
  const password = action === 'reset-password' ? await passwordFor(options) : undefined;
  if (password !== undefined && (Buffer.byteLength(password) < 8 || Buffer.byteLength(password) > 72)) {
    throw new Error('Admin password must be 8–72 bytes.');
  }
  await runtime.exclusive(root, async () => {
    const state = runtime.readState(root);
    if (config.database.mode === 'embedded' && runtime.isOwned(state)) args.push('--reuse-postgres');
    const env = environment(root, config);
    if (password !== undefined) env.GB_ADMIN_PASSWORD = password;
    await new Promise((resolve, reject) => {
      const child = spawn(path.join(root, 'runtime', 'bin', executable('cyan-setup')), args,
        { cwd: root, env, stdio: 'inherit', windowsHide: true });
      child.once('error', reject);
      child.once('exit', (code, signal) => code === 0
        ? resolve()
        : reject(new Error('Admin recovery failed (' + (signal || code) + ').')));
    });
  });
}

module.exports = { recover, validEmail };
