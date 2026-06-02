// InfluTree - Content Script (runs on instagram.com)

const IG_APP_ID = '936619743392459';

function getCsrfToken() {
  const m = document.cookie.match(/csrftoken=([^;]+)/);
  return m ? m[1] : '';
}

async function igFetch(url) {
  const res = await fetch(url, {
    headers: {
      'x-csrftoken': getCsrfToken(),
      'x-ig-app-id': IG_APP_ID,
      'x-requested-with': 'XMLHttpRequest',
      'x-asbd-id': '129477',
      'accept': '*/*',
    },
    credentials: 'include'
  });
  if (!res.ok) throw new Error(`IG API ${res.status}`);
  return res.json();
}

// ── Get recent posts data (tries 3 methods) ───────────────────────────────────

async function getRecentPosts(userId) {
  // Method 1: mobile feed API
  try {
    const d = await igFetch(`https://www.instagram.com/api/v1/feed/user/${userId}/?count=12`);
    if (d.items?.length) {
      const mapped = d.items.map(i => ({
        likes:    i.like_count    ?? 0,
        comments: i.comment_count ?? 0,
        // ig_play_count = Reels view count (shown in-app), prefer over others
        views:    i.ig_play_count || i.play_count || i.video_view_count || i.view_count || 0,
      }));
      // Only use Method 1 if at least some posts have actual engagement data;
      // if all are zero, likes may be hidden → fall through to try GraphQL
      if (mapped.some(p => p.likes > 0 || p.comments > 0 || p.views > 0)) {
        return mapped;
      }
    }
  } catch (_) {}

  // Method 2: GraphQL timeline query
  try {
    const v = encodeURIComponent(JSON.stringify({ id: userId, first: 12 }));
    const d = await igFetch(
      `https://www.instagram.com/graphql/query/?query_hash=e769aa130647d2354c40ea6a439bfc08&variables=${v}`
    );
    const edges = d?.data?.user?.edge_owner_to_timeline_media?.edges;
    if (edges?.length) {
      const mapped = edges.map(e => ({
        likes:    e.node.edge_liked_by?.count         || 0,
        comments: e.node.edge_media_to_comment?.count || 0,
        views:    e.node.video_view_count             || 0,
      }));
      if (mapped.some(p => p.likes > 0 || p.comments > 0 || p.views > 0)) {
        return mapped;
      }
    }
  } catch (_) {}

  // Method 3: read from page DOM (works when we're already on the profile page)
  try {
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      const text = s.textContent || '';
      if (!text.includes('edge_liked_by') && !text.includes('like_count')) continue;
      const found = findPostsInObj(JSON.parse(text));
      if (found?.length) return found;
    }
  } catch (_) {}

  return [];
}

function findPostsInObj(obj, depth = 0) {
  if (depth > 12 || !obj || typeof obj !== 'object') return null;
  if (obj.edge_owner_to_timeline_media?.edges?.length) {
    return obj.edge_owner_to_timeline_media.edges.map(e => ({
      likes:    e.node?.edge_liked_by?.count || 0,
      comments: e.node?.edge_media_to_comment?.count || 0,
      views:    e.node?.video_view_count || 0,
    }));
  }
  for (const val of Object.values(Array.isArray(obj) ? obj : Object.values(obj))) {
    const r = findPostsInObj(val, depth + 1);
    if (r) return r;
  }
  return null;
}

// ── Profile ───────────────────────────────────────────────────────────────────

async function getUserProfile(username) {
  const data = await igFetch(
    `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`
  );
  const u = data?.data?.user;
  if (!u) throw new Error('Profile not found.');

  const recentPosts = await getRecentPosts(u.id);

  // Engagement rate
  const followers = u.edge_followed_by?.count || 0;
  let engagementRate = '0.00';
  if (recentPosts.length && followers) {
    const total = recentPosts.reduce((s, p) => s + p.likes + p.comments, 0);
    engagementRate = ((total / recentPosts.length / followers) * 100).toFixed(2);
  }

  // Avg views (last 10 videos, trim top+bottom)
  let avgViews = null;
  const viewList = recentPosts.map(p => p.views).filter(v => v > 0).sort((a, b) => a - b);
  if (viewList.length >= 3) {
    const trimmed = viewList.slice(1, -1);
    avgViews = Math.round(trimmed.reduce((s, v) => s + v, 0) / trimmed.length);
  } else if (viewList.length > 0) {
    avgViews = Math.round(viewList.reduce((s, v) => s + v, 0) / viewList.length);
  }

  const bioEmail = extractEmail(u.biography || '');

  return {
    id:          u.id,
    username:    u.username,
    fullName:    u.full_name || '',
    bio:         u.biography || '',
    followers,
    following:   u.edge_follow?.count || 0,
    postsCount:  u.edge_owner_to_timeline_media?.count || 0,
    profilePic:  u.profile_pic_url_hd || u.profile_pic_url || '',
    isVerified:  u.is_verified || false,
    categoryName:u.category_name || '',
    externalUrl: u.external_url || '',
    businessEmail: u.business_email || null,
    email:       u.business_email || bioEmail || null,
    engagementRate,
    avgViews,
    country:     u.country_code || null,
    city:        u.city_name    || null,
  };
}

// ── Following list ────────────────────────────────────────────────────────────

async function getFollowing(userId, maxId = null) {
  let url = `https://www.instagram.com/api/v1/friendships/${userId}/following/?count=50`;
  if (maxId) url += `&max_id=${encodeURIComponent(maxId)}`;
  const data = await igFetch(url);
  return {
    users: (data.users || []).map(u => ({
      id:         u.pk || u.id,
      username:   u.username,
      fullName:   u.full_name || '',
      profilePic: u.profile_pic_url || '',
      followers:  u.follower_count ?? -1,
      isVerified: u.is_verified || false,
      isPrivate:  u.is_private  || false,
    })),
    nextMaxId: data.next_max_id || null,
  };
}

// ── Image proxy (fetches with IG auth cookies → base64) ──────────────────────

async function proxyImage(url) {
  // credentials: 'omit' is required — CDN sends ACAO: * which is incompatible
  // with credentials: 'include'.  We don't need IG session cookies for CDN images.
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) throw new Error(`img ${res.status}`);
  const buf   = await res.arrayBuffer();
  const bytes = new Uint8Array(buf);
  // Convert in chunks to avoid call-stack overflow on large images
  let binary  = '';
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  const mime = res.headers.get('content-type') || 'image/jpeg';
  return `data:${mime};base64,${btoa(binary)}`;
}

// ── Email scanner: fetch external link pages looking for email ────────────────

function extractEmail(text) {
  const m = text.match(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g);
  if (!m) return null;
  return m.find(e =>
    !e.endsWith('.png') && !e.endsWith('.jpg') && !e.endsWith('.gif') &&
    !e.includes('example') && !e.includes('sentry') &&
    !e.includes('wixpress') && !e.includes('@2x')
  ) || null;
}

async function scanPageForEmail(url) {
  try {
    const res  = await fetch(url, { credentials: 'omit', mode: 'cors' });
    const html = await res.text();
    return extractEmail(html);
  } catch (_) { return null; }
}

async function findEmailFromLinks(externalUrl) {
  if (!externalUrl) return null;

  // Scan the main link page
  const email1 = await scanPageForEmail(externalUrl);
  if (email1) return email1;

  // If it looks like a link-in-bio service, fetch links from its API or HTML
  try {
    const res  = await fetch(externalUrl, { credentials: 'omit' });
    const html = await res.text();

    // Extract all external hrefs from the page
    const hrefRe = /href="(https?:\/\/(?!www\.instagram\.com)[^"]+)"/g;
    let match;
    const subUrls = new Set();
    while ((match = hrefRe.exec(html)) !== null) {
      const u = match[1];
      if (!u.includes('linktr.ee') && !u.includes('litt.ly') &&
          !u.includes('facebook.com') && !u.includes('twitter.com') &&
          !u.includes('tiktok.com') && !u.includes('youtube.com') &&
          !u.startsWith('javascript')) {
        subUrls.add(u);
        if (subUrls.size >= 5) break; // limit scanning
      }
    }

    for (const sub of subUrls) {
      const e = await scanPageForEmail(sub);
      if (e) return e;
    }
  } catch (_) {}

  return null;
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function getCurrentUsername() {
  const match = window.location.pathname.match(/^\/([A-Za-z0-9._]+)\/?$/);
  const reserved = new Set(['explore','reels','direct','stories','p','tv','accounts','login','signup','about','legal']);
  return (match && match[1] && !reserved.has(match[1])) ? match[1] : null;
}

// ── Message handler ───────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      switch (message.action) {

        case 'GET_CURRENT_URL':
          return { url: window.location.href, username: getCurrentUsername() };

        case 'GET_CURRENT_PROFILE': {
          const u = getCurrentUsername();
          if (!u) return { error: 'Not on a profile page' };
          return await getUserProfile(u);
        }

        case 'GET_PROFILE_BY_USERNAME':
          return await getUserProfile(message.username);

        case 'GET_FOLLOWING':
          return await getFollowing(message.userId, message.maxId || null);

        // Proxy an Instagram CDN image through the content script (has session cookies)
        case 'GET_IMAGE': {
          const dataUrl = await proxyImage(message.url);
          return { dataUrl };
        }

        // Scan bio links for hidden email
        case 'FIND_EMAIL_FROM_LINKS': {
          const email = await findEmailFromLinks(message.externalUrl);
          return { email };
        }

        default:
          return { error: `Unknown action: ${message.action}` };
      }
    } catch (err) {
      return { error: err.message };
    }
  })().then(sendResponse);
  return true;
});
