/* ═══════════════════════════════════════════════════════════════════════════
   popup.js — Add to NotebookLM
   ═══════════════════════════════════════════════════════════════════════════ */

'use strict';

// ─── State ────────────────────────────────────────────────────────────────
const state = {
  currentTab: null,
  notebooks: [],
  selectedNotebookId: null,
  account: null,
  openTabs: []
};

// ─── DOM References ───────────────────────────────────────────────────────
const $ = id => document.getElementById(id);

const els = {
  // Main view
  viewMain:         $('view-main'),
  pageTitle:        $('page-title'),
  pageUrl:          $('page-url'),
  pageFavicon:      $('page-favicon'),
  pageFaviconFb:    $('page-favicon-fallback'),
  notebookSelect:   $('notebook-select'),
  btnAddPage:       $('btn-add-page'),
  btnNewNotebook:   $('btn-new-notebook'),
  btnFromTabs:      $('btn-from-tabs'),
  btnBulkImport:    $('btn-bulk-import'),
  btnManageSources: $('btn-manage-sources'),
  btnRefresh:       $('btn-refresh'),
  statusMsg:        $('status-msg'),
  accountInfo:      $('account-info'),
  accountEmail:     $('account-email'),
  accountAvatar:    $('account-avatar'),
  btnSignIn:        $('btn-sign-in'),

  // Tabs view
  viewTabs:         $('view-tabs'),
  tabsCheckAll:     $('tabs-check-all'),
  tabsSelectedCount:$('tabs-selected-count'),
  tabsList:         $('tabs-list'),
  tabsStatus:       $('tabs-status'),
  btnAddTabs:       $('btn-add-tabs'),

  // Bulk import view
  viewBulk:         $('view-bulk'),
  bulkUrls:         $('bulk-urls'),
  bulkPreview:      $('bulk-preview'),
  bulkCount:        $('bulk-count'),
  bulkStatus:       $('bulk-status'),
  btnBulkAdd:       $('btn-bulk-add'),

  // Sources view
  viewSources:      $('view-sources'),
  sourcesCheckAll:  $('sources-check-all'),
  sourcesSelectedCount: $('sources-selected-count'),
  sourcesNotebookName:  $('sources-notebook-name'),
  sourcesList:      $('sources-list'),
  sourcesStatus:    $('sources-status'),
  btnDeleteSources: $('btn-delete-sources'),

  // Modal
  modalNewNotebook: $('modal-new-notebook'),
  newNotebookName:  $('new-notebook-name'),
  btnCreateNotebook:$('btn-create-notebook'),
  btnCancelNotebook:$('btn-cancel-notebook'),
  modalCloseBtn:    $('modal-close-btn')
};

// ─── View Navigation ──────────────────────────────────────────────────────
const VIEWS = { main: els.viewMain, tabs: els.viewTabs, bulk: els.viewBulk, sources: els.viewSources };

function showView(name) {
  Object.values(VIEWS).forEach(v => v.classList.remove('active'));
  if (VIEWS[name]) VIEWS[name].classList.add('active');
}

// ─── Status Helpers ───────────────────────────────────────────────────────
function showStatus(el, msg, type = 'info', autoClear = 0) {
  el.textContent = msg;
  el.className = `status-msg ${type}`;
  if (autoClear > 0) setTimeout(() => hideStatus(el), autoClear);
}

function hideStatus(el) {
  el.className = 'status-msg hidden';
  el.textContent = '';
}

// ─── Message to Background ────────────────────────────────────────────────
function sendBg(action, data = {}) {
  return chrome.runtime.sendMessage({ action, ...data });
}

// ─── Initialize ───────────────────────────────────────────────────────────
async function init() {
  // Get current tab info
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    state.currentTab = tab;
    updatePageCard(tab);
  } catch (e) {
    els.pageTitle.textContent = 'Не удалось получить страницу';
    els.pageUrl.textContent = '';
  }

  // Load account info
  loadAccountInfo();

  // Load notebooks (from cache first, then refresh)
  await loadNotebooks();

  // Wire up events
  bindEvents();
}

// ─── Page Card ────────────────────────────────────────────────────────────
function updatePageCard(tab) {
  if (!tab) return;
  const title = tab.title || tab.url || 'Без названия';
  const url   = tab.url || '';

  els.pageTitle.textContent = title;
  els.pageTitle.title = title;

  // Shorten URL for display
  try {
    const u = new URL(url);
    els.pageUrl.textContent = u.hostname + (u.pathname.length > 1 ? u.pathname.slice(0, 40) : '');
  } catch {
    els.pageUrl.textContent = url.slice(0, 60);
  }
  els.pageUrl.title = url;

  // Favicon
  if (tab.favIconUrl && !tab.favIconUrl.startsWith('chrome://')) {
    els.pageFavicon.src = tab.favIconUrl;
    els.pageFavicon.style.display = 'block';
    els.pageFaviconFb.style.display = 'none';
  } else {
    els.pageFavicon.style.display = 'none';
    els.pageFaviconFb.style.display = 'block';
  }
}

// ─── Account Info ─────────────────────────────────────────────────────────
async function loadAccountInfo() {
  try {
    const resp = await sendBg('getAccount');
    if (resp && resp.email) {
      state.account = resp;
      els.accountEmail.textContent = resp.email;
      const initial = (resp.name || resp.email)[0].toUpperCase();
      if (resp.picture) {
        els.accountAvatar.innerHTML = `<img src="${resp.picture}" alt="${initial}">`;
      } else {
        els.accountAvatar.textContent = initial;
      }
      els.btnSignIn.classList.add('hidden');
    } else {
      els.accountEmail.textContent = 'Не авторизован';
      els.btnSignIn.classList.remove('hidden');
    }
  } catch {
    els.accountEmail.textContent = 'Не авторизован';
    els.btnSignIn.classList.remove('hidden');
  }
}

// ─── Notebooks ────────────────────────────────────────────────────────────
async function loadNotebooks(forceRefresh = false) {
  els.notebookSelect.innerHTML = '<option value="">Загрузка...</option>';
  els.notebookSelect.disabled = true;

  try {
    const resp = await sendBg('getNotebooks', { forceRefresh });
    if (resp && resp.notebooks && resp.notebooks.length > 0) {
      state.notebooks = resp.notebooks;
      populateNotebookSelect(resp.notebooks);
    } else if (resp && resp.error) {
      els.notebookSelect.innerHTML = '<option value="">Ошибка загрузки</option>';
      showStatus(els.statusMsg, '⚠ ' + resp.error, 'error', 5000);
    } else {
      state.notebooks = [];
      els.notebookSelect.innerHTML = '<option value="">Нет ноутбуков — создайте первый</option>';
    }
  } catch (e) {
    els.notebookSelect.innerHTML = '<option value="">Ошибка: ' + (e.message || 'неизвестно') + '</option>';
  } finally {
    els.notebookSelect.disabled = false;
  }
}

function populateNotebookSelect(notebooks) {
  els.notebookSelect.innerHTML = '';
  notebooks.forEach(nb => {
    const opt = document.createElement('option');
    opt.value = nb.id;
    const count = nb.sourceCount != null ? ` (${nb.sourceCount} ист.)` : '';
    opt.textContent = nb.title + count;
    els.notebookSelect.appendChild(opt);
  });

  // Restore last selection
  chrome.storage.local.get('lastNotebookId', ({ lastNotebookId }) => {
    if (lastNotebookId && notebooks.some(n => n.id === lastNotebookId)) {
      els.notebookSelect.value = lastNotebookId;
    }
    state.selectedNotebookId = els.notebookSelect.value;
  });
}

// ─── Add Current Page ─────────────────────────────────────────────────────
async function addCurrentPage() {
  const notebookId = els.notebookSelect.value;
  if (!notebookId) {
    showStatus(els.statusMsg, 'Выберите ноутбук', 'error', 3000);
    return;
  }
  const tab = state.currentTab;
  if (!tab || !tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('about:')) {
    showStatus(els.statusMsg, 'Невозможно добавить эту страницу', 'error', 3000);
    return;
  }

  const notebook = state.notebooks.find(n => n.id === notebookId);
  setButtonLoading(els.btnAddPage, true, 'Добавляю...');
  showStatus(els.statusMsg, 'Добавляю источник...', 'loading');

  try {
    const resp = await sendBg('addSource', {
      notebookId,
      sources: [{ url: tab.url, title: tab.title }]
    });
    if (resp && resp.success) {
      showStatus(els.statusMsg, `✓ Добавлено в «${notebook?.title || notebookId}»`, 'success', 4000);
      // Invalidate cache for this notebook
      sendBg('invalidateNotebookCache', { notebookId });
    } else {
      showStatus(els.statusMsg, '✗ ' + (resp?.error || 'Ошибка добавления'), 'error', 5000);
    }
  } catch (e) {
    showStatus(els.statusMsg, '✗ ' + e.message, 'error', 5000);
  } finally {
    setButtonLoading(els.btnAddPage, false, null, '+ Добавить в ноутбук');
  }
}

// ─── From Tabs ────────────────────────────────────────────────────────────
async function openTabsView() {
  showView('tabs');
  hideStatus(els.tabsStatus);
  els.tabsList.innerHTML = `<div class="loading-indicator"><div class="spinner"></div><span>Загрузка вкладок...</span></div>`;
  els.btnAddTabs.disabled = true;
  els.tabsCheckAll.checked = false;

  try {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    state.openTabs = tabs.filter(t =>
      t.url &&
      !t.url.startsWith('chrome://') &&
      !t.url.startsWith('about:') &&
      !t.url.startsWith('chrome-extension://')
    );
    renderTabsList(state.openTabs);
  } catch (e) {
    els.tabsList.innerHTML = `<div class="empty-state"><svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.6"/><path d="M12 8v4M12 16h.01" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><strong>Ошибка</strong>${e.message}</div>`;
  }
}

function renderTabsList(tabs) {
  if (tabs.length === 0) {
    els.tabsList.innerHTML = `<div class="empty-state"><svg viewBox="0 0 24 24" fill="none"><rect x="2" y="5" width="20" height="15" rx="2" stroke="currentColor" stroke-width="1.6"/><path d="M2 9h20" stroke="currentColor" stroke-width="1.6"/></svg><strong>Нет вкладок</strong>Все открытые вкладки уже недоступны для добавления</div>`;
    return;
  }

  els.tabsList.innerHTML = '';
  tabs.forEach(tab => {
    const item = document.createElement('label');
    item.className = 'tab-item';
    item.setAttribute('data-tab-id', tab.id);

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = tab.id;
    cb.addEventListener('change', updateTabsSelection);

    const favicon = document.createElement('img');
    favicon.className = 'tab-favicon';
    favicon.src = (tab.favIconUrl && !tab.favIconUrl.startsWith('chrome://'))
      ? tab.favIconUrl
      : `https://www.google.com/s2/favicons?domain=${new URL(tab.url).hostname}&sz=32`;
    favicon.onerror = () => { favicon.src = ''; };

    const info = document.createElement('div');
    info.className = 'tab-info';
    const titleEl = document.createElement('div');
    titleEl.className = 'tab-title';
    titleEl.textContent = tab.title || tab.url;
    const urlEl = document.createElement('div');
    urlEl.className = 'tab-url';
    try { urlEl.textContent = new URL(tab.url).hostname; } catch { urlEl.textContent = tab.url; }

    info.appendChild(titleEl);
    info.appendChild(urlEl);
    item.appendChild(cb);
    item.appendChild(favicon);
    item.appendChild(info);
    els.tabsList.appendChild(item);
  });
}

function updateTabsSelection() {
  const checked = els.tabsList.querySelectorAll('input[type=checkbox]:checked');
  els.tabsSelectedCount.textContent = `${checked.length} выбрано`;
  els.btnAddTabs.disabled = checked.length === 0;
  els.tabsCheckAll.checked = checked.length === state.openTabs.length && state.openTabs.length > 0;
  els.tabsCheckAll.indeterminate = checked.length > 0 && checked.length < state.openTabs.length;
}

async function addSelectedTabs() {
  const notebookId = els.notebookSelect.value;
  if (!notebookId) {
    showStatus(els.tabsStatus, 'Выберите ноутбук на главной странице', 'error', 4000);
    return;
  }

  const checked = Array.from(els.tabsList.querySelectorAll('input[type=checkbox]:checked'));
  if (checked.length === 0) return;

  const selectedTabIds = checked.map(cb => parseInt(cb.value));
  const sources = state.openTabs
    .filter(t => selectedTabIds.includes(t.id))
    .map(t => ({ url: t.url, title: t.title }));

  setButtonLoading(els.btnAddTabs, true, `Добавляю 0/${sources.length}...`);
  showStatus(els.tabsStatus, `Добавляю ${sources.length} источников...`, 'loading');

  try {
    let added = 0;
    let errors = 0;
    for (const source of sources) {
      const resp = await sendBg('addSource', { notebookId, sources: [source] });
      if (resp && resp.success) {
        added++;
      } else {
        errors++;
      }
      setButtonLoading(els.btnAddTabs, true, `Добавляю ${added}/${sources.length}...`);
    }

    if (errors === 0) {
      showStatus(els.tabsStatus, `✓ Добавлено ${added} источников`, 'success', 4000);
    } else {
      showStatus(els.tabsStatus, `Добавлено ${added}, ошибок: ${errors}`, errors === sources.length ? 'error' : 'info', 5000);
    }
    sendBg('invalidateNotebookCache', { notebookId });
  } catch (e) {
    showStatus(els.tabsStatus, '✗ ' + e.message, 'error', 5000);
  } finally {
    setButtonLoading(els.btnAddTabs, false, null, 'Добавить выбранные');
  }
}

// ─── Bulk Import ──────────────────────────────────────────────────────────
function openBulkView() {
  showView('bulk');
  els.bulkUrls.value = '';
  els.bulkPreview.classList.add('hidden');
  els.btnBulkAdd.disabled = true;
  hideStatus(els.bulkStatus);
  setTimeout(() => els.bulkUrls.focus(), 100);
}

function parseBulkUrls(text) {
  return text
    .split('\n')
    .map(l => l.trim())
    .filter(l => {
      try { new URL(l); return true; } catch { return false; }
    });
}

function onBulkInput() {
  const urls = parseBulkUrls(els.bulkUrls.value);
  if (urls.length > 0) {
    els.bulkCount.textContent = urls.length;
    els.bulkPreview.classList.remove('hidden');
    els.btnBulkAdd.disabled = false;
  } else {
    els.bulkPreview.classList.add('hidden');
    els.btnBulkAdd.disabled = true;
  }
}

async function doBulkImport() {
  const notebookId = els.notebookSelect.value;
  if (!notebookId) {
    showStatus(els.bulkStatus, 'Выберите ноутбук на главной странице', 'error', 4000);
    return;
  }

  const urls = parseBulkUrls(els.bulkUrls.value);
  if (urls.length === 0) return;

  setButtonLoading(els.btnBulkAdd, true, `Импортирую 0/${urls.length}...`);
  showStatus(els.bulkStatus, `Импортирую ${urls.length} URL...`, 'loading');

  let added = 0, errors = 0;
  for (const url of urls) {
    try {
      const resp = await sendBg('addSource', { notebookId, sources: [{ url, title: url }] });
      if (resp && resp.success) added++;
      else errors++;
    } catch {
      errors++;
    }
    setButtonLoading(els.btnBulkAdd, true, `Импортирую ${added + errors}/${urls.length}...`);
  }

  if (errors === 0) {
    showStatus(els.bulkStatus, `✓ Импортировано ${added} источников`, 'success', 5000);
    els.bulkUrls.value = '';
    els.bulkPreview.classList.add('hidden');
    els.btnBulkAdd.disabled = true;
  } else {
    showStatus(els.bulkStatus, `Добавлено: ${added}, ошибок: ${errors}`, errors === urls.length ? 'error' : 'info', 6000);
  }

  setButtonLoading(els.btnBulkAdd, false, null, 'Импортировать');
  sendBg('invalidateNotebookCache', { notebookId });
}

// ─── Manage Sources ───────────────────────────────────────────────────────
async function openSourcesView() {
  const notebookId = els.notebookSelect.value;
  if (!notebookId) {
    showStatus(els.statusMsg, 'Выберите ноутбук', 'error', 3000);
    return;
  }

  showView('sources');
  hideStatus(els.sourcesStatus);
  els.btnDeleteSources.disabled = true;
  els.sourcesCheckAll.checked = false;

  const notebook = state.notebooks.find(n => n.id === notebookId);
  els.sourcesNotebookName.textContent = notebook ? notebook.title : notebookId;

  els.sourcesList.innerHTML = `<div class="loading-indicator"><div class="spinner"></div><span>Загрузка источников...</span></div>`;

  try {
    const resp = await sendBg('getSources', { notebookId });
    if (resp && resp.sources) {
      renderSourcesList(resp.sources, notebookId);
    } else {
      showStatus(els.sourcesStatus, resp?.error || 'Не удалось загрузить источники', 'error');
      els.sourcesList.innerHTML = '';
    }
  } catch (e) {
    showStatus(els.sourcesStatus, e.message, 'error');
    els.sourcesList.innerHTML = '';
  }
}

function renderSourcesList(sources, notebookId) {
  if (sources.length === 0) {
    els.sourcesList.innerHTML = `<div class="empty-state"><svg viewBox="0 0 24 24" fill="none"><path d="M12 2L2 7l10 5 10-5-10-5z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M2 17l10 5 10-5M2 12l10 5 10-5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><strong>Нет источников</strong>Добавьте источники с помощью кнопки «Добавить в ноутбук»</div>`;
    return;
  }

  els.sourcesList.innerHTML = '';
  sources.forEach((src, idx) => {
    const item = document.createElement('label');
    item.className = 'source-item';
    item.setAttribute('data-source-id', src.id || idx);
    item.setAttribute('data-source-index', idx);

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = src.id || idx;
    cb.addEventListener('change', () => {
      item.classList.toggle('selected', cb.checked);
      updateSourcesSelection();
    });

    const icon = document.createElement('div');
    icon.className = 'source-icon';
    icon.innerHTML = `<svg viewBox="0 0 20 20" fill="none"><rect x="4" y="4" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.4"/><path d="M7 8h6M7 11h4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`;

    const info = document.createElement('div');
    info.className = 'source-info';
    const titleEl = document.createElement('div');
    titleEl.className = 'source-title';
    titleEl.textContent = src.title || src.url || `Источник ${idx + 1}`;
    titleEl.title = titleEl.textContent;
    const metaEl = document.createElement('div');
    metaEl.className = 'source-meta';
    try {
      metaEl.textContent = src.url ? new URL(src.url).hostname : (src.type || 'неизвестно');
    } catch {
      metaEl.textContent = src.url || src.type || '';
    }

    info.appendChild(titleEl);
    info.appendChild(metaEl);
    item.appendChild(cb);
    item.appendChild(icon);
    item.appendChild(info);
    els.sourcesList.appendChild(item);
  });

  // Store sources on window for deletion
  window._sourcesData = sources;
  window._sourcesNotebookId = notebookId;
}

function updateSourcesSelection() {
  const allCbs = els.sourcesList.querySelectorAll('input[type=checkbox]');
  const checked = els.sourcesList.querySelectorAll('input[type=checkbox]:checked');
  els.sourcesSelectedCount.textContent = `${checked.length} выбрано`;
  els.btnDeleteSources.disabled = checked.length === 0;
  els.sourcesCheckAll.checked = checked.length === allCbs.length && allCbs.length > 0;
  els.sourcesCheckAll.indeterminate = checked.length > 0 && checked.length < allCbs.length;
}

async function deleteSelectedSources() {
  const notebookId = window._sourcesNotebookId;
  const sources = window._sourcesData || [];
  const checked = Array.from(els.sourcesList.querySelectorAll('input[type=checkbox]:checked'));
  if (checked.length === 0 || !notebookId) return;

  const toDelete = checked.map(cb => {
    const idx = parseInt(cb.closest('.source-item').getAttribute('data-source-index'));
    return sources[idx];
  }).filter(Boolean);

  const confirmed = confirm(`Удалить ${toDelete.length} источник(ов)? Это действие нельзя отменить.`);
  if (!confirmed) return;

  setButtonLoading(els.btnDeleteSources, true, `Удаляю 0/${toDelete.length}...`);
  showStatus(els.sourcesStatus, `Удаляю ${toDelete.length} источников...`, 'loading');

  let deleted = 0, errors = 0;
  for (const src of toDelete) {
    try {
      const resp = await sendBg('deleteSource', { notebookId, source: src });
      if (resp && resp.success) {
        deleted++;
        // Remove item from DOM
        const item = els.sourcesList.querySelector(`[data-source-index="${sources.indexOf(src)}"]`);
        if (item) item.remove();
      } else {
        errors++;
      }
    } catch {
      errors++;
    }
    setButtonLoading(els.btnDeleteSources, true, `Удаляю ${deleted + errors}/${toDelete.length}...`);
  }

  if (errors === 0) {
    showStatus(els.sourcesStatus, `✓ Удалено ${deleted} источников`, 'success', 4000);
  } else {
    showStatus(els.sourcesStatus, `Удалено: ${deleted}, ошибок: ${errors}`, 'info', 5000);
  }

  setButtonLoading(els.btnDeleteSources, false, null, 'Удалить выбранные');
  updateSourcesSelection();
  sendBg('invalidateNotebookCache', { notebookId });

  // Reload sources list if all deleted
  if (els.sourcesList.querySelectorAll('.source-item').length === 0) {
    els.sourcesList.innerHTML = `<div class="empty-state"><svg viewBox="0 0 24 24" fill="none"><path d="M12 2L2 7l10 5 10-5-10-5z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M2 17l10 5 10-5M2 12l10 5 10-5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><strong>Нет источников</strong>Все источники удалены</div>`;
  }
}

// ─── New Notebook ─────────────────────────────────────────────────────────
function openNewNotebookModal() {
  els.newNotebookName.value = '';
  els.modalNewNotebook.classList.remove('hidden');
  setTimeout(() => els.newNotebookName.focus(), 100);
}

function closeNewNotebookModal() {
  els.modalNewNotebook.classList.add('hidden');
}

async function createNewNotebook() {
  const title = els.newNotebookName.value.trim();
  if (!title) {
    els.newNotebookName.focus();
    return;
  }

  els.btnCreateNotebook.disabled = true;
  els.btnCreateNotebook.textContent = 'Создаю...';

  try {
    const resp = await sendBg('createNotebook', { title });
    if (resp && resp.success) {
      closeNewNotebookModal();
      showStatus(els.statusMsg, `✓ Ноутбук «${title}» создан`, 'success', 4000);
      // Refresh notebooks
      await loadNotebooks(true);
      // Select newly created notebook
      if (resp.notebookId) {
        els.notebookSelect.value = resp.notebookId;
        state.selectedNotebookId = resp.notebookId;
      }
    } else {
      showStatus(els.statusMsg, resp?.error || 'Ошибка создания ноутбука', 'error', 4000);
      closeNewNotebookModal();
    }
  } catch (e) {
    showStatus(els.statusMsg, e.message, 'error', 4000);
    closeNewNotebookModal();
  } finally {
    els.btnCreateNotebook.disabled = false;
    els.btnCreateNotebook.textContent = 'Создать';
  }
}

// ─── Button Loading Helper ────────────────────────────────────────────────
function setButtonLoading(btn, loading, loadingText, defaultText) {
  if (loading) {
    btn.disabled = true;
    if (loadingText) {
      // Preserve SVG, replace text node
      const svg = btn.querySelector('svg');
      btn.textContent = loadingText;
      if (svg) btn.prepend(svg);
    }
  } else {
    btn.disabled = false;
    if (defaultText) {
      const svg = btn.querySelector('svg');
      btn.textContent = defaultText;
      if (svg) btn.prepend(svg);
    }
  }
}

// ─── Event Binding ────────────────────────────────────────────────────────
function bindEvents() {
  // Main view
  els.btnAddPage.addEventListener('click', addCurrentPage);
  els.btnNewNotebook.addEventListener('click', openNewNotebookModal);
  els.btnFromTabs.addEventListener('click', openTabsView);
  els.btnBulkImport.addEventListener('click', openBulkView);
  els.btnManageSources.addEventListener('click', openSourcesView);
  els.btnRefresh.addEventListener('click', async () => {
    els.btnRefresh.classList.add('spinning');
    await loadNotebooks(true);
    els.btnRefresh.classList.remove('spinning');
  });
  els.btnSignIn.addEventListener('click', async () => {
    await sendBg('signIn');
    loadAccountInfo();
  });

  els.notebookSelect.addEventListener('change', () => {
    state.selectedNotebookId = els.notebookSelect.value;
    chrome.storage.local.set({ lastNotebookId: els.notebookSelect.value });
  });

  // Back buttons
  document.querySelectorAll('.back-btn').forEach(btn => {
    btn.addEventListener('click', () => showView(btn.dataset.back || 'main'));
  });

  // Tabs view
  els.tabsCheckAll.addEventListener('change', () => {
    els.tabsList.querySelectorAll('input[type=checkbox]').forEach(cb => {
      cb.checked = els.tabsCheckAll.checked;
    });
    updateTabsSelection();
  });
  els.btnAddTabs.addEventListener('click', addSelectedTabs);

  // Bulk view
  els.bulkUrls.addEventListener('input', onBulkInput);
  els.btnBulkAdd.addEventListener('click', doBulkImport);

  // Sources view
  els.sourcesCheckAll.addEventListener('change', () => {
    els.sourcesList.querySelectorAll('input[type=checkbox]').forEach(cb => {
      cb.checked = els.sourcesCheckAll.checked;
      cb.closest('.source-item')?.classList.toggle('selected', cb.checked);
    });
    updateSourcesSelection();
  });
  els.btnDeleteSources.addEventListener('click', deleteSelectedSources);

  // Modal
  els.btnCreateNotebook.addEventListener('click', createNewNotebook);
  els.btnCancelNotebook.addEventListener('click', closeNewNotebookModal);
  els.modalCloseBtn.addEventListener('click', closeNewNotebookModal);
  els.newNotebookName.addEventListener('keydown', e => {
    if (e.key === 'Enter') createNewNotebook();
    if (e.key === 'Escape') closeNewNotebookModal();
  });
  els.modalNewNotebook.addEventListener('click', e => {
    if (e.target === els.modalNewNotebook) closeNewNotebookModal();
  });
}

// ─── Start ────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', init);
