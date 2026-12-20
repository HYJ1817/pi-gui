/* Built-in Browser is independent of external browser_* tools. No page or
 * request content is projected: fixed labels and bounded numeric counts only. */
// Active, verified success, and neutral action names for restricted views (zh, en).
const ACTIONS = Object.freeze({
  gui_browser_open: ['Opening built-in browser…', 'Opened built-in browser', '打开内置浏览器', 'Open built-in browser'],
  gui_browser_snapshot: ['Reading page…', 'Read page', '读取页面', 'Read page'],
  gui_browser_click: ['Clicking…', 'Clicked element', '点击页面元素', 'Click element'],
  gui_browser_fill: ['Entering text…', 'Entered text', '填写表单', 'Fill field'],
  gui_browser_press: ['Pressing key…', 'Pressed key', '按键', 'Press key'],
  gui_browser_reload: ['Reloading…', 'Reloaded page', '重新加载页面', 'Reload page'],
  gui_browser_back: ['Going back…', 'Went back', '返回上一页', 'Go back'],
  gui_browser_forward: ['Going forward…', 'Went forward', '前进到下一页', 'Go forward'],
  gui_browser_screenshot: ['Capturing screenshot…', 'Captured screenshot', '截取页面', 'Capture screenshot'],
  gui_browser_console: ['Reading console…', 'Read console', '读取控制台', 'Read console'],
  gui_browser_network: ['Reading network…', 'Read network', '读取网络请求', 'Read network requests'],
  gui_browser_status: ['Checking browser…', 'Checked browser status', '检查浏览器状态', 'Check browser status'],
  gui_browser_create_tab: ['Creating tab…', 'Created browser tab', '新建标签页', 'Create tab'],
  gui_browser_list_tabs: ['Listing tabs…', 'Listed browser tabs', '列出标签页', 'List tabs'],
  gui_browser_switch_tab: ['Switching tabs…', 'Switched browser tab', '切换标签页', 'Switch tab'],
  gui_browser_close_tab: ['Closing tab…', 'Closed browser tab', '关闭标签页', 'Close tab'],
  gui_browser_navigate: ['Navigating…', 'Navigated browser tab', '打开网页', 'Navigate to page'],
  gui_browser_act: ['Using browser…', 'Browser action finished', '操作浏览器', 'Use browser'],
});
export const GUI_BROWSER_TOOLS = new Set(Object.keys(ACTIONS));
const ERROR_CODES = new Set(['desktop_required', 'agent_control_disabled', 'browser_closed', 'browser_unavailable',
  'remote_origin_not_allowed', 'cdp_unavailable', 'cdp_attach_failed', 'navigation_failed',
  'timeout', 'stale_browser_generation', 'stale_element_ref', 'element_not_found',
  'element_not_interactable', 'unsupported_element', 'invalid_key', 'cancelled', 'internal',
  'cdp_error', 'element_not_allowed', 'screenshot_too_large', 'busy', 'invalid_request',
  'payload_too_large', 'unauthorized', 'unknown_action', 'tab_not_found', 'user_control',
  'profile_not_found', 'profile_not_allowed', 'profile_mismatch', 'profile_unavailable',
  'user_confirmation_required', 'invalid_arguments', 'page_script_error', 'result_too_large',
  'dialog_pending', 'dialog_not_pending', 'download_unavailable', 'download_failed',
  'recording_active', 'recording_not_active']);

export function guiBrowserActivity(entry, language = 'en') {
  if (!GUI_BROWSER_TOOLS.has(entry?.name)) return null;
  // Runtime exposes the call state but no result. A live preview belongs to a
  // session and cannot prove what this particular call did.
  if (entry.detailState === 'restricted') {
    const label = ACTIONS[entry.name][language === 'en' ? 3 : 2];
    return { known: true, status: entry.status || 'unknown', label, summary: '', facts: '', sources: [] };
  }
  const d = entry.details && typeof entry.details === 'object' ? entry.details : {};
  let status = entry.status || 'running';
  if (status !== 'running' && d.ok === false) status = d.code === 'cancelled' ? 'cancelled' : 'error';
  const proven = status === 'success' && d.ok === true;
  let label = ACTIONS[entry.name][0];
  let facts = '';
  if (status === 'error') {
    label = 'Built-in browser action failed';
    facts = ERROR_CODES.has(d.code) ? `Error: ${d.code}` : 'Result details unavailable';
  } else if (status !== 'running') {
    label = status === 'cancelled' ? 'Built-in browser action cancelled'
      : status === 'interrupted' ? 'Built-in browser action interrupted'
      : proven ? ACTIONS[entry.name][1] : 'Built-in browser result unavailable';
    if (!proven) facts = 'Result details unavailable';
  }
  if (proven) {
    const count = Number.isInteger(d.count) && d.count >= 0 && d.count <= 100000 ? d.count
      : Number.isInteger(d.returned) && d.returned >= 0 && d.returned <= 100000 ? d.returned : null;
    if (count !== null && ['gui_browser_console', 'gui_browser_network', 'gui_browser_snapshot'].includes(entry.name)) {
      facts = `${entry.name === 'gui_browser_console' ? 'Messages' : entry.name === 'gui_browser_network' ? 'Requests' : 'Elements'}: ${count}`;
    }
  }
  return { known: true, status, label, summary: '', facts, sources: [] };
}
