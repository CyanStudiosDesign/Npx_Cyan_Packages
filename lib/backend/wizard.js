const fs=require('node:fs');
const path=require('node:path');
module.exports=async function wizard(options){
 if(!process.stdin.isTTY)throw new Error('The setup wizard needs an interactive terminal. Omit --wizard for scripted setup.');
 const answers=await require('prompts')([
 {type:'text',name:'dir',message:'Backend directory',initial:options.dir||'backend'},
 {type:'select',name:'mode',message:'PostgreSQL',choices:[{title:'Managed local PostgreSQL',value:'embedded'},{title:'Existing PostgreSQL database',value:'external'}]},
 {name:'dsn',message:'External PostgreSQL connection string',validate:v=>/^postgres(ql)?:\/\//.test(v)||'Use a PostgreSQL connection URL',type:prev=>prev==='external'?'password':null},
 {type:'number',name:'port',message:'HTTP port',initial:8080,validate:v=>Number.isInteger(v)&&v>0&&v<=65535||'Choose a port from 1 to 65535'},
 {type:'text',name:'publicURL',message:'Public backend URL',initial:'http://localhost:8080',validate:v=>{try{return ['http:','https:'].includes(new URL(v).protocol)}catch{return false}}},
 {type:'text',name:'origins',message:'Allowed frontend origins (comma-separated)',initial:'http://localhost:5173'}
 ],{onCancel:()=>{throw new Error('Setup cancelled.')}});
 const dir=path.resolve(answers.dir);if(fs.existsSync(path.join(dir,'cyan.backend.json')))throw new Error('Wizard only initializes new projects; existing configuration is preserved.');
 options.dir=dir;options.mode=answers.mode;options.wizardValues=answers;
};
