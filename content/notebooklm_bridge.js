/* ═══════════════════════════════════════════════════════════════════════════
   notebooklm_bridge.js — Content script injected into notebooklm.google.com
   Bridges the extension popup <-> NotebookLM SPA DOM
   ═══════════════════════════════════════════════════════════════════════════ */

'use strict';

// Prevent double-injection
if (window.__notebooklmBridgeLoaded) {
  // Already loaded — re-register listener just in case
} else {
  window.__notebooklmBridgeLoaded = true;
}

// ─── Utility Helpers ──────────────────────────────────────────────────────
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Wait for an element matching selector to appear in the DOM.
 */
function waitForElement(selector, timeout = 10000, root = document) {
  return new Promise((resolve, reject) => {
    const existing = root.querySelector(selector);
    if (existing) return resolve(existing);

    const deadline = Date.now() + timeout;
    const observer = new MutationObserver(() => {
      const el = root.querySelector(selector);
      if (el) {
        observer.disconnect();
        resolve(el);
      } else if (Date.now() > deadline) {
        observer.disconnect();
        reject(new Error(`Element not found: ${selector}`));
      }
    });
    observer.observe(root, { childList: true, subtree: true });

    // Timeout fallback
    setTimeout(() => {
      observer.disconnect();
      const el = root.querySelector(selector);
      if (el) resolve(el);
      else reject(new Error(`Timeout waiting for: ${selector}`));
    }, timeout);
  });
}

/**
 * Wait for multiple candidate selectors (first match wins).
 */
async function waitForAny(selectors, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeout;

    function check() {
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el) return resolve({ el, selector: sel });
      }
      if (Date.now() > deadline) {
        return reject(new Error(`None of [${selectors.join(', ')}] found within ${timeout}ms`));
      }
      requestAnimationFrame(check);
    }
    check();
  });
}

/**
 * Click an element and wait for a follow-up element.
 */
async function clickAndWait(element, waitSelector, waitTimeout = 8000) {
  element.click();
  element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  return waitForElement(waitSelector, waitTimeout);
}

/**
 * Type text into a focused input with realistic events.
 */
async function typeText(element, text) {
  element.focus();
  element.click();
  await sleep(100);

  // Set value directly for most inputs
  const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    || Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;

  if (nativeInputValueSetter) {
    nativeInputValueSetter.call(element, text);
  } else {
    element.value = text;
  }

  // Fire React/Angular friendly events
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(100);
}

/**
 * Find a button by its visible text (case-insensitive, partial match).
 */
function findButtonByText(text, root = document) {
  const buttons = root.querySelectorAll('button, [role=button], mat-button, [mat-button], [mat-raised-button], [mat-flat-button]');
  const lower = text.toLowerCase();
  for (const btn of buttons) {
    if (btn.textContent.trim().toLowerCase().includes(lower)) return btn;
  }
  return null;
}

/**
 * Find all buttons matching text.
 */
function findAllButtonsByText(text, root = document) {
  const buttons = root.querySelectorAll('button, [role=button]');
  const lower = text.toLowerCase();
  return Array.from(buttons).filter(btn => btn.textContent.trim().toLowerCase().includes(lower));
}

/**
 * Dismiss any open dialogs/modals by pressing Escape.
 */
async function dismissDialogs() {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
  await sleep(300);
}

// ─── Selectors (NotebookLM Angular Material UI) ───────────────────────────
// These are best-effort selectors for NotebookLM's Angular Material interface.
// They use multiple fallback strategies since the DOM can change.

const SEL = {
  // Home page — notebook cards
  notebookCard:     '.notebook-card, notebook-card, [data-notebook-id], .NbCard, nb-card, [class*="notebook-item"], [class*="NotebookCard"]',
  notebookTitle:    '.notebook-title, .NbCard-title, [class*="notebook-title"], h3, h2, .title',
  notebookMeta:     '.notebook-meta, .source-count, [class*="source-count"], [class*="metadata"]',
  newNotebookBtn:   '[data-test-id="new-notebook-button"], [aria-label*="new notebook" i], [aria-label*="новый ноутбук" i]',

  // Notebook page — sources
  addSourceBtn:     '[data-test-id="add-source-button"], [aria-label*="add source" i], [aria-label*="добавить источник" i]',
  sourceItem:       '.source-item, source-item, [class*="source-item"], [class*="SourceItem"], nb-source',
  sourceTitle:      '.source-title, [class*="source-title"], .title, span[title]',
  sourceMenuBtn:    '[aria-label*="more options" i], [aria-label*="delete" i], [aria-label*="menu" i], button[aria-label*="source options" i], mat-icon-button',
  deleteMenuItem:   '[data-test-id="delete-source"], [aria-label*="delete" i]',

  // Source dialog
  sourceDialog:     'mat-dialog-container, [role=dialog], .cdk-overlay-pane, .dialog',
  urlInput:         'input[type=url], input[placeholder*="URL" i], input[placeholder*="ссылку" i], input[placeholder*="link" i], textarea[placeholder*="URL" i]',
  addBtn:           '[data-test-id="source-add-button"], button[type=submit]',
  confirmBtn:       'button[type=submit], [data-test-id="confirm-button"]'
};

// ─── Get Notebooks ────────────────────────────────────────────────────────
async function getNotebooks() {
  try {
    // Make sure we're on the home page
    if (window.location.pathname !== '/' && !window.location.pathname.match(/^\/$/)) {
      // Navigate to home but we can't do that from here — just try to read what's available
    }

    // Wait for notebooks to load
    await sleep(1500);

    // Try multiple selectors for notebook cards
    const cardSelectors = [
      '.notebook-card',
      'notebook-card',
      '[class*="notebook-card"]',
      '[class*="NotebookCard"]',
      '.NbCard',
      '[data-notebook-id]',
      '[class*="project-card"]',
      'mat-card[class*="notebook"]'
    ];

    let cards = [];
    for (const sel of cardSelectors) {
      cards = Array.from(document.querySelectorAll(sel));
      if (cards.length > 0) break;
    }

    // Fallback: try to find any anchors/links that look like notebooks
    if (cards.length === 0) {
      const links = Array.from(document.querySelectorAll('a[href*="/notebook/"]'));
      if (links.length > 0) {
        const notebooks = links.map(link => {
          const href = link.href;
          const idMatch = href.match(/\/notebook\/([^/?#]+)/);
          const id = idMatch ? idMatch[1] : href;
          const title = link.querySelector('h3, h2, [class*="title"], strong')?.textContent?.trim()
            || link.textContent.trim()
            || 'Без названия';
          return { id, title, sourceCount: null };
        }).filter(n => n.id);

        return { notebooks };
      }
    }

    const notebooks = cards.map((card, idx) => {
      // Try to extract ID from card attributes or nested link
      let id = card.getAttribute('data-notebook-id')
        || card.getAttribute('data-id')
        || card.id;

      if (!id) {
        const link = card.querySelector('a[href*="/notebook/"]') || (card.tagName === 'A' ? card : null);
        if (link) {
          const m = link.href.match(/\/notebook\/([^/?#]+)/);
          if (m) id = m[1];
        }
      }
      if (!id) id = `notebook-${idx}`;

      // Title
      const titleEl = card.querySelector('.notebook-title, [class*="title"], h3, h2, strong, .NbCard-title');
      const title = titleEl?.textContent?.trim() || card.getAttribute('aria-label') || 'Без названия';

      // Source count
      const metaEl = card.querySelector('[class*="source-count"], [class*="sources"], .meta, .subtitle');
      let sourceCount = null;
      if (metaEl) {
        const m = metaEl.textContent.match(/\d+/);
        if (m) sourceCount = parseInt(m[0]);
      }

      return { id, title, sourceCount };
    }).filter(n => n.id && n.title);

    return { notebooks };
  } catch (e) {
    return { notebooks: [], error: e.message };
  }
}

// ─── Add Source ───────────────────────────────────────────────────────────
async function addSource(source) {
  try {
    await sleep(1000);

    // Step 1: Find and click "Add Source" button
    const addBtnCandidates = [
      '[data-test-id="add-source-button"]',
      'button[aria-label*="add source" i]',
      'button[aria-label*="Add source" i]',
      '[aria-label*="Add a source" i]',
      'button[aria-label*="Добавить" i]'
    ];

    let addBtn = null;
    for (const sel of addBtnCandidates) {
      addBtn = document.querySelector(sel);
      if (addBtn) break;
    }

    // Fallback: search by text
    if (!addBtn) {
      addBtn = findButtonByText('add source')
        || findButtonByText('Add source')
        || findButtonByText('добавить источник')
        || findButtonByText('Добавить источник')
        || findButtonByText('Add');
    }

    if (!addBtn) {
      return { success: false, error: 'Кнопка "Добавить источник" не найдена. Убедитесь, что открыт ноутбук.' };
    }

    addBtn.click();
    await sleep(1500);

    // Step 2: Look for source type options (Website/URL option)
    // NotebookLM usually shows a dialog with options: Upload, Google Drive, Link, etc.
    const linkOptionSelectors = [
      '[data-test-id="link-source-option"]',
      '[aria-label*="link" i]',
      '[aria-label*="URL" i]',
      '[aria-label*="website" i]',
      '[aria-label*="Web" i]'
    ];

    let linkOption = null;
    for (const sel of linkOptionSelectors) {
      linkOption = document.querySelector(sel);
      if (linkOption) break;
    }

    if (!linkOption) {
      linkOption = findButtonByText('Link')
        || findButtonByText('Website')
        || findButtonByText('URL')
        || findButtonByText('Web page')
        || findButtonByText('Web');
    }

    if (linkOption) {
      linkOption.click();
      await sleep(1000);
    }

    // Step 3: Find the URL input field
    const urlInputSelectors = [
      'input[type=url]',
      'input[placeholder*="URL" i]',
      'input[placeholder*="url" i]',
      'input[placeholder*="link" i]',
      'input[placeholder*="http" i]',
      'input[placeholder*="website" i]',
      'textarea[placeholder*="URL" i]',
      'mat-dialog-container input[type=text]',
      '[role=dialog] input[type=text]',
      '.cdk-overlay-pane input'
    ];

    let urlInput = null;
    for (const sel of urlInputSelectors) {
      urlInput = document.querySelector(sel);
      if (urlInput) break;
    }

    if (!urlInput) {
      // Last resort: any visible text input in a dialog
      const dialog = document.querySelector('mat-dialog-container, [role=dialog], .cdk-overlay-pane');
      if (dialog) {
        urlInput = dialog.querySelector('input[type=text], input:not([type=checkbox]):not([type=radio])');
      }
    }

    if (!urlInput) {
      await dismissDialogs();
      return { success: false, error: 'Поле для ввода URL не найдено' };
    }

    // Step 4: Type the URL
    await typeText(urlInput, source.url);
    await sleep(500);

    // Step 5: Submit
    const submitSelectors = [
      'button[type=submit]',
      '[data-test-id="source-add-button"]',
      '[aria-label*="insert" i]',
      '[aria-label*="add" i]'
    ];

    let submitBtn = null;
    const dialog = urlInput.closest('mat-dialog-container, [role=dialog], .cdk-overlay-pane, form');
    if (dialog) {
      for (const sel of submitSelectors) {
        submitBtn = dialog.querySelector(sel);
        if (submitBtn && !submitBtn.disabled) break;
      }
      if (!submitBtn) {
        submitBtn = findButtonByText('Insert', dialog)
          || findButtonByText('Add', dialog)
          || findButtonByText('Добавить', dialog)
          || findButtonByText('Submit', dialog);
      }
    }

    if (!submitBtn) {
      // Try pressing Enter
      urlInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      urlInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
    } else {
      submitBtn.click();
    }

    await sleep(2000);
    return { success: true };

  } catch (e) {
    await dismissDialogs();
    return { success: false, error: e.message };
  }
}

// ─── Get Sources ──────────────────────────────────────────────────────────
async function getSources() {
  try {
    await sleep(1000);

    const sourceSelectors = [
      '.source-item',
      'source-item',
      '[class*="source-item"]',
      '[class*="SourceItem"]',
      '[class*="source-card"]',
      'nb-source',
      '[data-source-id]',
      '.sources-list > *',
      '[class*="sources"] > li',
      '[class*="sources"] > div'
    ];

    let items = [];
    for (const sel of sourceSelectors) {
      items = Array.from(document.querySelectorAll(sel));
      if (items.length > 0) break;
    }

    // Fallback: look for items in a sources panel
    if (items.length === 0) {
      const panel = document.querySelector('[class*="source-panel"], [class*="sources-panel"], [aria-label*="sources" i]');
      if (panel) {
        items = Array.from(panel.querySelectorAll('li, div[role=listitem], [class*="item"]'));
      }
    }

    const sources = items.map((item, idx) => {
      const id = item.getAttribute('data-source-id') || item.getAttribute('data-id') || item.id || `src-${idx}`;

      const titleEl = item.querySelector('[class*="title"], [class*="name"], h3, h4, strong, span[title]');
      let title = titleEl?.textContent?.trim() || item.getAttribute('aria-label') || `Источник ${idx + 1}`;

      // Try to get title attribute from span
      if (titleEl?.getAttribute('title')) {
        title = titleEl.getAttribute('title');
      }

      const urlEl = item.querySelector('a[href], [class*="url"], [class*="link"]');
      const url = urlEl?.href || urlEl?.textContent?.trim() || '';

      const typeEl = item.querySelector('[class*="type"], [class*="badge"], [class*="tag"]');
      const type = typeEl?.textContent?.trim() || 'web';

      return { id, title, url, type, _index: idx };
    });

    return { sources };
  } catch (e) {
    return { sources: [], error: e.message };
  }
}

// ─── Delete Source ────────────────────────────────────────────────────────
async function deleteSource(source) {
  try {
    await sleep(500);

    // Find the source item
    const sourceSelectors = [
      '.source-item',
      '[class*="source-item"]',
      '[class*="SourceItem"]',
      '[class*="source-card"]',
      'nb-source'
    ];

    let sourceItem = null;

    // Try by ID first
    if (source.id) {
      sourceItem = document.querySelector(`[data-source-id="${source.id}"], [data-id="${source.id}"], #${source.id}`);
    }

    // Try by index
    if (!sourceItem && source._index !== undefined) {
      for (const sel of sourceSelectors) {
        const all = document.querySelectorAll(sel);
        if (all[source._index]) {
          sourceItem = all[source._index];
          break;
        }
      }
    }

    // Try by title text
    if (!sourceItem && source.title) {
      for (const sel of sourceSelectors) {
        const all = document.querySelectorAll(sel);
        for (const item of all) {
          if (item.textContent.includes(source.title)) {
            sourceItem = item;
            break;
          }
        }
        if (sourceItem) break;
      }
    }

    if (!sourceItem) {
      return { success: false, error: `Источник не найден: ${source.title}` };
    }

    // Hover over item to reveal controls
    sourceItem.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    sourceItem.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await sleep(400);

    // Find the menu/more-options button
    const menuBtnSelectors = [
      '[aria-label*="more" i]',
      '[aria-label*="options" i]',
      '[aria-label*="menu" i]',
      '[aria-label*="delete" i]',
      'button[mat-icon-button]',
      'button.mat-icon-button',
      '[class*="more-options"]',
      '[class*="menu-btn"]'
    ];

    let menuBtn = null;
    for (const sel of menuBtnSelectors) {
      menuBtn = sourceItem.querySelector(sel);
      if (menuBtn) break;
    }

    if (!menuBtn) {
      // Try right-clicking to get context menu
      sourceItem.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      await sleep(500);

      const contextMenu = document.querySelector('[role=menu], mat-menu, .context-menu, [class*="context-menu"]');
      if (contextMenu) {
        const deleteItem = findButtonByText('delete', contextMenu)
          || findButtonByText('удалить', contextMenu)
          || findButtonByText('remove', contextMenu);
        if (deleteItem) {
          deleteItem.click();
          await sleep(500);
          await confirmDeletion();
          return { success: true };
        }
      }

      // Last resort: try direct delete
      const deleteBtn = sourceItem.querySelector('button[aria-label*="delete" i], [title*="delete" i]');
      if (deleteBtn) {
        deleteBtn.click();
        await sleep(500);
        await confirmDeletion();
        return { success: true };
      }

      return { success: false, error: 'Кнопка меню источника не найдена' };
    }

    menuBtn.click();
    await sleep(600);

    // Find delete option in dropdown
    const menuContainer = document.querySelector('[role=menu], mat-menu, .mat-menu-panel, [class*="dropdown-menu"]')
      || document.querySelector('.cdk-overlay-pane [role=menu]');

    let deleteOption = null;
    if (menuContainer) {
      deleteOption = menuContainer.querySelector('[aria-label*="delete" i], [data-test-id*="delete" i]')
        || findButtonByText('delete', menuContainer)
        || findButtonByText('удалить', menuContainer)
        || findButtonByText('remove', menuContainer);
    } else {
      deleteOption = document.querySelector('[role=menuitem][aria-label*="delete" i]')
        || findButtonByText('Delete source')
        || findButtonByText('Remove');
    }

    if (!deleteOption) {
      await dismissDialogs();
      return { success: false, error: 'Пункт "Удалить" не найден в меню' };
    }

    deleteOption.click();
    await sleep(600);

    // Confirm deletion if a confirmation dialog appears
    await confirmDeletion();

    return { success: true };

  } catch (e) {
    await dismissDialogs();
    return { success: false, error: e.message };
  }
}

async function confirmDeletion() {
  await sleep(400);

  // Look for a confirmation dialog
  const confirmDialog = document.querySelector('[role=alertdialog], [role=dialog] .warning, mat-dialog-container .confirm');
  if (!confirmDialog) {
    // Maybe no confirmation needed or it auto-confirmed
    return;
  }

  const confirmBtn = findButtonByText('delete', confirmDialog)
    || findButtonByText('remove', confirmDialog)
    || findButtonByText('yes', confirmDialog)
    || findButtonByText('confirm', confirmDialog)
    || findButtonByText('удалить', confirmDialog)
    || confirmDialog.querySelector('button[color=warn], button.mat-warn');

  if (confirmBtn) {
    confirmBtn.click();
    await sleep(800);
  }
}

// ─── Create Notebook ──────────────────────────────────────────────────────
async function createNotebook(title) {
  try {
    await sleep(500);

    // Find "New notebook" button
    const newBtnSelectors = [
      '[data-test-id="new-notebook-button"]',
      '[aria-label*="new notebook" i]',
      '[aria-label*="create notebook" i]',
      'button[aria-label*="New" i]'
    ];

    let newBtn = null;
    for (const sel of newBtnSelectors) {
      newBtn = document.querySelector(sel);
      if (newBtn) break;
    }

    if (!newBtn) {
      newBtn = findButtonByText('New notebook')
        || findButtonByText('Create notebook')
        || findButtonByText('Новый ноутбук')
        || findButtonByText('Create new')
        || findButtonByText('+ New');
    }

    if (!newBtn) {
      return { success: false, error: 'Кнопка "Новый ноутбук" не найдена. Убедитесь, что открыта главная страница NotebookLM.' };
    }

    newBtn.click();
    await sleep(1500);

    // NotebookLM may directly create an untitled notebook and navigate to it,
    // or show a dialog to enter the title.
    const dialog = document.querySelector('mat-dialog-container, [role=dialog]');

    if (dialog) {
      // Fill in title if a dialog appeared
      const titleInput = dialog.querySelector('input[type=text], input[placeholder*="title" i], input[placeholder*="название" i]');
      if (titleInput) {
        await typeText(titleInput, title);
        await sleep(300);

        const submitBtn = dialog.querySelector('button[type=submit]')
          || findButtonByText('Create', dialog)
          || findButtonByText('Создать', dialog);

        if (submitBtn) {
          submitBtn.click();
          await sleep(2000);
        } else {
          titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
          await sleep(2000);
        }
      }
    }

    // After creation, try to get the notebook ID from the URL
    const urlMatch = window.location.href.match(/\/notebook\/([^/?#]+)/);
    const notebookId = urlMatch ? urlMatch[1] : null;

    // If the notebook was created untitled, try to rename it
    if (notebookId && !dialog) {
      await renameCurrentNotebook(title);
    }

    return { success: true, notebookId };

  } catch (e) {
    return { success: false, error: e.message };
  }
}

async function renameCurrentNotebook(newTitle) {
  try {
    // Find the notebook title element (usually editable)
    const titleSelectors = [
      '[data-test-id="notebook-title"]',
      '[aria-label*="notebook title" i]',
      '.notebook-title[contenteditable]',
      'h1[contenteditable]',
      'input[aria-label*="title" i]'
    ];

    let titleEl = null;
    for (const sel of titleSelectors) {
      titleEl = document.querySelector(sel);
      if (titleEl) break;
    }

    if (!titleEl) return;

    // Click to make editable
    titleEl.click();
    await sleep(300);

    if (titleEl.tagName === 'INPUT') {
      await typeText(titleEl, newTitle);
    } else {
      // contenteditable
      titleEl.textContent = '';
      titleEl.focus();
      document.execCommand('insertText', false, newTitle);
    }

    titleEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
    titleEl.blur();
    await sleep(500);
  } catch (e) {
    // Rename is best-effort, don't fail the whole operation
    console.warn('[NotebookLM Bridge] Could not rename notebook:', e);
  }
}

// ─── Message Listener ─────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleBridgeMessage(msg)
    .then(sendResponse)
    .catch(err => sendResponse({ success: false, error: err.message || String(err) }));
  return true;
});

async function handleBridgeMessage(msg) {
  switch (msg.action) {
    case 'getNotebooks':   return getNotebooks();
    case 'addSource':      return addSource(msg.source);
    case 'getSources':     return getSources();
    case 'deleteSource':   return deleteSource(msg.source);
    case 'createNotebook': return createNotebook(msg.title);
    case 'ping':           return { success: true, ready: true };
    default:
      return { success: false, error: `Unknown bridge action: ${msg.action}` };
  }
}

// Announce to background that the bridge is ready
chrome.runtime.sendMessage({ action: 'bridgeReady' }).catch(() => {});

console.log('[NotebookLM Bridge] Content script loaded on', window.location.href);
