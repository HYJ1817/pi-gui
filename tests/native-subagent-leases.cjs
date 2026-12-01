const baseAssert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {writePackage,builtin,control,send} = require('./native-subagent-tool-policy.cjs');
const tick = ()=>new Promise(resolve=>setImmediate(resolve));
(async()=>{
  let assertions=0,passed=0;
  const assert=new Proxy(baseAssert,{get:(target,name)=>typeof target[name]==='function'?(...args)=>{assertions++;return target[name](...args);}:target[name]});
  const check=async(name,fn)=>{await fn();passed++;console.log('PASS '+name);};
  const {createSessionToolScheduler}=await import('../server/session-tool-scheduler.js');
  const {createTaskLeaseScope}=await import('../server/subagents/task-leases.js');
  const {createNativeToolPolicy,createSubagentToolPolicy,bindNativeToolPolicy}=await import('../server/subagents/tool-policy.js');
  const {createSessionToolBridge}=await import('../server/session-tool-bridge.js');
  const world=fs.mkdtempSync(path.join(os.tmpdir(),'pi-native-leases-'));
  const roots=['workspace-A','workspace-B','workspace-C','git-common','other-common'].map(name=>{const p=path.join(world,name);fs.mkdirSync(p);return p;});
  const [a,b,c,common,otherCommon]=roots, f=writePackage(world);
  const error=code=>e=>e.code===code;
  const deferred=promise=>{const state={done:false,value:null};state.promise=promise.then(value=>{state.done=true;state.value=value;return value;});return state;};
  const schedulers=[];
  const scheduler=options=>{const s=createSessionToolScheduler(options);schedulers.push(s);return s;};
  const scope=s=>createTaskLeaseScope(s,common,{participantsReady:()=>true});
  try {
    await check('common-dir coordination is disabled by default and cannot skip unproved/live participants',async()=>{
      const s=scheduler(), legacy=s.channel(a);
      assert.throws(()=>createTaskLeaseScope(s,common),error('tool_coordination_unproven'));
      assert.throws(()=>scope(s),error('tool_coordination_unproven'));
      legacy.close(true);
      const declared=s.channel(a,{commonDir:common});await declared.acquire('busy');
      assert.throws(()=>scope(s),error('tool_coordination_unproven'));declared.release('busy');
      assert.throws(()=>createTaskLeaseScope(s,common,{participantsReady:()=>false}),error('tool_coordination_unproven'));
      const group=scope(s);
      assert.throws(()=>s.channel(b),error('tool_coordination_unproven'));
      const nonGit=s.channel(c,{commonDir:null});nonGit.close(true);
      assert.equal(group.close(),true);declared.close(true);
      const old=s.channel(a);await old.acquire('normal');old.release('normal');old.close(true);
    });
    await check('one atomic task resource set orders ordinary shell before workspace and child can safely reenter',async()=>{
      const s=scheduler(),ordinary=s.channel(a,{commonDir:common}),different=s.channel(b,{commonDir:common}),group=scope(s);
      const first=group.acquire(a);await first.ready;assert.equal(first.status(),'active');
      const child=s.channel(a,{commonDir:common,taskLease:first.binding});
      await child.acquire('read',{readOnly:true});child.release('read');
      await child.acquire('edit',{kind:'native-write'});await child.acquire('nested-shell');
      const shell=deferred(different.acquire('shell'));
      const write=deferred(ordinary.acquire('ordinary-edit',{kind:'native-write'}));await tick();
      assert.equal(shell.done,false);assert.equal(write.done,false);
      child.release('edit');child.release('nested-shell');child.settle();await tick();
      assert.equal(shell.done,false,'settled is not task cleanup');assert.equal(group.close(),false);
      assert.equal(first.release(false),false);assert.equal(first.status(),'cleanup_pending');
      assert.equal(first.release(true),false,'live child binding prevents early task release');
      await assert.rejects(()=>child.acquire('after-unconfirmed'),error('tool_wait_cancelled'));
      child.close(true);assert.equal(first.release(true),true);await shell.promise;
      assert.equal(shell.done,true);different.release('shell');await write.promise;ordinary.release('ordinary-edit');
      ordinary.close(true);different.close(true);assert.equal(group.close(),true);assert.equal(s.busy(),false);
    });
    await check('task/channel identity is opaque, workspace/common-bound, and cannot be cloned or double-attached',async()=>{
      const s=scheduler(),group=scope(s),lease=group.acquire(a);await lease.ready;
      for(const [root,options] of [[a,{commonDir:common,taskLease:{}}],[a,{commonDir:common,taskLease:JSON.parse(JSON.stringify(lease.binding))}],
        [b,{commonDir:common,taskLease:lease.binding}],[a,{commonDir:otherCommon,taskLease:lease.binding}]]) {
        assert.throws(()=>s.channel(root,options),error('invalid_task_lease'));
      }
      const child=s.channel(a,{commonDir:common,taskLease:lease.binding});
      assert.throws(()=>s.channel(a,{commonDir:common,taskLease:lease.binding}),error('invalid_task_lease'));
      child.close(true);assert.equal(lease.release(true),true);
      assert.throws(()=>s.channel(a,{commonDir:common,taskLease:lease.binding}),error('invalid_task_lease'));assert.equal(group.close(),true);
    });
    await check('queued cancellation removes the entire group and stale lease cannot release its successor',async()=>{
      const s=scheduler(),ordinary=s.channel(a,{commonDir:common}),group=scope(s);
      await ordinary.acquire('active-shell');
      const cancelled=group.acquire(a),rejected=assert.rejects(cancelled.ready,error('tool_wait_cancelled'));
      assert.equal(cancelled.status(),'waiting');cancelled.cancel();await rejected;assert.equal(cancelled.status(),'released');
      const next=group.acquire(a),nextReady=deferred(next.ready);await tick();assert.equal(nextReady.done,false);
      ordinary.release('active-shell');await nextReady.promise;assert.equal(next.status(),'active');
      assert.equal(cancelled.release(true),false);cancelled.cancel();assert.equal(next.status(),'active');
      const blocked=deferred(ordinary.acquire('after'));await tick();assert.equal(blocked.done,false);
      next.cancel();assert.equal(next.status(),'cleanup_pending');assert.equal(blocked.done,false);
      assert.equal(next.release(false),false);assert.equal(next.release(true),true);await blocked.promise;ordinary.release('after');
      ordinary.close(true);assert.equal(group.close(),true);
    });
    await check('native edit/write in separate worktrees overlap while all ordinary unknown/shell tools coordinate common-dir',async()=>{
      const s=scheduler(),one=s.channel(a,{commonDir:common}),two=s.channel(b,{commonDir:common}),three=s.channel(c,{commonDir:common}),group=scope(s);
      await one.acquire('edit-A',{kind:'native-write'});await two.acquire('edit-B',{kind:'native-write'});
      await three.acquire('shell-C');
      // A native workspace writer may NOT upgrade to common-dir in place: it
      // fails immediately rather than waiting while retaining its workspace.
      await assert.rejects(()=>one.acquire('shell-A'),error('tool_lease_upgrade'));
      one.release('edit-A');two.release('edit-B');three.release('shell-C');
      await one.acquire('unknown-A');const next=deferred(two.acquire('shell-B'));await tick();assert.equal(next.done,false);
      one.release('unknown-A');await next.promise;two.release('shell-B');
      for(const x of [one,two,three])x.close(true);assert.equal(group.close(),true);
    });
    await check('no partial workspace claim while common-dir waits, and distinct repositories continue',async()=>{
      const s=scheduler(),shell=s.channel(b,{commonDir:common}),native=s.channel(a,{commonDir:common}),other=s.channel(c,{commonDir:otherCommon}),group=scope(s);
      await shell.acquire('common-first');const task=group.acquire(a),ready=deferred(task.ready);
      // The queued task holds neither lock. Earlier-conflict fairness may queue
      // this native write, but cancelling the task never releases shell's owner.
      const nativeWait=deferred(native.acquire('native',{kind:'native-write'}));
      await other.acquire('other-repo-shell');await tick();assert.equal(ready.done,false);assert.equal(nativeWait.done,false);
      other.release('other-repo-shell');shell.release('common-first');await ready.promise;await tick();assert.equal(nativeWait.done,false);
      assert.equal(task.release(true),true);await nativeWait.promise;native.release('native');
      for(const x of [shell,native,other])x.close(true);assert.equal(group.close(),true);
    });
    await check('unconfirmed channel cleanup, task cancellation and scheduler disposal retain active resources',async()=>{
      const s=scheduler(),ordinary=s.channel(b,{commonDir:common}),group=scope(s),task=group.acquire(a);await task.ready;
      const child=s.channel(a,{commonDir:common,taskLease:task.binding});await child.acquire('running');
      const blocked=ordinary.acquire('wait'),rejected=assert.rejects(blocked,error('tool_wait_cancelled'));child.close(false);task.cancel();
      assert.equal(task.status(),'cleanup_pending');assert.equal(task.release(true),false);assert.equal(s.busy(),true);
      s.dispose();await rejected;assert.equal(s.busy(),true);assert.equal(group.close(),false);
      child.close(true);assert.equal(task.release(true),true);ordinary.close(true);assert.equal(group.close(),true);assert.equal(s.busy(),false);
    });
    await check('task-period and reentrant child writer register only one mutation admission',async()=>{
      let active=0,peak=0;
      const s=scheduler({admission:{enterWriter(){active++;peak=Math.max(active,peak);let released=false;return()=>{if(!released){released=true;active--;}};}}});
      const group=scope(s),task=group.acquire(a);await task.ready;assert.equal(active,1);
      const child=s.channel(a,{commonDir:common,taskLease:task.binding});await child.acquire('one');await child.acquire('nested');
      assert.equal(active,1);assert.equal(peak,1);child.settle();assert.equal(active,1);child.close(true);
      assert.equal(task.release(true),true);assert.equal(active,0);assert.equal(task.release(true),false);assert.equal(active,0);assert.equal(group.close(),true);
    });
    await check('queued task rechecks directory identity before whole-group admission',async()=>{
      const temp=path.join(world,'stale');fs.mkdirSync(temp);
      const s=scheduler(),shell=s.channel(b,{commonDir:common}),group=scope(s);await shell.acquire('shell');
      const task=group.acquire(temp),rejected=assert.rejects(task.ready,error('stale_workspace'));
      fs.renameSync(temp,temp+'-old');fs.mkdirSync(temp);shell.release('shell');await rejected;
      assert.equal(task.status(),'released');assert.equal(task.release(true),false);shell.close(true);assert.equal(group.close(),true);
    });
    await check('coordination scopes in different repositories overlap and last-task close waits for ordinary draining shell',async()=>{
      const s=scheduler(),one=s.channel(a,{commonDir:common}),two=s.channel(b,{commonDir:otherCommon}),group=scope(s);
      const task=group.acquire(a);await task.ready;
      const other=createTaskLeaseScope(s,otherCommon,{participantsReady:()=>true}),second=other.acquire(b);await second.ready;
      assert.equal(second.status(),'active');assert.equal(task.status(),'active');
      assert.equal(second.release(true),true);assert.equal(other.close(),true);
      const pending=deferred(one.acquire('ordinary-shell'));await tick();assert.equal(pending.done,false);
      task.release(true);await pending.promise;assert.equal(group.closeWhenIdle(),false);
      // While draining, this exact group may be retained by the next native task.
      assert.equal(group.keepOpen(),true);assert.equal(group.closeWhenIdle(),false);
      one.release('ordinary-shell');assert.equal(group.keepOpen(),false);
      const reopened=scope(s);assert.equal(reopened.close(),true);one.close(true);two.close(true);
    });
    await check('async participants proof cannot authorize a scope or leak a rejected Promise',async()=>{
      const s=scheduler();
      for(const participantsReady of [async()=>true,async()=>{throw Error('fixture');}]) {
        assert.throws(()=>createTaskLeaseScope(s,common,{participantsReady}),error('tool_coordination_unproven'));
      }
    });
    await check('bridge preparation binds task privately; parent wait bypasses, child tools reenter, unknown cleanup stays held',async()=>{
      const s=scheduler();
      const parentPolicy=createNativeToolPolicy({role:'parent',assets:f.assets});
      const childPolicy=createSubagentToolPolicy({kind:'subagent',taskId:'task-A',access:'write',builtinTools:['read','write','edit','bash'],leaf:true});
      const make=(native,toolPolicy)=>createSessionToolBridge({scheduler:s,launch:f.launch,getCwd:()=>a,readState:async()=>({sessionId:native}),toolPolicy,bindToolPolicy:bindNativeToolPolicy});
      const parent=make('parent',parentPolicy),child=make('child',childPolicy),ordinary=make('ordinary',createNativeToolPolicy({role:'session'}));
      let task,group;
      const begin=(spec,native,id,evidence,extra={})=>send(spec,'begin',{sessionId:native,callId:id,toolCallId:id,readOnly:true,evidence,launchProof:spec.env.PI_GUI_TOOL_POLICY_PROOF,...extra});
      try {
        const ps=await parent.prepare({commonDir:common}),ospec=await ordinary.prepare({commonDir:common});
        await send(ps,'hello',{sessionId:'parent'});await send(ospec,'hello',{sessionId:'ordinary'});
        group=scope(s);task=group.acquire(a);await task.ready;
        const cs=await child.prepare({taskLease:task.binding,commonDir:common});await send(cs,'hello',{sessionId:'child'});
        assert.equal((await begin(ps,'parent','wait',control('gui_subagent_wait',f.control))).ok,true);
        assert.equal((await begin(cs,'child','write',builtin('write'))).ok,true);
        assert.equal((await begin(cs,'child','shell',builtin('bash'),{readOnly:true})).ok,true);
        const pending=deferred(begin(ospec,'ordinary','ordinary-shell',builtin('bash')));await tick();await tick();assert.equal(pending.done,false);
        assert.equal((await begin(ospec,'ordinary','forged-task',builtin('read'),{taskLease:task.binding})).ok,false);
        assert.equal((await send(cs,'end',{sessionId:'child',callId:'write'})).ok,true);
        assert.equal((await send(cs,'end',{sessionId:'child',callId:'shell'})).ok,true);
        child.observe({type:'agent_settled'});child.invalidate();assert.equal(task.release(false),false);
        child.confirmCleanup();assert.equal(task.release(true),true);assert.equal((await pending.promise).ok,true);
        assert.equal((await send(ps,'end',{sessionId:'parent',callId:'ordinary-shell'})).ok,true,'absent own end is idempotent, not a foreign release');
        assert.equal(s.busy(),true);assert.equal((await send(ospec,'end',{sessionId:'ordinary',callId:'ordinary-shell'})).ok,true);
        await send(ps,'end',{sessionId:'parent',callId:'wait'});
      } finally {
        for(const x of [parent,child,ordinary]){await x.dispose();x.confirmCleanup();}
        task?.release(true);assert.equal(group?.close(),true);
      }
    });
    console.log(`Native subagent leases: ${passed}/${passed} scenarios, ${assertions} assertions, 0 skipped`);
  } finally {for(const s of schedulers)s.dispose();fs.rmSync(world,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
