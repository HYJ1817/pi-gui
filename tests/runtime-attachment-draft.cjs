/* tests/runtime-attachment-draft.cjs
 * P2：Runtime 附件草稿元数据持久化的单元测试。
 *
 * 只测元数据的存取纪律与重建形状 —— 不碰服务端字节（那是 rehydrate 的契约，
 * 由 tests/attachments.cjs 的真实 HTTP 用例覆盖）。所有数据是 fixture。 */

const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

(async () => {
  let checks = 0;
  const ok = (label, value) => { assert.ok(value, label); checks++; console.log('  ok  ' + label); };

  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'http://127.0.0.1/' });
  global.window = dom.window;
  global.document = dom.window.document;
  global.localStorage = dom.window.localStorage;

  const {
    saveAttachmentDraft,
    readAttachmentDraft,
    readAttachmentSnapshot,
    clearAcceptedAttachments,
    provisionalAttachmentKey,
    attachmentDraftKey,
    clearAttachmentDraft,
    attachmentFromRehydrated,
  } = await import('../public/runtime-attachment-draft.js');

  const KEY = 'pi-gui.draft.v1:runtime:project:ws:epoch:conv:native';
  const ready = (over = {}) => ({
    id: 'att-1', name: '说明.md', size: 128, mimeType: 'text/markdown', kind: 'text',
    loading: false, serverId: 'a1b2c3d4e5f60718293a4b5c_说明.md', ...over,
  });

  /* ---- 1. 持久化只记元数据，不记字节/路径 ---- */
  localStorage.clear();
  ok('空 key 不写入', saveAttachmentDraft(null, [ready()]) === false);
  ok('保存返回成功', saveAttachmentDraft(KEY, [ready({ path: 'C:/secret/dir/x.md', text: '私密正文内容', dataUrl: 'data:image/png;base64,AAAA' })]) === true);
  const raw = JSON.parse(localStorage.getItem('pi-gui.attach-draft.v1:runtime:' + KEY));
  ok('持久副本是 v1 形状', raw && raw.v === 1 && Array.isArray(raw.items));
  ok('只记 serverId/name/size/mimeType/kind 五个字段', raw.items.length === 1
    && Object.keys(raw.items[0]).sort().join(',') === 'kind,mimeType,name,serverId,size');
  ok('正文与路径不进 localStorage', !JSON.stringify(raw).includes('私密正文内容') && !JSON.stringify(raw).includes('C:/secret'));
  ok('dataUrl 不进 localStorage', !JSON.stringify(raw).includes('data:image'));

  /* ---- 2. 读取过滤未就绪/失败条目 ---- */
  ok('读取返回已就绪条目', readAttachmentDraft(KEY).length === 1 && readAttachmentDraft(KEY)[0].serverId === ready().serverId);
  saveAttachmentDraft(KEY, [
    ready({ serverId: 'a1b2c3d4e5f60718293a4b5c_a.md' }),
    ready({ serverId: 'a1b2c3d4e5f60718293a4b5c_b.md', loading: true }),
    ready({ serverId: 'a1b2c3d4e5f60718293a4b5c_c.md', uploadFailed: true }),
    { name: 'no-server-id.md' },
  ]);
  const items = readAttachmentDraft(KEY);
  ok('未就绪/失败/无 serverId 的条目不进入持久副本', items.length === 1 && items[0].serverId.endsWith('_a.md'));

  /* ---- 3. 空列表清除持久副本（发送成功路径） ---- */
  saveAttachmentDraft(KEY, [ready()]);
  ok('先写入一条', readAttachmentDraft(KEY).length === 1);
  saveAttachmentDraft(KEY, []);
  ok('空列表清除持久副本', readAttachmentDraft(KEY).length === 0
    && localStorage.getItem('pi-gui.attach-draft.v1:runtime:' + KEY) === null);

  /* ---- 4. 损坏/篡改输入的降级 ---- */
  const storageKey = 'pi-gui.attach-draft.v1:runtime:' + KEY;
  localStorage.setItem(storageKey, '{ broken');
  ok('损坏 JSON 读取为空且不抛错', readAttachmentDraft(KEY).length === 0);
  localStorage.setItem(storageKey, JSON.stringify({ v: 2, items: [ready()] }));
  ok('未知版本读取为空并清除', readAttachmentDraft(KEY).length === 0 && localStorage.getItem(storageKey) === null);
  localStorage.setItem(storageKey, JSON.stringify({ v: 1, items: [
    { serverId: 'a1b2c3d4e5f60718293a4b5c_ok.md' },
    { serverId: '../穿越路径' },
    { serverId: 'not-hex-prefix_file.md' },
    { serverId: 'a1b2c3d4e5f60718293a4b5c_反斜\\杠.md' },
    { serverId: null },
    'garbage',
  ] }));
  const filtered = readAttachmentDraft(KEY);
  ok('非法 serverId（穿越/非 hex/分隔符/非字符串）全部过滤', filtered.length === 1 && filtered[0].serverId === 'a1b2c3d4e5f60718293a4b5c_ok.md');

  /* ---- 5. 草稿完整保存 ---- */
  const many = Array.from({ length: 12 }, (_, i) => ready({ serverId: 'a1b2c3d4e5f60718293a4b5c_f' + i + '.md' }));
  saveAttachmentDraft(KEY, many);
  ok('持久副本完整保留超过 8 条的内容与顺序',
    readAttachmentDraft(KEY).map(item => item.serverId).join() === many.map(item => item.serverId).join());
  saveAttachmentDraft(KEY, [
    ready({ loading: true, restore: 'pending' }),
    many[0], ready({ ...many[1], uploadFailed: true, restore: 'failed' }),
  ]);
  ok('恢复中及失败条目保留，直到用户主动移除', readAttachmentDraft(KEY).length === 3);

  /* ---- 6. clearAttachmentDraft ---- */
  saveAttachmentDraft(KEY, [ready()]);
  ok('clear 返回成功', clearAttachmentDraft(KEY) === true);
  ok('clear 后读取为空', readAttachmentDraft(KEY).length === 0);
  ok('空 key clear 返回 false', clearAttachmentDraft(null) === false);

  // Window-only receipts for new project drafts cannot use the shared text key.
  const draft = { item: { kind: 'project', conversationId: 'draft-A', projectDraft: true, provisional: true,
    hasHistory: false, nativeSessionId: null, workspace: { projectId: 'p', workspaceId: 'ws', workspaceEpoch: 'e' } } };
  const temporary = provisionalAttachmentKey(draft, 'backend'), tempKey = attachmentDraftKey(temporary);
  const tab = dom.window.sessionStorage;
  ok('临时键仅供有后端身份的未发送项目草稿', temporary && !provisionalAttachmentKey(draft, null)
    && !provisionalAttachmentKey({ item: { ...draft.item, projectDraft: false } }, 'backend')
    && !provisionalAttachmentKey({ ...draft, owner: { conversationId: 'other' } }, 'backend'));
  ok('后端重启、项目、工作区、代次、会话各自隔离', provisionalAttachmentKey(draft, 'other') !== temporary
    && provisionalAttachmentKey({ item: { ...draft.item, conversationId: 'draft-B' } }, 'backend') !== temporary
    && Object.keys(draft.item.workspace).every(field => provisionalAttachmentKey({ item: { ...draft.item,
      workspace: { ...draft.item.workspace, [field]: 'other' } } }, 'backend') !== temporary));
  const privateItem = ready({ path: 'C:/secret', dataUrl: 'data:image/png;base64,Zg==', text: '正文', name: 'C:/secret/说明.md' });
  ok('临时附件只写当前窗口，不写本地持久存储或原始字段',
    saveAttachmentDraft(temporary, [privateItem]) && !localStorage.getItem(tempKey)
    && !!tab.getItem(tempKey) && !/正文|C:|data:image/.test(tab.getItem(tempKey)));
  const indexed = { item: { ...draft.item, independentDraft: true } };
  const reusable = { item: { ...draft.item, reusableDraft: true } };
  ok('已登记的可复用项目草稿按会话身份跨后端恢复附件', provisionalAttachmentKey(reusable, 'backend') !== temporary
    && provisionalAttachmentKey(reusable, 'backend') === provisionalAttachmentKey(reusable, 'restarted'));
  const durable = provisionalAttachmentKey(indexed, 'backend'), durableKey = attachmentDraftKey(durable);
  ok('独立草稿仅持久化可复核的收据，后端重启后按完整会话身份定位',
    saveAttachmentDraft(durable, [privateItem]) && !!localStorage.getItem(durableKey)
      && !/正文|C:|data:image/.test(localStorage.getItem(durableKey))
      && provisionalAttachmentKey(indexed, 'restarted') === durable
      && provisionalAttachmentKey({ item: { ...indexed.item, conversationId: 'draft-B' } }, 'backend') !== durable
      && !provisionalAttachmentKey({ item: { ...indexed.item, draftUnavailable: true } }, 'backend'));
  clearAttachmentDraft(durable);
  tab.setItem(tempKey, JSON.stringify({ v: 1, at: Date.now(), items: [privateItem] }));
  ok('不接受客户端数据自带正文、路径或预览权限', !/正文|C:|data:image/.test(JSON.stringify(readAttachmentDraft(temporary))));
  const large = Array.from({ length: 650 }, (_, i) => ready({ name: 'n'.repeat(115), serverId: 'aaaaaaaaaaaaaaaaaaaaaaaa_' + i + '.txt' }));
  ok('稳定原生键兼容大于 128 项、128 Ki 字符的完整 v1 草稿，不应用临时限额',
    saveAttachmentDraft(KEY, large) && localStorage.getItem(storageKey).length > 128 * 1024
    && readAttachmentDraft(KEY).length === large.length && localStorage.getItem(storageKey) !== null);
  clearAttachmentDraft(KEY);
  ok('临时键恰好 128 项可恢复，超限明确降级不截断', saveAttachmentDraft(temporary, large.slice(0, 128))
    && readAttachmentDraft(temporary).length === 128 && !saveAttachmentDraft(temporary, large.slice(0, 129))
    && readAttachmentSnapshot(temporary).missing && !readAttachmentDraft(temporary).length);
  for (const bad of ['{broken', 'x'.repeat(128 * 1024 + 1), JSON.stringify({ v: 1, at: 1, items: [privateItem] }),
    JSON.stringify({ v: 1, at: Date.now(), items: large.slice(0, 129) })]) {
    tab.setItem(tempKey, bad);
    const read = readAttachmentSnapshot(temporary);
    ok('临时副本损坏、过期或超预算均不采信并提示重新添加', read.missing && !read.items.length && tab.getItem(tempKey) === null);
  }
  saveAttachmentDraft(temporary, [many[0]]);
  ok('旧 ACK 不得清除已替换的草稿，匹配的 ACK 才清空',
    !clearAcceptedAttachments(temporary, [many[1]]) && readAttachmentDraft(temporary)[0].serverId === many[0].serverId
    && clearAcceptedAttachments(temporary, [many[0]]) && !tab.getItem(tempKey));

  /* ---- 7. attachmentFromRehydrated 重建形状 ---- */
  const imageResult = {
    ok: true, serverId: 'a1b2c3d4e5f60718293a4b5c_pic.png', name: 'pic.png', size: 67,
    kind: 'image', mimeType: 'image/png', path: 'C:/server/.uploads/pic.png',
  };
  const rebuiltImage = attachmentFromRehydrated(imageResult);
  ok('图片条目保留服务端验证的原生类型且不预取 dataUrl', rebuiltImage && rebuiltImage.kind === 'image'
    && !Object.hasOwn(rebuiltImage, 'dataUrl') && rebuiltImage.mimeType === 'image/png');
  ok('只有扩展名的图片元数据不可恢复为原生图片', attachmentFromRehydrated({ ...imageResult, mimeType: '' }) === null);
  ok('恢复条目不处于 loading 且无失败标记', rebuiltImage.loading === false && !rebuiltImage.uploadFailed);
  ok('恢复条目保留服务端 path', rebuiltImage.path === imageResult.path);
  const textResult = {
    ok: true, serverId: 'a1b2c3d4e5f60718293a4b5c_doc.md', name: 'doc.md', size: 200,
    kind: 'text', text: '# 正文', chars: 4, pages: null, truncated: false, note: '', path: 'C:/server/.uploads/doc.md',
  };
  const rebuiltText = attachmentFromRehydrated(textResult);
  ok('文本条目恢复正文/字数/截断标记', rebuiltText && rebuiltText.kind === 'text' && rebuiltText.text === '# 正文'
    && rebuiltText.chars === 4 && rebuiltText.truncated === false);
  const binaryResult = { ok: true, serverId: 'a1b2c3d4e5f60718293a4b5c_bin.zip', name: 'bin.zip', size: 9, kind: 'binary', path: 'C:/x' };
  ok('二进制条目保留普通文件引用与推导展示类型', attachmentFromRehydrated(binaryResult).mimeType === 'application/zip'
    && attachmentFromRehydrated(binaryResult).path === binaryResult.path);
  ok('无扩展名视频保留展示类型，仍以普通文件引用发送',
    attachmentFromRehydrated({ ...binaryResult, name: 'recording' }, 'video/mp4')?.mimeType === 'video/mp4'
    && attachmentFromRehydrated({ ...binaryResult, name: 'recording' }, 'video/mp4')?.kind === 'binary');
  ok('失败条目不重建', attachmentFromRehydrated({ ok: false, serverId: 'x' }) === null
    && attachmentFromRehydrated(null) === null);
  ok('恢复条目 id 派生自 serverId 且唯一稳定', rebuiltImage.id === 'attachment-restored-' + imageResult.serverId);

  console.log(`Runtime attachment draft tests: ${checks}/${checks}`);
})().catch(e => {
  console.error(e);
  process.exitCode = 1;
});
