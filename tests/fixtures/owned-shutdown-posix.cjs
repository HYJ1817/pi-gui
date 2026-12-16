/* Offline POSIX SIGTERM acceptance. Windows TerminateProcess is not a signal handler. */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

const fakePi = `#!/usr/bin/env node
const fs=require('node:fs'), {spawn}=require('node:child_process');
if(process.argv.includes('--version')){console.log('1.7.0');process.exit(0);}
if(!process.argv.includes('rpc'))process.exit(0);
const rl=require('node:readline').createInterface({input:process.stdin});
let worker;
rl.on('line',line=>{
  const cmd=JSON.parse(line);
  const send=(success=true)=>console.log(JSON.stringify({type:'response',id:cmd.id,command:cmd.type,
    success,data:cmd.type==='get_state'?{sessionId:'fixture-native',isStreaming:true}:{}}));
  if(cmd.type==='get_state'&&!worker){
    send();
    // Each worker stops on its own shortly after writing a harmless marker.
    const task="const fs=require('node:fs');fs.writeFileSync(process.argv[1],'started');setTimeout(()=>fs.appendFileSync(process.argv[1],'-late'),1800)";
    spawn(process.execPath,['-e',task,'normal'],{stdio:'ignore'});
    worker=spawn(process.execPath,['-e',task,'separate'],{stdio:'ignore',detached:true});
    console.log(JSON.stringify({type:'agent_start'}));
    return;
  }
  if(cmd.type==='abort'){
    fs.appendFileSync('receipt','abort');
    if(fs.existsSync('decline'))return send(false);
    // Only this Pi owns the separately grouped tool handle.
    worker.once('exit',()=>{fs.writeFileSync('acked','yes');send();});worker.kill();return;
  }
  send();
});
`;

async function verify(decline, desktop = false) {
  const root = path.resolve(__dirname, '../..');
  const world = fs.mkdtempSync(path.join(tmpdir(), 'owned-shutdown-fixture-'));
  const project = path.join(world,'project'), data=path.join(world,'data'), agent=path.join(world,'agent');
  const pkg=path.join(world,'node_modules','@earendil-works','pi-coding-agent'), cli=path.join(pkg,'cli.cjs');
  const env = { PATH:process.env.PATH, HOME:world, USERPROFILE:world, PI_GUI_DATA:data, PI_GUI_LOG_DIR:path.join(world,'logs'),
    PI_CODING_AGENT_DIR:agent, PI_CWD:project, PI_BIN:cli, PI_GUI_TOKEN:randomUUID(), PI_NO_CONTINUE:'1', PI_GUI_OPEN:'0' };
  const read = file => { try { return fs.readFileSync(path.join(project,file),'utf8'); } catch { return ''; } };
  let server;
  try {
    for (const dir of [data,agent,pkg,project]) fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(data,'projects.json'), JSON.stringify({active:project,items:[{path:project,name:'Test'}]}));
    fs.writeFileSync(path.join(agent,'settings.json'),'{"extensions":[],"skills":[],"packages":[]}');
    fs.writeFileSync(path.join(pkg,'package.json'), JSON.stringify({name:'@earendil-works/pi-coding-agent',version:'1.7.0',bin:{pi:'cli.cjs'}}));
    fs.writeFileSync(cli,fakePi,{mode:0o700});
    if (decline) fs.writeFileSync(path.join(project,'decline'),'1');
    const reserve=net.createServer();
    reserve.listen(0,'127.0.0.1');
    await once(reserve,'listening');
    env.PORT=String(reserve.address().port);
    await new Promise(resolve=>reserve.close(resolve));
    server=spawn(process.execPath,[path.join(root,'server.js')],{cwd:root,env,stdio:desktop?['ignore','ignore','pipe','ipc']:['ignore','ignore','pipe']});
    let warning=false;
    server.stderr.setEncoding('utf8');
    server.stderr.on('data',chunk=>{ if (chunk.includes('Pi 工具停止未获确认')) warning=true; });
    const closed=once(server,'exit'), deadline=Date.now()+12000;
    while(server.exitCode===null && !server.signalCode && !(read('normal')&&read('separate')) && Date.now()<deadline) await wait(20);
    assert.equal(read('normal'),'started');
    assert.equal(read('separate'),'started');
    const unrelated=spawn(process.execPath,['-e',"setTimeout(()=>require('node:fs').writeFileSync('other','alive'),2000)"],
      {cwd:project,env:{HOME:world},stdio:'ignore'});
    const otherClosed=once(unrelated,'exit');
    if (desktop) {
      const complete=once(server,'message',{signal:AbortSignal.timeout(5000)});
      server.send({type:'environment-cleanup-on-quit'});
      const [message]=await complete;
      assert.equal(message.type,'environment-cleanup-complete');
      assert.equal(read('acked'),'yes');
    }
    assert.equal(server.kill('SIGTERM'),true);
    const [code,signal]=await closed;
    assert.deepEqual(await otherClosed,[0,null]);
    const actual=[code,signal,read('normal'),read('separate'),read('receipt'),read('other'),warning];
    console.log(desktop?'ipc+signal':decline?'declined':'acknowledged',JSON.stringify(actual));
    assert.deepEqual(actual,[0,null,'started',decline?'started-late':'started','abort','alive',decline]);
  } finally {
    if (server && server.exitCode===null && !server.signalCode) {
      const closed=once(server,'exit');
      server.kill('SIGTERM');
      await closed;
      await wait(2000);
    }
    fs.rmSync(world,{recursive:true,force:true});
  }
}

(async()=>{
  assert.notEqual(process.platform,'win32','Requires POSIX SIGTERM; use the independent RPC tests on Windows.');
  await verify(false);
  await verify(true);
  await verify(false,true);
})().catch(error=>{console.error(error.message);process.exitCode=1;});
