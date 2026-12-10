const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const packageRoot = path.resolve(__dirname, '..');
const cli = path.join(packageRoot, 'bin/index.js');
const binaryDir = process.argv[2] && path.resolve(process.argv[2]);
if (!binaryDir) throw Error('Usage: npm run test:backend -- /absolute/path/to/binary-directory');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cyan-real-smoke-'));
let restoredRoot;
const password = crypto.randomBytes(18).toString('hex');
async function port() { const s=net.createServer(); await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r)}); const p=s.address().port; await new Promise(r=>s.close(r)); return p; }
async function run(args, directory = root) { await new Promise((resolve,reject)=>{ const c=spawn(process.execPath,[cli,...args,'--dir',directory],{env:{...process.env,CYAN_ADMIN_PASSWORD:password},stdio:'inherit'});c.once('error',reject);c.once('exit',code=>code===0?resolve():reject(Error(`CLI failed: ${args.join(' ')} (${code})`))); }); }
async function request(base, route, options={}) { const r=await fetch(base+route, options);if(!r.ok)throw Error(`${route}: ${r.status} ${await r.text()}`);return r; }
(async()=>{
console.log(`Smoke project: ${root}`);
const config=JSON.parse(fs.readFileSync(path.join(packageRoot,'registry/backend/cyan.backend.json')));
config.server.port=await port();config.database.port=await port();fs.writeFileSync(path.join(root,'cyan.backend.json'),JSON.stringify(config));
try {
await run(['create','backend','--binary-dir',binaryDir,'--admin-email','smoke@example.com']);
await run(['backend','start']);
const base=`http://127.0.0.1:${config.server.port}`;
const html=await (await request(base,'/login')).text();if(!html.includes('_app/'))throw Error('Dashboard assets missing');
const asset=html.match(/(?:src|href)="([^"]*\/[^" ]+\.(?:js|css))"/);if(asset)await request(base,new URL(asset[1],base).pathname);
const login=await request(base,'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'smoke@example.com',password})});
const cookie=login.headers.get('set-cookie').split(';')[0];
await request(base,'/tables',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({name:'notes',columns:[{name:'title',type:'TEXT'}]})});
await request(base,'/api/notes',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({title:'Persist me'})});
await run(['backend','status','--json']);
await run(['backend','stop']);
await run(['backend','start']);
const rows=await (await request(base,'/api/notes',{headers:{Cookie:cookie}})).json();if(rows.length!==1||rows[0].title!=='Persist me')throw Error('Data did not persist');
await run(['backend','upgrade','--backend-version','v0.2.0','--binary-dir',binaryDir]);
const upgraded=await (await request(base,'/api/notes',{headers:{Cookie:cookie}})).json();if(upgraded.length!==1||upgraded[0].title!=='Persist me')throw Error('Upgrade lost data or sessions');
const lock=JSON.parse(fs.readFileSync(path.join(root,'cyan.backend.lock.json')));if(lock.version!=='v0.2.0')throw Error('Upgrade did not record the target version');
const upgrade=JSON.parse(fs.readFileSync(path.join(root,'data/upgrade.json')));if(upgrade.status!=='complete'||!fs.existsSync(path.join(upgrade.backup,'data/postgres/PG_VERSION')))throw Error('Upgrade backup is incomplete');
await run(['backend','stop']);await run(['backend','status','--json']);
// Prove the cold backup is usable by starting a separate restored installation.
restoredRoot=fs.mkdtempSync(path.join(os.tmpdir(),'cyan-restore-smoke-'));
fs.cpSync(path.join(upgrade.backup,'data'),path.join(restoredRoot,'data'),{recursive:true});
fs.chmodSync(path.join(restoredRoot,'data/postgres'),0o700);
fs.cpSync(path.join(upgrade.backup,'bin'),path.join(restoredRoot,'runtime/bin'),{recursive:true});
fs.cpSync(path.join(root,'runtime/postgres'),path.join(restoredRoot,'runtime/postgres'),{recursive:true});
fs.copyFileSync(path.join(upgrade.backup,'cyan.backend.lock.json'),path.join(restoredRoot,'cyan.backend.lock.json'));
const restoredConfig=JSON.parse(fs.readFileSync(path.join(upgrade.backup,'cyan.backend.json')));
restoredConfig.server.port=await port();restoredConfig.database.port=await port();
fs.writeFileSync(path.join(restoredRoot,'cyan.backend.json'),JSON.stringify(restoredConfig));
await run(['backend','start'],restoredRoot);
const restored=await (await request(`http://127.0.0.1:${restoredConfig.server.port}`,'/api/notes',{headers:{Cookie:cookie}})).json();
if(restored.length!==1||restored[0].title!=='Persist me')throw Error('Backup restore lost records');
await run(['backend','stop'],restoredRoot);
console.log('PASS: real Postgres setup, dashboard, auth, CRUD, restart, backed-up upgrade, backup restore, and shutdown.');
} finally { try{await run(['backend','stop']);}catch{} if(restoredRoot){try{await run(['backend','stop'],restoredRoot);}catch{}} }
})().catch(e=>{console.error(e.message);process.exitCode=1});
