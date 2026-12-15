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

function makeSseResponse(frames: Array<Record<string, unknown>>) {
  const encoder = new TextEncoder();
  const chunks = frames.map(f => encoder.encode(`data: ${JSON.stringify(f)}\n\n`));
  let idx = 0;
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'text/event-stream' }),
    body: {
      getReader() {
        return {
          async read() {
            if (idx < chunks.length) return { value: chunks[idx++], done: false };
            return { value: undefined, done: true };
          },
        };
      },
    },
  };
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
}

describe('joule.js — inline memory pills & ChatConfig gating (#3476 PR 3)', () => {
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
    document.documentElement.dataset.user = JSON.stringify({ firstName: 'Ada', id: 'user-1' });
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

  function bootJoule(fetchImpl: (url: string, init?: RequestInit) => Promise<unknown>) {
    vi.spyOn(globalThis, 'fetch').mockImplementation(fetchImpl as typeof fetch);
    // eslint-disable-next-line no-eval
    (0, eval)(JOULE_JS_SRC);
  }

  async function submitPrompt(text: string) {
    const input = document.querySelector<HTMLInputElement>('.joule-panel__input')!;
    const form = document.querySelector<HTMLFormElement>('.joule-panel__form')!;
    input.value = text;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushMicrotasks();
  }

  it('keeps zero innerHTML / outerHTML / insertAdjacentHTML calls in joule.js', () => {
    expect(JOULE_JS_SRC).not.toMatch(/\b(innerHTML|outerHTML|insertAdjacentHTML)\b/);
  });

  it('hides header and overflow memory buttons when ChatConfig.memoryEnabled is false', async () => {
    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') {
        return makeJsonResponse({ ID: 'default', enabled: true, bannerText: '', memoryEnabled: false });
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    const headerBtn = document.querySelector<HTMLButtonElement>('[data-action="memory"]')!;
    const overflowBtn = document.querySelector<HTMLButtonElement>('[data-overflow="memory"]')!;
    expect(headerBtn.hidden).toBe(true);
    expect(overflowBtn.hidden).toBe(true);
  });

  it('reveals header and overflow memory buttons when ChatConfig.memoryEnabled is true', async () => {
    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') {
        return makeJsonResponse({ ID: 'default', enabled: true, bannerText: '', memoryEnabled: true });
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    const headerBtn = document.querySelector<HTMLButtonElement>('[data-action="memory"]')!;
    const overflowBtn = document.querySelector<HTMLButtonElement>('[data-overflow="memory"]')!;
    expect(headerBtn.hidden).toBe(false);
    expect(overflowBtn.hidden).toBe(false);
  });

  it('renders single memory-event pill (created/updated/deleted), truncates with full title, enforces needsTurnBreak, and broadcasts sync', async () => {
    const longContent = 'Uses SAP Cloud Application Programming Model with TypeScript and VS Code daily';
    bootJoule(async (url, init) => {
      if (url === '/api/ChatConfig') {
        return makeJsonResponse({ enabled: true, memoryEnabled: true });
      }
      if (url === '/auth/user') {
        return makeJsonResponse({ authenticated: true, givenName: 'Ada' }, 200, { 'x-csrf-token': 'tok-123' });
      }
      if (url === '/api/getDeveloperMemoryProfile()') {
        return makeJsonResponse({ featureEnabled: true, memoryEnabled: true, autoCaptureEnabled: false, maxMemories: 100, count: 0, items: [] });
      }
      if (url === '/chat/stream' && init?.method === 'POST') {
        return makeSseResponse([
          { type: 'delta', content: 'Got it.' },
          {
            type: 'memory-event',
            events: [{
              memoryId: 'mem-1',
              revision: 1,
              action: 'created',
              category: 'tech_stack',
              content: longContent,
            }],
          },
          { type: 'delta', content: 'I will remember that.' },
          { type: 'done' },
        ]);
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { open: () => void } }).joule.open();
    await flushMicrotasks();
    await submitPrompt('Remember I use CAP with TypeScript');

    const pill = document.querySelector<HTMLElement>('.joule-memory-pill')!;
    expect(pill).not.toBeNull();
    expect(pill.getAttribute('role')).toBe('status');

    const textEl = pill.querySelector<HTMLElement>('.joule-memory-pill__text')!;
    expect(textEl.textContent).toMatch(/^Memory saved · ".*…"$/);
    expect(textEl.title).toBe(longContent);

    // needsTurnBreak inserts \n\n between the pre-event and post-event deltas.
    const assistantMsg = document.querySelector<HTMLElement>('.joule-msg--assistant')!;
    expect(assistantMsg.textContent).toBe('Got it.\n\nI will remember that.');

    // BroadcastChannel emitted memory-changed
    const memChan = channels.find(c => c.name === 'joule-memory');
    expect(memChan?.posted).toContainEqual({ type: 'memory-changed' });
  });

  it('renders multi-item memory-event pill as "Updated N memories" and runs 1-click Undo for all events via csrfFetch', async () => {
    const undoCalls: Array<{ url: string; csrf: string | null; body: Record<string, unknown> }> = [];
    bootJoule(async (url, init) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/auth/user') return makeJsonResponse({ authenticated: true }, 200, { 'x-csrf-token': 'csrf-abc' });
      if (url === '/api/getDeveloperMemoryProfile()') {
        return makeJsonResponse({ featureEnabled: true, memoryEnabled: true, autoCaptureEnabled: false, maxMemories: 100, count: 2, items: [] });
      }
      if (url === '/chat/stream') {
        return makeSseResponse([
          {
            type: 'memory-event',
            events: [
              { memoryId: 'm-1', revision: 1, action: 'created', category: 'tech_stack', content: 'Uses CAP' },
              { memoryId: 'm-2', revision: 2, action: 'updated', category: 'environment_tooling', content: 'Uses macOS' },
            ],
          },
          { type: 'delta', content: 'Saved both.' },
          { type: 'done' },
        ]);
      }
      if (url === '/api/undoDeveloperMemory' && init?.method === 'POST') {
        const headers = new Headers(init.headers);
        undoCalls.push({
          url,
          csrf: headers.get('x-csrf-token'),
          body: JSON.parse(String(init.body)),
        });
        return makeJsonResponse({ undone: true, status: 'undone' });
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { open: () => void } }).joule.open();
    await flushMicrotasks();
    await submitPrompt('Remember CAP and macOS');

    const pill = document.querySelector<HTMLElement>('.joule-memory-pill')!;
    expect(pill.querySelector('.joule-memory-pill__text')?.textContent).toBe('Updated 2 memories');

    const memChan = channels.find(c => c.name === 'joule-memory')!;
    const beforeCount = memChan.posted.length;

    const undoBtn = pill.querySelector<HTMLButtonElement>('[data-action="memory-undo"]')!;
    undoBtn.click();
    await flushMicrotasks();

    expect(undoCalls).toHaveLength(2);
    expect(undoCalls[0]).toEqual({ url: '/api/undoDeveloperMemory', csrf: 'csrf-abc', body: { memoryId: 'm-2', expectedRevision: 2 } });
    expect(undoCalls[1]).toEqual({ url: '/api/undoDeveloperMemory', csrf: 'csrf-abc', body: { memoryId: 'm-1', expectedRevision: 1 } });

    expect(pill.classList.contains('joule-memory-pill--undone')).toBe(true);
    expect(pill.querySelector('.joule-memory-pill__text')?.textContent).toBe('Undone');
    expect(pill.querySelector('[data-action="memory-undo"]')).toBeNull();
    expect(memChan.posted.length).toBe(beforeCount + 1);
  });

  it('shows clear inline error states when Undo fails (expired, revision conflict, server error)', async () => {
    const responses = [
      () => makeJsonResponse({ undone: false, status: 'undo_expired', reasonCode: 'undo_expired', userMessage: 'Undo window expired.' }),
      () => makeJsonResponse({ undone: false, status: 'revision_conflict', reasonCode: 'revision_conflict', userMessage: 'Memory was already changed.' }),
      () => makeJsonResponse({ error: { message: 'boom' } }, 500),
    ];
    let undoIdx = 0;

    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/auth/user') return makeJsonResponse({ authenticated: true }, 200, { 'x-csrf-token': 'tok-1' });
      if (url === '/api/getDeveloperMemoryProfile()') {
        return makeJsonResponse({ featureEnabled: true, memoryEnabled: true, autoCaptureEnabled: false, maxMemories: 100, count: 0, items: [] });
      }
      if (url === '/chat/stream') {
        return makeSseResponse([
          {
            type: 'memory-event',
            events: [{ memoryId: `m-${undoIdx}`, revision: 1, action: 'deleted', category: 'tech_stack', content: 'Uses HANA 2.0' }],
          },
          { type: 'delta', content: 'Done.' },
          { type: 'done' },
        ]);
      }
      if (url === '/api/undoDeveloperMemory') {
        return responses[undoIdx++]();
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { open: () => void } }).joule.open();
    await flushMicrotasks();

    const expectedLabels = ['Undo expired', 'Already changed', "Couldn't undo"];
    for (const expected of expectedLabels) {
      await submitPrompt(`Forget item ${expected}`);
      const pills = document.querySelectorAll<HTMLElement>('.joule-memory-pill');
      const pill = pills[pills.length - 1];
      expect(pill.querySelector('.joule-memory-pill__text')?.textContent).toContain('Memory forgotten');
      const undoBtn = pill.querySelector<HTMLButtonElement>('[data-action="memory-undo"]')!;
      undoBtn.click();
      await flushMicrotasks();
      expect(pill.classList.contains('joule-memory-pill--error')).toBe(true);
      expect(pill.querySelector('.joule-memory-pill__status--error')?.textContent).toBe(expected);
    }
  });

  it('opens the in-panel Memory Manager drawer when Manage is clicked on a pill', async () => {
    let profileLoads = 0;
    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/auth/user') return makeJsonResponse({ authenticated: true }, 200, { 'x-csrf-token': 'tok-1' });
      if (url === '/api/getDeveloperMemoryProfile()') {
        profileLoads++;
        return makeJsonResponse({ featureEnabled: true, memoryEnabled: true, autoCaptureEnabled: false, maxMemories: 100, count: 1, items: [
          { ID: 'm-1', category: 'tech_stack', content: 'Uses CAP', source: 'chat_explicit', revision: 1, createdAt: '2026-12-15T10:00:00Z' },
        ] });
      }
      if (url === '/chat/stream') {
        return makeSseResponse([
          { type: 'memory-event', events: [{ memoryId: 'm-1', revision: 1, action: 'created', category: 'tech_stack', content: 'Uses CAP' }] },
          { type: 'delta', content: 'Saved.' },
          { type: 'done' },
        ]);
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { open: () => void } }).joule.open();
    await flushMicrotasks();
    await submitPrompt('Remember CAP');

    const beforeLoads = profileLoads;
    const manageBtn = document.querySelector<HTMLButtonElement>('[data-action="memory-manage"]')!;
    manageBtn.click();
    await flushMicrotasks();

    const drawer = document.querySelector<HTMLElement>('.joule-panel__memory')!;
    expect(drawer.hidden).toBe(false);
    expect(profileLoads).toBe(beforeLoads + 1);
  });

  it('renders memory-blocked warning pill with server message, fallback copy, and needsTurnBreak', async () => {
    const blockedMsg = 'Not saved to Joule Memory — this looks like a credential, token, or service key.';
    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/auth/user') return makeJsonResponse({ authenticated: true }, 200, { 'x-csrf-token': 'tok-1' });
      if (url === '/api/getDeveloperMemoryProfile()') {
        return makeJsonResponse({ featureEnabled: true, memoryEnabled: true, autoCaptureEnabled: false, maxMemories: 100, count: 0, items: [] });
      }
      if (url === '/chat/stream') {
        return makeSseResponse([
          { type: 'delta', content: 'Checking that.' },
          { type: 'memory-blocked', items: [{ reasonCode: 'secret_detected', message: blockedMsg }] },
          { type: 'memory-blocked', items: [{ reasonCode: 'pii_detected' }] },
          { type: 'delta', content: 'Please rotate any real credential.' },
          { type: 'done' },
        ]);
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { open: () => void } }).joule.open();
    await flushMicrotasks();
    await submitPrompt('Remember my secret token');

    const blockedPills = document.querySelectorAll<HTMLElement>('.joule-memory-pill--blocked');
    expect(blockedPills).toHaveLength(2);
    expect(blockedPills[0].getAttribute('role')).toBe('status');
    expect(blockedPills[0].querySelector('.joule-memory-pill__text')?.textContent).toBe(blockedMsg);
    // Fallback generic message when message field is omitted
    expect(blockedPills[1].querySelector('.joule-memory-pill__text')?.textContent).toContain('Not saved to Joule Memory');
    // No Undo button on blocked notice
    expect(blockedPills[0].querySelector('[data-action="memory-undo"]')).toBeNull();
    // needsTurnBreak fired on memory-blocked
    expect(document.querySelector('.joule-msg--assistant')?.textContent).toBe('Checking that.\n\nPlease rotate any real credential.');
  });

  it('surfaces count and all unique messages for multi-item memory-blocked frames', async () => {
    const secretMsg = 'Not saved — looks like a secret token.';
    const piiMsg = 'Not saved — looks like personal contact info.';
    bootJoule(async (url) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/auth/user') return makeJsonResponse({ authenticated: true }, 200, { 'x-csrf-token': 'tok-1' });
      if (url === '/api/getDeveloperMemoryProfile()') {
        return makeJsonResponse({ featureEnabled: true, memoryEnabled: true, autoCaptureEnabled: false, maxMemories: 100, count: 0, items: [] });
      }
      if (url === '/chat/stream') {
        return makeSseResponse([
          {
            type: 'memory-blocked',
            items: [
              { reasonCode: 'secret_detected', message: secretMsg },
              { reasonCode: 'pii_detected', message: piiMsg },
            ],
          },
          {
            type: 'memory-blocked',
            items: [
              { reasonCode: 'secret_detected', message: secretMsg },
              { reasonCode: 'secret_detected', message: secretMsg },
            ],
          },
          { type: 'delta', content: 'Please avoid secrets and PII.' },
          { type: 'done' },
        ]);
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { open: () => void } }).joule.open();
    await flushMicrotasks();
    await submitPrompt('Remember my token and email');

    const blockedPills = document.querySelectorAll<HTMLElement>('.joule-memory-pill--blocked');
    expect(blockedPills).toHaveLength(2);

    // Distinct messages: count + list of both messages
    const firstText = blockedPills[0].querySelector('.joule-memory-pill__text')!;
    expect(firstText.textContent).toContain('Not saved (2)');
    expect(firstText.textContent).toContain(secretMsg);
    expect(firstText.textContent).toContain(piiMsg);
    expect(firstText.querySelectorAll('li')).toHaveLength(2);

    // Identical messages deduplicated with count
    const secondText = blockedPills[1].querySelector('.joule-memory-pill__text')!;
    expect(secondText.textContent).toBe(`Not saved (2): ${secretMsg}`);
  });

  it('handles partial Undo failure on a multi-event pill (broadcasts sync and shows error status)', async () => {
    let callNum = 0;
    bootJoule(async (url, init) => {
      if (url === '/api/ChatConfig') return makeJsonResponse({ enabled: true, memoryEnabled: true });
      if (url === '/auth/user') return makeJsonResponse({ authenticated: true }, 200, { 'x-csrf-token': 'tok-partial' });
      if (url === '/api/getDeveloperMemoryProfile()') {
        return makeJsonResponse({ featureEnabled: true, memoryEnabled: true, autoCaptureEnabled: false, maxMemories: 100, count: 2, items: [] });
      }
      if (url === '/chat/stream') {
        return makeSseResponse([
          {
            type: 'memory-event',
            events: [
              { memoryId: 'm-1', revision: 1, action: 'created', category: 'tech_stack', content: 'Uses CAP' },
              { memoryId: 'm-2', revision: 2, action: 'updated', category: 'environment_tooling', content: 'Uses Linux' },
            ],
          },
          { type: 'delta', content: 'Updated.' },
          { type: 'done' },
        ]);
      }
      if (url === '/api/undoDeveloperMemory' && init?.method === 'POST') {
        callNum++;
        if (callNum === 1) {
          return makeJsonResponse({ undone: true, status: 'undone' });
        }
        return makeJsonResponse({ undone: false, status: 'revision_conflict', reasonCode: 'revision_conflict', userMessage: 'Already edited.' });
      }
      return makeJsonResponse({});
    });
    await flushMicrotasks();

    (window as unknown as { joule: { open: () => void } }).joule.open();
    await flushMicrotasks();
    await submitPrompt('Remember CAP and Linux');

    const memChan = channels.find(c => c.name === 'joule-memory')!;
    const beforeBroadcasts = memChan.posted.length;

    const pill = document.querySelector<HTMLElement>('.joule-memory-pill')!;
    pill.querySelector<HTMLButtonElement>('[data-action="memory-undo"]')!.click();
    await flushMicrotasks();

    expect(callNum).toBe(2);
    expect(pill.classList.contains('joule-memory-pill--error')).toBe(true);
    expect(pill.classList.contains('joule-memory-pill--undone')).toBe(false);
    expect(pill.querySelector('.joule-memory-pill__status--error')?.textContent).toBe('Already changed');
    // Partial success still broadcasts memory-changed so other tabs refresh
    expect(memChan.posted.length).toBe(beforeBroadcasts + 1);
  });
});
