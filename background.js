// InfluTree - Background Service Worker

// Open side panel when extension icon is clicked
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ tabId: tab.id });
});

// ── Enable side panel + detect navigation ──────────────────────────────────
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!tab.url) return;

  if (tab.url.includes('instagram.com')) {
    chrome.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: true });

    if (changeInfo.url) {
      // SPA in-page navigation (History API)
      chrome.runtime.sendMessage({ type: 'URL_CHANGED', url: tab.url }).catch(() => {});
    } else if (changeInfo.status === 'complete') {
      // Full page load finished (new tab opened to IG, or F5 refresh).
      // Only notify the sidepanel if this tab is currently active.
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs[0]?.id === tabId) {
          chrome.runtime.sendMessage({ type: 'URL_CHANGED', url: tab.url }).catch(() => {});
        }
      });
    }
  } else {
    chrome.sidePanel.setOptions({ tabId, enabled: false });
  }
});

// ── User switched to a different tab ───────────────────────────────────────
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    let tab = await chrome.tabs.get(activeInfo.tabId);

    // New tabs opened via target="_blank" may have an empty URL for a short
    // while. Wait briefly and re-check before deciding what to do.
    if (!tab.url || tab.url === 'about:blank' || tab.url === 'about:newtab') {
      await new Promise(r => setTimeout(r, 400));
      tab = await chrome.tabs.get(activeInfo.tabId);
    }

    if (tab.url?.includes('instagram.com')) {
      // Extra delay so the content script has time to finish injecting
      setTimeout(() => {
        chrome.runtime.sendMessage({ type: 'URL_CHANGED', url: tab.url }).catch(() => {});
      }, 600);
    } else if (tab.url) {
      // Has a definite non-IG URL → hide the profile
      chrome.runtime.sendMessage({ type: 'TAB_NOT_IG' }).catch(() => {});
    }
    // If URL is still empty, tabs.onUpdated will fire when the page loads
  } catch (_) {}
});

// ── Message relay: sidepanel ↔ content script ──────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.type === 'GET_CURRENT_TAB') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      sendResponse({ tabId: tabs[0]?.id, url: tabs[0]?.url });
    });
    return true;
  }

  // ── Image proxy ──────────────────────────────────────────────────────────
  // Handle GET_IMAGE here in the service worker instead of relaying it to the
  // content script.  Service workers bypass CORS for origins in host_permissions,
  // so we can fetch CDN images without needing the IG session cookies.
  // If the SW fetch fails for any reason, fall back to the content script which
  // runs in the instagram.com context (correct Referer, same-origin cookies).
  if (message.type === 'RELAY_TO_CONTENT' && message.payload?.action === 'GET_IMAGE') {
    const imgUrl = message.payload.url;
    (async () => {
      // 1️⃣  Try service-worker fetch (CORS bypass via host_permissions)
      try {
        const res = await fetch(imgUrl, { credentials: 'omit' });
        if (res.ok) {
          const buf   = await res.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let   binary = '';
          const CHUNK  = 8192;
          for (let i = 0; i < bytes.length; i += CHUNK) {
            binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
          }
          const mime = res.headers.get('content-type') || 'image/jpeg';
          sendResponse({ dataUrl: `data:${mime};base64,${btoa(binary)}` });
          return;
        }
      } catch (_) { /* fall through to content-script fallback */ }

      // 2️⃣  Fallback: relay to content script (instagram.com Referer + cookies)
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tabId = tabs[0]?.id;
        if (!tabId) { sendResponse({ error: 'No active tab' }); return; }
        chrome.tabs.sendMessage(tabId, { action: 'GET_IMAGE', url: imgUrl }, (resp) => {
          if (chrome.runtime.lastError) sendResponse({ error: chrome.runtime.lastError.message });
          else sendResponse(resp);
        });
      });
    })();
    return true;
  }

  // ── Generic relay to content script ──────────────────────────────────────
  if (message.type === 'RELAY_TO_CONTENT') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      if (!tabId) { sendResponse({ error: 'No active tab' }); return; }
      chrome.tabs.sendMessage(tabId, message.payload, (response) => {
        if (chrome.runtime.lastError) {
          sendResponse({ error: chrome.runtime.lastError.message });
        } else {
          sendResponse(response);
        }
      });
    });
    return true;
  }
});
