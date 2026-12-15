(function () {
  'use strict';

  const CONFIG_KEY = 'joule.config.v1';
  const HISTORY_KEY = 'joule.history';
  const USER_KEY = 'joule.user.v1';
  const CONFIG_TTL_MS = 60_000;
  const USER_TTL_MS = 60_000;
  const STICK_THRESHOLD_PX = 80;

  function isNearBottom(el) {
    return el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
  }

  function scrollToBottom(el, force = false) {
    if (force || isNearBottom(el)) el.scrollTop = el.scrollHeight;
  }

  // AppRouter's CSRF flow (re-enabled site-wide in #895). Any mutating request
  // against an XSUAA-authenticated route (e.g. POST /chat/stream) is rejected
  // by the approuter unless an `x-csrf-token` header accompanies it. This is
  // a hand-rolled copy of the two-step handshake — joule.js is plain non-module
  // JS in hugo/static/, so it can't import hugo-apps/src/shared/csrf-fetch.ts.
  // Behaviour must stay in sync with that module. Fixes #953-follow-up: the
  // navigator's new Joule button was the first surface to hit this hole,
  // showing up as a bare "POST /chat/stream 400" in the console.
  let _csrfToken = null;
  async function _fetchCsrfToken() {
    const res = await fetch('/auth/user', {
      method: 'GET',
      credentials: 'include',
      headers: { 'x-csrf-token': 'fetch' },
    });
    const token = res.headers.get('x-csrf-token');
    if (!res.ok || !token) throw new Error('csrf token unavailable');
    return token;
  }
  async function csrfFetch(url, init) {
    const method = ((init && init.method) || 'GET').toUpperCase();
    // Safe methods: pass through — AppRouter never enforces CSRF here.
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      return fetch(url, { credentials: 'include', ...(init || {}) });
    }
    if (_csrfToken == null) _csrfToken = await _fetchCsrfToken();
    const merge = (extra) => {
      const h = new Headers((init && init.headers) || undefined);
      for (const [k, v] of Object.entries(extra)) h.set(k, v);
      return h;
    };
    const first = await fetch(url, {
      credentials: 'include',
      ...(init || {}),
      headers: merge({ 'x-csrf-token': _csrfToken }),
    });
    if (first.status !== 403) return first;
    const required = (first.headers.get('x-csrf-token') || '').toLowerCase();
    if (required !== 'required') return first;
    // Token was stale — refetch once and retry.
    _csrfToken = null;
    _csrfToken = await _fetchCsrfToken();
    return fetch(url, {
      credentials: 'include',
      ...(init || {}),
      headers: merge({ 'x-csrf-token': _csrfToken }),
    });
  }

  // Sync-attach window.joule so UI5 controllers can call open() before
  // the async config load resolves.
  window.joule = {
    _ready: false,
    _pendingOpen: null,
    open(opts) {
      if (!this._ready) { this._pendingOpen = opts || true; return; }
      _openImpl(opts);
    },
    openWithStepContext(ctx) {
      const kind = ctx && ctx.branchContext ? 'tutorial-step-with-branch' : 'tutorial-step';
      const opts = { starterContext: { kind: kind, vars: ctx || {} } };
      if (!this._ready) { this._pendingOpen = opts; return; }
      _openImpl(opts);
    },
    openWithMessage(arg) {
      const text = typeof arg === 'string' ? arg : (arg && typeof arg.text === 'string' ? arg.text : '');
      const opts = { autoSendText: text };
      if (!this._ready) { this._pendingOpen = opts; return; }
      _openImpl(opts);
    },
    // #946: sibling of openWithMessage that pre-fills the composer WITHOUT
    // submitting. Opens Joule on the hero (or existing history) and drops
    // the prompt into the input so the user can edit before pressing send.
    // Optional focus hint: 'input' (default) leaves the caret in the input;
    // 'send' focuses the send button so pressing Enter/Space submits.
    openWithPrefill(arg) {
      const text = typeof arg === 'string' ? arg : (arg && typeof arg.text === 'string' ? arg.text : '');
      const focus = arg && arg.focus === 'send' ? 'send' : 'input';
      const opts = { prefillText: text, prefillFocus: focus };
      if (!this._ready) { this._pendingOpen = opts; return; }
      _openImpl(opts);
    },
    openMemory() {
      const opts = { openMemory: true };
      if (!this._ready) { this._pendingOpen = opts; return; }
      _openImpl(opts);
    },
  };

  const trigger = document.getElementById('joule-trigger');
  const panel = document.getElementById('joule-panel');
  if (!panel) return;

  const transcript = panel.querySelector('.joule-panel__transcript');
  const body = panel.querySelector('.joule-panel__body');
  const banner = panel.querySelector('.joule-panel__banner');
  const form = panel.querySelector('.joule-panel__form');
  const input = panel.querySelector('.joule-panel__input');
  const closeBtn = panel.querySelector('.joule-panel__close');
  const hero = panel.querySelector('.joule-panel__hero');
  const chat = panel.querySelector('.joule-panel__chat');
  const heroGreeting = panel.querySelector('.joule-panel__hero-greeting');
  const aiNoticeEl = panel.querySelector('.joule-panel__ai-notice');
  const memoryEl = panel.querySelector('.joule-panel__memory');
  const footerEl = panel.querySelector('.joule-panel__footer');
  const memoryHeaderBtn = panel.querySelector('[data-action="memory"]');
  const memoryOverflowBtn = panel.querySelector('[data-overflow="memory"]');

  function showChat() {
    if (aiNoticeEl) aiNoticeEl.hidden = true;
    if (memoryEl) memoryEl.hidden = true;
    body.hidden = false;
    if (footerEl) footerEl.hidden = false;
    hero.hidden = true;
    chat.hidden = false;
  }
  function showHero() {
    if (aiNoticeEl) aiNoticeEl.hidden = true;
    if (memoryEl) memoryEl.hidden = true;
    body.hidden = false;
    if (footerEl) footerEl.hidden = false;
    hero.hidden = false;
    chat.hidden = true;
  }

  const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/i;

  function safeNavigate(type, slug) {
    if (typeof slug !== 'string' || !SAFE_SLUG_RE.test(slug)) {
      LOG_NOOP();
      return;
    }
    const path = type === 'mission' ? `/missions/${slug}/`
               : type === 'group'   ? `/groups/${slug}/`
               :                      `/tutorials/${slug}/`;
    window.location.href = path;
  }

  // Inline log helper that won't pollute prod consoles; swap for console.warn during dev.
  function LOG_NOOP() {}

  function renderTutorialCards(items) {
    const wrap = document.createElement('div');
    wrap.className = 'joule-cards';
    for (const it of items) {
      if (!it || !SAFE_SLUG_RE.test(String(it.slug || ''))) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'joule-card';
      btn.dataset.slug = it.slug;
      btn.dataset.type = it.type || 'tutorial';

      const title = document.createElement('p');
      title.className = 'joule-card__title';
      title.textContent = it.title || it.slug;
      btn.appendChild(title);

      if (it.description) {
        const desc = document.createElement('p');
        desc.className = 'joule-card__desc';
        desc.textContent = it.description;
        btn.appendChild(desc);
      }
      if (it.primaryTag) {
        const tag = document.createElement('p');
        tag.className = 'joule-card__tag';
        tag.textContent = it.primaryTag;
        btn.appendChild(tag);
      }

      btn.addEventListener('click', () => safeNavigate(it.type, it.slug));
      wrap.appendChild(btn);
    }
    if (wrap.childElementCount > 0) {
      transcript.appendChild(wrap);
      scrollToBottom(body);
    }
  }

  function renderDocCitations(items) {
    const wrap = document.createElement('div');
    wrap.className = 'joule-doc-citations';
    const heading = document.createElement('p');
    heading.className = 'joule-doc-citations__heading';
    heading.textContent = 'Sources';
    wrap.appendChild(heading);
    const ul = document.createElement('ul');
    for (const it of items) {
      if (!it || typeof it.path !== 'string') continue;
      const li = document.createElement('li');
      const path = document.createElement('span');
      path.className = 'joule-doc-citations__path';
      path.textContent = it.path;
      li.appendChild(path);
      if (it.heading) {
        const sep = document.createTextNode(' — ');
        const h = document.createElement('span');
        h.className = 'joule-doc-citations__head';
        h.textContent = it.heading;
        li.appendChild(sep);
        li.appendChild(h);
      }
      ul.appendChild(li);
    }
    if (ul.childElementCount > 0) {
      wrap.appendChild(ul);
      transcript.appendChild(wrap);
      scrollToBottom(body);
    }
  }

  function renderStepCitations(items) {
    const wrap = document.createElement('div');
    wrap.className = 'joule-step-citations';
    const heading = document.createElement('p');
    heading.className = 'joule-step-citations__heading';
    heading.textContent = 'Tutorial steps';
    wrap.appendChild(heading);
    const ul = document.createElement('ul');
    for (const it of items) {
      if (!it || typeof it.tutorialSlug !== 'string' || typeof it.stepNumber !== 'number') continue;
      if (!SAFE_SLUG_RE.test(it.tutorialSlug)) continue;
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.className = 'joule-step-citations__link';
      a.href = `/tutorials/${it.tutorialSlug}/#step-${it.stepNumber}`;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = `${it.tutorialTitle || it.tutorialSlug} — Step ${it.stepNumber}`;
      li.appendChild(a);
      if (typeof it.score === 'number') {
        const score = document.createElement('span');
        score.className = 'joule-step-citations__score';
        score.textContent = ` (${(it.score * 100).toFixed(0)}%)`;
        li.appendChild(score);
      }
      ul.appendChild(li);
    }
    if (ul.childElementCount > 0) {
      wrap.appendChild(ul);
      transcript.appendChild(wrap);
      scrollToBottom(body);
    }
  }

  function safeExternalHref(url) {
    try {
      const u = new URL(url);
      return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : null;
    } catch { return null; }
  }

  const EXTERNAL_TYPE_LABELS = {
    'learning-journey': 'Learning Journey',
    'blog-post': 'Blog Post',
    'discovery-mission': 'Discovery Mission',
    'video': 'Video',
    'api-doc': 'API Doc',
    'sample': 'Code Sample',
    'help-doc': 'Help Doc',
    'community-event': 'Community Event',
  };

  function renderExternalContentCards(items) {
    const wrap = document.createElement('div');
    wrap.className = 'joule-external-content';
    const heading = document.createElement('p');
    heading.className = 'joule-external-content__heading';
    heading.textContent = 'Related content';
    wrap.appendChild(heading);
    const ul = document.createElement('ul');
    for (const it of items) {
      if (!it || typeof it.url !== 'string') continue;
      const href = safeExternalHref(it.url);
      if (!href) continue;
      const li = document.createElement('li');
      li.className = 'joule-external-content__item';

      const label = document.createElement('span');
      label.className = 'joule-external-content__type';
      label.textContent = EXTERNAL_TYPE_LABELS[it.type] || it.type || 'Resource';
      li.appendChild(label);

      const a = document.createElement('a');
      a.className = 'joule-external-content__link';
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = it.title || it.slug || href;
      li.appendChild(a);

      if (it.trustTier === 'community') {
        const tier = document.createElement('span');
        tier.className = 'joule-external-content__tier';
        tier.textContent = ' (community)';
        li.appendChild(tier);
      }
      ul.appendChild(li);
    }
    if (ul.childElementCount > 0) {
      wrap.appendChild(ul);
      transcript.appendChild(wrap);
      scrollToBottom(body);
    }
  }

  function renderCommunityPeersCards(items, label) {
    if (!Array.isArray(items) || !items.length) return;
    const wrap = document.createElement('div');
    wrap.className = 'joule-community-peers';
    if (label) {
      const heading = document.createElement('p');
      heading.className = 'joule-community-peers__heading';
      heading.textContent = label;
      wrap.appendChild(heading);
    }
    const ul = document.createElement('ul');
    for (const it of items) {
      if (!it || !SAFE_SLUG_RE.test(String(it.slug || ''))) continue;
      const li = document.createElement('li');
      li.className = 'joule-community-peers__item';
      const a = document.createElement('a');
      a.className = 'joule-community-peers__link';
      a.href = `/tutorials/${it.slug}.html`;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = it.title || it.slug;
      li.appendChild(a);
      ul.appendChild(li);
    }
    if (ul.childElementCount > 0) {
      wrap.appendChild(ul);
      transcript.appendChild(wrap);
      scrollToBottom(body);
    }
  }

  function renderAnalyticsTable(parsed) {
    const rows = Array.isArray(parsed?.rows) ? parsed.rows : [];
    const wrap = document.createElement('div');
    wrap.className = 'joule-analytics';
    if (rows.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'joule-analytics__empty';
      empty.textContent = 'No rows returned.';
      wrap.appendChild(empty);
    } else {
      const cols = Object.keys(rows[0]);
      const table = document.createElement('table');
      table.className = 'joule-analytics__table';
      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');
      for (const c of cols) {
        const th = document.createElement('th');
        th.textContent = c;
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);
      const tbody = document.createElement('tbody');
      for (const r of rows) {
        const tr = document.createElement('tr');
        for (const c of cols) {
          const td = document.createElement('td');
          const v = r[c];
          td.textContent = v == null ? '' : String(v);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
    }
    if (Number(parsed?.suppressedCount) > 0) {
      const note = document.createElement('p');
      note.className = 'joule-analytics__suppressed';
      note.textContent = `${parsed.suppressedCount} row(s) suppressed for privacy.`;
      wrap.appendChild(note);
    }
    transcript.appendChild(wrap);
    scrollToBottom(body);
  }

  // --- #3476 Joule Memory: Inline turn pills & In-Panel Memory Manager Drawer ---

  const MEMORY_CATEGORIES = [
    { key: 'tech_stack', label: 'Tech Stack' },
    { key: 'environment_tooling', label: 'Tooling & Environment' },
    { key: 'response_preferences', label: 'Preferences' },
    { key: 'learning_goals', label: 'Learning Goals' },
  ];

  const MEMORY_SOURCE_LABELS = {
    chat_explicit: 'Chat',
    chat_implicit: 'Auto',
    manual: 'Manual',
    mcp: 'MCP',
  };

  const MEMORY_PROFILE_TTL_MS = 60_000;

  let memoryFeatureEnabled = false;
  let memoryUserPaused = false;
  let currentMemoryProfile = null;
  let memoryProfileFetchedAt = 0;
  let memoryLoadSeq = 0;

  function isMemoryProfileFresh() {
    return Boolean(currentMemoryProfile && (Date.now() - memoryProfileFetchedAt) < MEMORY_PROFILE_TTL_MS);
  }

  function invalidateMemoryProfileCache() {
    memoryProfileFetchedAt = 0;
  }

  let memoryChannel = null;
  try {
    if (typeof BroadcastChannel === 'function') {
      memoryChannel = new BroadcastChannel('joule-memory');
      memoryChannel.addEventListener('message', (e) => {
        if (e && e.data && e.data.type === 'memory-changed') {
          invalidateMemoryProfileCache();
          if (memoryEl && !memoryEl.hidden) {
            loadMemoryProfile({ force: true });
          } else if (memoryFeatureEnabled) {
            refreshMemoryPausedState({ force: true });
          }
        }
      });
    }
  } catch { /* BroadcastChannel unavailable */ }

  function broadcastMemoryChanged() {
    invalidateMemoryProfileCache();
    if (!memoryChannel) return;
    try {
      memoryChannel.postMessage({ type: 'memory-changed' });
    } catch { /* ignore */ }
  }

  function updateMemoryPausedIndicator(memoryEnabled) {
    memoryUserPaused = memoryEnabled === false;
    if (memoryHeaderBtn) {
      if (memoryUserPaused) {
        memoryHeaderBtn.dataset.memoryPaused = 'true';
        memoryHeaderBtn.setAttribute('aria-label', 'Joule Memory (Paused)');
        memoryHeaderBtn.setAttribute('title', 'Joule Memory (Paused)');
      } else {
        delete memoryHeaderBtn.dataset.memoryPaused;
        memoryHeaderBtn.setAttribute('aria-label', 'Joule Memory');
        memoryHeaderBtn.setAttribute('title', 'Joule Memory');
      }
    }
    if (memoryOverflowBtn) {
      memoryOverflowBtn.textContent = memoryUserPaused ? 'Joule Memory (Paused)' : 'Joule Memory';
    }
  }

  async function refreshMemoryPausedState(opts) {
    if (!memoryFeatureEnabled) return;
    const force = Boolean(opts && opts.force);
    if (!force && isMemoryProfileFresh()) {
      updateMemoryPausedIndicator(currentMemoryProfile.memoryEnabled !== false);
      return;
    }
    try {
      const r = await fetch('/api/getDeveloperMemoryProfile()', { credentials: 'include' });
      if (!r.ok) return;
      const data = await r.json();
      if (data && typeof data === 'object') {
        currentMemoryProfile = data;
        memoryProfileFetchedAt = Date.now();
        if (typeof data.memoryEnabled === 'boolean') {
          updateMemoryPausedIndicator(data.memoryEnabled);
        }
      }
    } catch { /* fail-open */ }
  }

  function truncateMemoryText(text, maxLen = 48) {
    const s = String(text || '').trim();
    if (s.length <= maxLen) return s;
    return s.slice(0, maxLen - 1).trimEnd() + '…';
  }

  function formatMemoryDate(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const now = new Date();
      const opts = d.getFullYear() === now.getFullYear()
        ? { month: 'short', day: 'numeric' }
        : { month: 'short', day: 'numeric', year: 'numeric' };
      return d.toLocaleDateString('en-US', opts);
    } catch { return ''; }
  }

  function resolveUndoErrorLabel(res, data) {
    const code = data && (data.reasonCode || data.status);
    if ((res && res.status === 404) || code === 'undo_expired' || code === 'not_found') {
      return 'Undo expired';
    }
    if (code === 'revision_conflict' || code === 'duplicate_conflict') {
      return 'Already changed';
    }
    return "Couldn't undo";
  }

  function renderMemoryEventPill(events, beforeEl) {
    if (!Array.isArray(events) || events.length === 0) return null;
    const pill = document.createElement('div');
    pill.className = 'joule-memory-pill';
    pill.setAttribute('role', 'status');

    const icon = document.createElement('span');
    icon.className = 'joule-memory-pill__icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '✦';
    pill.appendChild(icon);

    const textEl = document.createElement('span');
    textEl.className = 'joule-memory-pill__text';
    if (events.length === 1) {
      const ev = events[0] || {};
      const verb = ev.action === 'created' ? 'Memory saved'
                 : ev.action === 'deleted' ? 'Memory forgotten'
                 : 'Memory updated';
      const content = typeof ev.content === 'string' ? ev.content.trim() : '';
      textEl.textContent = content ? `${verb} · "${truncateMemoryText(content)}"` : verb;
      if (content) textEl.title = content;
    } else {
      textEl.textContent = `Updated ${events.length} memories`;
      const summary = events.map(e => (e && e.content ? String(e.content).trim() : '')).filter(Boolean).join(' • ');
      if (summary) textEl.title = summary;
    }
    pill.appendChild(textEl);

    const actions = document.createElement('span');
    actions.className = 'joule-memory-pill__actions';

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'joule-memory-pill__btn joule-memory-pill__undo';
    undoBtn.dataset.action = 'memory-undo';
    undoBtn.textContent = 'Undo';
    undoBtn.addEventListener('click', async () => {
      undoBtn.disabled = true;
      undoBtn.textContent = 'Undoing…';
      let anyUndone = false;
      let firstErrorLabel = null;
      let firstErrorDetail = '';
      for (let i = events.length - 1; i >= 0; i--) {
        const ev = events[i];
        if (!ev || !ev.memoryId) {
          if (!firstErrorLabel) firstErrorLabel = "Couldn't undo";
          continue;
        }
        try {
          const res = await csrfFetch('/api/undoDeveloperMemory', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              memoryId: ev.memoryId,
              expectedRevision: ev.revision,
            }),
          });
          let data = null;
          try { data = await res.json(); } catch { /* ignore non-JSON */ }
          if (res.ok && data && data.undone === true) {
            anyUndone = true;
          } else if (!firstErrorLabel) {
            firstErrorLabel = resolveUndoErrorLabel(res, data);
            firstErrorDetail = (data && data.userMessage) || '';
          }
        } catch {
          if (!firstErrorLabel) firstErrorLabel = "Couldn't undo";
        }
      }

      if (!firstErrorLabel) {
        pill.classList.add('joule-memory-pill--undone');
        textEl.textContent = 'Undone';
        undoBtn.remove();
        broadcastMemoryChanged();
        if (memoryEl && !memoryEl.hidden) loadMemoryProfile();
      } else {
        if (anyUndone) {
          broadcastMemoryChanged();
          if (memoryEl && !memoryEl.hidden) loadMemoryProfile();
        }
        pill.classList.add('joule-memory-pill--error');
        const statusEl = document.createElement('span');
        statusEl.className = 'joule-memory-pill__status joule-memory-pill__status--error';
        statusEl.setAttribute('role', 'status');
        statusEl.textContent = firstErrorLabel;
        if (firstErrorDetail) statusEl.title = firstErrorDetail;
        undoBtn.replaceWith(statusEl);
      }
    });
    actions.appendChild(undoBtn);

    const manageBtn = document.createElement('button');
    manageBtn.type = 'button';
    manageBtn.className = 'joule-memory-pill__btn joule-memory-pill__manage';
    manageBtn.dataset.action = 'memory-manage';
    manageBtn.textContent = 'Manage';
    manageBtn.addEventListener('click', () => {
      showMemoryDrawer();
    });
    actions.appendChild(manageBtn);

    pill.appendChild(actions);

    if (beforeEl && beforeEl.parentNode === transcript) {
      transcript.insertBefore(pill, beforeEl);
    } else {
      transcript.appendChild(pill);
    }
    scrollToBottom(body);
    return pill;
  }

  function renderMemoryBlockedPill(items, beforeEl) {
    if (!Array.isArray(items) || items.length === 0) return null;
    const fallbackMsg = 'Not saved to Joule Memory — content could not be stored safely.';
    const uniqueMsgs = [];
    for (const item of items) {
      const m = (item && typeof item.message === 'string' && item.message.trim())
        ? item.message.trim()
        : fallbackMsg;
      if (!uniqueMsgs.includes(m)) uniqueMsgs.push(m);
    }

    const pill = document.createElement('div');
    pill.className = 'joule-memory-pill joule-memory-pill--blocked';
    pill.setAttribute('role', 'status');

    const icon = document.createElement('span');
    icon.className = 'joule-memory-pill__icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '⚠';
    pill.appendChild(icon);

    const textEl = document.createElement('span');
    textEl.className = 'joule-memory-pill__text';
    if (items.length === 1) {
      textEl.textContent = uniqueMsgs[0];
    } else if (uniqueMsgs.length === 1) {
      textEl.textContent = `Not saved (${items.length}): ${uniqueMsgs[0]}`;
    } else {
      const summary = document.createElement('span');
      summary.textContent = `Not saved (${items.length}):`;
      textEl.appendChild(summary);
      const ul = document.createElement('ul');
      ul.className = 'joule-memory-pill__list';
      for (const m of uniqueMsgs) {
        const li = document.createElement('li');
        li.textContent = m;
        ul.appendChild(li);
      }
      textEl.appendChild(ul);
    }
    pill.appendChild(textEl);

    if (beforeEl && beforeEl.parentNode === transcript) {
      transcript.insertBefore(pill, beforeEl);
    } else {
      transcript.appendChild(pill);
    }
    scrollToBottom(body);
    return pill;
  }

  // Memory Manager Drawer DOM references
  const memoryBackBtn = memoryEl && memoryEl.querySelector('[data-action="memory-back"]');
  const memoryCounterEl = memoryEl && memoryEl.querySelector('[data-memory-counter]');
  const memoryAlertEl = memoryEl && memoryEl.querySelector('[data-memory-alert]');
  const memoryEnabledToggle = memoryEl && memoryEl.querySelector('[data-memory-toggle="enabled"]');
  const autoCaptureToggle = memoryEl && memoryEl.querySelector('[data-memory-toggle="auto-capture"]');
  const memoryHelperEl = memoryEl && memoryEl.querySelector('[data-memory-helper]');
  const memoryAddForm = memoryEl && memoryEl.querySelector('[data-memory-add-form]');
  const memoryAddCategory = memoryAddForm && memoryAddForm.querySelector('select[name="category"]');
  const memoryAddInput = memoryAddForm && memoryAddForm.querySelector('input[name="content"]');
  const memoryAddBtn = memoryAddForm && memoryAddForm.querySelector('button[type="submit"]');
  const memoryListEl = memoryEl && memoryEl.querySelector('[data-memory-list]');
  const memoryExportBtns = memoryEl ? Array.from(memoryEl.querySelectorAll('[data-memory-export]')) : [];
  const memoryClearStartBtn = memoryEl && memoryEl.querySelector('[data-memory-clear="start"]');
  const memoryClearConfirmWrap = memoryEl && memoryEl.querySelector('[data-memory-clear-confirm]');
  const memoryClearConfirmBtn = memoryEl && memoryEl.querySelector('[data-memory-clear="confirm"]');
  const memoryClearCancelBtn = memoryEl && memoryEl.querySelector('[data-memory-clear="cancel"]');

  function clearMemoryAlert() {
    if (!memoryAlertEl) return;
    memoryAlertEl.hidden = true;
    memoryAlertEl.textContent = '';
    memoryAlertEl.classList.remove('joule-memory__alert--error', 'joule-memory__alert--info');
  }

  function showMemoryAlert(message, kind = 'error') {
    if (!memoryAlertEl) return;
    memoryAlertEl.textContent = message;
    memoryAlertEl.classList.remove('joule-memory__alert--error', 'joule-memory__alert--info');
    memoryAlertEl.classList.add(kind === 'info' ? 'joule-memory__alert--info' : 'joule-memory__alert--error');
    memoryAlertEl.hidden = false;
  }

  function setClearConfirmVisible(visible) {
    if (!memoryClearStartBtn || !memoryClearConfirmWrap) return;
    memoryClearStartBtn.hidden = visible;
    memoryClearConfirmWrap.hidden = !visible;
  }

  function updateMemorySettingsUI(profile) {
    if (!profile) return;
    const enabled = profile.memoryEnabled !== false;
    const autoCap = Boolean(profile.autoCaptureEnabled);
    const implicitAvail = profile.implicitCaptureAvailable !== false;

    updateMemoryPausedIndicator(enabled);

    if (memoryEnabledToggle) memoryEnabledToggle.checked = enabled;
    if (autoCaptureToggle) {
      autoCaptureToggle.checked = autoCap;
      autoCaptureToggle.disabled = !enabled || !implicitAvail;
    }
    if (memoryHelperEl) {
      if (!implicitAvail) {
        memoryHelperEl.textContent = 'Auto-save from chat is currently unavailable. Explicit "Remember..." commands always work when Joule Memory is enabled.';
      } else if (!enabled) {
        memoryHelperEl.textContent = 'Joule Memory is paused. Enable it above to use memories and explicit "Remember..." commands.';
      } else {
        memoryHelperEl.textContent = 'Explicit "Remember..." commands always work when Joule Memory is enabled.';
      }
    }
  }

  function buildCategorySelect(selectedValue) {
    const sel = document.createElement('select');
    sel.className = 'joule-memory__select';
    sel.name = 'category';
    sel.setAttribute('aria-label', 'Memory category');
    for (const cat of MEMORY_CATEGORIES) {
      const opt = document.createElement('option');
      opt.value = cat.key;
      opt.textContent = cat.label;
      if (cat.key === selectedValue) opt.selected = true;
      sel.appendChild(opt);
    }
    return sel;
  }

  function renderMemoryItemView(li, item) {
    const contentP = document.createElement('p');
    contentP.className = 'joule-memory__content';
    contentP.textContent = item.content || '';

    const meta = document.createElement('div');
    meta.className = 'joule-memory__meta';

    const srcKey = typeof item.source === 'string' ? item.source : 'manual';
    const srcSpan = document.createElement('span');
    srcSpan.className = `joule-memory__source joule-memory__source--${srcKey.replace(/[^a-z0-9_-]/gi, '')}`;
    srcSpan.textContent = MEMORY_SOURCE_LABELS[srcKey] || 'Manual';
    meta.appendChild(srcSpan);

    const dateStr = formatMemoryDate(item.modifiedAt || item.createdAt);
    if (dateStr) {
      const dateSpan = document.createElement('span');
      dateSpan.className = 'joule-memory__date';
      dateSpan.textContent = dateStr;
      meta.appendChild(dateSpan);
    }

    if (typeof item.conceptSlug === 'string' && SAFE_SLUG_RE.test(item.conceptSlug)) {
      const link = document.createElement('a');
      link.className = 'joule-memory__concept';
      link.href = `/concepts/${item.conceptSlug}/`;
      link.textContent = item.conceptName || item.conceptSlug;
      meta.appendChild(link);
    }

    const actions = document.createElement('div');
    actions.className = 'joule-memory__row-actions';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'joule-memory__row-btn';
    editBtn.dataset.memoryAction = 'edit';
    editBtn.textContent = 'Edit';
    editBtn.addEventListener('click', () => {
      renderMemoryItemEdit(li, item);
    });
    actions.appendChild(editBtn);

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'joule-memory__row-btn joule-memory__row-btn--danger';
    deleteBtn.dataset.memoryAction = 'delete';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', async () => {
      deleteBtn.disabled = true;
      editBtn.disabled = true;
      clearMemoryAlert();
      try {
        const res = await csrfFetch('/api/deleteDeveloperMemory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ memoryId: item.ID, hard: true }),
        });
        if (!res.ok) {
          showMemoryAlert(res.status === 503 ? 'Joule Memory is currently unavailable.' : 'Could not delete memory.', 'error');
          deleteBtn.disabled = false;
          editBtn.disabled = false;
          return;
        }
        broadcastMemoryChanged();
        await loadMemoryProfile();
      } catch {
        showMemoryAlert('Could not delete memory. Please try again.', 'error');
        deleteBtn.disabled = false;
        editBtn.disabled = false;
      }
    });
    actions.appendChild(deleteBtn);

    const bottomRow = document.createElement('div');
    bottomRow.className = 'joule-memory__item-footer';
    bottomRow.appendChild(meta);
    bottomRow.appendChild(actions);

    li.replaceChildren(contentP, bottomRow);
  }

  function renderMemoryItemEdit(li, item) {
    const editForm = document.createElement('form');
    editForm.className = 'joule-memory__edit-form';
    editForm.setAttribute('autocomplete', 'off');

    const catSelect = buildCategorySelect(item.category);
    const editInput = document.createElement('input');
    editInput.type = 'text';
    editInput.name = 'content';
    editInput.className = 'joule-memory__input';
    editInput.maxLength = 240;
    editInput.value = item.content || '';
    editInput.setAttribute('aria-label', 'Edit memory fact');

    const btnRow = document.createElement('div');
    btnRow.className = 'joule-memory__edit-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'joule-memory__row-btn joule-memory__row-btn--primary';
    saveBtn.dataset.memoryAction = 'save';
    saveBtn.textContent = 'Save';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'joule-memory__row-btn';
    cancelBtn.dataset.memoryAction = 'cancel';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => {
      clearMemoryAlert();
      renderMemoryItemView(li, item);
      const editBtn = li.querySelector('[data-memory-action="edit"]');
      if (editBtn) editBtn.focus();
    });

    btnRow.appendChild(saveBtn);
    btnRow.appendChild(cancelBtn);

    editForm.appendChild(catSelect);
    editForm.appendChild(editInput);
    editForm.appendChild(btnRow);

    editForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const nextContent = editInput.value.trim();
      if (!nextContent) { editInput.focus(); return; }
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      clearMemoryAlert();
      try {
        const res = await csrfFetch('/api/updateDeveloperMemory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            memoryId: item.ID,
            category: catSelect.value,
            content: nextContent,
          }),
        });
        let data = null;
        try { data = await res.json(); } catch { /* ignore */ }
        if (!res.ok) {
          const msg = (data && data.error && data.error.message)
            || (res.status === 503 ? 'Joule Memory is currently unavailable.' : 'Could not update memory.');
          showMemoryAlert(msg, 'error');
          saveBtn.disabled = false;
          cancelBtn.disabled = false;
          return;
        }
        if (data && (data.status === 'blocked' || data.status === 'limit_reached')) {
          showMemoryAlert(data.userMessage || 'Could not update memory.', 'error');
          saveBtn.disabled = false;
          cancelBtn.disabled = false;
          return;
        }
        if (data && data.status === 'skipped') {
          showMemoryAlert(data.userMessage || 'Already saved in your memories.', 'info');
          renderMemoryItemView(li, item);
          return;
        }
        broadcastMemoryChanged();
        await loadMemoryProfile();
      } catch {
        showMemoryAlert('Could not update memory. Please try again.', 'error');
        saveBtn.disabled = false;
        cancelBtn.disabled = false;
      }
    });

    li.replaceChildren(editForm);
    editInput.focus();
  }

  function renderMemoryList(items) {
    if (!memoryListEl) return;
    const list = Array.isArray(items) ? items : [];
    if (list.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'joule-memory__empty';
      empty.textContent = 'No memories saved yet. Ask Joule to remember your tech stack, tools, or preferences—or add one above.';
      memoryListEl.replaceChildren(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const cat of MEMORY_CATEGORIES) {
      const groupItems = list.filter(it => it && it.category === cat.key);
      if (groupItems.length === 0) continue;

      const group = document.createElement('div');
      group.className = 'joule-memory__group';
      group.dataset.memoryCategory = cat.key;

      const heading = document.createElement('h4');
      heading.className = 'joule-memory__group-title';
      heading.textContent = `${cat.label} (${groupItems.length})`;
      group.appendChild(heading);

      const ul = document.createElement('ul');
      ul.className = 'joule-memory__items';
      for (const item of groupItems) {
        const li = document.createElement('li');
        li.className = 'joule-memory__item';
        if (item.ID) li.dataset.memoryId = item.ID;
        renderMemoryItemView(li, item);
        ul.appendChild(li);
      }
      group.appendChild(ul);
      frag.appendChild(group);
    }
    memoryListEl.replaceChildren(frag);
  }

  function renderMemoryLoadErrorState(message, allowRetry = true) {
    if (currentMemoryProfile || !memoryListEl) return;
    const wrap = document.createElement('div');
    wrap.className = 'joule-memory__empty';
    const p = document.createElement('p');
    p.className = 'joule-memory__empty-text';
    p.textContent = message;
    wrap.appendChild(p);
    if (allowRetry) {
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'joule-memory__row-btn joule-memory__retry-btn';
      retryBtn.dataset.memoryAction = 'retry';
      retryBtn.textContent = 'Retry';
      retryBtn.addEventListener('click', () => {
        clearMemoryAlert();
        loadMemoryProfile({ force: true });
      });
      wrap.appendChild(retryBtn);
    }
    memoryListEl.replaceChildren(wrap);
  }

  function applyMemoryProfile(data) {
    currentMemoryProfile = data;
    const items = Array.isArray(data.items) ? data.items : [];
    const count = typeof data.count === 'number' ? data.count : items.length;
    const maxMemories = typeof data.maxMemories === 'number' && data.maxMemories > 0 ? data.maxMemories : 100;

    if (memoryCounterEl) {
      memoryCounterEl.textContent = `${count} / ${maxMemories}`;
      memoryCounterEl.hidden = false;
      memoryCounterEl.classList.toggle('joule-memory__counter--warn', count >= Math.ceil(maxMemories * 0.9));
    }
    if (memoryClearStartBtn) {
      memoryClearStartBtn.disabled = count === 0;
    }

    updateMemorySettingsUI(data);
    renderMemoryList(items);
  }

  async function loadMemoryProfile(opts) {
    if (!memoryEl) return;
    const force = Boolean(opts && opts.force);
    if (!force && isMemoryProfileFresh()) {
      applyMemoryProfile(currentMemoryProfile);
      return;
    }
    const seq = ++memoryLoadSeq;
    if (!currentMemoryProfile && memoryListEl) {
      const loading = document.createElement('p');
      loading.className = 'joule-memory__empty';
      loading.textContent = 'Loading memories…';
      memoryListEl.replaceChildren(loading);
    }
    try {
      const res = await fetch('/api/getDeveloperMemoryProfile()', { credentials: 'include' });
      if (seq !== memoryLoadSeq) return;
      if (res.status === 401) {
        const msg = 'Please sign in to manage Joule Memory.';
        showMemoryAlert(msg, 'error');
        renderMemoryLoadErrorState(msg, false);
        return;
      }
      if (!res.ok) {
        const msg = res.status === 503
          ? 'Joule Memory is currently unavailable.'
          : 'Could not load Joule Memory. Please try again.';
        showMemoryAlert(msg, 'error');
        renderMemoryLoadErrorState(msg, true);
        return;
      }
      const data = await res.json();
      if (seq !== memoryLoadSeq) return;
      memoryProfileFetchedAt = Date.now();
      applyMemoryProfile(data);
    } catch {
      if (seq !== memoryLoadSeq) return;
      const msg = 'Could not load Joule Memory. Please try again.';
      showMemoryAlert(msg, 'error');
      renderMemoryLoadErrorState(msg, true);
    }
  }

  function showMemoryDrawer() {
    if (!memoryEl) return;
    hero.hidden = true;
    chat.hidden = true;
    body.hidden = true;
    if (aiNoticeEl) aiNoticeEl.hidden = true;
    if (footerEl) footerEl.hidden = true;
    memoryEl.hidden = false;
    setClearConfirmVisible(false);
    clearMemoryAlert();
    if (memoryBackBtn) memoryBackBtn.focus();
    loadMemoryProfile();
  }

  function hideMemoryDrawer() {
    if (!memoryEl) return;
    memoryEl.hidden = true;
    setClearConfirmVisible(false);
    body.hidden = false;
    if (footerEl) footerEl.hidden = false;
    const hasHistory = (loadHistory() || []).length > 0;
    if (hasHistory) showChat(); else showHero();
    if (memoryHeaderBtn && !memoryHeaderBtn.hidden) memoryHeaderBtn.focus();
    else if (input) input.focus();
  }

  async function saveMemorySettings(changedToggle) {
    if (!memoryEnabledToggle || !autoCaptureToggle) return;
    const prevEnabled = currentMemoryProfile ? currentMemoryProfile.memoryEnabled !== false : true;
    const prevAuto = currentMemoryProfile ? Boolean(currentMemoryProfile.autoCaptureEnabled) : false;
    const nextEnabled = memoryEnabledToggle.checked;
    const nextAuto = autoCaptureToggle.checked;

    memoryEnabledToggle.disabled = true;
    autoCaptureToggle.disabled = true;
    clearMemoryAlert();
    try {
      const res = await csrfFetch('/api/setDeveloperMemorySettings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memoryEnabled: nextEnabled,
          autoCaptureEnabled: nextAuto,
        }),
      });
      if (!res.ok) {
        memoryEnabledToggle.checked = prevEnabled;
        autoCaptureToggle.checked = prevAuto;
        showMemoryAlert(res.status === 503 ? 'Joule Memory is currently unavailable.' : 'Could not update memory settings.', 'error');
      } else {
        const data = await res.json();
        const hasItems = Boolean(currentMemoryProfile && Array.isArray(currentMemoryProfile.items));
        currentMemoryProfile = {
          ...(currentMemoryProfile || {}),
          memoryEnabled: data.memoryEnabled !== false,
          autoCaptureEnabled: Boolean(data.autoCaptureEnabled),
        };
        broadcastMemoryChanged();
        if (hasItems) memoryProfileFetchedAt = Date.now();
      }
    } catch {
      if (changedToggle === 'enabled') memoryEnabledToggle.checked = prevEnabled;
      else autoCaptureToggle.checked = prevAuto;
      showMemoryAlert('Could not update memory settings. Please try again.', 'error');
    } finally {
      memoryEnabledToggle.disabled = false;
      updateMemorySettingsUI(currentMemoryProfile || {
        memoryEnabled: memoryEnabledToggle.checked,
        autoCaptureEnabled: autoCaptureToggle.checked,
        implicitCaptureAvailable: true,
      });
    }
  }

  if (memoryEnabledToggle) {
    memoryEnabledToggle.addEventListener('change', () => saveMemorySettings('enabled'));
  }
  if (autoCaptureToggle) {
    autoCaptureToggle.addEventListener('change', () => saveMemorySettings('auto-capture'));
  }

  if (memoryAddForm && memoryAddCategory && memoryAddInput && memoryAddBtn) {
    memoryAddForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const content = memoryAddInput.value.trim();
      if (!content) { memoryAddInput.focus(); return; }
      memoryAddBtn.disabled = true;
      clearMemoryAlert();
      try {
        const res = await csrfFetch('/api/addDeveloperMemory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            category: memoryAddCategory.value,
            content,
          }),
        });
        let data = null;
        try { data = await res.json(); } catch { /* ignore */ }
        if (!res.ok) {
          const msg = (data && data.error && data.error.message)
            || (res.status === 503 ? 'Joule Memory is currently unavailable.' : 'Could not save memory. Please try again.');
          showMemoryAlert(msg, 'error');
          return;
        }
        if (data && (data.status === 'blocked' || data.status === 'limit_reached')) {
          showMemoryAlert(data.userMessage || 'Could not save memory.', 'error');
          return;
        }
        if (data && data.status === 'skipped') {
          memoryAddInput.value = '';
          showMemoryAlert(data.userMessage || 'Already saved in your memories.', 'info');
          return;
        }
        memoryAddInput.value = '';
        broadcastMemoryChanged();
        await loadMemoryProfile();
      } catch {
        showMemoryAlert('Could not save memory. Please try again.', 'error');
      } finally {
        memoryAddBtn.disabled = false;
      }
    });
  }

  for (const btn of memoryExportBtns) {
    btn.addEventListener('click', async () => {
      const fmt = btn.dataset.memoryExport === 'markdown' ? 'markdown' : 'json';
      btn.disabled = true;
      clearMemoryAlert();
      try {
        const res = await fetch(`/api/exportDeveloperMemories(format='${fmt}')`, { credentials: 'include' });
        if (!res.ok) {
          showMemoryAlert('Could not export memories. Please try again.', 'error');
          return;
        }
        const data = await res.json();
        const blob = new Blob([data.content || ''], {
          type: data.mimeType || (fmt === 'markdown' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8'),
        });
        const url = URL.createObjectURL(blob);
        try {
          const a = document.createElement('a');
          a.href = url;
          a.download = data.filename || (fmt === 'markdown' ? 'joule-memory.md' : 'joule-memory.json');
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          a.remove();
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 0);
        }
      } catch {
        showMemoryAlert('Could not export memories. Please try again.', 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  if (memoryClearStartBtn && memoryClearConfirmBtn && memoryClearCancelBtn) {
    memoryClearStartBtn.addEventListener('click', () => {
      setClearConfirmVisible(true);
      memoryClearConfirmBtn.focus();
    });
    memoryClearCancelBtn.addEventListener('click', () => {
      setClearConfirmVisible(false);
      memoryClearStartBtn.focus();
    });
    memoryClearConfirmBtn.addEventListener('click', async () => {
      memoryClearConfirmBtn.disabled = true;
      memoryClearCancelBtn.disabled = true;
      clearMemoryAlert();
      try {
        const res = await csrfFetch('/api/clearAllDeveloperMemories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        if (!res.ok) {
          showMemoryAlert('Could not clear memories. Please try again.', 'error');
          return;
        }
        setClearConfirmVisible(false);
        broadcastMemoryChanged();
        await loadMemoryProfile();
      } catch {
        showMemoryAlert('Could not clear memories. Please try again.', 'error');
      } finally {
        memoryClearConfirmBtn.disabled = false;
        memoryClearCancelBtn.disabled = false;
      }
    });
  }

  if (memoryBackBtn) {
    memoryBackBtn.addEventListener('click', hideMemoryDrawer);
  }
  if (memoryHeaderBtn) {
    memoryHeaderBtn.addEventListener('click', () => {
      if (memoryEl && !memoryEl.hidden) hideMemoryDrawer();
      else showMemoryDrawer();
    });
  }
  if (memoryEl) {
    memoryEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || memoryEl.hidden) return;
      const activeEditForm = memoryEl.querySelector('.joule-memory__edit-form');
      if (activeEditForm) {
        const cancelBtn = activeEditForm.querySelector('[data-memory-action="cancel"]');
        if (cancelBtn) {
          e.preventDefault();
          e.stopPropagation();
          cancelBtn.click();
          return;
        }
      }
      e.preventDefault();
      e.stopPropagation();
      hideMemoryDrawer();
    });
  }

  let activeSendId = 0;

  function getCachedConfig() {
    try {
      const raw = sessionStorage.getItem(CONFIG_KEY);
      if (!raw) return null;
      const { ts, value } = JSON.parse(raw);
      if (Date.now() - ts > CONFIG_TTL_MS) return null;
      return value;
    } catch { return null; }
  }

  async function loadConfig() {
    const cached = getCachedConfig();
    if (cached) return cached;
    try {
      const r = await fetch('/api/ChatConfig', { credentials: 'include' });
      if (!r.ok) return { enabled: false };
      const cfg = await r.json();
      sessionStorage.setItem(CONFIG_KEY, JSON.stringify({ ts: Date.now(), value: cfg }));
      return cfg;
    } catch { return { enabled: false }; }
  }

  function loadHistory() {
    try { return JSON.parse(sessionStorage.getItem(HISTORY_KEY)) || []; } catch { return []; }
  }
  function saveHistory(messages) {
    sessionStorage.setItem(HISTORY_KEY, JSON.stringify(messages));
  }

  function appendMessage(role, content, opts = {}) {
    const div = document.createElement('div');
    div.className = `joule-msg joule-msg--${role}`;
    if (role === 'assistant') window.__jouleRender.setMarkdown(div, content);
    else div.textContent = content;
    if (opts.id) div.dataset.id = opts.id;
    transcript.appendChild(div);
    scrollToBottom(body, true);
    return div;
  }

  function renderGreeting(firstName) {
    const fallback = heroGreeting.dataset.defaultGreeting || 'Hello, How can I help you?';
    heroGreeting.textContent = firstName ? `Hello ${firstName}, How can I help you?` : fallback;
  }

  function renderTranscript(messages) {
    transcript.replaceChildren();
    for (const m of messages) appendMessage(m.role, m.content);
  }

  function readPageContext() {
    const html = document.documentElement;
    if (html.dataset.pageKind === 'admin') {
      return {
        kind: 'admin',
        tool: html.dataset.adminTool || null,
        toolTitle: html.dataset.adminToolTitle || null,
        entity: html.dataset.adminEntityId ? {
          id: html.dataset.adminEntityId,
          type: html.dataset.adminEntityType || null,
          title: html.dataset.adminEntityTitle || null,
          slug: html.dataset.adminEntitySlug || null,
        } : null,
      };
    }

    if (html.dataset.pageKind === 'advocates') {
      // The advocates Vue island (hugo-apps/src/advocates/App.vue) stashes
      // the loaded roster on window.__JOULE_ADVOCATES after /api/advocates
      // resolves. We pass it through verbatim so the backend's advocatesLayer
      // can format it into the system prompt.
      return {
        kind: 'advocates',
        advocates: Array.isArray(window.__JOULE_ADVOCATES) ? window.__JOULE_ADVOCATES : [],
      };
    }

    const ctx = {
      kind: html.dataset.pageKind || 'generic',
      slug: html.dataset.pageSlug || undefined,
      title: html.dataset.pageTitle || undefined,
      tags: (html.dataset.pageTags || '').split(',').map(s => s.trim()).filter(Boolean),
      stepCount: html.dataset.pageStepCount ? Number(html.dataset.pageStepCount) : undefined
    };
    if (ctx.kind === 'search') {
      const params = new URLSearchParams(location.search);
      ctx.query = params.get('q') || undefined;
      ctx.filters = Array.from(document.querySelectorAll('input[name="facet"]:checked')).map(el => el.value);
    }
    if (ctx.kind === 'tutorial') {
      const expanded = Array.from(document.querySelectorAll('.tutorial-step .step-body:not([hidden])'));
      if (expanded.length) {
        const firstStep = expanded[0].closest('.tutorial-step');
        const stepNum = Number(firstStep?.dataset.step);
        if (Number.isFinite(stepNum)) ctx.currentStep = stepNum;
        const titles = [];
        const textParts = [];
        let remaining = 4000;
        for (const body of expanded) {
          const stepEl = body.closest('.tutorial-step');
          const num = stepEl?.dataset.step;
          const heading = stepEl?.querySelector('.step-header-text')?.textContent?.trim();
          if (num && heading) titles.push(`Step ${num}: ${heading}`);
          if (remaining > 0) {
            const t = (body.textContent || '').replace(/\s+/g, ' ').trim();
            const slice = t.slice(0, remaining);
            if (slice) textParts.push(`[Step ${num}] ${slice}`);
            remaining -= slice.length;
          }
        }
        if (titles.length) ctx.expandedSteps = titles;
        if (textParts.length) ctx.currentStepText = textParts.join('\n\n');
      }
      // [#172 PR 4] Attach branchContext for the current step so the chat
      // orchestrator's tutorialLayer can append BRANCHING_GUIDANCE.
      if (ctx.currentStep && typeof window.opGetCurrentStepBranchContext === 'function') {
        const bc = window.opGetCurrentStepBranchContext(ctx.currentStep);
        if (bc) ctx.branchContext = bc;
      }
    }
    // [#172 PR 4] Attach altGroupsCount for collectionLayer to append BRANCHING_GUIDANCE.
    if (ctx.kind === 'mission' || ctx.kind === 'group') {
      const n = Number(html.dataset.altgroupsCount || '0');
      if (n > 0) ctx.altGroupsCount = n;
    }
    return ctx;
  }

  function readUser() {
    try { return JSON.parse(document.documentElement.dataset.user || 'null'); } catch { return null; }
  }

  function loadStarters() {
    try {
      const el = document.getElementById('joule-starters');
      return el ? JSON.parse(el.textContent) : {};
    } catch { return {}; }
  }

  function substituteStarter(text, vars) {
    let out = text;
    if (!vars || !vars.heading) {
      out = out.replace(/:\s*\{heading\}/g, '');
    }
    out = out.replace(/\{n\}/g, vars && vars.n != null ? String(vars.n) : '');
    out = out.replace(/\{heading\}/g, vars && vars.heading ? String(vars.heading) : '');

    // [#172 PR 4] Branch label substitutions. Lookup via tutorial-data JSON.
    if (vars && vars.branchContext) {
      const labels = lookupBranchLabels(vars.branchContext);
      out = out.replace(/\{currentLabel\}/g, labels.currentLabel || '');
      out = out.replace(/\{recommendedLabel\}/g, labels.recommendedLabel || '');
      out = out.replace(/\{branchLabel\}/g, labels.recommendedLabel || labels.currentLabel || '');
    } else {
      out = out.replace(/\{currentLabel\}|\{recommendedLabel\}|\{branchLabel\}/g, '');
    }
    return out;
  }

  function lookupBranchLabels(branchContext) {
    try {
      const dataEl = document.getElementById('tutorial-data');
      if (!dataEl) return {};
      let steps = JSON.parse(dataEl.textContent || '[]');
      if (typeof steps === 'string') steps = JSON.parse(steps);
      for (const step of steps) {
        if (step.branchPointId !== branchContext.branchPointId) continue;
        const branches = step.branches || [];
        const current = branches.find(b => b.key === branchContext.currentBranch);
        const recommended = branches.find(b => b.key === branchContext.recommendedBranch);
        return {
          currentLabel: current ? current.label : null,
          recommendedLabel: recommended ? recommended.label : null,
        };
      }
    } catch { /* ignore */ }
    return {};
  }

  function renderStarters(starterCtx) {
    const starters = loadStarters();
    let list;
    if (starterCtx && starterCtx.kind) {
      list = starters[starterCtx.kind] || starters.generic || [];
    } else {
      const ctx = readPageContext();
      list = starters[ctx.kind] || starters.generic || [];
    }
    const wrap = panel.querySelector('.joule-panel__starters');
    if (!wrap) return;
    wrap.replaceChildren();
    const vars = starterCtx && starterCtx.vars;
    if (vars && vars.branchContext &&
        vars.branchContext.currentBranch === vars.branchContext.recommendedBranch) {
      list = list.filter(t => !(t.includes('{currentLabel}') && t.includes('{recommendedLabel}')));
    }
    for (const text of list.slice(0, 3)) {
      const finalText = vars ? substituteStarter(text, vars) : text;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'joule-panel__starter';
      btn.textContent = finalText;
      btn.addEventListener('click', () => { input.value = finalText; send(finalText); });
      wrap.appendChild(btn);
    }
  }

  function getCachedUser() {
    try {
      const raw = sessionStorage.getItem(USER_KEY);
      if (!raw) return null;
      const { ts, value } = JSON.parse(raw);
      if (Date.now() - ts > USER_TTL_MS) return null;
      return value;
    } catch { return null; }
  }

  async function fetchUser() {
    try {
      const r = await fetch('/auth/user', { credentials: 'include', redirect: 'follow' });
      if (r.redirected || !r.ok) { clearAuthCache(); return null; }
      const ct = r.headers.get('content-type') || '';
      if (!ct.includes('application/json')) { clearAuthCache(); return null; }
      const u = await r.json();
      if (!u.authenticated) { clearAuthCache(); return null; }
      const cached = { firstName: u.givenName, familyName: u.familyName, email: u.email, id: u.id };
      sessionStorage.setItem(USER_KEY, JSON.stringify({ ts: Date.now(), value: cached }));
      return cached;
    } catch { return null; }
  }

  function clearAuthCache() {
    try {
      sessionStorage.removeItem(USER_KEY);
      sessionStorage.removeItem(HISTORY_KEY);
    } catch {}
  }

  async function ensureAuth() {
    if (document.documentElement.dataset.authenticated === 'true') {
      const fromHeader = readUser();
      if (fromHeader) return fromHeader;
    }
    const cached = getCachedUser();
    if (cached) return cached;
    return await fetchUser();
  }

  async function send(messageText) {
    showChat();
    const sendId = ++activeSendId;
    const isStale = () => sendId !== activeSendId;
    const messages = loadHistory();
    messages.push({ role: 'user', content: messageText });
    renderTranscript(messages);
    saveHistory(messages);

    const typingEl = document.createElement('div');
    typingEl.className = 'joule-typing';
    typingEl.setAttribute('role', 'status');
    typingEl.setAttribute('aria-label', 'Joule is thinking');
    for (let i = 0; i < 3; i++) typingEl.appendChild(document.createElement('span'));
    transcript.appendChild(typingEl);
    scrollToBottom(body, true);

    let assistantBubble = null;
    let assistantText = '';
    // When the LLM decides to call a tool mid-answer, its prose for that turn
    // ends without any trailing separator, and the FOLLOWING turn's deltas
    // begin with a new sentence (typically "Now let me fetch…"). The server
    // streams the two turns as one logical answer, so we accumulate both
    // into `assistantText` for a single rendered bubble. Without a
    // separator, markdown-it sees no `\n\n` between the two prose chunks and
    // renders them as one run-on paragraph — the exact symptom Tom reported
    // for the "Ask Joule for tutorial improvement suggestions" flow, where
    // several analytics/step-content tool calls stitch three turns of prose
    // into a single unreadable wall of text.
    //
    // Fix: after any tool-related SSE frame, mark that the next delta starts
    // a new turn. When that delta arrives, insert a paragraph break before
    // appending it — but only if the accumulated text doesn't already end
    // with one and the incoming delta doesn't already start with one.
    let needsTurnBreak = false;
    const toolChips = [];

    function ensureBubble() {
      if (assistantBubble) return assistantBubble;
      typingEl.remove();
      assistantBubble = appendMessage('assistant', '');
      return assistantBubble;
    }

    // Transient "Searching for X…" breadcrumbs emitted on tool frames should
    // disappear once the assistant's turn ends — leaving them wedged next to
    // the final answer clutters the transcript on every subsequent turn.
    function clearToolChips() {
      while (toolChips.length) toolChips.pop().remove();
    }

    let res;
    try {
      res = await csrfFetch('/chat/stream', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages, pageContext: readPageContext() })
      });
    } catch {
      const bubble = ensureBubble();
      bubble.textContent = 'Network error. Please try again.';
      bubble.classList.add('joule-msg--error');
      return;
    }

    if (res.status === 401) { typingEl.remove(); window.location.href = '/login?returnTo=' + encodeURIComponent(location.pathname); return; }
    if (res.status === 503) { const bubble = ensureBubble(); bubble.textContent = 'Joule is currently unavailable.'; bubble.classList.add('joule-msg--error'); return; }
    if (res.status === 429) { const bubble = ensureBubble(); bubble.textContent = "You've reached today's chat limit."; bubble.classList.add('joule-msg--error'); return; }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (isStale()) { clearToolChips(); return; }
      buf += decoder.decode(value, { stream: true });
      const events = buf.split('\n\n');
      buf = events.pop();
      for (const evt of events) {
        if (isStale()) { clearToolChips(); return; }
        const line = evt.split('\n').find(l => l.startsWith('data:'));
        if (!line) continue;
        try {
          const payload = JSON.parse(line.slice(5).trim());
          if (payload.type === 'delta') {
            if (needsTurnBreak && payload.content) {
              // Only insert if the accumulated text doesn't already end with a
              // paragraph break and the incoming delta doesn't already open
              // with one. Being permissive here avoids stacking `\n\n\n\n` if
              // the model happens to end a turn cleanly.
              const endsBlank = /\n\s*\n\s*$/.test(assistantText);
              const startsBlank = /^\s*\n/.test(payload.content);
              if (!endsBlank && !startsBlank) {
                assistantText += '\n\n';
              }
              needsTurnBreak = false;
            }
            assistantText += payload.content;
            window.__jouleRender.setMarkdown(ensureBubble(), assistantText);
            scrollToBottom(body);
          } else if (payload.type === 'tool') {
            typingEl.remove();
            needsTurnBreak = true;
            const chip = document.createElement('div');
            chip.className = 'joule-tool-chip';
            chip.textContent = `Searching for ${payload.args?.query || '…'}`;
            transcript.insertBefore(chip, assistantBubble);
            toolChips.push(chip);
          } else if (payload.type === 'tutorial-cards') {
            needsTurnBreak = true;
            if (Array.isArray(payload.items) && payload.items.length) {
              renderTutorialCards(payload.items);
            }
          } else if (payload.type === 'doc-citations') {
            needsTurnBreak = true;
            if (Array.isArray(payload.items) && payload.items.length) {
              renderDocCitations(payload.items);
            }
          } else if (payload.type === 'step-citations') {
            needsTurnBreak = true;
            if (Array.isArray(payload.items) && payload.items.length) {
              renderStepCitations(payload.items);
            }
          } else if (payload.type === 'external-content-cards') {
            needsTurnBreak = true;
            renderExternalContentCards(payload.items || []);
          } else if (payload.type === 'community-peers-cards') {
            needsTurnBreak = true;
            renderCommunityPeersCards(payload.items || [], payload.label);
          } else if (payload.type === 'analytics-result') {
            needsTurnBreak = true;
            renderAnalyticsTable(payload);
          } else if (payload.type === 'memory-event') {
            needsTurnBreak = true;
            if (Array.isArray(payload.events) && payload.events.length) {
              renderMemoryEventPill(payload.events, typingEl);
              broadcastMemoryChanged();
            }
          } else if (payload.type === 'memory-blocked') {
            needsTurnBreak = true;
            if (Array.isArray(payload.items) && payload.items.length) {
              renderMemoryBlockedPill(payload.items, typingEl);
            }
          } else if (payload.type === 'done') {
            typingEl.remove();
            clearToolChips();
            messages.push({ role: 'assistant', content: assistantText });
            saveHistory(messages);
          } else if (payload.type === 'error') {
            clearToolChips();
            const bubble = ensureBubble();
            bubble.textContent = payload.reason === 'content_filter'
              ? "I can't help with that. Try asking about SAP tutorials."
              : 'Something went wrong. Please try again.';
            bubble.classList.add('joule-msg--error');
          }
        } catch { /* drop malformed event */ }
      }
    }
    // Belt-and-suspenders: if the stream ended without a `done`/`error` frame
    // (server crash, dropped connection), sweep any orphan chips before we
    // return so the transcript is clean for the next turn.
    clearToolChips();
  }

  async function _openImpl(opts) {
    const user = await ensureAuth();
    if (!user) {
      const jouleParam = (opts && opts.openMemory) ? 'joule=memory' : 'joule=open';
      const returnTo = location.pathname + location.search + (location.search ? '&' : '?') + jouleParam;
      window.location.href = '/login?returnTo=' + encodeURIComponent(returnTo);
      return;
    }
    panel.hidden = false;
    if (opts && opts.openMemory && memoryFeatureEnabled) {
      showMemoryDrawer();
      return;
    }
    if (memoryFeatureEnabled) {
      refreshMemoryPausedState();
    }
    const messages = loadHistory();
    if (opts && typeof opts.autoSendText === 'string' && opts.autoSendText.length > 0) {
      // Skip hero/starters and send the seeded prompt immediately.
      send(opts.autoSendText);
      return;
    }
    if (messages.length) {
      showChat();
      renderTranscript(messages);
    } else {
      showHero();
      renderGreeting(user.firstName);
      renderStarters(opts && opts.starterContext);
    }
    // #946: prefill-without-send — drop text into the composer and focus per the
    // caller's hint. Runs AFTER the hero/chat swap so the input is actually
    // visible when focus() lands.
    if (opts && typeof opts.prefillText === 'string' && opts.prefillText.length > 0) {
      input.value = opts.prefillText;
      if (opts.prefillFocus === 'send') {
        const sendBtn = form.querySelector('.joule-panel__send');
        if (sendBtn) { sendBtn.focus(); return; }
      }
      input.focus();
      // Move caret to end so the user can keep typing or edit inline.
      const len = input.value.length;
      try { input.setSelectionRange(len, len); } catch { /* ignore */ }
      return;
    }
    input.focus();
  }
  function close() { panel.hidden = true; }

  if (trigger) { trigger.addEventListener('click', () => window.joule.open()); }
  closeBtn.addEventListener('click', close);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const msg = input.value.trim();
    if (!msg) return;
    input.value = '';
    send(msg);
  });

  const expandBtn = panel.querySelector('[data-action="expand"]');
  expandBtn.addEventListener('click', () => {
    const expanded = panel.dataset.expanded === 'true';
    panel.dataset.expanded = expanded ? 'false' : 'true';
    expandBtn.setAttribute('aria-label', expanded ? 'Expand' : 'Collapse');
  });

  const overflowBtn = panel.querySelector('[data-action="overflow"]');
  const overflowMenu = panel.querySelector('.joule-panel__overflow');

  overflowBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = !overflowMenu.hidden;
    overflowMenu.hidden = open;
    overflowBtn.setAttribute('aria-expanded', String(!open));
  });
  document.addEventListener('click', (e) => {
    if (!overflowMenu.hidden && !overflowMenu.contains(e.target) && e.target !== overflowBtn) {
      overflowMenu.hidden = true;
      overflowBtn.setAttribute('aria-expanded', 'false');
    }
  });

  overflowMenu.querySelector('[data-overflow="clear"]').addEventListener('click', () => {
    sessionStorage.removeItem(HISTORY_KEY);
    transcript.replaceChildren();
    showHero();
    overflowMenu.hidden = true;
    overflowBtn.setAttribute('aria-expanded', 'false');
  });

  function showAINotice() {
    hero.hidden = true;
    chat.hidden = true;
    body.hidden = true;
    if (memoryEl) memoryEl.hidden = true;
    aiNoticeEl.hidden = false;
    footerEl.hidden = true;
  }

  function hideAINotice() {
    aiNoticeEl.hidden = true;
    body.hidden = false;
    footerEl.hidden = false;
    const hasHistory = (loadHistory() || []).length > 0;
    if (hasHistory) showChat(); else showHero();
  }

  if (memoryOverflowBtn) {
    memoryOverflowBtn.addEventListener('click', () => {
      showMemoryDrawer();
      overflowMenu.hidden = true;
      overflowBtn.setAttribute('aria-expanded', 'false');
    });
  }

  overflowMenu.querySelector('[data-overflow="ai-notice"]').addEventListener('click', () => {
    showAINotice();
    overflowMenu.hidden = true;
    overflowBtn.setAttribute('aria-expanded', 'false');
  });

  panel.querySelector('[data-action="ai-notice-back"]').addEventListener('click', hideAINotice);

  loadConfig().then(cfg => {
    const stepFab = document.getElementById('joule-step-fab');
    // #1720 — the embed-mode action bar's Joule button mirrors the step FAB:
    // same enabled-gating, same step-context open. Removed when chat is off.
    const embedJouleBtn = document.getElementById('embed-joule-btn');
    const openJouleForCurrentStep = () => {
      const ctx = (typeof window.opGetCurrentStep === 'function')
        ? window.opGetCurrentStep()
        : { slug: '', n: 1, heading: '' };
      window.joule.openWithStepContext(ctx);
    };
    if (!cfg.enabled) {
      if (trigger) trigger.remove();
      if (stepFab) stepFab.remove();
      if (embedJouleBtn) embedJouleBtn.remove();
      document.querySelectorAll('.tut-ask').forEach(btn => btn.remove());
      return;
    }
    if (trigger) trigger.hidden = false;
    memoryFeatureEnabled = cfg.memoryEnabled === true;
    if (memoryHeaderBtn) memoryHeaderBtn.hidden = !memoryFeatureEnabled;
    if (memoryOverflowBtn) memoryOverflowBtn.hidden = !memoryFeatureEnabled;
    if (embedJouleBtn) {
      embedJouleBtn.hidden = false;
      embedJouleBtn.addEventListener('click', openJouleForCurrentStep);
    }
    if (stepFab) {
      stepFab.hidden = false;
      stepFab.addEventListener('click', openJouleForCurrentStep);
      // FAB / sticky prev-next-bar overlap (issues #102, #456) is now handled
      // entirely in CSS: `body:has(.tutorial-stepnav) .joule-step-fab` in
      // ui5-overrides.css lifts the FAB above the fixed .tutorial-stepnav bar
      // unconditionally. The previous IntersectionObserver lift was removed —
      // it observed the in-flow .tutorial-nav-bottom / .next-steps in the left
      // content column (which never overlap the right-aligned FAB) and never
      // accounted for the always-present fixed bar, so the overlap recurred
      // whenever the user was not scrolled to the very bottom of the page.
    }
    // Wire .tut-ask[data-prompt] buttons: reveal + attach delegated click listener
    // so pressing "Ask Joule" on a :ask directive opens Joule pre-loaded with the
    // step context and the directive's prompt string. Uses event delegation so
    // buttons that are dynamically inserted (e.g. via Hugo island hydration) are
    // also covered without a MutationObserver.
    document.querySelectorAll('.tut-ask[data-prompt]').forEach(btn => {
      btn.hidden = false;
    });
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('.tut-ask[data-prompt]');
      if (!btn) return;
      const ctx = (typeof window.opGetCurrentStep === 'function')
        ? window.opGetCurrentStep()
        : { slug: '', n: 1, heading: '' };
      window.joule.openWithStepContext({ ...ctx, prompt: btn.dataset.prompt });
    });
    if (cfg.bannerText) { banner.textContent = cfg.bannerText; banner.hidden = false; }

    // Auto-open after login redirect: _openImpl() appends ?joule=open to returnTo,
    // so when XSUAA bounces the user back here, we re-enter the panel.
    // Also: ?joule_prompt=<text> opens Joule with a pre-filled prompt (used by
    // /explore/about/ #751). _openImpl's existing opts.autoSendText path skips
    // the hero/starters and sends the prompt immediately.
    const params = new URLSearchParams(location.search);
    const jouleAction = params.get('joule');
    if (jouleAction === 'open' || jouleAction === 'memory') {
      const prefillPrompt = params.get('joule_prompt') || null;
      params.delete('joule');
      params.delete('joule_prompt');
      const cleaned = params.toString();
      history.replaceState(null, '', location.pathname + (cleaned ? '?' + cleaned : '') + location.hash);
      if (jouleAction === 'memory') {
        _openImpl({ openMemory: true });
      } else if (prefillPrompt) {
        _openImpl({ autoSendText: prefillPrompt });
      } else {
        _openImpl();
      }
    }

    window.joule._ready = true;
    if (window.joule._pendingOpen) {
      const pending = window.joule._pendingOpen;
      window.joule._pendingOpen = null;
      _openImpl(pending === true ? undefined : pending);
    }
  });
})();
