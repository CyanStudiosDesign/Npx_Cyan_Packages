const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const runtime=require('./process'),extensions=require('./extensions');
async function reload(root){const state=runtime.readState(root);if(!runtime.isOwned(state)||!state.controlToken)throw Error('No owned backend with extension control is running.');const response=await fetch(state.url+'/_cyan/control/extensions/reload',{method:'POST',headers:{'X-Cyan-Control':state.controlToken},signal:AbortSignal.timeout(10000),redirect:'error'});if(!response.ok)throw Error(await response.text());return response.json()}
function fingerprint(root){const files=[];function visit(dir){if(!fs.existsSync(dir))return;for(const item of fs.readdirSync(dir,{withFileTypes:true})){if(item.name.startsWith('.')||item.name==='node_modules')continue;const f=path.join(dir,item.name);if(item.isDirectory())visit(f);else if(/\.(?:js|ts|json)$/.test(item.name))files.push(f+':'+fs.statSync(f).mtimeMs+':'+fs.statSync(f).size)}}for(const folder of ['functions','hooks','jobs','lib','generated'])visit(path.join(root,folder));visitFile(path.join(root,'tsconfig.json'));function visitFile(file){if(fs.existsSync(file))files.push(file+':'+fs.statSync(file).mtimeMs)}return crypto.createHash('sha256').update(files.sort().join('\n')).digest('hex')}
async function dev(root, config) {
 const prior = await runtime.status(root);
 if (prior.status !== 'stopped') throw Error('Stop the existing backend before starting dev mode.');
 let timer, active = Promise.resolve(), stopping = false, started = false;
 let last = fingerprint(root), finish;
 const stopped = new Promise(resolve => { finish = resolve; });
 const close = () => { stopping = true; clearInterval(timer); finish(); };
 try {
  const state = await runtime.exclusive(root, () => runtime.start(root, config));
  started = true;
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  console.log('Harbour dev: ' + state.url + ' — watching functions/hooks/jobs/lib/generated. Press Ctrl+C to stop.');
  await reload(root);
  let busy = false;
  timer = setInterval(() => {
   if (busy || stopping) return;
   let next;
   try { next = fingerprint(root); } catch (error) { console.error(error.message); return; }
   if (next === last) return;
   last = next; busy = true;
   active = (async () => {
    try {
     const manifest = await extensions.build(root);
     if (stopping) return;
     const info = await reload(root);
     console.log('Extensions reloaded: ' + info.entries + ' entrypoints (' + (manifest?.build.slice(0, 8) || 'empty') + ').');
    } catch (error) { console.error('Extension reload failed; previous runtime retained. ' + error.message); }
    finally { busy = false; }
   })();
  }, 500);
  await stopped;
 } finally {
  stopping = true;
  clearInterval(timer);
  process.removeListener('SIGINT', close);
  process.removeListener('SIGTERM', close);
  await active;
  if (started) await runtime.exclusive(root, () => runtime.stop(root));
 }
}
module.exports={dev,reload,fingerprint};
