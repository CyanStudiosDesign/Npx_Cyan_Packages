const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { executable } = require('./platform');
const API_VERSION = 1;
const roots = { functions: 'route', hooks: 'hook', jobs: 'job' };
function entries(root) {
 const result=[];
 function walk(dir,kind){if(!fs.existsSync(dir))return;for(const item of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){if(item.name.startsWith('.')||item.name==='node_modules')continue;const file=path.join(dir,item.name);if(item.isSymbolicLink())throw Error('Extension entrypoints cannot be symlinks: '+file);if(item.isDirectory())walk(file,kind);else if(/\.(?:ts|js)$/.test(item.name)&&!item.name.endsWith('.d.ts'))result.push({file,kind,source:path.relative(root,file).split(path.sep).join('/')})}}
 for(const [folder,kind] of Object.entries(roots))walk(path.join(root,folder),kind);
 if(result.length>128)throw Error('Extensions are limited to 128 entrypoints.');return result;
}
function scaffold(root) {
 const template=path.resolve(__dirname,'../../registry/backend/extensions');
 function copy(dir,dest){fs.mkdirSync(dest,{recursive:true});for(const item of fs.readdirSync(dir,{withFileTypes:true})){const from=path.join(dir,item.name),to=path.join(dest,item.name);if(item.isDirectory())copy(from,to);else if(!fs.existsSync(to))fs.copyFileSync(from,to)}}
 copy(template,root);
 const ignore=path.join(root,'.gitignore');const text=fs.existsSync(ignore)?fs.readFileSync(ignore,'utf8'):'';for(const line of ['.harbour/','node_modules/'])if(!text.split(/\r?\n/).includes(line))fs.appendFileSync(ignore,'\n'+line+'\n');
}
function assertRuntime(root){let info;try{info=JSON.parse(execFileSync(path.join(root,'runtime/bin',executable('cyan-setup')),['--runtime-info'],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']}))}catch{throw Error('Cannot probe the extension runtime. Install/repair Harbour first.')};if(info.extensionsApi!==API_VERSION)throw Error('This backend does not support project extensions API v1. Upgrade Harbour first, or build/install a compatible custom runtime.');return info;}
function production(root){const manifest=path.join(root,'.harbour/extensions/manifest.json');if(!fs.existsSync(manifest)){if(entries(root).length)throw Error('No compiled extensions. Run cyan backend build first.');return}assertRuntime(root);if(JSON.parse(fs.readFileSync(manifest,'utf8')).apiVersion!==API_VERSION)throw Error('Incompatible compiled project extension API.');}
async function build(root,{probe=true}={}) {
 const source=entries(root),directory=path.join(root,'.harbour/extensions');
 if(!source.length&&!fs.existsSync(path.join(directory,'manifest.json')))return null;
 if(probe)assertRuntime(root);
 if(source.length&&fs.existsSync(path.join(root,'tsconfig.json'))){const compiler=path.join(path.dirname(require.resolve('typescript/package.json')),'bin/tsc');try{execFileSync(process.execPath,[compiler,'-p',path.join(root,'tsconfig.json'),'--noEmit'],{cwd:root,stdio:['ignore','pipe','pipe'],timeout:30000});}catch(error){throw Error('Extension typecheck failed:\n'+(error.stdout?.toString()||'')+(error.stderr?.toString()||error.message));}}
 const esbuild=require('esbuild');fs.mkdirSync(directory,{recursive:true});const built=[];
 const helpers=`exports.extensionApiVersion=1; for(const [name,kind] of Object.entries({defineRoute:'route',defineHook:'hook',defineAuthHook:'authHook',defineJob:'job'})) exports[name]=(definition)=>({...definition,kind});`;
 // Imports must be project-relative, except the supported server API. No arbitrary Node/npm assumptions.
 const plugin={name:'harbour-server',setup(build){build.onResolve({filter:/^@cyanstudios\/sdk\/server$/},()=>({path:'server',namespace:'harbour'}));build.onLoad({filter:/.*/,namespace:'harbour'},()=>({contents:helpers,loader:'js'}));build.onResolve({filter:/^[^./]|^node:/},args=>{if(args.namespace==='harbour'||args.kind==='entry-point')return;return {errors:[{text:`Unsupported extension import ${args.path}. Use relative project files and @cyanstudios/sdk/server; Node APIs and external npm packages are not supported.`}]}})}};
 for(const entry of source){const result=await esbuild.build({entryPoints:[entry.file],bundle:true,write:false,format:'iife',globalName:'HarbourEntry',target:'es2020',platform:'neutral',plugins:[plugin],logLevel:'silent',sourcemap:'inline',sourcesContent:true});const bytes=result.outputFiles[0].contents;if(bytes.length>2*1024*1024)throw Error(entry.source+' exceeds the 2 MiB bundle limit.');const sha256=crypto.createHash('sha256').update(bytes).digest('hex'),file=sha256+'.js';fs.writeFileSync(path.join(directory,file),bytes);built.push({kind:entry.kind,source:entry.source,file,sha256})}
 const manifest={apiVersion:API_VERSION,build:crypto.createHash('sha256').update(JSON.stringify(built)).digest('hex'),entries:built};const tmp=path.join(directory,`manifest.${process.pid}.tmp`);fs.writeFileSync(tmp,JSON.stringify(manifest,null,2)+'\n');fs.renameSync(tmp,path.join(directory,'manifest.json'));return manifest;
}
module.exports={build,scaffold,entries,assertRuntime,production,API_VERSION};
