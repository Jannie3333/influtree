// InfluTree – Side Panel Logic

if (typeof chrome === 'undefined' || !chrome.runtime) {
  window.chrome = {
    runtime: { sendMessage: (_m, cb) => cb && cb({ error: 'Not in extension' }), onMessage: { addListener: () => {} }, lastError: null },
    storage: { local: { get: (_k, cb) => cb({}), set: (_d, cb) => cb && cb() } },
  };
}

// ─────────────────────────────────────────
// State
// ─────────────────────────────────────────
let currentProfile = null;
let collection     = [];
let viewedSet      = new Set();
let expandedNodes  = new Set();

// ─────────────────────────────────────────
// Utilities
// ─────────────────────────────────────────
function formatNum(n) {
  if (n === -1 || n == null) return '—';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000)     return (n / 1_000).toFixed(1) + 'K';
  return String(n);
}

function engColor(rate) {
  const r = parseFloat(rate);
  if (r >= 5) return '#047857';
  if (r >= 3) return '#b45309';
  return '#be185d';
}

// Convert ISO-3166-1 alpha-2 code → flag emoji (e.g. "US" → 🇺🇸)
function countryFlag(code) {
  if (!code || code.length !== 2) return '';
  return String.fromCodePoint(...[...code.toUpperCase()].map(c => c.charCodeAt(0) + 127397));
}

// ─────────────────────────────────────────
// Chrome messaging
// ─────────────────────────────────────────
function sendToContent(action, params = {}) {
  return new Promise(resolve => {
    chrome.runtime.sendMessage(
      { type: 'RELAY_TO_CONTENT', payload: { action, ...params } },
      res => resolve(res || { error: 'No response' })
    );
  });
}

// ─────────────────────────────────────────
// Image loading
// Instagram CDN URLs need session cookies → always route through content script
// ─────────────────────────────────────────
function isIgCdn(url) {
  return url && (url.includes('fbcdn.net') || url.includes('cdninstagram.com'));
}

function setImg(imgEl, url) {
  if (!url) { imgEl.src = 'icons/icon48.png'; return; }
  if (isIgCdn(url)) {
    // Proxy through content.js which runs on instagram.com with session cookies
    sendToContent('GET_IMAGE', { url }).then(res => {
      imgEl.src = res?.dataUrl || 'icons/icon48.png';
    });
  } else {
    imgEl.src = url;
    imgEl.onerror = () => { imgEl.onerror = null; imgEl.src = 'icons/icon48.png'; };
  }
}

// ─────────────────────────────────────────
// Storage
// ─────────────────────────────────────────
const db = {
  load:  key      => new Promise(r => chrome.storage.local.get([key], d => r(d[key]))),
  save:  (key, v) => new Promise(r => chrome.storage.local.set({ [key]: v }, r)),
};

async function loadCollection() { return await db.load('influtree_collection') || []; }
async function loadViewed()     { return new Set(await db.load('influtree_viewed') || []); }

async function markViewed(username) {
  viewedSet.add(username);
  await db.save('influtree_viewed', [...viewedSet]);
}

// ─────────────────────────────────────────
// Should hide creator?
// ─────────────────────────────────────────
function isHidden(username) {
  return viewedSet.has(username) || !!collection.find(u => u.username === username);
}

// ─────────────────────────────────────────
// UI helpers
// ─────────────────────────────────────────
function showState(name) {
  ['loading','not-profile','error','profile','collection'].forEach(s =>
    document.getElementById(`state-${s}`)?.classList.add('hidden')
  );
  document.getElementById(`state-${name}`)?.classList.remove('hidden');
}

function updateBadge() {
  document.getElementById('collection-count').textContent = collection.length;
}

// ─────────────────────────────────────────
// Render profile
// ─────────────────────────────────────────
function renderProfile(profile) {
  currentProfile = profile;

  setImg(document.getElementById('profile-pic'), profile.profilePic);

  document.getElementById('profile-username').textContent = profile.username;
  document.getElementById('profile-link').href = `https://www.instagram.com/${profile.username}/`;
  document.getElementById('profile-fullname').textContent = profile.fullName || '';
  document.getElementById('profile-category').textContent = profile.categoryName || '';
  document.getElementById('profile-verified').classList.toggle('hidden', !profile.isVerified);

  // Country / city
  const locEl = document.getElementById('profile-location');
  if (profile.country || profile.city) {
    const flag  = countryFlag(profile.country);
    const parts = [flag || profile.country, profile.city].filter(Boolean);
    locEl.textContent = '📍 ' + parts.join(', ');
    locEl.classList.remove('hidden');
  } else {
    locEl.classList.add('hidden');
  }

  document.getElementById('stat-followers').textContent = formatNum(profile.followers);
  document.getElementById('stat-posts').textContent     = formatNum(profile.postsCount);

  const engEl = document.getElementById('stat-engagement');
  engEl.textContent = (profile.engagementRate || '0.00') + '%';
  engEl.style.color = engColor(profile.engagementRate);

  document.getElementById('stat-views').textContent =
    profile.avgViews != null ? formatNum(profile.avgViews) : '—';

  document.getElementById('profile-bio').textContent = profile.bio || '';

  // Email display
  showEmailState(profile);

  // Save button
  const saveBtn = document.getElementById('btn-save-profile');
  const saved   = !!collection.find(u => u.id === profile.id);
  saveBtn.textContent = saved ? '✓ Saved' : '＋ Save';
  saveBtn.disabled    = saved;

  showState('profile');

  // Load tree
  expandedNodes.clear();
  const tree = document.getElementById('following-tree');
  tree.innerHTML = '';
  document.getElementById('tree-count').textContent = '';
  loadFollowingInto(tree, profile.id, 'root', 1);

  // Scan links for email if none found (async, non-blocking)
  if (!profile.email && profile.externalUrl) {
    scanLinksForEmail(profile.externalUrl);
  }
}

// ─────────────────────────────────────────
// Email state management
// ─────────────────────────────────────────
function showEmailState(profile) {
  const rowFound    = document.getElementById('email-row-found');
  const rowScanning = document.getElementById('email-row-scanning');
  const rowNone     = document.getElementById('email-row-none');

  rowFound.classList.add('hidden');
  rowScanning.classList.add('hidden');
  rowNone.classList.add('hidden');

  if (profile.email) {
    document.getElementById('email-value').textContent = profile.email;
    rowFound.classList.remove('hidden');
  } else if (profile.externalUrl) {
    rowScanning.classList.remove('hidden');
  } else {
    rowNone.classList.remove('hidden');
  }
}

async function scanLinksForEmail(externalUrl) {
  const result = await sendToContent('FIND_EMAIL_FROM_LINKS', { externalUrl });
  const email  = result?.email;

  document.getElementById('email-row-scanning').classList.add('hidden');

  if (email) {
    document.getElementById('email-value').textContent = email;
    document.getElementById('email-row-found').classList.remove('hidden');
    if (currentProfile) currentProfile.email = email;
  } else {
    document.getElementById('email-row-none').classList.remove('hidden');
  }
}

// ─────────────────────────────────────────
// Following tree
// ─────────────────────────────────────────
async function loadFollowingInto(container, userId, nodeId, depth, maxId = null) {
  const loadRow = Object.assign(document.createElement('div'), {
    className: 'tree-loading',
    innerHTML: '<span class="spinner-sm"></span> Loading…'
  });
  container.appendChild(loadRow);

  const result = await sendToContent('GET_FOLLOWING', { userId, maxId });
  container.removeChild(loadRow);

  if (result.error) {
    container.appendChild(Object.assign(document.createElement('div'), {
      className: 'tree-error', textContent: `⚠️ ${result.error}`
    }));
    return;
  }

  const visible = result.users
    .filter(u => !u.isPrivate && !isHidden(u.username))
    .sort((a, b) => {
      if (a.followers === -1 && b.followers === -1) return 0;
      if (a.followers === -1) return 1;
      if (b.followers === -1) return -1;
      return b.followers - a.followers;
    })
    .slice(0, 25);

  // Update count label on root load
  if (nodeId === 'root') {
    const total = result.users.filter(u => !u.isPrivate).length;
    const hidden = total - visible.length;
    document.getElementById('tree-count').textContent =
      `${visible.length} shown${hidden ? ` · ${hidden} seen` : ''}`;
  }

  if (visible.length === 0) {
    container.appendChild(Object.assign(document.createElement('div'), {
      className: 'tree-empty',
      textContent: result.users.filter(u => !u.isPrivate).length === 0
        ? 'No public accounts in following list.'
        : 'All creators here have been viewed or saved.'
    }));
    return;
  }

  if (depth > 1) {
    container.appendChild(Object.assign(document.createElement('div'), {
      className: 'depth-indicator', textContent: `↳ Level ${depth} connections`
    }));
  }

  visible.forEach(user => container.appendChild(buildCard(user, nodeId, depth)));

  if (result.nextMaxId) {
    const btn = Object.assign(document.createElement('button'), {
      className: 'btn-load-more', textContent: '↓ Load more creators'
    });
    btn.onclick = () => { container.removeChild(btn); loadFollowingInto(container, userId, nodeId, depth, result.nextMaxId); };
    container.appendChild(btn);
  }
}

// ─────────────────────────────────────────
// Creator card
// ─────────────────────────────────────────
function buildCard(user, parentNodeId, depth) {
  const nodeId = `${parentNodeId}_${user.id}`;
  const card   = document.createElement('div');
  card.className = 'creator-card';

  card.innerHTML = `
    <div class="card-main">
      <img class="avatar-sm" src="icons/icon48.png" alt="@${user.username}" />
      <div class="card-info">
        <a class="card-username"
           href="https://www.instagram.com/${user.username}/"
           target="_blank"
           data-username="${user.username}">
          @${user.username}
          ${user.isVerified ? '<span class="badge-verified-sm">✓</span>' : ''}
        </a>
        <div class="card-fullname">${user.fullName || ''}</div>
        <div class="card-stats">${formatNum(user.followers)} followers</div>
      </div>
      <div class="card-actions">
        <button class="btn-save-card" title="Save">＋</button>
        ${depth < 3 ? `<button class="btn-expand-card" title="See who they follow">🌿</button>` : ''}
      </div>
    </div>
    <div class="card-children hidden" id="ch-${nodeId}"></div>
  `;

  // Load avatar via proxy
  setImg(card.querySelector('.avatar-sm'), user.profilePic);

  // Click username → mark viewed + hide card
  card.querySelector('.card-username').addEventListener('click', () => {
    markViewed(user.username);
    setTimeout(() => { card.style.transition = 'opacity 0.3s'; card.style.opacity = '0'; setTimeout(() => card.remove(), 300); }, 200);
  });

  // Save button
  const saveBtn = card.querySelector('.btn-save-card');
  if (collection.find(u => u.id === user.id)) { saveBtn.textContent = '✓'; saveBtn.disabled = true; }
  saveBtn.onclick = async e => {
    e.stopPropagation();
    saveBtn.textContent = '…'; saveBtn.disabled = true; // loading
    await addToCollection(user);
    saveBtn.textContent = '✓';
    setTimeout(() => { card.style.transition = 'opacity 0.3s'; card.style.opacity = '0'; setTimeout(() => card.remove(), 300); }, 200);
  };

  // Expand button
  const expandBtn = card.querySelector('.btn-expand-card');
  if (expandBtn) {
    expandBtn.onclick = async e => {
      e.stopPropagation();
      const childEl = document.getElementById(`ch-${nodeId}`);
      if (expandedNodes.has(nodeId)) {
        expandedNodes.delete(nodeId);
        childEl.classList.add('hidden');
        expandBtn.textContent = '🌿';
      } else {
        expandedNodes.add(nodeId);
        childEl.classList.remove('hidden');
        expandBtn.textContent = '⏳';
        if (!childEl.children.length) await loadFollowingInto(childEl, user.id, nodeId, depth + 1);
        expandBtn.textContent = '▲';
      }
    };
  }

  return card;
}

// ─────────────────────────────────────────
// Collection
// ─────────────────────────────────────────
async function addToCollection(user) {
  if (collection.find(u => u.id === user.id)) return;

  let entry = {
    id: user.id, username: user.username, fullName: user.fullName || '',
    profilePic: user.profilePic || '', followers: user.followers,
    isVerified: user.isVerified || false, engagementRate: user.engagementRate || null,
    email: user.email || null, country: user.country || null,
    savedAt: new Date().toISOString(),
  };

  // Tree cards come from the following-list API which omits follower counts,
  // engagement rate and email. Fetch the full profile to fill in the gaps.
  if (user.followers === -1 || !user.engagementRate) {
    const profile = await sendToContent('GET_PROFILE_BY_USERNAME', { username: user.username });
    if (!profile.error) {
      entry.followers      = profile.followers      ?? entry.followers;
      entry.engagementRate = profile.engagementRate || entry.engagementRate;
      entry.email          = profile.email          || entry.email;
      entry.country        = profile.country        || entry.country;
      entry.fullName       = profile.fullName       || entry.fullName;
      entry.profilePic     = profile.profilePic     || entry.profilePic;
    }
  }

  collection.push(entry);
  await db.save('influtree_collection', collection);
  await markViewed(user.username);
  updateBadge();
}

async function renderCollection() {
  collection = await loadCollection();
  updateBadge();
  const list = document.getElementById('collection-list');
  list.innerHTML = '';
  if (!collection.length) {
    list.innerHTML = `<div class="empty-collection"><p>No creators saved yet.</p><p>Browse and tap ＋ Save.</p></div>`;
  } else {
    [...collection].reverse().forEach(user => {
      const flag    = countryFlag(user.country);
      const country = flag ? ` ${flag}` : (user.country ? ` · ${user.country}` : '');
      const item = document.createElement('div');
      item.className = 'collection-item';
      item.innerHTML = `
        <img class="avatar-sm" src="icons/icon48.png" alt="" />
        <div class="collection-info">
          <a href="https://www.instagram.com/${user.username}/" target="_blank">@${user.username}${user.isVerified?' ✓':''}${country}</a>
          <div>${formatNum(user.followers)} followers${user.engagementRate?` · ${user.engagementRate}% eng.`:''}</div>
          ${user.email?`<div class="collection-email">📧 ${user.email}</div>`:''}
        </div>
        <button class="btn-remove" data-id="${user.id}">✕</button>
      `;
      setImg(item.querySelector('.avatar-sm'), user.profilePic);
      item.querySelector('.btn-remove').onclick = async e => {
        collection = collection.filter(u => u.id !== e.currentTarget.dataset.id);
        await db.save('influtree_collection', collection);
        updateBadge();
        renderCollection();
      };
      list.appendChild(item);
    });
  }
  showState('collection');
}

function exportCSV() {
  if (!collection.length) { alert('Collection is empty!'); return; }
  const headers = ['Username','Full Name','Followers','Eng. Rate (%)','Email','Country','Profile URL','Saved At'];
  const rows = collection.map(u => [
    u.username, u.fullName||'',
    u.followers === -1 ? '' : (u.followers ?? ''),
    u.engagementRate || '',
    u.email || '',
    u.country || '',
    `https://www.instagram.com/${u.username}/`,
    u.savedAt || '',
  ]);
  const csv = [headers,...rows].map(r=>r.map(c=>`"${String(c).replace(/"/g,'""')}"`).join(',')).join('\n');
  Object.assign(document.createElement('a'),{href:URL.createObjectURL(new Blob(['﻿'+csv],{type:'text/csv'})),download:`influtree-${new Date().toISOString().split('T')[0]}.csv`}).click();
}

// ─────────────────────────────────────────
// Email modal
// ─────────────────────────────────────────
const openEmailModal  = () => { document.getElementById('email-brand').value=''; document.getElementById('email-output').classList.add('hidden'); document.getElementById('email-modal').classList.remove('hidden'); };
const closeEmailModal = () => document.getElementById('email-modal').classList.add('hidden');

function generateEmail() {
  if (!currentProfile) return;
  const brand = document.getElementById('email-brand').value.trim() || 'our brand';
  const type  = document.getElementById('email-type').value;
  const name  = currentProfile.fullName?.split(' ')[0] || currentProfile.username;
  const niche = currentProfile.categoryName || 'your niche';
  document.getElementById('email-text').value =
`Hi ${name},

I've been following your work in ${niche} and love your content — your authenticity really stands out.

I'm reaching out on behalf of ${brand}. We'd love to explore a ${type} collaboration that your audience would genuinely enjoy.

Would you be open to a quick chat?

Best regards`;
  document.getElementById('email-output').classList.remove('hidden');
}

// ─────────────────────────────────────────
// Load profile (with retry for new tabs)
// ─────────────────────────────────────────
async function loadCurrentProfile(retries = 3) {
  showState('loading');
  const urlData = await sendToContent('GET_CURRENT_URL');
  if (urlData.error && retries > 0) {
    await new Promise(r => setTimeout(r, 800));
    return loadCurrentProfile(retries - 1);
  }
  if (urlData.error || !urlData.username) { showState('not-profile'); return; }

  const profile = await sendToContent('GET_CURRENT_PROFILE');
  if (profile.error) {
    document.getElementById('error-message').textContent = profile.error;
    showState('error');
    return;
  }
  renderProfile(profile);
}

// ─────────────────────────────────────────
// Event listeners
// ─────────────────────────────────────────
document.getElementById('btn-collection').onclick  = renderCollection;
document.getElementById('btn-back').onclick        = () => currentProfile ? showState('profile') : loadCurrentProfile();
document.getElementById('btn-retry').onclick       = loadCurrentProfile;
document.getElementById('btn-write-email').onclick = openEmailModal;
document.getElementById('modal-close').onclick     = closeEmailModal;
document.getElementById('btn-generate-email').onclick = generateEmail;
document.getElementById('btn-export').onclick      = exportCSV;
document.getElementById('email-modal').onclick     = e => { if (e.target === document.getElementById('email-modal')) closeEmailModal(); };

document.getElementById('btn-save-profile').onclick = async () => {
  if (!currentProfile) return;
  await addToCollection({
    id: currentProfile.id, username: currentProfile.username,
    fullName: currentProfile.fullName, profilePic: currentProfile.profilePic,
    followers: currentProfile.followers, isVerified: currentProfile.isVerified,
    engagementRate: currentProfile.engagementRate, email: currentProfile.email,
    country: currentProfile.country || null,
  });
  const btn = document.getElementById('btn-save-profile');
  btn.textContent = '✓ Saved'; btn.disabled = true;
};

document.getElementById('btn-copy-email').onclick = () => {
  navigator.clipboard.writeText(document.getElementById('email-value').textContent).then(() => {
    const btn = document.getElementById('btn-copy-email');
    btn.textContent = 'Copied!'; setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
  });
};

document.getElementById('btn-copy-draft').onclick = () => {
  navigator.clipboard.writeText(document.getElementById('email-text').value).then(() => {
    const btn = document.getElementById('btn-copy-draft');
    btn.textContent = '✓ Copied!'; setTimeout(() => { btn.textContent = 'Copy Email'; }, 2000);
  });
};

chrome.runtime.onMessage.addListener(msg => {
  if (msg.type === 'URL_CHANGED') loadCurrentProfile();
  if (msg.type === 'TAB_NOT_IG')  showState('not-profile');
});

// ─────────────────────────────────────────
// Init
// ─────────────────────────────────────────
async function init() {
  [collection, viewedSet] = await Promise.all([loadCollection(), loadViewed()]);
  updateBadge();
  await loadCurrentProfile();
}
init();
