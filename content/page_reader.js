/* ═══════════════════════════════════════════════════════════════════════════
   page_reader.js — Content script injected into all non-NotebookLM pages
   Provides current page metadata to the popup on request.
   ═══════════════════════════════════════════════════════════════════════════ */

'use strict';

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'getPageInfo') {
    sendResponse(getPageInfo());
    return true;
  }
});

function getPageInfo() {
  const url   = window.location.href;
  const title = document.title || url;

  // Try to get canonical URL
  let canonical = url;
  const canonicalEl = document.querySelector('link[rel=canonical]');
  if (canonicalEl && canonicalEl.href) canonical = canonicalEl.href;

  // Try to get page description
  const descEl = document.querySelector('meta[name=description], meta[property="og:description"]');
  const description = descEl?.content || '';

  // Try to get og:title for richer title
  const ogTitleEl = document.querySelector('meta[property="og:title"]');
  const richTitle = ogTitleEl?.content || title;

  return {
    url: canonical,
    title: richTitle,
    description,
    favicon: getFaviconUrl()
  };
}

function getFaviconUrl() {
  // Try various favicon locations
  const selectors = [
    'link[rel="icon"][sizes="32x32"]',
    'link[rel="icon"][sizes="16x16"]',
    'link[rel="shortcut icon"]',
    'link[rel="icon"]',
    'link[rel="apple-touch-icon"]'
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && el.href) return el.href;
  }

  // Default to /favicon.ico
  return `${window.location.origin}/favicon.ico`;
}
