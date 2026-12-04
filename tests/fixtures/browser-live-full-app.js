// Test-only observation and navigation through the application's registered
// production handler. No app module or browser bridge method is replaced.
import '/app.js';
import {runtimeStore,seedRuntimeSnapshot,refreshRuntimeViews} from '/runtime-state.js';
import {focusRuntimeById} from '/runtime-nav.js';
import {workspaceView} from '/ui/workspace-surface.js';
const raw=window.piGuiDesktop.runtimeBrowser;
const stats={frames:[],focus:[],events:[],urls:0,revoked:0};
const create=URL.createObjectURL.bind(URL),revoke=URL.revokeObjectURL.bind(URL);
URL.createObjectURL=blob=>{stats.urls++;return create(blob);};
URL.revokeObjectURL=url=>{stats.revoked++;return revoke(url);};
raw.onFocus(frame=>stats.focus.push({scope:frame.scope,at:Date.now()}));
raw.onPreviewFrame(frame=>{if(stats.frames.length<1200)stats.frames.push({scope:frame.scope,tabId:frame.tabId,subscriptionId:frame.subscriptionId,sequence:frame.sequence,code:frame.code,bytes:frame.data?.length||0,at:Date.now()});});
document.addEventListener('pi-gui:workspace-view',event=>stats.events.push({view:event.detail?.view,at:Date.now()}));
window.fullAppFixture={
 stats,select:id=>focusRuntimeById(id),seed:snapshot=>seedRuntimeSnapshot(snapshot),
 owner:id=>runtimeStore.get(id)?.owner,
 settle(id){const record=runtimeStore.get(id);runtimeStore.apply({type:'runtime_event',owner:record.owner,eventSequence:record.cursor+1,event:{type:'agent_settled'}});refreshRuntimeViews();},
 state(){const card=document.querySelector('.browser-live-preview:not([hidden])'),image=card?.querySelector('img');return {workspace:workspaceView(),ids:runtimeStore.values().map(record=>record.item.conversationId),card:card&&{id:card.dataset.conversationId,text:card.textContent,collapsed:card.dataset.collapsed,rect:card.getBoundingClientRect().toJSON()},image:image&&{width:image.naturalWidth,height:image.naturalHeight,src:image.getAttribute('src'),hidden:image.hidden},activeTab:document.querySelector('.runtime-browser-tab-label[aria-selected="true"]')?.id,paneHidden:document.querySelector('#rightPane')?.hidden,frames:stats.frames.length,focus:stats.focus.length,urls:stats.urls,revoked:stats.revoked};},
};
