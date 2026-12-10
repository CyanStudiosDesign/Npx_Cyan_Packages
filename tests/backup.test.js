const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const {backup,restore,checkBackup,connectionOptions}=require('../lib/backend/backup');
const {install,verify}=require('../lib/backend/install');
const {writeJSON}=require('../lib/backend/config');
const {start,stop,status}=require('../lib/backend/process');

async function freePort(){const s=net.createServer();await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r)});const port=s.address().port;await new Promise(r=>s.close(r));return port;}
async function project(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cyan-backup-'));
 const config=JSON.parse(fs.readFileSync(path.join(__dirname,'../registry/backend/cyan.backend.json')));
 config.server.port=await freePort();config.database.port=await freePort();
 writeJSON(path.join(root,'cyan.backend.json'),config);writeJSON(path.join(root,'data/installation.json'),{initializedAt:'original'});
 fs.mkdirSync(path.join(root,'data/postgres'),{mode:0o700});fs.writeFileSync(path.join(root,'data/postgres/PG_VERSION'),'18');
 fs.mkdirSync(path.join(root,'data/uploads'));fs.writeFileSync(path.join(root,'data/uploads/example'),'file-content');
 fs.writeFileSync(path.join(root,'data/records'),'original-records');
 const local=path.join(root,'local');fs.mkdirSync(local);
 fs.writeFileSync(path.join(local,'cyan-server'),`#!${process.execPath}\nconst http=require('node:http');const server=http.createServer((q,r)=>{r.setHeader('X-Cyan-Instance',process.env.GB_INSTANCE_ID);r.end('ok')});server.listen(+process.env.GB_PORT,process.env.GB_HOST);process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`);
 fs.writeFileSync(path.join(local,'cyan-setup'),`#!${process.execPath}\nprocess.exit(0);`);
 await install(root,{version:'v0.1.0',binaryDir:local});
 t.after(async()=>{await stop(root);fs.rmSync(root,{recursive:true,force:true})});return{root,config};
}

test('standalone backup and restore preserve data, uploads, runtime and running state',async t=>{
 const {root,config}=await project(t);await start(root,config,5000);
 const saved=await backup(root,config);assert.equal((await status(root)).status,'running');
 assert.equal(checkBackup(saved).manifest.databaseMode,'embedded');
 fs.writeFileSync(path.join(root,'data/records'),'new-records');fs.writeFileSync(path.join(root,'data/uploads/example'),'new-file');
 const result=await restore(root,config,{from:saved});assert.equal(result.running,true);
 assert.equal(fs.readFileSync(path.join(root,'data/records'),'utf8'),'original-records');
 assert.equal(fs.readFileSync(path.join(root,'data/uploads/example'),'utf8'),'file-content');
 assert.equal(fs.readFileSync(path.join(result.recovery,'data/records'),'utf8'),'new-records');
 assert.equal(fs.statSync(path.join(root,'data/postgres')).mode&0o777,0o700);assert.equal(verify(root).version,'v0.1.0');
});

test('backup tampering and symlinks are rejected before stopping the running instance',async t=>{
 const {root,config}=await project(t);const saved=await backup(root,config);await start(root,config,5000);const before=await status(root);
 fs.appendFileSync(path.join(saved,'data/records'),'tampered');
 await assert.rejects(restore(root,config,{from:saved}),/checksum/);assert.equal((await status(root)).pid,before.pid);
 fs.symlinkSync(path.join(root,'data/records'),path.join(saved,'data/symlink'));
 assert.throws(()=>checkBackup(saved),/symbolic/);
});

test('stopped backups and restores remain stopped',async t=>{
 const {root,config}=await project(t);const saved=await backup(root,config);await restore(root,config,{from:saved});assert.equal((await status(root)).status,'stopped');
});

test('a restore filesystem failure retains current data and restarts the previous runtime',async t=>{
 const {root,config}=await project(t);const saved=await backup(root,config);
 fs.writeFileSync(path.join(root,'data/records'),'latest-records');await start(root,config,5000);
 const rename=fs.renameSync;let failed=false;
 fs.renameSync=(from,to)=>{if(!failed&&path.basename(from)==='next-data'&&to===path.join(root,'data')){failed=true;throw Error('simulated restore filesystem failure')}return rename(from,to)};
 try{await assert.rejects(restore(root,config,{from:saved}),/Restore aborted/)}finally{fs.renameSync=rename}
 assert.ok(failed);assert.equal(fs.readFileSync(path.join(root,'data/records'),'utf8'),'latest-records');assert.equal((await status(root)).status,'running');
});

test('external connection parsing preserves quoting and keeps credentials out of argv',()=>{
 assert.deepEqual(connectionOptions("host=localhost port=5432 dbname=app user=demo password='has \\'quote and space' sslmode=require"),{host:'localhost',port:'5432',dbname:'app',user:'demo',password:"has 'quote and space",sslmode:'require'});
 assert.equal(connectionOptions('postgresql://demo:secret%21@localhost:5432/app?sslmode=require').password,'secret!');
 assert.throws(()=>connectionOptions("password='unterminated"),/Unterminated/);
 assert.throws(()=>connectionOptions('postgresql://demo:bad%0Avalue@localhost/app'),/unsupported/);
});
