/* Appearance settings: theme, UI font and type scale.
 *
 * The page keeps the existing pi-GUI settings-detail/modal structure. Theme
 * persistence remains owned by theme.js; font and scale preferences are local
 * presentation settings applied before the next paint by theme-init.js.
 */
import { openModal } from './ui/modal.js';
import { themePreference, setThemePreference, onThemeChange } from './theme.js';
import { createSettingsCard, createSettingsRow, createSegmentedControl, createSettingsToggle } from './ui/primitives.js';
import { createThemePicker } from './ui/theme-picker.js';
import { createPicker } from './ui/picker.js';
import { createFontPicker } from './ui/font-picker.js';
import { createEditorAndAccessCard } from './editor-settings.js';
import { promptSuggestionSettings, loadPromptSuggestionSettings, setPromptSuggestionsEnabled,
  onPromptSuggestionSettings } from './prompt-suggestion-settings.js';
import { createToolApprovalRow } from './tool-approval-settings.js';
import {
  SURFACE_OPACITY_DEFAULT,
  SURFACE_OPACITY_MIN,
  SURFACE_OPACITY_MAX,
  SURFACE_OPACITY_STEP,
  createSurfacePreferences,
  surfacePreferences
} from './surface-preferences.js';
import {
  loadSessionTitleSettings,
  onSessionTitleSettings,
  sessionTitleSettingsSnapshot,
  setAutoSessionTitle,
} from './session-titles.js';
import {
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_PRESETS,
  FONT_SCALE_STEP,
  applyFontPreference,
  applyFontScale,
  loadSystemFonts,
  readFontPreference,
  readFontScale,
  resolveFontScale,
  writeFontPreference,
  writeFontScale,
  DEFAULT_FONT_STACK,
  DEFAULT_CODE_FONT_STACK,
  DEFAULT_TERMINAL_FONT_STACK,
  readCodeFontPreference,
  writeCodeFontPreference,
  applyCodeFontPreference,
  readTerminalFontPreference,
  writeTerminalFontPreference,
  applyTerminalFontPreference
} from './fonts.js';
import {
  getUiLanguage,
  setUiLanguage,
  getComposerSendKey,
  setComposerSendKey,
  onUiLanguageChange,
  uiText,
  registerUiText,
  registerUiAttribute,
} from './ui-language.js';

export function openAppearance({
  present = openModal,
  storage = null,
  fontLoader = loadSystemFonts
} = {}) {
  let store = storage;
  if (!store) {
    try { store = globalThis.localStorage; } catch { store = null; }
  }
  let unsubscribe = null;
  let unsubscribeTitle = null, unsubscribeSuggestion = null;
  let unsubscribeLanguage = null;
  let themePicker = null;
  let toolApproval = null;
  const preferencePickers = [];
  const fontPickers = [];
  let editorAccess = null;
  let disposeSurfaceControl = null;
  let disposed = false;
  const languageDisposers = [];
  present((card, close) => {
    card.classList.add('appearance-card');

    const registerText = (node, chinese, english) => {
      if (node) languageDisposers.push(registerUiText(node, chinese, english));
      return node;
    };
    const registerAttribute = (node, name, chinese, english) => {
      if (node) languageDisposers.push(registerUiAttribute(node, name, chinese, english));
      return node;
    };
    const localized = (chinese, english) => () => uiText(chinese, english);
    const registerRow = (row, chinese, english, detailChinese = null, detailEnglish = null) => {
      registerText(row?.querySelector('.ds-settings-row-label > span'), chinese, english);
      const detail = row?.querySelector('.ds-settings-row-desc');
      if (detail && detailChinese) registerText(detail, detailChinese, detailEnglish || detailChinese);
      const help = row?.querySelector('.ds-help-icon');
      if (help) registerAttribute(help, 'aria-label', `${chinese}提示`, `${english} help`);
      return row;
    };

    const heading = document.createElement('h3');
    heading.textContent = '外观与主题';
    registerText(heading, '外观与主题', 'Appearance & theme');

    const status = document.createElement('p');
    status.className = 'appearance-status';
    status.setAttribute('role', 'status');
    status.hidden = true;

    function setStatus(text, kind = '') {
      status.hidden = !text;
      status.textContent = text || '';
      status.classList.toggle('is-error', kind === 'error');
      status.classList.toggle('is-warning', kind === 'warning');
    }

    let themeRequest = 0;
    // Theme row -------------------------------------------------------------
    themePicker = createThemePicker({
      value: themePreference(),
      label: uiText('界面主题', 'Interface theme'),
      onSelect: async (mode) => {
        const request = ++themeRequest;
        themePicker.trigger.setAttribute('aria-busy', 'true');
        setStatus('正在保存主题偏好…');
        const ok = await setThemePreference(mode);
        if (disposed || request !== themeRequest) return false;
        themePicker.trigger.removeAttribute('aria-busy');
        if (!ok) {
          themePicker.setValue(themePreference());
          setStatus('主题未能保存，请重试。', 'error');
          return false;
        }
        return true;
      }
    });

    const themeRow = createSettingsRow({
      label: '主题',
      help: localized('选择深色、浅色或跟随操作系统外观。选择「跟随系统」后，界面会随系统主题变化。', 'Choose dark, light, or the system appearance. The interface follows the system when System is selected.'),
      control: themePicker.element,
      extraClass: 'appearance-theme-row',
      flat: true,
      divider: false,
    });
    registerRow(themeRow, '主题', 'Theme',
      '选择深色、浅色或跟随操作系统外观。选择「跟随系统」后，界面会随系统主题变化。',
      'Choose dark, light, or the system appearance. The interface follows the system when System is selected.');

    // Three font roles share the existing picker/row, but no storage or Token.
    function fontRowFor({ kind, label, englishLabel, detail, englishDetail, help, englishHelp, read, write, apply, defaultValue, extraClass }) {
      const preference = read(store);
      apply(preference.value);
      if (preference.migrated) {
        try { write(preference.value, store); } catch { /* Keep the in-memory UI migration. */ }
      }
      let value = preference.value;
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'btn tiny ghost';
      reset.textContent = '恢复默认';
      reset.setAttribute('aria-label', `恢复${label}默认值`);
      registerText(reset, '恢复默认', 'Reset to default');
      registerAttribute(reset, 'aria-label', `恢复${label}默认值`, `Reset ${label} to default`);
      const save = next => {
        try {
          value = write(next, store);
        } catch {
          picker.setValue(value);
          setStatus('字体未能保存，已恢复原设置。', 'error');
          return false;
        }
        apply(value);
        reset.disabled = value === defaultValue;
        setStatus('');
        return true;
      };
      const picker = createFontPicker({ selectedValue: value, kind, label, loadFonts: fontLoader, onSelect: save });
      fontPickers.push(picker);
      reset.disabled = value === defaultValue;
      reset.addEventListener('click', () => { if (save(defaultValue)) picker.setValue(value); });
      const control = document.createElement('div');
      control.className = 'appearance-font-control';
      control.append(picker.element, reset);
      const row = createSettingsRow({ label, detail, help: localized(help, englishHelp || help), control, extraClass, flat: true, divider: false });
      registerRow(row, label, englishLabel || label, detail, englishDetail || detail);
      return row;
    }
    const fontRow = fontRowFor({
      kind: 'ui', label: '界面字体', englishLabel: 'Interface font', detail: 'Aa 你好 0123456789', englishDetail: 'Aa 你好 0123456789',
      help: '界面与正文使用的字体，默认 Allo + MiSans。', englishHelp: 'Fonts used by the interface and message text. Default: Allo + MiSans.',
      read: readFontPreference, write: writeFontPreference, apply: applyFontPreference,
      defaultValue: DEFAULT_FONT_STACK, extraClass: 'appearance-font-row'
    });
    const codeFontRow = fontRowFor({
      kind: 'code', label: '编程字体', englishLabel: 'Programming font',
      help: '代码、源码预览、Diff 与技术日志使用的字体，默认 OpenMono。', englishHelp: 'Font for code, source previews, diffs, and technical logs. Default: OpenMono.',
      read: readCodeFontPreference, write: writeCodeFontPreference, apply: applyCodeFontPreference,
      defaultValue: DEFAULT_CODE_FONT_STACK, extraClass: 'appearance-code-font-row'
    });
    const terminalFontRow = fontRowFor({
      kind: 'terminal', label: '终端字体', englishLabel: 'Terminal font',
      help: '内置终端使用的字体，默认 OpenMono Nerd。选择等宽字体可保持字符网格对齐。', englishHelp: 'Font for the built-in terminal. Default: OpenMono Nerd. A monospace font keeps the character grid aligned.',
      read: readTerminalFontPreference, write: writeTerminalFontPreference, apply: applyTerminalFontPreference,
      defaultValue: DEFAULT_TERMINAL_FONT_STACK, extraClass: 'appearance-terminal-font-row'
    });

    // Font size row ---------------------------------------------------------
    const initialScale = readFontScale(store);
    applyFontScale(initialScale);
    const sizeControl = document.createElement('div');
    sizeControl.className = 'font-size-ctrls appearance-size-control';

    const segmented = createSegmentedControl({
      options: FONT_SCALE_PRESETS.map((scale) => ({ label: scaleLabel(scale), value: String(scale) })),
      value: String(initialScale),
      onChange: (value) => commitScale(Number(value)),
      ariaLabel: uiText('字号档位', 'Font size preset')
    });
    segmented.element.querySelectorAll('.ds-segment-label').forEach((node, index) => {
      const scale = FONT_SCALE_PRESETS[index];
      registerText(node, scaleLabel(scale), scaleLabel(scale, 'en'));
    });

    const sliderRow = document.createElement('div');
    sliderRow.className = 'ds-slider-row';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'ds-slider';
    slider.min = String(FONT_SCALE_MIN);
    slider.max = String(FONT_SCALE_MAX);
    slider.step = String(FONT_SCALE_STEP);
    registerAttribute(slider, 'aria-label', '字体缩放滑块', 'Font size scale');
    slider.value = String(initialScale);
    slider.setAttribute('aria-valuetext', `${initialScale}%`);

    const sliderVal = document.createElement('span');
    sliderVal.className = 'ds-slider-val';
    sliderVal.textContent = `${initialScale}%`;

    function previewScale(value) {
      const scale = resolveFontScale(value);
      slider.value = String(scale);
      slider.setAttribute('aria-valuetext', `${scale}%`);
      sliderVal.textContent = `${scale}%`;
      segmented.setValue(String(scale));
      applyFontScale(scale);
      return scale;
    }

    let committedScale = initialScale;

    function commitScale(value) {
      const previous = committedScale;
      const scale = previewScale(value);
      try {
        committedScale = writeFontScale(scale, store);
        setStatus('');
      } catch {
        committedScale = previous;
        previewScale(previous);
        setStatus('字号未能保存，已恢复原设置。', 'error');
      }
    }

    slider.addEventListener('input', () => previewScale(slider.value));
    slider.addEventListener('change', () => commitScale(slider.value));
    sliderRow.append(slider, sliderVal);
    sizeControl.append(segmented.element, sliderRow);

    const sizeRow = createSettingsRow({
      label: '字体大小',
      help: localized('调整界面基础字号缩放比例；100% 保持默认布局密度。', 'Adjust the base interface text scale. 100% keeps the default layout density.'),
      control: sizeControl,
      extraClass: 'ds-settings-row-multiline appearance-size-row',
      flat: true,
      divider: false,
    });
    registerRow(sizeRow, '字体大小', 'Font size',
      '调整界面基础字号缩放比例；100% 保持默认布局密度。',
      'Adjust the base interface text scale. 100% keeps the default layout density.');

    // Surface material: a local presentation preference, not a theme or Pi
    // setting. The app owns the default controller; an injected store creates
    // a page-owned controller for isolated hosts and tests.
    const ownsSurface = Boolean(storage);
    const surface = ownsSurface ? createSurfacePreferences({ storage: store }) : surfacePreferences();
    const surfaceControl = document.createElement('div');
    surfaceControl.className = 'font-size-ctrls appearance-surface-control';
    const surfaceSliderRow = document.createElement('div');
    surfaceSliderRow.className = 'ds-slider-row';
    const surfaceSlider = document.createElement('input');
    surfaceSlider.type = 'range';
    surfaceSlider.className = 'ds-slider';
    surfaceSlider.min = String(SURFACE_OPACITY_MIN);
    surfaceSlider.max = String(SURFACE_OPACITY_MAX);
    surfaceSlider.step = String(SURFACE_OPACITY_STEP);
    registerAttribute(surfaceSlider, 'aria-label', '毛玻璃不透明度', 'Frosted surface opacity');
    const surfaceValue = document.createElement('span');
    surfaceValue.className = 'ds-slider-val';
    const resetSurface = document.createElement('button');
    resetSurface.type = 'button';
    resetSurface.className = 'btn tiny ghost';
    resetSurface.textContent = '恢复默认';
    resetSurface.setAttribute('aria-label', '恢复毛玻璃不透明度为 80%');
    registerText(resetSurface, '恢复默认', 'Reset to default');
    registerAttribute(resetSurface, 'aria-label', '恢复毛玻璃不透明度为 80%', 'Reset frosted surface opacity to 80%');

    const unsubscribeSurface = surface.subscribe((snapshot) => {
      if (disposed) return;
      surfaceSlider.value = String(snapshot.opacity);
      surfaceSlider.setAttribute('aria-valuetext', `${snapshot.opacity}%`);
      surfaceValue.textContent = `${snapshot.opacity}%`;
      resetSurface.disabled = snapshot.opacity === SURFACE_OPACITY_DEFAULT && snapshot.persisted;
      if (!snapshot.persisted) setStatus('本地外观偏好不可用，当前值未保存。', 'warning');
    });
    function setSurfaceOpacity() {
      if (disposed) return;
      const result = surface.setOpacity(surfaceSlider.value);
      if (result.ok) setStatus('');
      else setStatus('毛玻璃偏好未能保存，已恢复原设置。', 'error');
    }
    function resetSurfaceOpacity() {
      if (disposed) return;
      const result = surface.reset();
      if (result.ok) setStatus('');
      else setStatus('毛玻璃偏好未能保存，已恢复原设置。', 'error');
    }
    surfaceSlider.addEventListener('input', setSurfaceOpacity);
    resetSurface.addEventListener('click', resetSurfaceOpacity);
    disposeSurfaceControl = () => {
      unsubscribeSurface();
      surfaceSlider.removeEventListener('input', setSurfaceOpacity);
      resetSurface.removeEventListener('click', resetSurfaceOpacity);
      if (ownsSurface) surface.dispose();
    };
    surfaceSliderRow.append(surfaceSlider, surfaceValue);
    surfaceControl.append(surfaceSliderRow, resetSurface);
    const surfaceRow = createSettingsRow({
      label: '毛玻璃不透明度',
      help: localized('调整菜单、弹窗和输入区的背景，文字保持清晰。40% 最通透，100% 为实色；侧栏始终为实色。偏好仅保存在本机，默认 80%。', 'Adjust menus, dialogs, and composer surfaces. 40% is most transparent and 100% is solid. The sidebar remains solid. Stored locally, default 80%.'),
      control: surfaceControl,
      extraClass: 'ds-settings-row-multiline appearance-surface-row',
      flat: true,
      divider: false,
    });
    registerRow(surfaceRow, '毛玻璃不透明度', 'Frosted surface opacity',
      '调整菜单、弹窗和输入区的背景，文字保持清晰。40% 最通透，100% 为实色；侧栏始终为实色。偏好仅保存在本机，默认 80%。',
      'Adjust menus, dialogs, and composer surfaces. 40% is most transparent and 100% is solid. The sidebar remains solid. Stored locally, default 80%.');

    // Session titles --------------------------------------------------------
    /* 自动标题是**服务端设置**（跟着 Pi 走、跨窗口一致），不是 localStorage
     * 偏好；这里只负责展示与提交。开关失败时拨回原值，绝不让界面显示一个
     * 服务端其实没保存的状态。 */
    let titleRequest = 0;
    const initialTitle = sessionTitleSettingsSnapshot();
    const autoTitleToggle = createSettingsToggle({
      checked: initialTitle ? initialTitle.settings.autoEnabled !== false : true,
      ariaLabel: '自动生成会话标题',
      onChange: async (next) => {
        const request = ++titleRequest;
        autoTitleToggle.setDisabled(true);
        let result;
        try {
          result = await setAutoSessionTitle(next);
        } catch (err) {
          result = { ok: false, error: '设置未能保存：' + (err?.message || err) };
        }
        if (disposed) return;
        autoTitleToggle.setDisabled(false);
        if (request !== titleRequest) return; // 连点时只认最后一次
        if (!result.ok) {
          autoTitleToggle.setChecked(!next);
          setStatus(result.error || '会话标题设置未能保存，请重试。', 'error');
          return;
        }
        setStatus(next ? '已开启自动会话标题。' : '已关闭自动会话标题。');
      }
    });

    const autoTitleRow = createSettingsRow({
      label: '自动生成会话标题',
      detail: '根据首条提问与首条回复自动生成简短标题，会消耗少量模型用量。只对开启后新建的会话生效；已有标题与手动标题不会被改写。',
      control: autoTitleToggle.element,
      extraClass: 'appearance-title-row',
      flat: true,
      divider: false,
    });
    registerRow(autoTitleRow, '自动生成会话标题', 'Generate session titles automatically',
      '根据首条提问与首条回复自动生成简短标题，会消耗少量模型用量。只对开启后新建的会话生效；已有标题与手动标题不会被改写。',
      'Generate a short title from the first question and answer. This uses a small amount of model usage and applies only to new sessions after enabling it.');

    const modelValue = document.createElement('span');
    modelValue.className = 'session-title-model-value';
    modelValue.textContent = initialTitle?.model?.label || uiText('跟随当前会话', 'Current conversation');
    const modelRow = createSettingsRow({
      label: '标题生成模型',
      detail: '使用产生该会话首条回复的供应商与模型，复用现有 Pi 认证，不额外配置 API Key。',
      control: modelValue,
      extraClass: 'appearance-title-model-row',
      flat: true,
      divider: false,
    });
    registerRow(modelRow, '标题生成模型', 'Title generation model',
      '使用产生该会话首条回复的供应商与模型，复用现有 Pi 认证，不额外配置 API Key。',
      'Uses the provider and model that produced the first reply, reusing existing Pi authentication without another API key.');

    // Conversation settings -------------------------------------------------
    function preferenceRow({ label, englishLabel, value, options, ariaLabel, save, success }) {
      const picker = createPicker({
        value,
        options,
        label: ariaLabel,
        tabBehavior: 'advance',
        onSelect: async next => {
          if (!save(next)) {
            picker.setValue(value);
            setStatus(uiText('偏好未能保存，请检查本地存储后重试。', 'Could not save this preference. Check local storage and try again.'), 'error');
            return false;
          }
          value = next;
          setStatus(success(next));
          return true;
        },
      });
      preferencePickers.push(picker);
      const row = createSettingsRow({ label, control: picker.element, flat: true, divider: false });
      registerRow(row, label, englishLabel || label);
      registerAttribute(picker.trigger, 'aria-label', label, englishLabel || label);
      return row;
    }

    const languageRow = preferenceRow({
      label: '界面语言',
      englishLabel: 'Interface language',
      value: getUiLanguage(),
      ariaLabel: uiText('界面语言', 'Interface language'),
      options: [
        { value: 'zh-CN', label: '简体中文' },
        { value: 'en', label: 'English' },
      ],
      save: setUiLanguage,
      success: value => value === 'en' ? 'Interface language set to English.' : '界面语言已设为简体中文。',
    });

    const sendKeyRow = preferenceRow({
      label: '发送快捷键',
      englishLabel: 'Send shortcut',
      value: getComposerSendKey(),
      ariaLabel: uiText('发送快捷键', 'Send shortcut'),
      options: [
        { value: 'enter', label: uiText('Enter 发送', 'Enter to send') },
        { value: 'ctrl-enter', label: uiText('Ctrl+Enter 发送', 'Ctrl+Enter to send') },
      ],
      save: setComposerSendKey,
      success: value => value === 'ctrl-enter'
        ? uiText('发送快捷键已设为 Ctrl+Enter。', 'Send shortcut set to Ctrl+Enter.')
        : uiText('发送快捷键已设为 Enter。', 'Send shortcut set to Enter.'),
    });

    const suggestionLabel = uiText('预测下一条消息', 'Suggest the next message');
    const suggestionHelpZh = '默认关闭。独立会话完成后，用刚才回复的模型预测下一条消息。会额外使用模型额度，仅发送已提交的短文本，不发送草稿、附件或工具输出。Tab 只填入草稿，不会发送。';
    const suggestionHelpEn = 'Off by default. After an independent session replies, its model makes one extra request to predict the next message using only committed short text, never drafts, attachments, or tool output. Tab inserts without sending.';
    let savingSuggestion = false;
    const suggestionToggle = createSettingsToggle({
      checked: false, disabled: true,
      ariaLabel: suggestionLabel,
      onChange: async next => {
        savingSuggestion = true;
        suggestionToggle.setDisabled(true);
        const saved = await setPromptSuggestionsEnabled(next);
        if (disposed) return;
        savingSuggestion = false;
        syncSuggestion(promptSuggestionSettings());
        if (!saved) setStatus(uiText('预测开关未能保存，请重试。', 'Could not save the suggestion setting. Try again.'), 'error');
      },
    });
    function syncSuggestion(snapshot) {
      if (disposed) return;
      suggestionToggle.setChecked(snapshot?.enabled === true);
      suggestionToggle.setDisabled(savingSuggestion || !snapshot);
    }
    syncSuggestion(promptSuggestionSettings());
    unsubscribeSuggestion = onPromptSuggestionSettings(syncSuggestion);
    void loadPromptSuggestionSettings().then(syncSuggestion);
    const suggestionRow = createSettingsRow({
      label: suggestionLabel, detail: uiText(suggestionHelpZh, suggestionHelpEn), control: suggestionToggle.element,
      flat: true, divider: false,
    });
    registerRow(suggestionRow, '预测下一条消息', 'Suggest the next message', suggestionHelpZh, suggestionHelpEn);
    registerAttribute(suggestionToggle.element, 'aria-label', '预测下一条消息', 'Suggest the next message');

    toolApproval = createToolApprovalRow({ setStatus });

    const conversationCard = createSettingsCard({
      title: uiText('对话', 'Conversation'),
      children: [languageRow, sendKeyRow, suggestionRow, toolApproval.row],
    });
    registerText(conversationCard.querySelector('.ds-settings-card-title'), '对话', 'Conversation');
    conversationCard.classList.add('appearance-conversation-card');

    unsubscribeLanguage = onUiLanguageChange(language => {
      if (disposed) return;
      const languagePicker = preferencePickers[0];
      const shortcutPicker = preferencePickers[1];
      languagePicker?.setOptions([
        { value: 'zh-CN', label: '简体中文' },
        { value: 'en', label: 'English' },
      ]);
      languagePicker?.setValue(language);
      shortcutPicker?.setOptions([
        { value: 'enter', label: uiText('Enter 发送', 'Enter to send') },
        { value: 'ctrl-enter', label: uiText('Ctrl+Enter 发送', 'Ctrl+Enter to send') },
      ]);
      shortcutPicker?.setValue(getComposerSendKey());
    });

    const titleCard = createSettingsCard({
      title: uiText('会话标题', 'Session titles'),
      children: [autoTitleRow, modelRow]
    });
    titleCard.classList.add('appearance-title-card');
    registerText(titleCard.querySelector('.ds-settings-card-title'), '会话标题', 'Session titles');

    function syncTitleSettings(snapshot) {
      if (disposed || !snapshot) return;
      autoTitleToggle.setChecked(snapshot.settings?.autoEnabled !== false);
      modelValue.textContent = snapshot.capability?.supported === false
        ? uiText('当前 Pi 不支持独立模型调用', 'This Pi does not support a separate model call')
        : (snapshot.model?.label || uiText('跟随当前会话', 'Current conversation'));
    }

    syncTitleSettings(initialTitle);
    unsubscribeTitle = onSessionTitleSettings(syncTitleSettings);
    void loadSessionTitleSettings().then((snapshot) => {
      if (!disposed) syncTitleSettings(snapshot);
    });

    // Editor + external access ---------------------------------------------
    /* 编辑器检测与授权创建都在主进程；这里只放两行紧凑设置，不新开窗口、
     * 不把授权列表做成独立页面。 */
    editorAccess = createEditorAndAccessCard({ setStatus });

    // Page assembly ---------------------------------------------------------
    const cardBlock = createSettingsCard({
      title: uiText('外观', 'Appearance'),
      children: [themeRow, fontRow, codeFontRow, terminalFontRow, sizeRow, surfaceRow]
    });
    cardBlock.classList.add('appearance-body');
    registerText(cardBlock.querySelector('.ds-settings-card-title'), '外观', 'Appearance');

    unsubscribe = onThemeChange((snapshot) => {
      if (disposed) return;
      themePicker?.setValue(snapshot.preference);
      if (!snapshot.persisted) setStatus('主题已应用，本次无法保存偏好。', 'warning');
      else setStatus('主题偏好已保存。');
    });

    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'btn';
    done.textContent = '关闭';
    registerText(done, '关闭', 'Close');
    done.onclick = close;
    actions.append(done);

    card.append(heading, cardBlock, conversationCard, titleCard, editorAccess.card, status, actions);
    themePicker.focus();
  }, () => {
    disposed = true;
    unsubscribe?.();
    unsubscribeTitle?.();
    unsubscribeSuggestion?.();
    unsubscribeLanguage?.();
    toolApproval?.dispose();
    toolApproval = null;
    themePicker?.destroy();
    preferencePickers.forEach(picker => picker.destroy());
    fontPickers.forEach(picker => picker.destroy());
    editorAccess?.dispose();
    disposeSurfaceControl?.();
    languageDisposers.splice(0).forEach(dispose => dispose());
  });
}

function scaleLabel(scale, language = 'zh') {
  if (language === 'en') {
    if (scale === 100) return 'Medium';
    if (scale === 110) return 'Large';
    if (scale === 120) return 'Extra large';
    if (scale === 130) return 'Largest';
  } else {
    if (scale === 100) return '中杯';
    if (scale === 110) return '大杯';
    if (scale === 120) return '超大杯';
    if (scale === 130) return '超超大杯';
  }
  return `${scale}%`;
}
