// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import JouleMemory from '../JouleMemory.vue';
import { _resetCsrfTokenCacheForTests, _seedCsrfTokenForTests } from '@shared/csrf-fetch';

function makeProfile(overrides: Record<string, any> = {}) {
  return {
    featureEnabled: true,
    implicitCaptureAvailable: true,
    memoryEnabled: true,
    autoCaptureEnabled: false,
    maxMemories: 100,
    count: 2,
    items: [
      {
        ID: 'mem-1',
        category: 'tech_stack',
        content: 'Uses CAP with TypeScript',
        source: 'chat_explicit',
        revision: 1,
        createdAt: '2026-12-10T10:00:00Z',
        modifiedAt: '2026-12-10T10:00:00Z',
        conceptSlug: 'cap',
        conceptName: 'SAP Cloud Application Programming Model',
      },
      {
        ID: 'mem-2',
        category: 'environment_tooling',
        content: 'Develops on macOS with VS Code',
        source: 'manual',
        revision: 1,
        createdAt: '2026-12-11T10:00:00Z',
        modifiedAt: '2026-12-11T10:00:00Z',
        conceptSlug: null,
        conceptName: null,
      },
    ],
    ...overrides,
  };
}

function jsonResponse(body: any, status = 200, extra: Record<string, any> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    redirected: false,
    headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
    json: async () => body,
    ...extra,
  };
}

function htmlResponse(status = 200, redirected = false) {
  return {
    ok: status >= 200 && status < 300,
    status,
    redirected,
    headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
    json: async () => { throw new SyntaxError('Unexpected token < in JSON'); },
  };
}

class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = [];
  name: string;
  posted: any[] = [];
  closed = false;
  private listeners: Array<(ev: MessageEvent) => void> = [];

  constructor(name: string) {
    this.name = name;
    FakeBroadcastChannel.instances.push(this);
  }

  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    if (type === 'message') this.listeners.push(fn);
  }

  postMessage(data: any) {
    this.posted.push(data);
  }

  emit(data: any) {
    const ev = { data } as MessageEvent;
    for (const fn of this.listeners) fn(ev);
  }

  close() {
    this.closed = true;
  }
}

describe('JouleMemory.vue', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    FakeBroadcastChannel.instances = [];
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    _resetCsrfTokenCacheForTests();
    _seedCsrfTokenForTests('TEST-CSRF');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('1. loads profile on mount, renders capacity counter, and highlights warning at >= 90%', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        return jsonResponse(makeProfile({ count: 90, maxMemories: 100 }));
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = mount(JouleMemory);
    await flushPromises();
    await wrapper.vm.$nextTick();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/getDeveloperMemoryProfile()',
      expect.objectContaining({ credentials: 'include' })
    );
    const cap = wrapper.find('[data-testid="memory-capacity"]');
    expect(cap.text()).toBe('90 / 100');
    expect(cap.classes()).toContain('joule-mem__capacity--warn');

    const groups = wrapper.findAll('[data-memory-category]');
    expect(groups.length).toBe(2);
    expect(wrapper.text()).toContain('Uses CAP with TypeScript');
    expect(wrapper.text()).toContain('Develops on macOS with VS Code');

    const badges = wrapper.findAll('[data-testid="memory-source-badge"]').map((b) => b.text());
    expect(badges).toEqual(['Chat', 'Manual']);

    // Imperative <ui5-select>.value synced on mount
    const addSelect = wrapper.find('[data-testid="memory-add-category"]').element as any;
    expect(addSelect.value).toBe('tech_stack');
    wrapper.unmount();
  });

  it('2. shows disabled platform banner when featureEnabled is false while keeping export & clear-all usable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(makeProfile({ featureEnabled: false }))));

    const wrapper = mount(JouleMemory);
    await flushPromises();
    await wrapper.vm.$nextTick();

    const banner = wrapper.find('[data-testid="memory-disabled-banner"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain('Joule Memory is currently disabled platform-wide.');

    // Write controls disabled; export + clear-all remain enabled
    expect(wrapper.find('[data-testid="memory-enabled-switch"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-testid="memory-add-btn"]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-testid="memory-export-json"]').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-testid="memory-export-markdown"]').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-testid="memory-clear-all-btn"]').attributes('disabled')).toBeUndefined();
    wrapper.unmount();
  });

  it('3. handles first-load error with Retry button and 401/redirected/200-HTML signed-out responses', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++;
      if (calls === 1) return jsonResponse({}, 500);
      return jsonResponse(makeProfile());
    }));

    const wrapper = mount(JouleMemory);
    await flushPromises();

    expect(wrapper.find('[data-testid="memory-load-error"]').exists()).toBe(true);
    await wrapper.find('[data-testid="memory-retry-btn"]').trigger('click');
    await flushPromises();

    expect(calls).toBe(2);
    expect(wrapper.find('[data-testid="memory-load-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="memory-capacity"]').text()).toBe('2 / 100');
    wrapper.unmount();

    // 401 path
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, 401)));
    const auth401 = mount(JouleMemory);
    await flushPromises();
    expect(auth401.find('[data-testid="memory-auth-strip"]').text()).toContain('Please sign in');
    auth401.unmount();

    // AppRouter 200 text/html login page path
    vi.stubGlobal('fetch', vi.fn(async () => htmlResponse(200, false)));
    const authHtml = mount(JouleMemory);
    await flushPromises();
    expect(authHtml.find('[data-testid="memory-auth-strip"]').exists()).toBe(true);
    expect(authHtml.find('[data-testid="memory-load-error"]').exists()).toBe(false);
    authHtml.unmount();

    // AppRouter redirected login path on a mutation (session expired mid-session)
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/getDeveloperMemoryProfile()') return jsonResponse(makeProfile());
      if (url === '/api/addDeveloperMemory') return htmlResponse(200, true);
      throw new Error(`unexpected: ${url}`);
    }));
    const expiredMutation = mount(JouleMemory);
    await flushPromises();
    (expiredMutation.vm as any).newContent = 'Uses SAP CAP';
    await (expiredMutation.vm as any).onAddMemory();
    await flushPromises();
    expect(expiredMutation.find('[data-testid="memory-auth-strip"]').exists()).toBe(true);
    expiredMutation.unmount();
  });

  it('4. toggles Enable/Pause & opt-in Auto-save switches, disables auto-save when paused, and reverts on 503', async () => {
    const posts: any[] = [];
    let failSettings = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        return jsonResponse(makeProfile());
      }
      if (url === '/api/setDeveloperMemorySettings') {
        const body = JSON.parse(init?.body as string);
        posts.push(body);
        if (failSettings) return jsonResponse({}, 503);
        return jsonResponse(body);
      }
      throw new Error(`unexpected: ${url}`);
    }));

    const wrapper = mount(JouleMemory);
    await flushPromises();
    await wrapper.vm.$nextTick();

    // Enable opt-in auto-save
    const autoSw = wrapper.find('[data-testid="memory-autocapture-switch"]');
    (autoSw.element as any).checked = true;
    await autoSw.trigger('change');
    await flushPromises();

    expect(posts[0]).toEqual({ memoryEnabled: true, autoCaptureEnabled: true });
    expect((wrapper.vm as any).autoCaptureEnabled).toBe(true);
    expect(FakeBroadcastChannel.instances[0].posted).toContainEqual({ type: 'memory-changed' });

    // Pause master switch -> auto-save becomes disabled
    const masterSw = wrapper.find('[data-testid="memory-enabled-switch"]');
    (masterSw.element as any).checked = false;
    await masterSw.trigger('change');
    await flushPromises();
    await wrapper.vm.$nextTick();

    expect(posts[1]).toEqual({ memoryEnabled: false, autoCaptureEnabled: true });
    expect((wrapper.vm as any).memoryEnabled).toBe(false);
    expect(wrapper.find('[data-testid="memory-autocapture-switch"]').attributes('disabled')).toBeDefined();

    // 503 failure reverts switch state + DOM .checked property
    failSettings = true;
    (masterSw.element as any).checked = true;
    await masterSw.trigger('change');
    await flushPromises();
    await wrapper.vm.$nextTick();

    expect((wrapper.vm as any).memoryEnabled).toBe(false);
    expect((masterSw.element as any).checked).toBe(false);
    expect(wrapper.find('[data-testid="memory-feedback"]').text()).toContain('currently unavailable');
    wrapper.unmount();
  });

  it('5. filters grouped memories by category via real DOM selection-change events on <ui5-segmented-button>', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(makeProfile())));

    const wrapper = mount(JouleMemory);
    await flushPromises();

    expect(wrapper.findAll('[data-memory-category]').length).toBe(2);

    const segEl = wrapper.find('[data-testid="memory-category-filter"]').element;
    const pickCategory = async (category: string) => {
      const item = wrapper.find(`[data-category="${category}"]`).element;
      segEl.dispatchEvent(new CustomEvent('selection-change', { detail: { selectedItems: [item] } }));
      await wrapper.vm.$nextTick();
    };

    // Select tech_stack
    await pickCategory('tech_stack');
    expect(wrapper.findAll('[data-memory-category]').length).toBe(1);
    expect(wrapper.find('[data-memory-category="tech_stack"]').exists()).toBe(true);

    // Select empty category -> empty-filtered copy
    await pickCategory('learning_goals');
    expect(wrapper.find('[data-testid="memory-empty-filtered"]').exists()).toBe(true);

    // Back to All
    await pickCategory('all');
    expect(wrapper.findAll('[data-memory-category]').length).toBe(2);
    wrapper.unmount();
  });

  it('6. handles Add memory outcomes: applied, blocked, skipped, and limit_reached', async () => {
    let addResponse: any = { status: 'applied', action: 'created', memory: { ID: 'mem-3' } };
    let profileCalls = 0;
    const postedAdds: any[] = [];

    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        profileCalls++;
        return jsonResponse(makeProfile());
      }
      if (url === '/api/addDeveloperMemory') {
        postedAdds.push(JSON.parse(init?.body as string));
        return jsonResponse(addResponse);
      }
      throw new Error(`unexpected: ${url}`);
    }));

    const wrapper = mount(JouleMemory);
    await flushPromises();

    // blocked guardrail message keeps user input
    addResponse = { status: 'blocked', reasonCode: 'secret_detected', userMessage: 'Not saved — looks like a credential.' };
    (wrapper.vm as any).newContent = 'api_key=supersecret12345';
    await (wrapper.vm as any).onAddMemory();
    await flushPromises();
    expect(wrapper.find('[data-testid="memory-feedback"]').text()).toContain('looks like a credential');
    expect((wrapper.vm as any).newContent).toBe('api_key=supersecret12345');

    // limit_reached
    addResponse = { status: 'limit_reached', userMessage: 'You have reached the 100-memory limit.' };
    await (wrapper.vm as any).onAddMemory();
    await flushPromises();
    expect(wrapper.find('[data-testid="memory-feedback"]').text()).toContain('100-memory limit');

    // skipped duplicate clears input + shows info strip
    addResponse = { status: 'skipped', userMessage: 'Already saved in your memories.' };
    (wrapper.vm as any).newContent = 'Uses CAP with TypeScript';
    await (wrapper.vm as any).onAddMemory();
    await flushPromises();
    expect(wrapper.find('[data-testid="memory-feedback"]').attributes('design')).toBe('Information');
    expect((wrapper.vm as any).newContent).toBe('');

    // applied -> select category via real DOM change event, clears input, broadcasts, reloads profile, shows toast
    addResponse = { status: 'applied', action: 'created', memory: { ID: 'mem-3' } };
    const addSelectEl = wrapper.find('[data-testid="memory-add-category"]').element;
    addSelectEl.dispatchEvent(new CustomEvent('change', { detail: { selectedOption: { value: 'learning_goals' } } }));
    await wrapper.vm.$nextTick();

    (wrapper.vm as any).newContent = 'Learning ABAP Cloud RAP';
    await (wrapper.vm as any).onAddMemory();
    await flushPromises();

    expect(postedAdds.at(-1)).toEqual({ category: 'learning_goals', content: 'Learning ABAP Cloud RAP' });
    expect((wrapper.vm as any).newContent).toBe('');
    expect(profileCalls).toBe(2);
    expect(FakeBroadcastChannel.instances[0].posted).toContainEqual({ type: 'memory-changed' });
    expect((wrapper.vm as any).toastMessage).toBe('Memory saved.');
    wrapper.unmount();
  });

  it('7. handles inline Edit (applied, blocked, skipped, 404 stale refresh, cancel) via DOM events', async () => {
    let updateStatus = 200;
    let updateResponse: any = { status: 'applied', action: 'updated' };
    let profileCalls = 0;
    const postedUpdates: any[] = [];

    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        profileCalls++;
        return jsonResponse(makeProfile());
      }
      if (url === '/api/updateDeveloperMemory') {
        postedUpdates.push(JSON.parse(init?.body as string));
        return jsonResponse(updateResponse, updateStatus);
      }
      throw new Error(`unexpected: ${url}`);
    }));

    const wrapper = mount(JouleMemory);
    await flushPromises();

    // Start edit on mem-1
    await wrapper.find('[data-testid="memory-edit-mem-1"]').trigger('click');
    await wrapper.vm.$nextTick();
    expect((wrapper.vm as any).editingId).toBe('mem-1');
    const editSel = wrapper.find('[data-testid="memory-edit-category"]').element as any;
    expect(editSel.value).toBe('tech_stack');

    // Blocked stays in edit mode
    updateStatus = 200;
    updateResponse = { status: 'blocked', userMessage: 'Blocked personal email.' };
    (wrapper.vm as any).editContent = 'Email is dev@example.com';
    await wrapper.find('[data-testid="memory-edit-save"]').trigger('click');
    await flushPromises();
    expect((wrapper.vm as any).editingId).toBe('mem-1');
    expect(wrapper.find('[data-testid="memory-feedback"]').text()).toContain('Blocked personal email.');

    // 404 exits edit mode, shows stale-memory notice, and refreshes profile
    updateStatus = 404;
    updateResponse = { error: { message: 'Memory not found' } };
    const before404Calls = profileCalls;
    await wrapper.find('[data-testid="memory-edit-save"]').trigger('click');
    await flushPromises();
    expect((wrapper.vm as any).editingId).toBeNull();
    expect(wrapper.find('[data-testid="memory-feedback"]').text()).toContain('already deleted');
    expect(profileCalls).toBe(before404Calls + 1);

    // Skipped exits edit mode with Information strip
    updateStatus = 200;
    updateResponse = { status: 'skipped', userMessage: 'No change needed.' };
    await wrapper.find('[data-testid="memory-edit-mem-1"]').trigger('click');
    await wrapper.vm.$nextTick();
    await wrapper.find('[data-testid="memory-edit-save"]').trigger('click');
    await flushPromises();
    expect((wrapper.vm as any).editingId).toBeNull();
    expect(wrapper.find('[data-testid="memory-feedback"]').attributes('design')).toBe('Information');

    // Start edit again + Cancel
    await wrapper.find('[data-testid="memory-edit-mem-1"]').trigger('click');
    await wrapper.vm.$nextTick();
    await wrapper.find('[data-testid="memory-edit-cancel"]').trigger('click');
    expect((wrapper.vm as any).editingId).toBeNull();

    // Start edit + real DOM change on edit <ui5-select> + Applied
    updateStatus = 200;
    updateResponse = { status: 'applied', action: 'updated' };
    await wrapper.find('[data-testid="memory-edit-mem-1"]').trigger('click');
    await wrapper.vm.$nextTick();
    wrapper.find('[data-testid="memory-edit-category"]').element.dispatchEvent(
      new CustomEvent('change', { detail: { selectedOption: { value: 'response_preferences' } } })
    );
    await wrapper.vm.$nextTick();
    (wrapper.vm as any).editContent = 'Prefers TypeScript CAP examples';
    await wrapper.find('[data-testid="memory-edit-save"]').trigger('click');
    await flushPromises();

    expect(postedUpdates.at(-1)).toEqual({
      memoryId: 'mem-1',
      category: 'response_preferences',
      content: 'Prefers TypeScript CAP examples',
    });
    expect((wrapper.vm as any).editingId).toBeNull();
    expect((wrapper.vm as any).toastMessage).toBe('Memory updated.');
    wrapper.unmount();
  });

  it('8. deletes a memory with hard: true, refreshes on 404, and surfaces 500 errors', async () => {
    let deleteStatus = 200;
    let profileCalls = 0;
    const postedDeletes: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        profileCalls++;
        return jsonResponse(makeProfile());
      }
      if (url === '/api/deleteDeveloperMemory') {
        postedDeletes.push(JSON.parse(init?.body as string));
        return jsonResponse(deleteStatus === 200 ? { status: 'applied' } : {}, deleteStatus);
      }
      throw new Error(`unexpected: ${url}`);
    }));

    const wrapper = mount(JouleMemory);
    await flushPromises();

    await wrapper.find('[data-testid="memory-delete-mem-2"]').trigger('click');
    await flushPromises();
    expect(postedDeletes[0]).toEqual({ memoryId: 'mem-2', hard: true });
    expect((wrapper.vm as any).toastMessage).toBe('Memory deleted.');

    // 404 refreshes profile and informs user
    deleteStatus = 404;
    const before404Calls = profileCalls;
    await wrapper.find('[data-testid="memory-delete-mem-1"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="memory-feedback"]').text()).toContain('already deleted');
    expect(profileCalls).toBe(before404Calls + 1);

    // 500 error
    deleteStatus = 500;
    await wrapper.find('[data-testid="memory-delete-mem-1"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="memory-feedback"]').text()).toContain('Could not delete memory');
    wrapper.unmount();
  });

  it('9. drives Clear All <ui5-dialog> imperatively via .open (open, cancel, confirm)', async () => {
    let clearCalled = 0;
    let currentItems = makeProfile().items;

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        return jsonResponse(makeProfile({ items: currentItems, count: currentItems.length }));
      }
      if (url === '/api/clearAllDeveloperMemories') {
        clearCalled++;
        currentItems = [];
        return jsonResponse({ deletedCount: 2 });
      }
      throw new Error(`unexpected: ${url}`);
    }));

    const wrapper = mount(JouleMemory);
    await flushPromises();

    const dlgEl = wrapper.find('[data-testid="memory-clear-dialog"]').element as any;
    expect(dlgEl.hasAttribute('open')).toBe(false);
    expect(dlgEl.open).toBe(false);

    // Open -> Cancel
    await wrapper.find('[data-testid="memory-clear-all-btn"]').trigger('click');
    expect(dlgEl.open).toBe(true);
    await wrapper.find('[data-testid="memory-clear-cancel"]').trigger('click');
    expect(dlgEl.open).toBe(false);
    expect(clearCalled).toBe(0);

    // Open -> Confirm
    await wrapper.find('[data-testid="memory-clear-all-btn"]').trigger('click');
    expect(dlgEl.open).toBe(true);
    await wrapper.find('[data-testid="memory-clear-confirm"]').trigger('click');
    await flushPromises();

    expect(clearCalled).toBe(1);
    expect(dlgEl.open).toBe(false);
    expect((wrapper.vm as any).count).toBe(0);
    expect((wrapper.vm as any).toastMessage).toBe('All memories cleared.');
    expect(FakeBroadcastChannel.instances[0].posted).toContainEqual({ type: 'memory-changed' });
    wrapper.unmount();
  });

  it('10. exports JSON and Markdown with deferred URL.revokeObjectURL while preserving constructible URL', async () => {
    vi.useFakeTimers();
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-memory-url');
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    // Verify global URL remains constructible
    expect(new URL('https://developers.sap.com/me/#joule-memory').hash).toBe('#joule-memory');

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        return jsonResponse(makeProfile());
      }
      if (url === "/api/exportDeveloperMemories(format='json')") {
        return jsonResponse({
          filename: 'joule-memory-2026-12-15.json',
          mimeType: 'application/json;charset=utf-8',
          content: '{"memories":[]}',
        });
      }
      if (url === "/api/exportDeveloperMemories(format='markdown')") {
        return jsonResponse({
          filename: 'joule-memory-2026-12-15.md',
          mimeType: 'text/markdown;charset=utf-8',
          content: '# Joule Developer Memory Export',
        });
      }
      throw new Error(`unexpected: ${url}`);
    }));

    const wrapper = mount(JouleMemory);
    try {
      await flushPromises();

      await wrapper.find('[data-testid="memory-export-json"]').trigger('click');
      await flushPromises();
      expect(createUrlSpy).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      // Must be deferred, NOT revoked synchronously
      expect(revokeUrlSpy).not.toHaveBeenCalled();
      vi.runAllTimers();
      expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-memory-url');

      await wrapper.find('[data-testid="memory-export-markdown"]').trigger('click');
      await flushPromises();
      expect(createUrlSpy).toHaveBeenCalledTimes(2);
      expect(clickSpy).toHaveBeenCalledTimes(2);
      expect(revokeUrlSpy).toHaveBeenCalledTimes(1);
      vi.runAllTimers();
      expect(revokeUrlSpy).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      wrapper.unmount();
    }
  });

  it('11. validates conceptSlug before rendering /concepts/<slug>/ anchors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(makeProfile({
      count: 3,
      items: [
        { ID: 'm-ok', category: 'tech_stack', content: 'Uses CAP', source: 'manual', conceptSlug: 'abap-cloud', conceptName: 'ABAP Cloud' },
        { ID: 'm-xss', category: 'tech_stack', content: 'Unsafe 1', source: 'manual', conceptSlug: 'javascript:alert(1)', conceptName: 'XSS' },
        { ID: 'm-trav', category: 'tech_stack', content: 'Unsafe 2', source: 'manual', conceptSlug: '../admin', conceptName: 'Traversal' },
      ],
    }))));

    const wrapper = mount(JouleMemory);
    await flushPromises();

    const links = wrapper.findAll('[data-testid="memory-concept-link"]');
    expect(links.length).toBe(1);
    expect(links[0].attributes('href')).toBe('/concepts/abap-cloud/');
    expect(links[0].text()).toBe('ABAP Cloud');
    wrapper.unmount();
  });

  it('12. syncs across tabs via BroadcastChannel("joule-memory") on receive and closes on unmount', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++;
      const content = calls === 1 ? 'Uses CAP' : 'Uses CAP + Fiori Elements';
      return jsonResponse(makeProfile({
        count: 1,
        items: [{ ID: 'm1', category: 'tech_stack', content, source: 'chat_explicit' }],
      }));
    }));

    const wrapper = mount(JouleMemory);
    await flushPromises();
    expect(FakeBroadcastChannel.instances.length).toBe(1);
    expect(FakeBroadcastChannel.instances[0].name).toBe('joule-memory');
    expect(wrapper.text()).toContain('Uses CAP');

    // Incoming message from #joule-panel or another tab triggers silent reload
    FakeBroadcastChannel.instances[0].emit({ type: 'memory-changed' });
    await flushPromises();
    expect(calls).toBe(2);
    expect(wrapper.text()).toContain('Uses CAP + Fiori Elements');

    wrapper.unmount();
    expect(FakeBroadcastChannel.instances[0].closed).toBe(true);
  });
});
