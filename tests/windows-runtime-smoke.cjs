// Runs actual release executables in a disposable installation; no production data.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),net=require('node:net'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {DEFAULT_VERSION}=require('../lib/backend/config');
const runtime=require('../lib/backend/process');
async function port(){const s=net.createServer();await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r)});const p=s.address().port;await new Promise(r=>s.close(r));return p}
(async()=>{
 if(!process.env.CYAN_TEST_BINARY_DIR)throw Error('Set CYAN_TEST_BINARY_DIR to native compiled backend executables.');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cyan-native-')),directory=path.join(root,'backend');
 const env={...process.env,GB_PORT:String(await port()),GB_PG_PORT:String(await port()),CYAN_ADMIN_PASSWORD:crypto.randomBytes(24).toString('hex')+'Aa1!'};
 function cli(args){return new Promise((resolve,reject)=>{const child=spawn(process.execPath,[path.resolve(__dirname,'../bin/index.js'),...args],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c);child.once('error',reject);child.once('exit',code=>code===0?resolve(output):reject(Error(output)))})}
 try{
  await cli(['create','backend','--dir',directory,'--binary-dir',path.resolve(process.env.CYAN_TEST_BINARY_DIR),'--backend-version',DEFAULT_VERSION,'--admin-email','native@example.com']);
  await cli(['backend','start','--dir',directory]);
  let state=JSON.parse(await cli(['backend','status','--dir',directory,'--json']));assert.equal(state.status,'running');assert(!('controlToken' in state));
  const tracked=runtime.readState(directory);assert(tracked.controlToken);assert(runtime.isOwned(tracked));
  const bad=await fetch(tracked.url+'/_cyan/control/stop',{method:'POST',headers:{'X-Cyan-Control':'wrong'}});assert.equal(bad.status,404);
  await cli(['backend','upgrade','--dir',directory,'--binary-dir',path.resolve(process.env.CYAN_TEST_BINARY_DIR),'--backend-version',DEFAULT_VERSION,'--force']);
  state=JSON.parse(await cli(['backend','status','--dir',directory,'--json']));assert.equal(state.status,'running');assert.notEqual(state.pid,tracked.pid);
  await cli(['backend','backup','--dir',directory]);
  await cli(['backend','stop','--dir',directory]);
  assert(!fs.existsSync(path.join(directory,'data/postgres/postmaster.pid')),'Postgres was orphaned');
  await cli(['backend','start','--dir',directory]);await cli(['backend','stop','--dir',directory]);
  assert(!fs.existsSync(path.join(directory,'data/postgres/postmaster.pid')));
  console.log('Passed native install, process identity, protected graceful shutdown, upgrade/restart, backup and embedded Postgres cleanup.');
 }finally{await runtime.stop(directory).catch(()=>{});if(!runtime.isOwned(runtime.readState(directory)))fs.rmSync(root,{recursive:true,force:true})}
})().catch(e=>{console.error(e.message);process.exitCode=1});
