'use strict';

(function () {
  const STORAGE_KEY = 'mrab888_reddit_analytics_v1';
  let useServerApi = false;
  let state = null;
  let msgFilter = 'all';
  let postFilter = 'all';
  let viewingPost = null;

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function buildSubmitUrl(p) {
    return `https://www.reddit.com/r/${encodeURIComponent(p.subreddit)}/submit?type=TEXT&title=${encodeURIComponent(p.title)}&text=${encodeURIComponent(p.body)}`;
  }

  function saveLocalState() {
    if (useServerApi || !state) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ posts: state.posts, responses: state.responses }));
    } catch {}
  }

  function recomputeLocalAnalytics() {
    const posts = state.posts || [];
    const responses = state.responses || [];
    const published = posts.filter((p) => p.status === 'published').length;
    const channels = { comment: 0, dm: 0, bid: 0 };
    const leads = responses.filter((r) => r.lead_status === 'qualified' || r.lead_status === 'won').length;

    const respCountByPost = {};
    for (const r of responses) {
      channels[r.channel] = (channels[r.channel] || 0) + 1;
      respCountByPost[r.post_id] = (respCountByPost[r.post_id] || 0) + 1;
    }
    for (const p of posts) {
      p.responses_count = respCountByPost[p.id] || 0;
      p.subreddit_display = p.subreddit_display || `r/${p.subreddit}`;
      p.submit_url = p.submit_url || buildSubmitUrl(p);
    }

    state.analytics = {
      total_posts: posts.length,
      status_counts: {
        published,
        draft: posts.length - published
      },
      total_responses: responses.length,
      response_channels: channels,
      qualified_or_won_leads: leads,
      avg_responses_per_published: published ? Number((responses.length / published).toFixed(2)) : 0
    };
  }

  async function loadInitialState() {
    // 1. Try local Node API first (works when running locally on 127.0.0.1:4388)
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
        state = await res.json();
        useServerApi = true;
        document.getElementById('mode-label').textContent = 'Local Live Sync';
        render();
        return;
      }
    } catch {}

    // 2. Static Permanent Link mode (GitHub Pages): load ./data.json + merge local edits from localStorage
    useServerApi = false;
    document.getElementById('mode-label').textContent = 'Permanent Web Dashboard';
    const res = await fetch('./data.json', { cache: 'no-store' });
    const baseData = await res.json();

    let saved = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) saved = JSON.parse(raw);
    } catch {}

    state = baseData;
    if (saved && Array.isArray(saved.posts) && Array.isArray(saved.responses)) {
      // Merge published posts from remote data.json if newer/published on server
      const remoteById = new Map((baseData.posts || []).map((p) => [p.id, p]));
      state.posts = saved.posts.map((localPost) => {
        const remote = remoteById.get(localPost.id);
        if (remote && remote.status === 'published' && localPost.status !== 'published') {
          return remote;
        }
        return localPost;
      });
      // Merge any remote responses not in local
      const localRespIds = new Set(saved.responses.map((r) => r.id));
      const mergedResponses = [...saved.responses];
      for (const r of baseData.responses || []) {
        if (!localRespIds.has(r.id)) mergedResponses.push(r);
      }
      state.responses = mergedResponses;
    }

    recomputeLocalAnalytics();
    render();
  }

  function render() {
    if (!state) return;
    if (!useServerApi) recomputeLocalAnalytics();

    const a = state.analytics;
    const liveCount = a.status_counts.published || 0;
    const draftCount = a.total_posts - liveCount;
    const ch = a.response_channels || { comment: 0, dm: 0, bid: 0 };

    document.getElementById('stat-published').textContent = liveCount;
    document.getElementById('stat-drafts-note').textContent = `${draftCount} ready to post`;
    document.getElementById('stat-responses').textContent = a.total_responses;
    document.getElementById('stat-resp-breakdown').textContent = `${(ch.comment || 0) + (ch.bid || 0)} comments · ${ch.dm || 0} DMs`;
    document.getElementById('stat-leads').textContent = a.qualified_or_won_leads;
    const rate = liveCount ? Math.round((a.total_responses / liveCount) * 100) : 0;
    document.getElementById('stat-rate').textContent = `${rate}%`;

    renderMessages();
    renderCharts();
    renderPostsTable();
  }

  function renderMessages() {
    const list = document.getElementById('messages-list');
    const items = (state.responses || []).filter((r) => {
      if (msgFilter === 'dm') return r.channel === 'dm';
      if (msgFilter === 'comment') return r.channel === 'comment' || r.channel === 'bid';
      if (msgFilter === 'qualified') return r.lead_status === 'qualified' || r.lead_status === 'won';
      return true;
    });

    if (!items.length) {
      list.innerHTML = `
        <div class="empty">
          <strong>No customer messages yet.</strong><br/>
          Once your Reddit posts go live, comments, $bids, and customer DMs will appear here. Click <em>+ Add Customer Message</em> anytime to log a new inquiry.
        </div>`;
      return;
    }

    list.innerHTML = items
      .map((r) => {
        const chLabel = r.channel === 'dm' ? 'DM' : r.channel === 'bid' ? '$BID' : 'COMMENT';
        const chCls = r.channel === 'dm' ? 'green' : 'blue';
        return `
        <div class="msg-card">
          <div class="msg-top">
            <div>
              <span class="msg-author">${esc(r.author)}</span>
              <span class="pill ${chCls}" style="margin-left:6px;">${chLabel}</span>
            </div>
            <span class="muted-sm">${fmtDate(r.received_at)}</span>
          </div>
          <div class="msg-text">${esc(r.message)}</div>
          <div class="msg-foot">
            <span class="msg-source">From Post #${r.slot_number || '?'} · r/${esc(r.post_subreddit || '')}</span>
            <div class="btn-row">
              <select class="status-select" data-lead-id="${r.id}">
                ${['new', 'replied', 'qualified', 'won', 'closed']
                  .map((st) => `<option value="${st}" ${r.lead_status === st ? 'selected' : ''}>${st}</option>`)
                  .join('')}
              </select>
              <button class="btn btn-ghost btn-sm" data-del-msg="${r.id}">Delete</button>
            </div>
          </div>
        </div>`;
      })
      .join('');
  }

  function renderCharts() {
    const a = state.analytics;
    const live = a.status_counts.published || 0;
    const ch = a.response_channels || { comment: 0, dm: 0, bid: 0 };
    const maxF = Math.max(a.total_posts, a.total_responses, 1);

    const funnel = [
      { label: 'Ready Posts', val: a.total_posts, cls: '' },
      { label: 'Live on Reddit', val: live, cls: 'cyan' },
      { label: 'Total Replies', val: a.total_responses, cls: 'cyan' },
      { label: 'Customer Leads', val: a.qualified_or_won_leads, cls: 'green' }
    ];
    document.getElementById('funnel-chart').innerHTML = funnel
      .map(
        (f) => `
      <div class="bar-row">
        <span>${f.label}</span>
        <div class="bar-track"><div class="bar-fill ${f.cls}" style="width:${Math.min(100, Math.round((f.val / maxF) * 100))}%"></div></div>
        <strong style="text-align:right;">${f.val}</strong>
      </div>`
      )
      .join('');

    const maxC = Math.max(ch.dm || 0, ch.comment || 0, ch.bid || 0, 1);
    const channels = [
      { label: 'Customer DMs', val: ch.dm || 0, cls: 'green' },
      { label: 'Comments', val: ch.comment || 0, cls: '' },
      { label: '$bid Offers', val: ch.bid || 0, cls: 'cyan' }
    ];
    document.getElementById('channel-chart').innerHTML = channels
      .map(
        (c) => `
      <div class="bar-row">
        <span>${c.label}</span>
        <div class="bar-track"><div class="bar-fill ${c.cls}" style="width:${Math.min(100, Math.round((c.val / maxC) * 100))}%"></div></div>
        <strong style="text-align:right;">${c.val}</strong>
      </div>`
      )
      .join('');
  }

  function renderPostsTable() {
    const tbody = document.getElementById('posts-tbody');
    const posts = (state.posts || []).filter((p) => {
      if (postFilter === 'published') return p.status === 'published';
      if (postFilter === 'draft') return p.status !== 'published';
      return true;
    });

    tbody.innerHTML = posts
      .map((p) => {
        const isLive = p.status === 'published';
        const pill = isLive
          ? '<span class="pill green">Live</span>'
          : '<span class="pill amber">Ready</span>';
        const actionHtml = isLive && p.published_url
          ? `<a href="${esc(p.published_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">Open Post ↗</a>`
          : `<button class="btn btn-ghost btn-sm" data-view-post="${p.id}">View Post</button>`;

        return `
        <tr>
          <td><strong>#${p.slot_number}</strong></td>
          <td>
            <div class="post-title-cell">${esc(p.topic)}</div>
            <div class="post-topic-sub">${esc(p.title)}</div>
          </td>
          <td><span class="pill blue">${esc(p.subreddit_display || `r/${p.subreddit}`)}</span></td>
          <td>${pill}</td>
          <td>${fmtDate(p.published_at)}</td>
          <td><strong>${p.responses_count || 0}</strong></td>
          <td>${actionHtml}</td>
        </tr>`;
      })
      .join('');
  }

  function openModal(id) {
    document.getElementById(id).classList.remove('hidden');
  }
  function closeModal(id) {
    document.getElementById(id).classList.add('hidden');
  }

  function populatePostSelect(selectId) {
    const sel = document.getElementById(selectId);
    sel.innerHTML = (state.posts || [])
      .map((p) => `<option value="${p.id}">#${p.slot_number} r/${esc(p.subreddit)} — ${esc(p.topic)}</option>`)
      .join('');
  }

  // Events
  document.addEventListener('click', async (e) => {
    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) {
      closeModal(closeBtn.dataset.close);
      return;
    }

    const mf = e.target.closest('[data-msg-filter]');
    if (mf) {
      msgFilter = mf.dataset.msgFilter;
      document.querySelectorAll('#msg-filters .chip').forEach((c) => c.classList.toggle('active', c === mf));
      renderMessages();
      return;
    }

    const pf = e.target.closest('[data-post-filter]');
    if (pf) {
      postFilter = pf.dataset.postFilter;
      document.querySelectorAll('#post-filters .chip').forEach((c) => c.classList.toggle('active', c === pf));
      renderPostsTable();
      return;
    }

    const viewBtn = e.target.closest('[data-view-post]');
    if (viewBtn) {
      const p = state.posts.find((x) => x.id === Number(viewBtn.dataset.viewPost));
      if (!p) return;
      viewingPost = p;
      document.getElementById('vp-heading').textContent = `Post #${p.slot_number} — ${p.topic}`;
      document.getElementById('vp-meta').innerHTML = `<span class="pill blue">${esc(p.subreddit_display || `r/${p.subreddit}`)}</span>${p.flair ? `<span class="pill muted">Flair: ${esc(p.flair)}</span>` : ''}`;
      document.getElementById('vp-title').textContent = p.title;
      document.getElementById('vp-body').textContent = p.body;
      document.getElementById('btn-vp-reddit').href = p.published_url || buildSubmitUrl(p);
      openModal('modal-view-post');
      return;
    }

    const delBtn = e.target.closest('[data-del-msg]');
    if (delBtn) {
      const id = Number(delBtn.dataset.delMsg);
      if (useServerApi) {
        const res = await fetch(`/api/responses/${id}`, { method: 'DELETE' });
        const data = await res.json();
        if (res.ok) state = data.state;
      } else {
        state.responses = state.responses.filter((r) => r.id !== id);
        saveLocalState();
      }
      render();
      showToast('Message removed.');
    }
  });

  document.addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-lead-id]');
    if (!sel) return;
    const id = Number(sel.dataset.leadId);
    const lead_status = sel.value;
    if (useServerApi) {
      const res = await fetch(`/api/responses/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lead_status })
      });
      const data = await res.json();
      if (res.ok) state = data.state;
    } else {
      const item = state.responses.find((r) => r.id === id);
      if (item) item.lead_status = lead_status;
      saveLocalState();
    }
    render();
    showToast(`Status updated to ${lead_status}.`);
  });

  document.getElementById('btn-add-message').addEventListener('click', () => {
    populatePostSelect('m-post');
    document.getElementById('form-message').reset();
    openModal('modal-message');
  });

  document.getElementById('btn-log-post').addEventListener('click', () => {
    populatePostSelect('lp-post');
    document.getElementById('form-live-post').reset();
    openModal('modal-live-post');
  });

  document.getElementById('btn-vp-copy').addEventListener('click', async () => {
    if (!viewingPost) return;
    try {
      await navigator.clipboard.writeText(`${viewingPost.title}\n\n${viewingPost.body}`);
      showToast('Copied title and body to clipboard!');
    } catch {
      showToast('Select and copy the text manually.');
    }
  });

  document.getElementById('form-message').addEventListener('submit', async (e) => {
    e.preventDefault();
    const postId = Number(document.getElementById('m-post').value);
    const author = document.getElementById('m-author').value.trim();
    const channel = document.getElementById('m-channel').value;
    const lead_status = document.getElementById('m-status').value;
    const message = document.getElementById('m-text').value.trim();

    if (useServerApi) {
      const res = await fetch(`/api/posts/${postId}/responses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ author, channel, lead_status, message })
      });
      const data = await res.json();
      if (!res.ok) return showToast(data.error || 'Could not save message.');
      state = data.state;
    } else {
      const p = state.posts.find((x) => x.id === postId) || {};
      state.responses.unshift({
        id: Date.now(),
        post_id: postId,
        slot_number: p.slot_number || 1,
        post_subreddit: p.subreddit || '',
        author: author.startsWith('u/') ? author : `u/${author.replace(/^\/?u\//i, '')}`,
        channel,
        lead_status,
        message,
        received_at: new Date().toISOString()
      });
      saveLocalState();
    }
    closeModal('modal-message');
    render();
    showToast('Customer message saved!');
  });

  document.getElementById('form-live-post').addEventListener('submit', async (e) => {
    e.preventDefault();
    const postId = Number(document.getElementById('lp-post').value);
    const published_url = document.getElementById('lp-url').value.trim();

    if (useServerApi) {
      // Ensure individual approval before confirming live link
      const p = state.posts.find((x) => x.id === postId);
      if (p && p.status !== 'approved' && p.status !== 'published') {
        const appRes = await fetch(`/api/posts/${postId}/approve`, { method: 'POST' });
        if (!appRes.ok) {
          const d = await appRes.json();
          return showToast(d.error || 'Post failed rule check.');
        }
      }
      const res = await fetch(`/api/posts/${postId}/confirm-publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ published_url })
      });
      const data = await res.json();
      if (!res.ok) return showToast(data.error || 'Could not save live link.');
      state = data.state;
    } else {
      const p = state.posts.find((x) => x.id === postId);
      if (p) {
        p.status = 'published';
        p.published_url = published_url;
        p.published_at = new Date().toISOString();
      }
      saveLocalState();
    }
    closeModal('modal-live-post');
    render();
    showToast('Live Reddit link saved!');
  });

  document.getElementById('btn-export-json').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ posts: state.posts, responses: state.responses }, null, 2)], {
      type: 'application/json'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mrab888-reddit-analytics-backup.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('Backup downloaded.');
  });

  document.getElementById('input-import-json').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed.posts) || !Array.isArray(parsed.responses)) {
        return showToast('Invalid backup file.');
      }
      state.posts = parsed.posts;
      state.responses = parsed.responses;
      saveLocalState();
      render();
      showToast('Backup imported!');
    } catch {
      showToast('Could not read backup file.');
    }
  });

  // Register Service Worker for iPhone 14 Home Screen offline app support
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Show one-time iPhone install tip when opened in iOS Safari (hides once added to Home Screen)
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  const iosBanner = document.getElementById('ios-install-banner');
  if (iosBanner && isIos && !isStandalone && !localStorage.getItem('mrab888_ios_banner_dismissed')) {
    iosBanner.classList.remove('hidden');
  }
  const dismissBtn = document.getElementById('btn-dismiss-ios');
  if (dismissBtn) {
    dismissBtn.addEventListener('click', () => {
      iosBanner.classList.add('hidden');
      try { localStorage.setItem('mrab888_ios_banner_dismissed', '1'); } catch {}
    });
  }

  loadInitialState().catch(() => showToast('Could not load dashboard data.'));
})();
