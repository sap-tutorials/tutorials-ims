// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const PANEL_HTML_PATH = path.resolve(import.meta.dirname, '../../../hugo/layouts/partials/joule-panel.html');
const JOULE_JS_PATH = path.resolve(import.meta.dirname, '../../../hugo/static/js/joule.js');

const RAW_PANEL_HTML = readFileSync(PANEL_HTML_PATH, 'utf8')
  .replace(/\{\{[\s\S]*?\}\}/g, '');
const JOULE_JS_SRC = readFileSync(JOULE_JS_PATH, 'utf8');

function flushMicrotasks(ticks = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i++) p = p.then(() => new Promise(r => setTimeout(r, 0)));
  return p;
}

function makeJsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    redirected: false,
    headers: new Headers({ 'content-type': 'application/json', ...extraHeaders }),
    async json() { return data; },
  };
}

interface MockChannelInstance {
  name: string;
  posted: unknown[];
  listeners: Array<(e: { data: unknown }) => void>;
  postMessage: (msg: unknown) => void;
  addEventListener: (type: string, fn: (e: { data: unknown }) => void) => void;
  dispatchIncoming: (data: unknown) => void;
}

interface MemoryItem {
  ID: string;
  category: string;
  content: string;
  source: string;
  revision: number;
  createdAt: string;
  modifiedAt?: string;
  conceptSlug?: string | null;
  conceptName?: string | null;
}

interface ProfileState {
  featureEnabled: boolean;
  implicitCaptureAvailable: boolean;
  memoryEnabled: boolean;
  autoCaptureEnabled: boolean;
  maxMemories: number;
  count: number;
  items: MemoryItem[];
}

describe('joule.js — in-panel Joule Memory Manager drawer (#3476 PR 3)', () => {
  let trackedDocListeners: Array<{ type: string; fn: EventListenerOrEventListenerObject }>;
  let origDocAddEventListener: typeof document.addEventListener;
  let channels: MockChannelInstance[];
  let origBroadcastChannel: unknown;

  beforeEach(() => {
    trackedDocListeners = [];
    origDocAddEventListener = document.addEventListener.bind(document);
    vi.spyOn(document, 'addEventListener').mockImplementation((type, fn, opts) => {
      trackedDocListeners.push({ type, fn });
      return origDocAddEventListener(type, fn, opts);
    });

    sessionStorage.clear();
    document.documentElement.dataset.authenticated = 'true';
    document.documentElement.dataset.user = JSON.stringify({ firstName: 'Grace', id: 'user-2' });
    document.body.innerHTML = `<button id="joule-trigger" hidden>Joule</button>${RAW_PANEL_HTML}`;
    (window as unknown as Record<string, unknown>).__jouleRender = {
      setMarkdown(el: HTMLElement, md: string) { el.textContent = md; },
    };

    channels = [];
    origBroadcastChannel = (globalThis as unknown as Record<string, unknown>).BroadcastChannel;
    class MockBroadcastChannel {
      name: string;
      posted: unknown[] = [];
      listeners: Array<(e: { data: unknown }) => void> = [];
      constructor(name: string) {
        this.name = name;
        channels.push(this);
      }
      postMessage(msg: unknown) {
        this.posted.push(msg);
      }
      addEventListener(type: string, fn: (e: { data: unknown }) => void) {
        if (type === 'message') this.listeners.push(fn);
      }
      dispatchIncoming(data: unknown) {
        for (const fn of this.listeners) fn({ data });
      }
    }
    (globalThis as unknown as Record<string, unknown>).BroadcastChannel = MockBroadcastChannel;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const { type, fn } of trackedDocListeners) {
      document.removeEventListener(type, fn);
    }
    (globalThis as unknown as Record<string, unknown>).BroadcastChannel = origBroadcastChannel;
    sessionStorage.clear();
  });

  function makeProfile(overrides: Partial<ProfileState> = {}): ProfileState {
    const items = overrides.items ?? [];
    return {
      featureEnabled: true,
      implicitCaptureAvailable: true,
      memoryEnabled: true,
      autoCaptureEnabled: false,
      maxMemories: 100,
      count: overrides.count ?? items.length,
      items,
      ...overrides,
    };
  }

  function bootJoule(fetchImpl: (url: string, init?: RequestInit) => Promise<unknown>) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchImpl as typeof fetch);
    // eslint-disable-next-line no-eval
    (0, eval)(JOULE_JS_SRC);
  }

  it('opens and closes drawer, prevents overlap with AI Notice, and supports queued window.joule.openMemory()', async () => {
    const profile = makeProfile();
    let resolveConfig!: (val: unknown) => void;
    const configPromise = new Promise(r => { resolveConfig = r; });

    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') return configPromise;
      if (url === '/api/getDeveloperMemoryProfile()') return makeJsonResponse(profile);
      return makeJsonResponse({});
    });

    // Call openMemory BEFORE config resolves (_ready === false)
    const api = (window as unknown as { joule: { openMemory: () => void } }).joule;
    api.openMemory();
    expect(document.getElementById('joule-panel')!.hidden).toBe(true);

    resolveConfig(makeJsonResponse({ enabled: true, memoryEnabled: true }));
    await flushMicrotasks();

    const panel = document.getElementById('joule-panel')!;
    const drawer = panel.querySelector<HTMLElement>('.joule-panel__memory')!;
    const aiNotice = panel.querySelector<HTMLElement>('.joule-panel__ai-notice')!;
    const hero = panel.querySelector<HTMLElement>('.joule-panel__hero')!;
    const chat = panel.querySelector<HTMLElement>('.joule-panel__chat')!;
    const footer = panel.querySelector<HTMLElement>('.joule-panel__footer')!;

    expect(panel.hidden).toBe(false);
    expect(drawer.hidden).toBe(false);
    expect(hero.hidden).toBe(true);
    expect(chat.hidden).toBe(true);
    expect(aiNotice.hidden).toBe(true);
    expect(footer.hidden).toBe(true);

    // Opening AI Notice hides Memory drawer so sub-views never overlap
    panel.querySelector<HTMLButtonElement>('[data-overflow="ai-notice"]')!.click();
    expect(aiNotice.hidden).toBe(false);
    expect(drawer.hidden).toBe(true);

    // Opening Memory via header button hides AI Notice
    panel.querySelector<HTMLButtonElement>('[data-action="memory"]')!.click();
    await flushMicrotasks();
    expect(drawer.hidden).toBe(false);
    expect(aiNotice.hidden).toBe(true);

    // Back button restores hero when there is no history
    panel.querySelector<HTMLButtonElement>('[data-action="memory-back"]')!.click();
    expect(drawer.hidden).toBe(true);
    expect(hero.hidden).toBe(false);
    expect(footer.hidden).toBe(false);

    // With history, Back restores chat
    sessionStorage.setItem('joule.history', JSON.stringify([{ role: 'user', content: 'hi' }]));
    panel.querySelector<HTMLButtonElement>('[data-overflow="memory"]')!.click();
    await flushMicrotasks();
    expect(drawer.hidden).toBe(false);
    panel.querySelector<HTMLButtonElement>('[data-action="memory-back"]')!.click();
    expect(drawer.hidden).toBe(true);
    expect(chat.hidden).toBe(false);
  });

  it('renders grouped categories, source badges, counter warning at >=90%, and enforces SAFE_SLUG_RE on /concepts/<slug>/', async () => {
    const profile = makeProfile({
      maxMemories: 10,
      count: 9,
      items: [
        {
          ID: 'm-1',
          category: 'tech_stack',
          content: 'Uses CAP with TypeScript',
          source: 'chat_explicit',
          revision: 1,
          createdAt: '2026-12-15T10:00:00Z',
          conceptSlug: 'cap',
          conceptName: 'SAP CAP',
        },
        {
          ID: 'm-2',
          category: 'environment_tooling',
          content: 'Prefers VS Code on macOS',
          source: 'chat_implicit',
          revision: 1,
          createdAt: '2026-12-15T10:00:00Z',
          conceptSlug: '../../evil-path',
          conceptName: 'Bad Slug',
        },
        {
          ID: 'm-3',
          category: 'response_preferences',
          content: 'Likes concise code-first answers',
          source: 'manual',
          revision: 1,
          createdAt: '2026-12-15T10:00:00Z',
          conceptSlug: 'javascript:alert(1)',
          conceptName: 'XSS',
        },
        {
          ID: 'm-4',
          category: 'learning_goals',
          content: 'Learning ABAP Cloud',
          source: 'mcp',
          revision: 1,
          createdAt: '2026-12-15T10:00:00Z',
          conceptSlug: null,
        },
      ],
    });

    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/api/getDeveloperMemoryProfile()') return makeJsonResponse(profile);
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { openMemory: () => void } }).joule.openMemory();
    await flushMicrotasks();

    const counter = document.querySelector<HTMLElement>('[data-memory-counter]')!;
    expect(counter.textContent).toBe('9 / 10');
    expect(counter.classList.contains('joule-memory__counter--warn')).toBe(true);

    const groups = Array.from(document.querySelectorAll<HTMLElement>('.joule-memory__group'));
    expect(groups.map(g => g.dataset.memoryCategory)).toEqual([
      'tech_stack',
      'environment_tooling',
      'response_preferences',
      'learning_goals',
    ]);

    const sources = Array.from(document.querySelectorAll('.joule-memory__source')).map(el => el.textContent);
    expect(sources).toEqual(['Chat', 'Auto', 'Manual', 'MCP']);

    // Only the valid SAFE_SLUG_RE concept link is rendered
    const conceptLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>('.joule-memory__concept'));
    expect(conceptLinks).toHaveLength(1);
    expect(conceptLinks[0].getAttribute('href')).toBe('/concepts/cap/');
    expect(conceptLinks[0].textContent).toBe('SAP CAP');

    // Profile link points to /me/#joule-memory
    const profileLink = document.querySelector<HTMLAnchorElement>('.joule-memory__profile-link')!;
    expect(profileLink.getAttribute('href')).toBe('/me/#joule-memory');
  });

  it('toggles master pause and disables auto-capture when paused or implicitCaptureAvailable is false', async () => {
    let state = makeProfile({ memoryEnabled: true, autoCaptureEnabled: true, implicitCaptureAvailable: true });
    const settingsCalls: Array<{ csrf: string | null; body: Record<string, unknown> }> = [];

    bootJoule(async (url, init) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/auth/user') return makeJsonResponse({ authenticated: true }, 200, { 'x-csrf-token': 'tok-set' });
      if (url === '/api/getDeveloperMemoryProfile()') return makeJsonResponse(state);
      if (url === '/api/setDeveloperMemorySettings' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        settingsCalls.push({ csrf: new Headers(init.headers).get('x-csrf-token'), body });
        state = { ...state, memoryEnabled: body.memoryEnabled, autoCaptureEnabled: body.autoCaptureEnabled };
        return makeJsonResponse({ memoryEnabled: state.memoryEnabled, autoCaptureEnabled: state.autoCaptureEnabled });
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { openMemory: () => void } }).joule.openMemory();
    await flushMicrotasks();

    const enabledToggle = document.querySelector<HTMLInputElement>('[data-memory-toggle="enabled"]')!;
    const autoToggle = document.querySelector<HTMLInputElement>('[data-memory-toggle="auto-capture"]')!;
    const headerBtn = document.querySelector<HTMLButtonElement>('[data-action="memory"]')!;

    expect(enabledToggle.checked).toBe(true);
    expect(autoToggle.checked).toBe(true);
    expect(autoToggle.disabled).toBe(false);

    // Pause Joule Memory
    enabledToggle.checked = false;
    enabledToggle.dispatchEvent(new Event('change', { bubbles: true }));
    await flushMicrotasks();

    expect(settingsCalls).toHaveLength(1);
    expect(settingsCalls[0].csrf).toBe('tok-set');
    expect(settingsCalls[0].body.memoryEnabled).toBe(false);
    expect(autoToggle.disabled).toBe(true);
    expect(headerBtn.dataset.memoryPaused).toBe('true');
    expect(headerBtn.getAttribute('aria-label')).toBe('Joule Memory (Paused)');
    expect(headerBtn.getAttribute('title')).toBe('Joule Memory (Paused)');
    expect(channels.find(c => c.name === 'joule-memory')?.posted).toContainEqual({ type: 'memory-changed' });

    // When platform disables implicitCaptureAvailable, auto-capture stays disabled even if memoryEnabled is true
    state = makeProfile({ memoryEnabled: true, autoCaptureEnabled: false, implicitCaptureAvailable: false });
    channels.find(c => c.name === 'joule-memory')!.dispatchIncoming({ type: 'memory-changed' });
    await flushMicrotasks();
    expect(enabledToggle.checked).toBe(true);
    expect(autoToggle.disabled).toBe(true);
  });

  it('handles Add memory, guardrail blocked error alert, and skipped duplicate info notice', async () => {
    const state = makeProfile({ items: [] });
    let nextAddResponse: Record<string, unknown> = {};

    bootJoule(async (url, init) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/auth/user') return makeJsonResponse({ authenticated: true }, 200, { 'x-csrf-token': 'tok-add' });
      if (url === '/api/getDeveloperMemoryProfile()') return makeJsonResponse({ ...state, count: state.items.length });
      if (url === '/api/addDeveloperMemory' && init?.method === 'POST') {
        expect(new Headers(init.headers).get('x-csrf-token')).toBe('tok-add');
        const body = JSON.parse(String(init.body));
        if (nextAddResponse.status === 'applied') {
          state.items.push({
            ID: 'm-new',
            category: body.category,
            content: body.content,
            source: 'manual',
            revision: 1,
            createdAt: '2026-12-15T12:00:00Z',
          });
        }
        return makeJsonResponse(nextAddResponse);
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { openMemory: () => void } }).joule.openMemory();
    await flushMicrotasks();

    const addForm = document.querySelector<HTMLFormElement>('[data-memory-add-form]')!;
    const addInput = addForm.querySelector<HTMLInputElement>('input[name="content"]')!;
    const alertEl = document.querySelector<HTMLElement>('[data-memory-alert]')!;

    // 1. Blocked by guardrail
    nextAddResponse = {
      status: 'blocked',
      reasonCode: 'secret_detected',
      userMessage: 'Not saved — looks like a secret token.',
    };
    addInput.value = 'My API key is sk-test-12345678901234567890';
    addForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushMicrotasks();

    expect(alertEl.hidden).toBe(false);
    expect(alertEl.getAttribute('role')).toBe('alert');
    expect(alertEl.classList.contains('joule-memory__alert--error')).toBe(true);
    expect(alertEl.textContent).toBe('Not saved — looks like a secret token.');

    // 1b. Capacity limit reached
    nextAddResponse = {
      status: 'limit_reached',
      reasonCode: 'limit_reached',
      userMessage: 'Memory limit reached (100 / 100). Delete an older item first.',
    };
    addInput.value = 'Uses SAP Build Work Zone';
    addForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushMicrotasks();

    expect(alertEl.hidden).toBe(false);
    expect(alertEl.classList.contains('joule-memory__alert--error')).toBe(true);
    expect(alertEl.textContent).toBe('Memory limit reached (100 / 100). Delete an older item first.');

    // 2. Skipped duplicate
    nextAddResponse = { status: 'skipped', reasonCode: 'duplicate', userMessage: null };
    addInput.value = 'Uses CAP';
    addForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushMicrotasks();

    expect(alertEl.hidden).toBe(false);
    expect(alertEl.classList.contains('joule-memory__alert--info')).toBe(true);
    expect(alertEl.textContent).toBe('Already saved in your memories.');
    expect(addInput.value).toBe('');

    // 3. Applied
    nextAddResponse = {
      status: 'applied',
      action: 'created',
      memory: { ID: 'm-new', category: 'tech_stack', content: 'Uses SAPUI5', source: 'manual', revision: 1 },
    };
    addInput.value = 'Uses SAPUI5';
    addForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushMicrotasks();

    expect(alertEl.hidden).toBe(true);
    expect(addInput.value).toBe('');
    expect(document.querySelector('.joule-memory__content')?.textContent).toBe('Uses SAPUI5');
  });

  it('supports inline Edit (Cancel & Save), Delete (hard: true), and two-step Clear All', async () => {
    let items: MemoryItem[] = [
      { ID: 'm-1', category: 'tech_stack', content: 'Uses Node.js 20', source: 'manual', revision: 1, createdAt: '2026-12-15T10:00:00Z' },
      { ID: 'm-2', category: 'learning_goals', content: 'Learning HANA Cloud', source: 'manual', revision: 1, createdAt: '2026-12-15T10:05:00Z' },
    ];
    const deletePayloads: Array<Record<string, unknown>> = [];
    const updatePayloads: Array<Record<string, unknown>> = [];
    let clearAllCount = 0;

    bootJoule(async (url, init) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/auth/user') return makeJsonResponse({ authenticated: true }, 200, { 'x-csrf-token': 'tok-crud' });
      if (url === '/api/getDeveloperMemoryProfile()') {
        return makeJsonResponse(makeProfile({ items: [...items], count: items.length }));
      }
      if (url === '/api/updateDeveloperMemory' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        updatePayloads.push(body);
        items = items.map(it => it.ID === body.memoryId ? { ...it, category: body.category, content: body.content } : it);
        return makeJsonResponse({ status: 'applied', action: 'updated', memory: items.find(i => i.ID === body.memoryId) });
      }
      if (url === '/api/deleteDeveloperMemory' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        deletePayloads.push(body);
        items = items.filter(it => it.ID !== body.memoryId);
        return makeJsonResponse({ status: 'applied', action: 'deleted', memoryId: body.memoryId });
      }
      if (url === '/api/clearAllDeveloperMemories' && init?.method === 'POST') {
        clearAllCount++;
        const deletedCount = items.length;
        items = [];
        return makeJsonResponse({ deletedCount });
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { openMemory: () => void } }).joule.openMemory();
    await flushMicrotasks();

    // Edit -> Cancel
    const firstRow = document.querySelector<HTMLLIElement>('[data-memory-id="m-1"]')!;
    firstRow.querySelector<HTMLButtonElement>('[data-memory-action="edit"]')!.click();
    expect(firstRow.querySelector('.joule-memory__edit-form')).not.toBeNull();
    firstRow.querySelector<HTMLButtonElement>('[data-memory-action="cancel"]')!.click();
    expect(firstRow.querySelector('.joule-memory__edit-form')).toBeNull();
    expect(updatePayloads).toHaveLength(0);

    // Edit -> Save
    firstRow.querySelector<HTMLButtonElement>('[data-memory-action="edit"]')!.click();
    const editForm = firstRow.querySelector<HTMLFormElement>('.joule-memory__edit-form')!;
    const editInput = editForm.querySelector<HTMLInputElement>('input[name="content"]')!;
    editInput.value = 'Uses Node.js 22';
    editForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushMicrotasks();

    expect(updatePayloads).toEqual([{ memoryId: 'm-1', category: 'tech_stack', content: 'Uses Node.js 22' }]);
    expect(document.querySelector('[data-memory-id="m-1"] .joule-memory__content')?.textContent).toBe('Uses Node.js 22');

    // Delete (hard: true)
    document.querySelector<HTMLButtonElement>('[data-memory-id="m-1"] [data-memory-action="delete"]')!.click();
    await flushMicrotasks();

    expect(deletePayloads).toEqual([{ memoryId: 'm-1', hard: true }]);
    expect(document.querySelector('[data-memory-id="m-1"]')).toBeNull();

    // Two-step Clear All
    const clearStart = document.querySelector<HTMLButtonElement>('[data-memory-clear="start"]')!;
    const clearConfirmWrap = document.querySelector<HTMLElement>('[data-memory-clear-confirm]')!;
    const clearConfirm = document.querySelector<HTMLButtonElement>('[data-memory-clear="confirm"]')!;
    const clearCancel = document.querySelector<HTMLButtonElement>('[data-memory-clear="cancel"]')!;

    clearStart.click();
    expect(clearStart.hidden).toBe(true);
    expect(clearConfirmWrap.hidden).toBe(false);
    expect(clearAllCount).toBe(0);

    clearCancel.click();
    expect(clearStart.hidden).toBe(false);
    expect(clearConfirmWrap.hidden).toBe(true);

    clearStart.click();
    clearConfirm.click();
    await flushMicrotasks();

    expect(clearAllCount).toBe(1);
    expect(document.querySelector('.joule-memory__empty')?.textContent).toContain('No memories saved yet');
    expect(clearStart.disabled).toBe(true);
  });

  it('downloads JSON and Markdown exports via Blob + createObjectURL + revokeObjectURL', async () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const downloadedFiles: string[] = [];

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => {
      const u = `blob:mock-${createdUrls.length + 1}`;
      createdUrls.push(u);
      return u;
    });
    URL.revokeObjectURL = vi.fn((u: string) => {
      revokedUrls.push(u);
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloadedFiles.push(this.download);
    });

    try {
      bootJoule(async (url) => {
        if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
        if (url === '/api/getDeveloperMemoryProfile()') return makeJsonResponse(makeProfile());
        if (url === "/api/exportDeveloperMemories(format='json')") {
          return makeJsonResponse({ filename: 'joule-memory-2026-12-15.json', mimeType: 'application/json', content: '{}' });
        }
        if (url === "/api/exportDeveloperMemories(format='markdown')") {
          return makeJsonResponse({ filename: 'joule-memory-2026-12-15.md', mimeType: 'text/markdown', content: '# Export' });
        }
        return makeJsonResponse({});
      });
      await flushMicrotasks();

      (window as unknown as { joule: { openMemory: () => void } }).joule.openMemory();
      await flushMicrotasks();

      document.querySelector<HTMLButtonElement>('[data-memory-export="json"]')!.click();
      await flushMicrotasks();
      document.querySelector<HTMLButtonElement>('[data-memory-export="markdown"]')!.click();
      await flushMicrotasks();

      expect(downloadedFiles).toEqual(['joule-memory-2026-12-15.json', 'joule-memory-2026-12-15.md']);
      expect(createdUrls).toEqual(['blob:mock-1', 'blob:mock-2']);
      expect(revokedUrls).toEqual(['blob:mock-1', 'blob:mock-2']);
    } finally {
      clickSpy.mockRestore();
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('reloads profile and paused indicator on BroadcastChannel("joule-memory") cross-tab message', async () => {
    let state = makeProfile({
      memoryEnabled: true,
      items: [{ ID: 'm-1', category: 'tech_stack', content: 'Initial fact', source: 'manual', revision: 1, createdAt: '2026-12-15T10:00:00Z' }],
    });

    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/api/getDeveloperMemoryProfile()') return makeJsonResponse(state);
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { openMemory: () => void } }).joule.openMemory();
    await flushMicrotasks();
    expect(document.querySelector('.joule-memory__content')?.textContent).toBe('Initial fact');

    // Another tab updates the profile and pauses memory
    state = makeProfile({
      memoryEnabled: false,
      items: [{ ID: 'm-2', category: 'tech_stack', content: 'Synced from /me tab', source: 'manual', revision: 1, createdAt: '2026-12-15T11:00:00Z' }],
    });
    const memChan = channels.find(c => c.name === 'joule-memory')!;
    memChan.dispatchIncoming({ type: 'memory-changed' });
    await flushMicrotasks();

    expect(document.querySelector('.joule-memory__content')?.textContent).toBe('Synced from /me tab');
    expect(document.querySelector<HTMLButtonElement>('[data-action="memory"]')!.dataset.memoryPaused).toBe('true');
  });

  it('replaces "Loading memories…" on first-load failures (401, 503, network error) and supports Retry', async () => {
    let mode: '401' | '503' | 'network' | 'ok' = '503';
    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/api/getDeveloperMemoryProfile()') {
        if (mode === '401') return makeJsonResponse({ error: { message: 'Unauthorized' } }, 401);
        if (mode === '503') return makeJsonResponse({ error: { message: 'Unavailable' } }, 503);
        if (mode === 'network') throw new Error('offline');
        return makeJsonResponse(makeProfile({
          items: [{ ID: 'm-ok', category: 'tech_stack', content: 'Loaded after retry', source: 'manual', revision: 1, createdAt: '2026-12-15T10:00:00Z' }],
        }));
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    const api = (window as unknown as { joule: { openMemory: () => void } }).joule;
    const listEl = document.querySelector<HTMLElement>('[data-memory-list]')!;
    const alertEl = document.querySelector<HTMLElement>('[data-memory-alert]')!;

    // 503 error replaces Loading placeholder and provides Retry button
    api.openMemory();
    await flushMicrotasks();
    expect(alertEl.hidden).toBe(false);
    expect(alertEl.textContent).toContain('currently unavailable');
    expect(listEl.textContent).not.toContain('Loading memories');
    expect(listEl.querySelector('[data-memory-action="retry"]')).not.toBeNull();

    // Network error via Retry replaces Loading placeholder
    mode = 'network';
    listEl.querySelector<HTMLButtonElement>('[data-memory-action="retry"]')!.click();
    await flushMicrotasks();
    expect(alertEl.textContent).toContain('Could not load Joule Memory');
    expect(listEl.textContent).not.toContain('Loading memories');

    // 401 error replaces Loading placeholder without Retry button
    mode = '401';
    listEl.querySelector<HTMLButtonElement>('[data-memory-action="retry"]')!.click();
    await flushMicrotasks();
    expect(alertEl.textContent).toContain('Please sign in');
    expect(listEl.textContent).not.toContain('Loading memories');
    expect(listEl.querySelector('[data-memory-action="retry"]')).toBeNull();

    // Reopen with OK response succeeds cleanly
    mode = 'ok';
    document.querySelector<HTMLButtonElement>('[data-action="memory-back"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-action="memory"]')!.click();
    await flushMicrotasks();
    expect(document.querySelector('.joule-memory__content')?.textContent).toBe('Loaded after retry');
  });

  it('reuses cached profile from refreshMemoryPausedState when opening drawer within TTL', async () => {
    let profileCalls = 0;
    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/api/getDeveloperMemoryProfile()') {
        profileCalls++;
        return makeJsonResponse(makeProfile({
          memoryEnabled: false,
          items: [{ ID: 'm-cache', category: 'tech_stack', content: 'Cached item', source: 'manual', revision: 1, createdAt: '2026-12-15T10:00:00Z' }],
        }));
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    // Opening panel triggers refreshMemoryPausedState (1 fetch)
    (window as unknown as { joule: { open: () => void } }).joule.open();
    await flushMicrotasks();
    expect(profileCalls).toBe(1);
    expect(document.querySelector<HTMLButtonElement>('[data-action="memory"]')!.dataset.memoryPaused).toBe('true');

    // Opening drawer immediately reuses the cached profile (still 1 fetch)
    document.querySelector<HTMLButtonElement>('[data-action="memory"]')!.click();
    await flushMicrotasks();
    expect(profileCalls).toBe(1);
    expect(document.querySelector('.joule-memory__content')?.textContent).toBe('Cached item');
  });

  it('handles overflow menu Memory item, (Paused) label, focus movement, Escape-to-cancel-edit and Escape-to-close', async () => {
    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/api/getDeveloperMemoryProfile()') {
        return makeJsonResponse(makeProfile({
          memoryEnabled: false,
          items: [{ ID: 'm-esc', category: 'tech_stack', content: 'Uses CAP', source: 'manual', revision: 1, createdAt: '2026-12-15T10:00:00Z' }],
        }));
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { open: () => void } }).joule.open();
    await flushMicrotasks();

    const overflowBtn = document.querySelector<HTMLButtonElement>('[data-action="overflow"]')!;
    const overflowMenu = document.querySelector<HTMLElement>('.joule-panel__overflow')!;
    const overflowMemBtn = document.querySelector<HTMLButtonElement>('[data-overflow="memory"]')!;
    const headerMemBtn = document.querySelector<HTMLButtonElement>('[data-action="memory"]')!;
    const drawer = document.querySelector<HTMLElement>('.joule-panel__memory')!;
    const backBtn = document.querySelector<HTMLButtonElement>('[data-action="memory-back"]')!;

    expect(overflowMemBtn.textContent).toBe('Joule Memory (Paused)');

    // Open overflow menu and click Memory item
    overflowBtn.click();
    expect(overflowMenu.hidden).toBe(false);
    expect(overflowBtn.getAttribute('aria-expanded')).toBe('true');

    overflowMemBtn.click();
    await flushMicrotasks();

    expect(overflowMenu.hidden).toBe(true);
    expect(overflowBtn.getAttribute('aria-expanded')).toBe('false');
    expect(drawer.hidden).toBe(false);
    expect(document.activeElement).toBe(backBtn);

    // Start inline edit -> first Escape cancels edit without closing drawer
    document.querySelector<HTMLButtonElement>('[data-memory-id="m-esc"] [data-memory-action="edit"]')!.click();
    expect(document.querySelector('.joule-memory__edit-form')).not.toBeNull();
    drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(document.querySelector('.joule-memory__edit-form')).toBeNull();
    expect(drawer.hidden).toBe(false);

    // Second Escape closes drawer and returns focus to header Memory button
    drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(drawer.hidden).toBe(true);
    expect(document.activeElement).toBe(headerMemBtn);
  });

  it('handles inline Edit blocked & skipped responses, settings 503 revert, and Delete / Clear-all failure alerts', async () => {
    let nextUpdateResp: Record<string, unknown> = {};
    bootJoule(async (url, init) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/auth/user') return makeJsonResponse({ authenticated: true }, 200, { 'x-csrf-token': 'tok-err' });
      if (url === '/api/getDeveloperMemoryProfile()') {
        return makeJsonResponse(makeProfile({
          memoryEnabled: true,
          autoCaptureEnabled: false,
          items: [{ ID: 'm-1', category: 'tech_stack', content: 'Uses CAP', source: 'manual', revision: 1, createdAt: '2026-12-15T10:00:00Z' }],
        }));
      }
      if (url === '/api/updateDeveloperMemory' && init?.method === 'POST') {
        return makeJsonResponse(nextUpdateResp);
      }
      if (url === '/api/setDeveloperMemorySettings' && init?.method === 'POST') {
        return makeJsonResponse({ error: { message: 'Disabled' } }, 503);
      }
      if (url === '/api/deleteDeveloperMemory' && init?.method === 'POST') {
        return makeJsonResponse({ error: { message: 'Failed' } }, 500);
      }
      if (url === '/api/clearAllDeveloperMemories' && init?.method === 'POST') {
        return makeJsonResponse({ error: { message: 'Failed' } }, 500);
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { openMemory: () => void } }).joule.openMemory();
    await flushMicrotasks();

    const alertEl = document.querySelector<HTMLElement>('[data-memory-alert]')!;

    // Inline Edit -> blocked keeps form open and shows error alert
    const row = document.querySelector<HTMLLIElement>('[data-memory-id="m-1"]')!;
    row.querySelector<HTMLButtonElement>('[data-memory-action="edit"]')!.click();
    const editForm = row.querySelector<HTMLFormElement>('.joule-memory__edit-form')!;
    nextUpdateResp = { status: 'blocked', reasonCode: 'pii_detected', userMessage: 'Cannot save personal email.' };
    editForm.querySelector<HTMLInputElement>('input[name="content"]')!.value = 'Email me at a@b.com';
    editForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushMicrotasks();
    expect(alertEl.hidden).toBe(false);
    expect(alertEl.classList.contains('joule-memory__alert--error')).toBe(true);
    expect(alertEl.textContent).toBe('Cannot save personal email.');
    expect(row.querySelector('.joule-memory__edit-form')).not.toBeNull();

    // Inline Edit -> skipped shows info notice and exits edit mode
    nextUpdateResp = { status: 'skipped', reasonCode: 'duplicate', userMessage: null };
    editForm.querySelector<HTMLInputElement>('input[name="content"]')!.value = 'Uses CAP';
    editForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushMicrotasks();
    expect(alertEl.classList.contains('joule-memory__alert--info')).toBe(true);
    expect(alertEl.textContent).toBe('Already saved in your memories.');
    expect(row.querySelector('.joule-memory__edit-form')).toBeNull();

    // Settings 503 reverts toggle and shows error alert
    const enabledToggle = document.querySelector<HTMLInputElement>('[data-memory-toggle="enabled"]')!;
    enabledToggle.checked = false;
    enabledToggle.dispatchEvent(new Event('change', { bubbles: true }));
    await flushMicrotasks();
    expect(enabledToggle.checked).toBe(true);
    expect(alertEl.classList.contains('joule-memory__alert--error')).toBe(true);
    expect(alertEl.textContent).toContain('currently unavailable');

    // Delete failure shows error alert and re-enables button
    const deleteBtn = document.querySelector<HTMLButtonElement>('[data-memory-id="m-1"] [data-memory-action="delete"]')!;
    deleteBtn.click();
    await flushMicrotasks();
    expect(alertEl.textContent).toContain('Could not delete memory');
    expect(deleteBtn.disabled).toBe(false);

    // Clear-all failure shows error alert and re-enables button
    document.querySelector<HTMLButtonElement>('[data-memory-clear="start"]')!.click();
    const confirmBtn = document.querySelector<HTMLButtonElement>('[data-memory-clear="confirm"]')!;
    confirmBtn.click();
    await flushMicrotasks();
    expect(alertEl.textContent).toContain('Could not clear memories');
    expect(confirmBtn.disabled).toBe(false);
  });

  it('preserves openMemory() intent across /login redirect via joule=memory and restores body/footer on AI Notice Back', async () => {
    // 1. Unauthenticated openMemory() redirects with joule=memory
    document.documentElement.dataset.authenticated = 'false';
    delete document.documentElement.dataset.user;

    const origHref = window.location.href;
    let redirectedTo = '';
    const hrefSetter = vi.fn((val: string) => { redirectedTo = val; });
    const origLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        pathname: '/tutorials/cap-intro/',
        search: '?step=2',
        hash: '',
        get href() { return redirectedTo || origHref; },
        set href(val: string) { hrefSetter(val); },
      },
    });

    try {
      bootJoule(async (url) => {
        if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
        if (url === '/auth/user') return makeJsonResponse({ authenticated: false });
        return makeJsonResponse({});
      });
      await flushMicrotasks();

      (window as unknown as { joule: { openMemory: () => void } }).joule.openMemory();
      await flushMicrotasks();

      expect(hrefSetter).toHaveBeenCalledTimes(1);
      expect(redirectedTo).toBe('/login?returnTo=' + encodeURIComponent('/tutorials/cap-intro/?step=2&joule=memory'));
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: origLocation });
    }

    // 2. Post-login landing on ?joule=memory strips param and auto-opens Memory drawer
    sessionStorage.clear();
    document.documentElement.dataset.authenticated = 'true';
    document.documentElement.dataset.user = JSON.stringify({ firstName: 'Grace', id: 'user-2' });
    document.body.innerHTML = `<button id="joule-trigger" hidden>Joule</button>${RAW_PANEL_HTML}`;
    history.replaceState(null, '', '/tutorials/cap-intro/?step=2&joule=memory');
    const replaceSpy = vi.spyOn(history, 'replaceState');

    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/api/getDeveloperMemoryProfile()') return makeJsonResponse(makeProfile());
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    expect(replaceSpy).toHaveBeenCalledWith(null, '', '/tutorials/cap-intro/?step=2');
    expect(document.getElementById('joule-panel')!.hidden).toBe(false);
    expect(document.querySelector<HTMLElement>('.joule-panel__memory')!.hidden).toBe(false);

    // 3. AI Notice -> Back -> Hero/Chat properly restores body and footer visibility
    const bodyEl = document.querySelector<HTMLElement>('.joule-panel__body')!;
    const footerEl = document.querySelector<HTMLElement>('.joule-panel__footer')!;
    const heroEl = document.querySelector<HTMLElement>('.joule-panel__hero')!;
    const chatEl = document.querySelector<HTMLElement>('.joule-panel__chat')!;
    const aiNoticeEl = document.querySelector<HTMLElement>('.joule-panel__ai-notice')!;

    document.querySelector<HTMLButtonElement>('[data-overflow="ai-notice"]')!.click();
    expect(aiNoticeEl.hidden).toBe(false);
    expect(bodyEl.hidden).toBe(true);
    expect(footerEl.hidden).toBe(true);

    // Back with no history -> restores body, footer, and hero
    document.querySelector<HTMLButtonElement>('[data-action="ai-notice-back"]')!.click();
    expect(aiNoticeEl.hidden).toBe(true);
    expect(bodyEl.hidden).toBe(false);
    expect(footerEl.hidden).toBe(false);
    expect(heroEl.hidden).toBe(false);
    expect(chatEl.hidden).toBe(true);

    // Back with history -> restores body, footer, and chat
    sessionStorage.setItem('joule.history', JSON.stringify([{ role: 'user', content: 'hello' }]));
    document.querySelector<HTMLButtonElement>('[data-overflow="ai-notice"]')!.click();
    document.querySelector<HTMLButtonElement>('[data-action="ai-notice-back"]')!.click();
    expect(aiNoticeEl.hidden).toBe(true);
    expect(bodyEl.hidden).toBe(false);
    expect(footerEl.hidden).toBe(false);
    expect(chatEl.hidden).toBe(false);
    expect(heroEl.hidden).toBe(true);
  });
});
