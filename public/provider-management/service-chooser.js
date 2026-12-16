/* 服务选择器：真实 Runtime OAuth 方式在前，API Key 组在后。
 * 订阅分类只用于呈现；未知分类保持中性，登录能力不确定则禁用。 */

import {
  authenticateCatalog,
  catalogDescription,
  catalogEndpointText,
  filterCatalog,
  groupCatalog,
  isOAuth,
  isSubscription,
  normalizeCatalog,
  oauthAvailability,
  oauthCredentialStored,
} from './catalog.js';
import { h, icon, isComposing } from './dom.js';
import { createProviderCatalogIcon } from './brand-icon.js';
import { t as defaultTranslate } from '../provider-auth-copy.js';

function tile(item, snapshot, { selectedId, onPick, onUnavailable, t }) {
  const oauth = isOAuth(item);
  const subscription = isSubscription(item);
  const availability = oauth
    ? oauthAvailability(snapshot, item)
    : { available: true, reason: '' };
  const connected = oauth && oauthCredentialStored(snapshot, item.providerId) === true;
  const button = h('button', {
    type: 'button',
    class: `pm-service-tile${selectedId === item.id ? ' is-selected' : ''}${availability.available ? '' : ' is-disabled'}`,
    'data-service-id': item.id,
    'data-service-category': item.category || 'api-key',
    'aria-current': selectedId === item.id ? 'true' : 'false',
    'aria-disabled': availability.available ? 'false' : 'true',
    title: availability.available ? `${item.name} · ${catalogEndpointText(item, t)}` : `${item.name} · ${availability.reason}`,
  },
  h('span', { class: `pm-service-monogram${subscription ? ' is-subscription' : ''}`, 'aria-hidden': 'true' }, createProviderCatalogIcon(item)),
  h('span', { class: 'pm-service-copy' },
    h('span', { class: 'pm-service-name-row' },
      h('span', { class: 'pm-service-name', text: item.name || item.id }),
      connected ? h('span', { class: 'pm-service-connected', text: t('pm.management.storedBadge') }) : null,
      !availability.available && item.disabledReason ? h('span', { class: 'pm-service-soon', text: '待接通' }) : null,
    ),
    h('span', { class: 'pm-service-detail', text: availability.available ? catalogEndpointText(item, t) : availability.reason }),
    availability.available && !oauth ? h('span', { class: 'pm-service-hint', text: catalogDescription(item, t) }) : null,
  ));
  button.addEventListener('click', () => {
    if (!availability.available) {
      onUnavailable(item, availability.reason);
      return;
    }
    onPick(item);
  });
  return button;
}

function tileGrid(items, snapshot, options) {
  const grid = h('div', { class: 'pm-service-grid', role: 'list' });
  for (const item of items) {
    const node = tile(item, snapshot, options);
    node.setAttribute('role', 'listitem');
    grid.appendChild(node);
  }
  return grid;
}

export function renderServiceChooser({
  snapshot,
  selectedId = null,
  onPick = () => {},
  onUnavailable = () => {},
  initialQuery = '',
  t = defaultTranslate,
} = {}) {
  const root = h('div', { class: 'pm-chooser' });
  const searchWrap = h('div', { class: 'pm-search ds-search-field ds-search-control' },
    icon('search', 15),
    h('input', {
      class: 'pm-search-input pm-chooser-search',
      type: 'search',
      placeholder: t('pm.management.search'),
      'aria-label': t('pm.management.searchLabel'),
      autocomplete: 'off',
      spellcheck: 'false',
    }),
    h('span', { class: 'pm-search-hint', 'aria-hidden': 'true', text: t('pm.management.keyboardHint') }),
  );
  const input = searchWrap.querySelector('input');
  const body = h('div', { class: 'pm-chooser-body' });
  root.append(searchWrap, body);

  const catalog = authenticateCatalog(normalizeCatalog(snapshot), snapshot);
  const authProviders = Array.isArray(snapshot?.auth?.providers) ? snapshot.auth.providers : [];
  let currentSelected = selectedId;
  let visible = [];

  const notifyUnavailable = (item, reason) => {
    status.textContent = reason;
    status.hidden = false;
    onUnavailable(item, reason);
  };

  const status = h('div', { class: 'pm-chooser-status', role: 'status', hidden: true });
  root.appendChild(status);

  const focusableTiles = () => [...body.querySelectorAll('.pm-service-tile')];

  const selectedTile = () => {
    const tiles = focusableTiles();
    return tiles.find(node => node.dataset.serviceId === currentSelected && node.getAttribute('aria-disabled') !== 'true') || null;
  };

  function focusFirstTile() {
    const tiles = focusableTiles();
    const target = tiles.find(node => node.getAttribute('aria-disabled') !== 'true') || tiles[0];
    target?.focus();
  }

  function firstAvailable() {
    const tiles = focusableTiles();
    return tiles.find(node => node.getAttribute('aria-disabled') !== 'true') || null;
  }

  function moveTile(event) {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
      if (event.key === 'Enter' || event.key === ' ') return;
      return;
    }
    const tiles = focusableTiles();
    const index = tiles.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    if (event.key === 'Home') { tiles[0]?.focus(); return; }
    if (event.key === 'End') { tiles[tiles.length - 1]?.focus(); return; }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const rect = tiles[index].getBoundingClientRect?.();
      const vertical = event.key === 'ArrowUp' ? -1 : 1;
      let best = null;
      for (const candidate of tiles) {
        if (!candidate.getBoundingClientRect || candidate === tiles[index]) continue;
        const other = candidate.getBoundingClientRect();
        if (vertical < 0 ? other.bottom > rect.top - 1 : other.top < rect.bottom - 1) continue;
        const rowDistance = Math.abs(other.top - rect.top);
        const columnDistance = Math.abs(other.left - rect.left);
        if (!best || rowDistance < best.rowDistance || (rowDistance === best.rowDistance && columnDistance < best.columnDistance)) {
          best = { node: candidate, rowDistance, columnDistance };
        }
      }
      if (best) { best.node.focus(); return; }
      if (event.key === 'ArrowUp') input.focus();
      return;
    }
    const offset = event.key === 'ArrowRight' ? 1 : -1;
    const target = tiles[Math.max(0, Math.min(tiles.length - 1, index + offset))];
    target?.focus();
  }

  function render() {
    visible = filterCatalog(catalog, input.value, authProviders);
    const groups = groupCatalog(visible);
    body.innerHTML = '';
    status.hidden = true;
    if (!visible.length) {
      body.appendChild(h('div', { class: 'pm-chooser-empty' },
        h('div', { class: 'pm-empty-title', text: t('pm.management.emptySearch') }),
        h('div', { class: 'pm-empty-text', text: t('pm.management.emptyHint') }),
      ));
      return;
    }
    for (const [key, label] of [['subscription', 'accounts'], ['oauthAccount', 'oauthAccounts'], ['oauth', 'oauth']]) {
      if (!groups[key].length) continue;
      const title = t(`pm.management.${label}`);
      body.appendChild(h('section', { class: 'pm-chooser-group', 'data-oauth-group': key, 'aria-label': title },
        h('h3', { class: 'pm-chooser-group-title', text: title }),
        tileGrid(groups[key], snapshot, { selectedId: currentSelected, onPick, onUnavailable: notifyUnavailable, t }),
      ));
    }
    if (groups.apiKey.length) {
      const group = h('section', { class: 'pm-chooser-group', 'aria-label': 'API Key' },
        h('h3', { class: 'pm-chooser-group-title', text: t('pm.management.services') }),
        tileGrid(groups.apiKey, snapshot, { selectedId: currentSelected, onPick, onUnavailable: notifyUnavailable, t }),
      );
      body.appendChild(group);
    }
  }

  input.addEventListener('input', event => {
    if (isComposing(event)) return;
    render();
  });
  input.addEventListener('compositionend', render);
  input.addEventListener('keydown', event => {
    if (isComposing(event)) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusFirstTile();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = selectedTile() || firstAvailable();
      target?.click();
    }
  });
  body.addEventListener('keydown', event => {
    if (isComposing(event)) return;
    if (event.key === 'Enter' || event.key === ' ') {
      const target = event.target.closest('.pm-service-tile');
      if (!target) return;
      event.preventDefault();
      target.click();
      return;
    }
    moveTile(event);
  });

  render();
  if (initialQuery) {
    input.value = initialQuery;
    render();
  }

  return {
    node: root,
    input,
    focusSearch() { input.focus(); input.select?.(); },
    focusSelectedOrFirst() { (selectedTile() || firstAvailable() || input).focus(); },
    setSelected(id) {
      currentSelected = id;
      for (const node of root.querySelectorAll('.pm-service-tile')) {
        const selected = node.dataset.serviceId === id;
        node.classList.toggle('is-selected', selected);
        node.setAttribute('aria-current', selected ? 'true' : 'false');
      }
    },
    getVisibleItems() { return visible; },
    chooseFirst() {
      const target = selectedTile() || firstAvailable();
      if (target) target.click();
    },
  };
}
