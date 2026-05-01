/* ═══════════════════════════════════════════════════════════════════════════
   service_worker.js — Add to NotebookLM Background Service Worker
   ═══════════════════════════════════════════════════════════════════════════ */

'use strict';

const NOTEBOOKLM_URL = 'https://notebooklm.google.com/';
const CACHE_TTL_MS   = 5 * 60 * 1000; // 5 minutes

// ─── Message Router ───────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender)
    .then(sendResponse)
    .catch(err => sendResponse({ success: false, error: err.message || String(err) }));
  return true; // keep channel open for async
});

async function handleMessage(msg, sender) {
  switch (msg.action) {
    case 'getAccount':             return getAccount();
    case 'signIn':                 return signIn();
    case 'getNotebooks':           return getNotebooks(msg.forceRefresh);
    case 'addSource':              return addSource(msg.notebookId, msg.sources);
    case 'getSources':             return getSources(msg.notebookId);
    case 'deleteSource':           return deleteSource(msg.notebookId, msg.source);
    case 'createNotebook':         return createNotebook(msg.title);
    case 'invalidateNotebookCache':return invalidateCache(msg.notebookId);
    // Messages forwarded from content script back to popup
    case 'bridgeReady':            return { success: true };
    default:
      throw new Error(`Unknown action: ${msg.action}`);
  }
}

// ─── Auth / Account ───────────────────────────────────────────────────────
async function getAccount() {
  return new Promise(resolve => {
    chrome.identity.getAuthToken({ interactive: false }, token => {
      if (chrome.runtime.lastError || !token) {
        resolve({ email: null });
        return;
      }
      fetchUserInfo(token).then(resolve).catch(() => resolve({ email: null }));
    });
  });
}

async function signIn() {
  return new Promise(resolve => {
    chrome.identity.getAuthToken({ interactive: true }, token => {
      if (chrome.runtime.lastError || !token) {
        resolve({ success: false, error: chrome.runtime.lastError?.message || 'Auth failed' });
        return;
      }
      fetchUserInfo(token).then(info => resolve({ success: true, ...info }))
        .catch(e => resolve({ success: false, error: e.message }));
    });
  });
}

async function fetchUserInfo(token) {
  const resp = await fetch(
    'https://www.googleapis.com/oauth2/v2/userinfo',
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!resp.ok) throw new Error('Failed to fetch user info');
  const data = await resp.json();
  return { email: data.email, name: data.name, picture: data.picture };
}

// ─── NotebookLM Tab Management ────────────────────────────────────────────
async function getOrOpenNotebookLMTab() {
  // Find an existing NotebookLM tab
  const tabs = await chrome.tabs.query({ url: 'https://notebooklm.google.com/*' });
  if (tabs.length > 0) {
    // Bring it to focus
    await chrome.tabs.update(tabs[0].id, { active: true });
    await chrome.windows.update(tabs[0].windowId, { focused: true });
    return tabs[0];
  }

  // Open a new tab
  const tab = await chrome.tabs.create({ url: NOTEBOOKLM_URL, active: false });
  // Wait for it to load
  await waitForTabLoad(tab.id, 15000);
  // Give the SPA extra time to render
  await sleep(2000);
  return tab;
}

function waitForTabLoad(tabId, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeout;

    function check(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(check);
        resolve();
      } else if (Date.now() > deadline) {
        chrome.tabs.onUpdated.removeListener(check);
        reject(new Error('Tab load timeout'));
      }
    }

    chrome.tabs.onUpdated.addListener(check);

    // Also check immediately
    chrome.tabs.get(tabId, tab => {
      if (tab && tab.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(check);
        resolve();
      }
    });
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ─── Bridge Communication ─────────────────────────────────────────────────
async function sendToBridge(tabId, action, data = {}, retries = 3) {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const resp = await chrome.tabs.sendMessage(tabId, { action, ...data });
      if (resp) return resp;
    } catch (e) {
      if (attempt === retries - 1) {
        // Last attempt — try injecting the content script manually
        try {
          await chrome.scripting.executeScript({
            target: { tabId },
            files: ['content/notebooklm_bridge.js']
          });
          await sleep(1000);
          const resp = await chrome.tabs.sendMessage(tabId, { action, ...data });
          if (resp) return resp;
        } catch (injectErr) {
          throw new Error('Не удалось связаться с NotebookLM: ' + (e.message || injectErr.message));
        }
      }
      await sleep(800 * (attempt + 1));
    }
  }
  throw new Error('Нет ответа от NotebookLM после нескольких попыток');
}

// ─── Notebooks ────────────────────────────────────────────────────────────
async function getNotebooks(forceRefresh = false) {
  if (!forceRefresh) {
    const cached = await getCachedNotebooks();
    if (cached) return { notebooks: cached };
  }

  try {
    const tab = await getOrOpenNotebookLMTab();
    await ensureOnHomePage(tab.id);
    const resp = await sendToBridge(tab.id, 'getNotebooks', {}, 4);
    if (resp && resp.notebooks) {
      await cacheNotebooks(resp.notebooks);
      return { notebooks: resp.notebooks };
    }
    return { notebooks: [], error: resp?.error || 'Список ноутбуков пуст' };
  } catch (e) {
    // Try cache as fallback
    const cached = await getCachedNotebooks();
    if (cached) return { notebooks: cached };
    return { notebooks: [], error: e.message };
  }
}

async function ensureOnHomePage(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || !tab.url.startsWith(NOTEBOOKLM_URL)) {
    await chrome.tabs.update(tabId, { url: NOTEBOOKLM_URL });
    await waitForTabLoad(tabId);
    await sleep(2500);
  } else if (tab.url !== NOTEBOOKLM_URL && !tab.url.includes('/notebook/')) {
    // Already on home
  }
}

// ─── Add Source ───────────────────────────────────────────────────────────
async function addSource(notebookId, sources) {
  if (!notebookId || !sources || sources.length === 0) {
    return { success: false, error: 'Не указан ноутбук или источники' };
  }

  try {
    const tab = await getOrOpenNotebookLMTab();

    // Navigate to the specific notebook
    await navigateToNotebook(tab.id, notebookId);

    // Add sources one by one
    let lastResp;
    for (const source of sources) {
      lastResp = await sendToBridge(tab.id, 'addSource', { source }, 3);
      if (!lastResp || !lastResp.success) {
        return { success: false, error: lastResp?.error || 'Ошибка добавления источника' };
      }
      if (sources.length > 1) await sleep(500);
    }

    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

async function navigateToNotebook(tabId, notebookId) {
  const notebookUrl = `${NOTEBOOKLM_URL}notebook/${notebookId}`;
  const tab = await chrome.tabs.get(tabId);

  if (!tab.url || !tab.url.includes(notebookId)) {
    await chrome.tabs.update(tabId, { url: notebookUrl });
    await waitForTabLoad(tabId);
    await sleep(3000); // SPA needs extra time
  }
}

// ─── Get Sources ──────────────────────────────────────────────────────────
async function getSources(notebookId) {
  if (!notebookId) return { sources: [], error: 'Не указан ноутбук' };

  try {
    const tab = await getOrOpenNotebookLMTab();
    await navigateToNotebook(tab.id, notebookId);
    const resp = await sendToBridge(tab.id, 'getSources', {}, 4);
    return resp || { sources: [], error: 'Нет ответа' };
  } catch (e) {
    return { sources: [], error: e.message };
  }
}

// ─── Delete Source ────────────────────────────────────────────────────────
async function deleteSource(notebookId, source) {
  if (!notebookId || !source) return { success: false, error: 'Не указан ноутбук или источник' };

  try {
    const tab = await getOrOpenNotebookLMTab();
    await navigateToNotebook(tab.id, notebookId);
    const resp = await sendToBridge(tab.id, 'deleteSource', { source }, 3);
    return resp || { success: false, error: 'Нет ответа' };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// ─── Create Notebook ──────────────────────────────────────────────────────
async function createNotebook(title) {
  if (!title) return { success: false, error: 'Не указано название' };

  try {
    const tab = await getOrOpenNotebookLMTab();
    await ensureOnHomePage(tab.id);
    const resp = await sendToBridge(tab.id, 'createNotebook', { title }, 3);
    return resp || { success: false, error: 'Нет ответа' };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// ─── Cache Helpers ────────────────────────────────────────────────────────
async function getCachedNotebooks() {
  return new Promise(resolve => {
    chrome.storage.local.get(['notebooksCache', 'notebooksCacheTime'], data => {
      const age = Date.now() - (data.notebooksCacheTime || 0);
      if (data.notebooksCache && age < CACHE_TTL_MS) {
        resolve(data.notebooksCache);
      } else {
        resolve(null);
      }
    });
  });
}

async function cacheNotebooks(notebooks) {
  return new Promise(resolve => {
    chrome.storage.local.set({
      notebooksCache: notebooks,
      notebooksCacheTime: Date.now()
    }, resolve);
  });
}

async function invalidateCache(notebookId) {
  return new Promise(resolve => {
    chrome.storage.local.remove(['notebooksCache', 'notebooksCacheTime'], resolve);
  });
}
