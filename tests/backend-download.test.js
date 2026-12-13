const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { installationVersion, prepare, activate, verify, latestVersion, digest } = require('../lib/backend/install');
const { platform, executable, executables, assetName } = require('../lib/backend/platform');

test('release platform names include Windows x64 .exe assets', () => {
  assert.equal(platform('win32', 'x64'), 'windows_amd64');
  assert.equal(executable('cyan-server', 'win32'), 'cyan-server.exe');
  assert.equal(assetName('cyan-server.exe', 'windows_amd64'), 'cyan-server_windows_amd64.exe');
  assert.equal(platform('darwin','arm64'), 'darwin_arm64');
  assert.equal(platform('linux','x64'), 'linux_amd64');
  assert.throws(() => platform('win32','arm64'), /x64 Node/);
});

test('downloads only the matching pair, checks hashes and preserves installed runtime on failure', async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cyan-download-'));
  const previous=global.fetch;
  t.after(()=>{global.fetch=previous;fs.rmSync(root,{recursive:true,force:true})});
  const target=platform(), version='v9.8.7', requested=[];
  const files=new Map(executables().map(name=>[assetName(name,target),Buffer.from(name)]));
  const sums=[...files].map(([name,bytes])=>`${digest(bytes)}  ${name}`).join('\n');
  global.fetch=async url=>{requested.push(String(url));const name=String(url).split('/').pop();return name==='SHA256SUMS'?new Response(sums):new Response(files.get(name),{status:files.has(name)?200:404})};
  activate(root,await prepare({version}));
  assert.equal(verify(root).source,'github-release');
  assert.equal(requested.length,3);
  assert(requested.every(url=>url.endsWith('/SHA256SUMS')||url.includes('_'+target)));
  const before=fs.readFileSync(path.join(root,'cyan.backend.lock.json'),'utf8');
  global.fetch=async url=>new Response(String(url).endsWith('SHA256SUMS')?sums:'corrupt');
  await assert.rejects(prepare({version}),/Checksum verification failed/);
  assert.equal(fs.readFileSync(path.join(root,'cyan.backend.lock.json'),'utf8'),before);
  global.fetch=async()=>new Response('unavailable',{status:404});
  await assert.rejects(prepare({version}),/Download failed \(404\)/);
  global.fetch=async()=>new Response('',{status:200});
  await assert.rejects(prepare({version}),/no verified/);
  // Already installed projects need no network to verify/start.
  assert.equal(verify(root).version,version);
});

test('latest release comes from GitHub and does not silently fall back to stale bundles',async t=>{
 const previous=global.fetch;t.after(()=>{global.fetch=previous});
 global.fetch=async()=>Response.json({tag_name:'v9.0.0'});assert.equal(await latestVersion(),'v9.0.0');
 global.fetch=async()=>new Response('',{status:503});await assert.rejects(latestVersion(),/Cannot find/);
 global.fetch=async()=>Response.json({tag_name:'../../invalid'});await assert.rejects(latestVersion(),/valid backend version/);
});

test('new projects use latest while explicit versions and existing installations remain pinned', async t => {
 const previous=global.fetch;t.after(()=>{global.fetch=previous});let calls=0;
 global.fetch=async()=>{calls++;return Response.json({tag_name:'v9.1.0'})};
 assert.equal(await installationVersion(),'v9.1.0');assert.equal(calls,1);
 assert.equal(await installationVersion({backendVersion:'v1.0.0'}),'v1.0.0');
 assert.equal(await installationVersion({}, {version:'v2.0.0'}),'v2.0.0');
 assert.equal(await installationVersion({binaryDir:'/local'}),require('../lib/backend/config').DEFAULT_VERSION);
 assert.equal(calls,1);
});
