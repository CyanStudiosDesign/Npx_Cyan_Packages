const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const extensions=require('../lib/backend/extensions'),{generate}=require('../lib/backend/types');
function project(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'harbour-extension-check-'));extensions.scaffold(root);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root}
test('scaffold preserves custom source and checks typed server definitions before atomic builds',async t=>{
 const root=project(t),file=path.join(root,'functions/hello.ts');const first=await extensions.build(root,{probe:false});assert.equal(first.entries.length,2);const manifest=fs.readFileSync(path.join(root,'.harbour/extensions/manifest.json'),'utf8');
 fs.appendFileSync(file,'\nconst invalid: number = "wrong";\n');await assert.rejects(extensions.build(root,{probe:false}),/typecheck failed/);assert.equal(fs.readFileSync(path.join(root,'.harbour/extensions/manifest.json'),'utf8'),manifest);
 const custom=fs.readFileSync(file,'utf8');extensions.scaffold(root);assert.equal(fs.readFileSync(file,'utf8'),custom);
});
test('server declarations include collection, input, owner, key and nullable types',async t=>{
 const root=project(t);const schema={version:1,hash:'schema-123',collections:[{name:'notes',primary_key:['slug'],columns:[{name:'slug',type:'TEXT',required:true},{name:'title',type:'TEXT',required:true},{name:'owner_id',type:'UUID',required:true},{name:'content',type:'TEXT'},{name:'priority',type:'INTEGER',required:true,default:'1'}],policies:[{role:'authenticated',operation:'create',mode:'owner',column:'owner_id'}],relationships:[]}]};
 const code=generate(schema);assert(code.includes('SchemaHash = "schema-123"'));assert(code.includes('"owner_id"?: never'));assert(code.includes('"content"?: string | null'));
 fs.writeFileSync(path.join(root,'generated/database.d.ts'),code);
 fs.writeFileSync(path.join(root,'functions/typed.ts'),`import { defineRoute } from '@cyanstudios/sdk/server';
export default defineRoute({method:'GET',path:'/typed',handler(ctx){
 ctx.records.create('notes',{slug:'one',title:'hello'});
 ctx.asSystem().records.create('notes',{slug:'two',title:'system',owner_id:'user-id'});
 // @ts-expect-error protected ownership is assigned by the server
 ctx.records.create('notes',{slug:'a',title:'b',owner_id:'not-allowed'});
 // @ts-expect-error required fields cannot be omitted
 ctx.records.create('notes',{slug:'a'});
 // @ts-expect-error collection names come from the project schema
 ctx.records.list('missing');
 // @ts-expect-error column types are checked
 ctx.records.update('notes',1,{priority:'wrong'});
 return ctx.json(ctx.records.list('notes'));
}});`);
 const built=await extensions.build(root,{probe:false});assert.equal(built.entries.length,3);
});
test('Node imports and incompatible production manifests are rejected',async t=>{
 const root=project(t);fs.writeFileSync(path.join(root,'functions/unsupported.js'),`import fs from 'node:fs'; export default {kind:'route',method:'GET',path:'/bad',handler(){return fs.readFileSync('/etc/passwd')}};`);
 await assert.rejects(extensions.build(root,{probe:false}),/typecheck failed|Unsupported extension import/);
 assert.throws(()=>extensions.production(root),/No compiled extensions/);
});
