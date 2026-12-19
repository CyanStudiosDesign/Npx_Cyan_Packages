const fs=require('node:fs');
const path=require('node:path');
module.exports=async function wizard(options){
 if(!process.stdin.isTTY)throw new Error('The setup wizard needs an interactive terminal. Omit --wizard for scripted setup.');
 const answers=await require('prompts')([
 ...(options.name?[]:[{type:'text',name:'name',message:'Project name',initial:options.name||path.basename(options.dir||'backend'),validate:value=>{try{require('./projects').nameOf(value);return true}catch(error){return error.message}}}]),
 {type:'text',name:'dir',message:'Backend directory',initial:prev=>options.dir||require('./projects').nameOf(options.name||prev)},
 {type:'select',name:'mode',message:'PostgreSQL',choices:[{title:'Managed local PostgreSQL',value:'embedded'},{title:'Existing PostgreSQL database',value:'external'}]},
 {name:'dsn',message:'External PostgreSQL connection string',validate:v=>/^postgres(ql)?:\/\//.test(v)||'Use a PostgreSQL connection URL',type:prev=>prev==='external'?'password':null},
 {type:'text',name:'origins',message:'Allowed frontend origins (comma-separated)',initial:'http://localhost:5173'}
 ],{onCancel:()=>{throw new Error('Setup cancelled.')}});
 const dir=path.resolve(answers.dir);if(fs.existsSync(path.join(dir,'cyan.backend.json')))throw new Error('Wizard only initializes new projects; existing configuration is preserved.');
 options.name=options.name||answers.name;options.dir=dir;options.mode=answers.mode;options.wizardValues=answers;
};
