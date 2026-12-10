// Integration: npm run test:mvp -- /absolute/path/Go-Backend/dist/<platform>
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const pkg=path.resolve(__dirname,'..'), cli=path.join(pkg,'bin/index.js');
const binaries=process.argv[2]&&path.resolve(process.argv[2]);
if(!binaries)throw Error('Pass the built backend binary directory.');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'cyan-mvp-'));
const password=crypto.randomBytes(20).toString('hex');
const messages=[];
let externalRoot;
let passed=false;
const mail=net.createServer(socket=>{
 socket.write('220 localhost test SMTP\r\n');let buffer='',data=false,body='';
 socket.on('data',chunk=>{buffer+=chunk;let index;while((index=buffer.indexOf('\r\n'))>=0){const line=buffer.slice(0,index);buffer=buffer.slice(index+2);
 if(data){if(line==='.'){messages.push(body);body='';data=false;socket.write('250 queued\r\n')}else body+=line+'\n';continue;}
 if(/^EHLO|^HELO/.test(line))socket.write('250 localhost\r\n');else if(line==='DATA'){data=true;socket.write('354 send data\r\n')}else if(line==='QUIT'){socket.end('221 bye\r\n')}else socket.write('250 ok\r\n');
 }});
});
const env={...process.env,CYAN_ADMIN_PASSWORD:password};
async function freePort(){const s=net.createServer();await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r)});const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function run(args,directory=root,extraEnv={}){return new Promise((resolve,reject)=>{let output='';const child=spawn(process.execPath,[cli,...args,'--dir',directory],{env:{...env,...extraEnv},stdio:['ignore','pipe','pipe']});child.stdout.on('data',data=>{output+=data});child.stderr.on('data',data=>{output+=data});child.once('error',reject);child.once('exit',code=>{if(code===0)resolve(output);else reject(Error(`CLI ${args.join(' ')} failed (${code}): ${output}`))});});}
let base;
async function request(route,{method='GET',body,token,cookie,raw}={},status=200,url=base){
 const headers={};if(token)headers.Authorization=`Bearer ${token}`;if(cookie)headers.Cookie=cookie;
 if(body!==undefined&&!(body instanceof FormData))headers['Content-Type']='application/json';
 const response=await fetch(url+route,{method,headers,body:raw??(body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body))});
 const text=await response.text();assert.equal(response.status,status,`${method} ${route}: ${text}`);
 return {response,text,data:response.headers.get('content-type')?.includes('application/json')?JSON.parse(text):null};
}
async function emailToken(recipient,purpose){const deadline=Date.now()+10000;while(Date.now()<deadline){const index=messages.findIndex(message=>message.includes(`To: ${recipient}`)&&message.includes(`/account/${purpose}#token=`));if(index>=0){const body=messages.splice(index,1)[0];return body.match(/#token=([^\s]+)/)[1]}await new Promise(r=>setTimeout(r,100));}throw Error(`Email not delivered for ${purpose}`);}
function sql(query){const config=JSON.parse(fs.readFileSync(path.join(root,'cyan.backend.json'))),creds=JSON.parse(fs.readFileSync(path.join(root,'data/runtime/credentials.json')));return execFileSync(process.env.CYAN_TEST_PG_BIN?path.join(process.env.CYAN_TEST_PG_BIN,'psql'):'psql',['-h','127.0.0.1','-p',String(config.database.port),'-U',config.database.user,'-d',config.database.name,'-tAc',query],{env:{...process.env,PGPASSWORD:creds.password},encoding:'utf8'}).trim();}

(async()=>{
 await new Promise(r=>mail.listen(0,'127.0.0.1',r));
 const config=JSON.parse(fs.readFileSync(path.join(pkg,'registry/backend/cyan.backend.json')));config.server.port=await freePort();config.database.port=await freePort();
 base=`http://127.0.0.1:${config.server.port}`;
 Object.assign(env,{GB_SMTP_HOST:'127.0.0.1',GB_SMTP_PORT:String(mail.address().port),GB_SMTP_FROM:'cyan@example.com',GB_SMTP_USER:'',GB_SMTP_PASSWORD:'',GB_PUBLIC_URL:base,GB_SMTP_ALLOW_INSECURE:'true'});
 fs.writeFileSync(path.join(root,'cyan.backend.json'),JSON.stringify(config));
 if(process.env.CYAN_TEST_PG_CACHE)fs.cpSync(process.env.CYAN_TEST_PG_CACHE,path.join(root,'runtime/postgres/cache'),{recursive:true});
 console.log(`MVP smoke project: ${root}`);
 try{
 console.log('Initializing real Postgres and backend…');
 await run(['create','backend','--binary-dir',binaries,'--admin-email','admin@example.com']);await run(['backend','start']);
 const admin=(await request('/auth/login',{method:'POST',body:{email:'admin@example.com',password}})).response.headers.get('set-cookie').split(';')[0];
 const settings={enabled:true,allow_registration:true,allow_login:true,session_ttl_seconds:86400,require_email_verification:false};
 await request('/auth/config',{method:'PUT',cookie:admin,body:settings});
 const alice=(await request('/api/auth/register',{method:'POST',body:{email:'alice@example.com',password}},201)).data;
 const bob=(await request('/api/auth/register',{method:'POST',body:{email:'bob@example.com',password}},201)).data;
 let aliceToken=(await request('/api/auth/login',{method:'POST',body:{email:alice.email,password}})).data.access_token;
 let bobToken=(await request('/api/auth/login',{method:'POST',body:{email:bob.email,password}})).data.access_token;
 await request('/tables',{method:'POST',cookie:admin,body:{name:'notes',columns:[{name:'title',type:'TEXT'},{name:'score',type:'INTEGER',required:true},{name:'user_id',type:'UUID'},{name:'attachment',type:'FILE'}]}},201);
 for(const operation of ['create','read','update','delete'])await request(`/tables/notes/rules/${operation}`,{method:'PUT',cookie:admin,body:{rule:'owner',owner_column:'user_id'}});
 const ids=[];for(const [title,score]of [['Alpha',3],['Beta',2],['Zed',1]])ids.push((await request('/api/notes',{method:'POST',token:aliceToken,body:{title,score}},201)).data.id);
 const id=ids[0];await request('/api/notes',{method:'POST',token:bobToken,body:{title:'Bob',score:100}},201);
 assert.equal((await request(`/api/notes/${id}`,{token:aliceToken})).data.user_id,alice.id);
 for(const method of ['GET','PATCH','DELETE'])await request(`/api/notes/${id}`,{method,token:bobToken,...(method==='PATCH'?{body:{title:'steal'}}:{})},404);
 await request(`/api/notes/${id}`,{method:'PATCH',token:aliceToken,body:{user_id:bob.id}},400);
 await request('/api/notes',{method:'POST',token:aliceToken,body:{title:'spoof',score:1,user_id:bob.id}},400);
 await request('/tables',{method:'POST',cookie:admin,body:{name:'limited',columns:[{name:'title',type:'TEXT'}]}},201);
 await request('/tables/limited/rules/read',{method:'PUT',cookie:admin,body:{rule:'public'}});
 await request('/api/limited',{method:'POST',token:aliceToken,body:{title:'forbidden'}},401);
 let page=(await request('/api/notes?envelope=true&perPage=1&sort=-score',{token:aliceToken})).data;assert.equal(page.totalItems,3);assert.equal(page.items[0].score,3);
 page=(await request('/api/notes?envelope=true&perPage=1&page=2&sort=-score',{token:aliceToken})).data;assert.equal(page.items[0].score,2);
 page=(await request('/api/notes?envelope=true&filter='+encodeURIComponent(JSON.stringify({score:{gte:2}})),{token:aliceToken})).data;assert.equal(page.totalItems,2);
 page=(await request('/api/notes?envelope=true&filter='+encodeURIComponent(JSON.stringify({user_id:{eq:bob.id}})),{token:aliceToken})).data;assert.equal(page.totalItems,0);
 assert.equal((await request('/api/notes?q=Alpha',{token:aliceToken})).data.length,1);
 for(const query of ['perPage=201','page=-1','sort=title;DROP','filter='+encodeURIComponent('{"missing":{"eq":1}}')])await request('/api/notes?'+query,{token:aliceToken},400);
 for(const body of [{title:'missing score'},{score:'not a number'},{score:1,unknown:true}])await request('/api/notes',{method:'POST',token:aliceToken,body},400);
 await request('/api/notes',{method:'POST',token:aliceToken,raw:'{"score":1} {"score":2}'},400);
 for(const table of ['auth_action_tokens','file_fields','file_objects'])await request('/api/'+table,{cookie:admin},404);
 console.log('PASS: authorization isolation, immutable ownership, bounded queries, and validation.');

 const upload=async(content,type='text/plain',token=aliceToken,status=201)=>{const form=new FormData();form.set('file',new Blob([content],{type}),'attachment.txt');return request(`/api/notes/${id}/files/attachment`,{method:'POST',token,body:form},status);};
 await upload('private attachment');
 await request(`/api/notes/${id}/files/attachment`,{},401);
 await request(`/api/notes/${id}/files/attachment`,{token:bobToken},404);
 assert.equal((await request(`/api/notes/${id}/files/attachment`,{token:aliceToken})).text,'private attachment');
 await upload('wrong owner','text/plain',bobToken,404);
 await request(`/api/notes/${id}`,{method:'PATCH',token:aliceToken,body:{attachment:'spoof'}},400);
 await request(`/api/notes/${id}/files/attachment`,{method:'DELETE',token:bobToken},404);
 await upload('<html><script>alert(1)</script></html>','text/html',aliceToken,400);
 const fileConfig={protected:true,max_bytes:10,mime_types:['text/plain']};
 await request('/tables/notes/files/attachment',{method:'PUT',cookie:admin,body:fileConfig});
 await upload('this is larger than ten bytes','text/plain',aliceToken,413);
 await request('/tables/notes/files/attachment',{method:'PUT',cookie:admin,body:{...fileConfig,protected:false,max_bytes:1024}});
 assert.equal((await request(`/api/notes/${id}/files/attachment`)).text,'private attachment');
 await request('/tables/notes/files/attachment',{method:'PUT',cookie:admin,body:{...fileConfig,max_bytes:1024}});
 await request('/tables',{method:'POST',cookie:admin,body:{name:'file_cleanup',columns:[{name:'attachment',type:'FILE'}]}},201);
 const cleanupID=(await request('/api/file_cleanup',{method:'POST',cookie:admin,body:{}},201)).data.id;
 const cleanupForm=new FormData();cleanupForm.set('file',new Blob(['cleanup me'],{type:'text/plain'}),'cleanup.txt');
 const cleanupFile=(await request(`/api/file_cleanup/${cleanupID}/files/attachment`,{method:'POST',cookie:admin,body:cleanupForm},201)).data;
 const cleanupPath=path.join(root,'data/uploads',cleanupFile.id.replaceAll('-',''));assert.ok(fs.existsSync(cleanupPath));
 await request('/tables/file_cleanup',{method:'DELETE',cookie:admin});assert.ok(!fs.existsSync(cleanupPath));
 console.log('PASS: protected uploads, download isolation, MIME/size checks, and explicit public files.');

 await request('/auth/config',{method:'PUT',cookie:admin,body:{...settings,require_email_verification:true}});
 await request('/api/auth/login',{method:'POST',body:{email:bob.email,password}},403);
 await request('/api/auth/email/verification/request',{method:'POST',body:{email:alice.email}},202);
 const verification=await emailToken(alice.email,'verify');
 await request('/api/auth/email/verification/confirm',{method:'POST',body:{token:verification}});
 await request('/api/auth/email/verification/confirm',{method:'POST',body:{token:verification}},401);
 aliceToken=(await request('/api/auth/login',{method:'POST',body:{email:alice.email,password}})).data.access_token;
 assert.equal((await request('/api/auth/me',{token:aliceToken})).data.email_verified,true);
 await request('/api/auth/email/verification/request',{method:'POST',body:{email:bob.email}},202);const expiredVerify=await emailToken(bob.email,'verify');
 sql("UPDATE auth_action_tokens SET expires_at=now()-interval '1 second' WHERE purpose='verify'");
 await request('/api/auth/email/verification/confirm',{method:'POST',body:{token:expiredVerify}},401);
 const known=await request('/api/auth/password/reset/request',{method:'POST',body:{email:alice.email}},202);
 const unknown=await request('/api/auth/password/reset/request',{method:'POST',body:{email:'missing@example.com'}},202);assert.deepEqual(known.data,unknown.data);
 const reset=await emailToken(alice.email,'reset');const newPassword=crypto.randomBytes(18).toString('hex');
 await request('/api/auth/password/reset/confirm',{method:'POST',body:{token:reset,new_password:newPassword}});
 await request('/api/auth/me',{token:aliceToken},401);
 await request('/api/auth/login',{method:'POST',body:{email:alice.email,password}},401);
 aliceToken=(await request('/api/auth/login',{method:'POST',body:{email:alice.email,password:newPassword}})).data.access_token;
 await request('/api/auth/password/reset/confirm',{method:'POST',body:{token:reset,new_password:newPassword}},401);
 sql("UPDATE auth_action_tokens SET created_at=now()-interval '2 minutes'");
 await request('/api/auth/password/reset/request',{method:'POST',body:{email:alice.email}},202);const expiredReset=await emailToken(alice.email,'reset');
 sql("UPDATE auth_action_tokens SET expires_at=now()-interval '1 second' WHERE purpose='reset'");
 await request('/api/auth/password/reset/confirm',{method:'POST',body:{token:expiredReset,new_password:newPassword}},401);
 const recoveryPage=await request('/account/reset');assert.match(recoveryPage.text,/_app/);
 console.log('PASS: SMTP verification/reset, non-enumerating responses, single-use/expired tokens, and session revocation.');

 const output=await run(['backend','backup']);const saved=output.match(/Backup: (.+)/)[1].trim();
 assert.ok(fs.existsSync(path.join(saved,'data/uploads')));
 await request(`/api/notes/${id}`,{method:'DELETE',token:aliceToken});
 await run(['backend','restore','--from',saved]);
 assert.equal((await request(`/api/notes/${id}`,{token:aliceToken})).data.title,'Alpha');
 assert.equal((await request(`/api/notes/${id}/files/attachment`,{token:aliceToken})).text,'private attachment');
 console.log('PASS: standalone embedded backup/restore recovers records, sessions, and protected files.');

 // Exercise external pg_dump/pg_restore while the embedded server owns Postgres.
 externalRoot=fs.mkdtempSync(path.join(os.tmpdir(),'cyan-mvp-external-'));
 const externalConfig=JSON.parse(JSON.stringify(config));externalConfig.database.mode='external';externalConfig.server.port=await freePort();
 fs.writeFileSync(path.join(externalRoot,'cyan.backend.json'),JSON.stringify(externalConfig));
 const creds=JSON.parse(fs.readFileSync(path.join(root,'data/runtime/credentials.json')));
 const extEnv={GB_EXTERNAL_DSN:`host=127.0.0.1 port=${config.database.port} user=${config.database.user} password=${creds.password} dbname=${config.database.name} sslmode=disable`};
 await run(['create','backend','--binary-dir',binaries,'--admin-email','admin@example.com'],externalRoot,extEnv);
 await run(['backend','start'],externalRoot,extEnv);
 const pgArgs=process.env.CYAN_TEST_PG_BIN?['--pg-bin',process.env.CYAN_TEST_PG_BIN]:[];
 const externalOutput=await run(['backend','backup',...pgArgs],externalRoot,extEnv);const extBackup=externalOutput.match(/Backup: (.+)/)[1].trim();
 const extURL=`http://127.0.0.1:${externalConfig.server.port}`;
 await request('/api/notes',{method:'POST',cookie:admin,body:{title:'after external backup',score:1}},201,extURL);
 await request('/tables',{method:'POST',cookie:admin,body:{name:'after_backup',columns:[{name:'value',type:'TEXT'}]}},201,extURL);
 await run(['backend','restore','--from',extBackup,...pgArgs],externalRoot,extEnv);
 const restored=(await request('/api/notes?envelope=true',{cookie:admin},200,extURL)).data;assert.equal(restored.totalItems,4);
 assert.ok(!(await request('/tables',{cookie:admin},200,extURL)).data.includes('after_backup'));
 console.log('PASS: external database backups and transactional pg_restore using private connection settings.');
 passed=true;console.log('ALL MVP INTEGRATION CHECKS PASSED');
 }finally{if(externalRoot){try{await run(['backend','stop'],externalRoot)}catch{}}try{await run(['backend','stop'])}catch{}await new Promise(r=>mail.close(r));if(passed){fs.rmSync(root,{recursive:true,force:true});if(externalRoot)fs.rmSync(externalRoot,{recursive:true,force:true});}}
})().catch(error=>{console.error(error.stack);process.exitCode=1});
