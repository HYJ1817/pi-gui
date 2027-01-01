'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {JSDOM}=require('jsdom'),{bundle}=require('./esm-bundle.cjs');
const root=path.resolve(__dirname,'..');
let passed=0,failed=0;
const check=(name,fn)=>{try{fn();passed++;console.log('PASS '+name);}catch(e){failed++;console.error('FAIL '+name+': '+e.message);}};
const pause=()=>new Promise(r=>setTimeout(r,30));
(async()=>{
 const dom=new JSDOM(fs.readFileSync(path.join(root,'public/index.html'),'utf8'),{url:'http://fixture.invalid/',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,d=w.document,calls=[];
 w.matchMedia=()=>({matches:false,addEventListener(){}});w.ResizeObserver=class{observe(){}};
 w.HTMLElement.prototype.scrollIntoView=()=>{};w.EventSource=class{close(){}};
 w.fetch=async(url,o={})=>{if(url==='/api/provider-management')return{status:422,json:async()=>({ok:false,code:'unsupported'})};if(url==='/api/command')calls.push(JSON.parse(o.body));return{ok:true,json:async()=>({ok:true,projects:[],providers:[],models:[],items:[],files:[],sessions:[],hasProject:false,piRunning:false,isRepo:false})};};
 w.eval(bundle(path.join(root,'public/app.js')).code);await pause();
 Object.assign(w.S,{hasProject:true,bridgeState:'ready',switching:false,submitting:false,stopping:false,fallbackActive:false,modelSwitchPending:false,attachments:[],thinkingLevels:['off','high'],state:{model:{provider:'a',id:'same',reasoning:true,input:['text','image']},thinkingLevel:'high'}});
 const input=d.getElementById('input');input.disabled=false;w.applyProjectState();w.renderModelControls();
 const set=v=>{input.value=v;input.setSelectionRange(v.length,v.length);input.dispatchEvent(new w.Event('input',{bubbles:true}));};
 const key=(k,opts={})=>input.dispatchEvent(new w.KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...opts}));
 const opened=()=>!!d.querySelector('.ui3-inline-menu:not([hidden])');
 check('production styles loaded once each',()=>{for(const file of ['ui3-composer.css','ui3-model.css','ui3-inline-commands.css'])assert.equal(d.querySelectorAll(`link[href="/${file}"]`).length,1);});
 let runs=0;w.defineCommands([{id:'ui3.fixture',title:'Fixture command',keywords:'uniquefixture',run:()=>{runs++;}}]);
 set('/uniquefixture');check('production input opens real registered slash candidate',()=>assert.ok(opened()));
 const before=calls.length;key('Enter');
 check('Enter runs exactly once, consumes command token, no send',()=>{assert.equal(runs,1);assert.equal(input.value,'');assert.equal(calls.length,before);assert.equal(opened(),false);});
 set('draft\n/uniquefixture');key('Enter');check('command removes only token and preserves surrounding draft',()=>{assert.equal(input.value,'draft\n');assert.equal(runs,2);});
 set('/uniquefixture');key('Escape');check('Escape closes slash without abort or losing draft',()=>{assert.equal(opened(),false);assert.equal(input.value,'/uniquefixture');assert.equal(calls.filter(c=>c.type==='abort').length,0);});
 for(const signal of [{isComposing:true},{keyCode:229}]){set('普通草稿');const n=calls.length;key('Enter',signal);check('IME ordinary Enter guarded '+JSON.stringify(signal),()=>assert.equal(calls.length,n));}
 set('/uniquefixture');input.dispatchEvent(new w.CompositionEvent('compositionstart',{bubbles:true}));const n=calls.length;key('Enter');
 check('composition lifecycle closes menu and prevents submit',()=>{assert.equal(opened(),false);assert.equal(calls.length,n);});
 input.dispatchEvent(new w.CompositionEvent('compositionend',{bubbles:true}));
 set('/uniquefixture');key('Escape');key('k',{ctrlKey:true});check('Ctrl+K no longer opens any palette and leaves the slash menu closed',()=>{assert.equal(d.getElementById('paletteLayer'),null);assert.equal(opened(),false);assert.equal(input.value,'/uniquefixture');});
 for(const event of [new w.CustomEvent('pi-gui:session-switch'),new w.CustomEvent('pi-gui:workspace-view',{detail:{view:'planner'}}),new w.CustomEvent('pi-gui:workspace-view',{detail:{view:'runtime'}})]){set('/uniquefixture');d.dispatchEvent(event);check('lifecycle '+event.type+' preserves draft and closes menu',()=>{assert.equal(opened(),false);assert.equal(input.value,'/uniquefixture');});}
 require('./fixtures/classic-model-catalog.cjs').confirmClassicCatalog(w,calls,
   [{provider:'a',id:'same',name:'Same'},{provider:'b',id:'same',name:'Same'}]);
 d.getElementById('btnModel').click();
 const search=d.querySelector('.ui3-model-search');search.value='same';search.dispatchEvent(new w.Event('input',{bubbles:true}));
 check('production model view selects only matching Provider identity',()=>{const selected=d.querySelectorAll('.ui3-model-item.on');assert.equal(selected.length,1);assert.equal(selected[0].dataset.provider,'a');assert.equal(selected[0].dataset.modelId,'same');assert.ok(selected[0].title.includes('a / same'));assert.ok(d.querySelector('.ui3-model-item[data-provider="b"][data-model-id="same"]'));});w.closePop();
 for(const [reasoning,expected] of [[false,'unsupported'],[null,'unknown'],[true,'unavailable']]){
   w.S.state.model={provider:'a',id:'same',reasoning};w.onThinkingLevels({levels:[]});await pause();
   d.getElementById('btnModel').click();
   check('unavailable Thinking explanation reachable: '+expected,()=>{assert.equal(w.el.btnThink.disabled,true);assert.equal(d.getElementById('composerPopover').hidden,false);assert.equal(d.querySelector('.ui3-think-state').dataset.state,expected);assert.equal(d.querySelectorAll('.ui3-think-item:not(:disabled)').length,0);assert.equal(d.getElementById('btnThinkInfo').hidden,true);});
   d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
   check('explanation Escape restores unified trigger focus: '+expected,()=>{assert.equal(d.getElementById('composerPopover').hidden,true);assert.equal(d.activeElement,d.getElementById('btnModel'));});
 }
 w.S.modelSwitchPending=true;w.S.thinkingLevels=['off','high'];w.renderModelControls();await pause();d.getElementById('btnModel').click();
 check('pending busy semantics preserve selection and send protection without explanation text',()=>{const pop=d.getElementById('composerPopover'),range=d.querySelector('.model-thinking-range'),before=calls.length;assert.equal(d.querySelector('.ui3-think-state'),null);assert.equal(pop.getAttribute('aria-busy'),'true');assert.equal(w.el.btnModel.getAttribute('aria-busy'),'true');assert.equal(w.el.btnThink.getAttribute('aria-busy'),'true');assert.equal(d.querySelectorAll('.ui3-think-item:not(:disabled)').length,0);assert.ok(range);assert.equal(range.disabled,true);assert.equal(w.el.btnSend.disabled,true);assert.equal(w.el.btnThink.disabled,true);w.el.btnSend.click();range.dispatchEvent(new w.Event('change',{bubbles:true}));assert.equal(calls.length,before);});
 w.S.modelSwitchPending=false;w.onThinkingLevels({levels:['off','high']});await pause();
 check('real returned levels enable existing slider and hide explanation entry',()=>{assert.equal(w.el.btnThink.disabled,false);assert.equal(d.getElementById('btnThinkInfo').hidden,true);});
 check('readback turns the open pending menu into a ready slider without dropping focus',()=>{assert.equal(d.getElementById('composerPopover').hidden,false);assert.equal(d.querySelector('.ui3-think-state'),null);const range=d.querySelector('.model-thinking-range');assert.ok(range);assert.equal(range.disabled,false);assert.ok(d.getElementById('composerPopover').contains(d.activeElement));});
 w.closePop();
 set('ordinary message');const prompts=calls.filter(c=>c.type==='prompt').length;key('Enter');await pause();
 check('ordinary Enter reaches original submit exactly once',()=>assert.equal(calls.filter(c=>c.type==='prompt').length,prompts+1));
 dom.window.close();console.log(`UI3 integration ${passed}/${passed+failed}; failed=${failed}; skipped=0`);process.exitCode=failed?1:0;
})().catch(e=>{console.error(e);process.exitCode=1;});
