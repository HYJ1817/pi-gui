'use strict';
// TEMP-only deterministic Pi replacement. The real bundled browser extension
// performs every browser action; no provider, credential or model is loaded.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto'),{pathToFileURL}=require('node:url');
if(process.argv.includes('--version')){console.log('1.6.0');process.exit(0);}
if(!process.argv.includes('--mode'))process.exit(0);
const arg=name=>{const index=process.argv.indexOf(name);return index<0?null:process.argv[index+1];};
const cwd=process.cwd(),native=randomUUID(),dir=arg('--session-dir')||path.join(process.env.PI_CODING_AGENT_DIR,'sessions','--'+cwd.replace(/[\\/:]/g,'-')+'--');
fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,new Date().toISOString().replace(/[:.]/g,'-')+'_'+native+'.jsonl');
fs.writeFileSync(file,JSON.stringify({type:'session',version:3,id:native,cwd,timestamp:new Date().toISOString()})+'\n');
const send=event=>process.stdout.write(JSON.stringify(event)+'\n'),reply=(command,data={})=>send({type:'response',id:command.id,command:command.type,success:true,data});
const trace=value=>fs.appendFileSync(path.join(process.env.PI_GUI_P3_ROOT,'fake-pi-'+native+'.jsonl'),JSON.stringify(value)+'\n');
const hooks=new Map(),tools=new Map(),ctx={cwd,sessionManager:{getSessionId:()=>native,getLeafId:()=>null,getBranch:()=>[]}};
const api={on(type,fn){const list=hooks.get(type)||[];list.push(fn);hooks.set(type,list);},registerTool:tool=>tools.set(tool.name,tool),getAllTools:()=>[]};
const notify=async(type,event={})=>{for(const hook of hooks.get(type)||[])await hook(event,ctx);};
let streaming=false,tabId=null,timer=null,busy=false;
const model={provider:'fixture',id:'browser-preview-fixture',name:'Offline browser fixture',reasoning:false,input:['text'],contextWindow:128000,maxTokens:4096};
const ready=(async()=>{for(let index=0;index<process.argv.length-1;index++)if(process.argv[index]==='--extension'&&/pi-gui-(browser|tool-guard)[\\/]/.test(process.argv[index+1]))(await import(pathToFileURL(process.argv[++index]).href)).default(api);await notify('session_start');})();
async function tool(name,args){const id=randomUUID();trace({stage:'tool-start',name});send({type:'tool_execution_start',toolCallId:id,toolName:name,args});const result=await tools.get(name).execute(id,args,undefined,undefined,ctx);trace({stage:'tool-end',name,ok:!result.isError,code:result.details?.code});send({type:'tool_execution_end',toolCallId:id,toolName:name,result,isError:result.isError===true});if(result.isError)throw Error(result.details?.code||'fixture_browser_failed');return result.details;}
async function run(command){streaming=true;reply(command,{disposition:'started'});send({type:'agent_start'});const request=JSON.parse(command.message);if(!/^[A-D]$/.test(request.label)||new URL(request.url).hostname!=='127.0.0.1')throw Error('invalid_fixture_request');const opened=await tool('gui_browser_open',{url:request.url});tabId=opened.tabId;
// The default models a browsing task waiting on its real animated page. The
// optional stress producer is explicit: each snapshot also creates production
// evidence-gap work, so an unbounded 800ms loop is not a focus-order fixture.
if(fs.existsSync(path.join(process.env.PI_GUI_P3_ROOT,'repeat-tools.flag')))timer=setInterval(async()=>{if(busy||!streaming||fs.existsSync(path.join(process.env.PI_GUI_P3_ROOT,'pause-tools.flag')))return;busy=true;try{await tool('gui_browser_snapshot',{tabId});}catch{}finally{busy=false;}},800);}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{void(async()=>{await ready;let command;try{command=JSON.parse(line);}catch{return;}
if(command.type==='prompt'){trace({stage:'prompt',messageType:typeof command.message,length:command.message?.length});void run(command).catch(error=>{trace({stage:'prompt-error',code:error.name});streaming=false;send({type:'bridge_stderr',text:'offline browser fixture '+error.message});send({type:'agent_settled',aborted:true});});return;}
if(command.type==='abort'){clearInterval(timer);streaming=false;send({type:'agent_settled',aborted:true});return reply(command);}
if(command.type==='get_state')return reply(command,{sessionId:native,sessionFile:file,isStreaming:streaming,isCompacting:false,pendingMessageCount:0,messageCount:0,model,thinkingLevel:'off'});
if(command.type==='get_messages')return reply(command,{messages:[]});if(command.type==='get_entries')return reply(command,{entries:[],leafId:null});if(command.type==='get_tree')return reply(command,{tree:[],leafId:null});if(command.type==='get_commands')return reply(command,{commands:[]});if(command.type==='get_available_models')return reply(command,{models:[model]});if(command.type==='get_available_thinking_levels')return reply(command,{levels:[]});reply(command);
})().catch(()=>process.exit(32));});
