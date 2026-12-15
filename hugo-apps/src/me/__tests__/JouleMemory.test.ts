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
    vi.unstubAllGlobals();
  });

  it('1. loads profile on mount, renders capacity counter, and highlights warning at >= 90%', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        return { ok: true, status: 200, json: async () => makeProfile({ count: 90, maxMemories: 100 }) };
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = mount(JouleMemory);
    await flushPromises();
    await wrapper.vm.$nextTick();

    expect(fetchMock).toHaveBeenCalledWith('/api/getDeveloperMemoryProfile()', expect.objectContaining({ credentials: 'include' }));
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
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => makeProfile({ featureEnabled: false }),
    })));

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

  it('3. handles first-load error with Retry button and 401 sign-in message', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls++;
      if (calls === 1) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => makeProfile() };
    });
    vi.stubGlobal('fetch', fetchMock);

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
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })));
    const authWrapper = mount(JouleMemory);
    await flushPromises();
    expect(authWrapper.find('[data-testid="memory-auth-strip"]').text()).toContain('Please sign in');
    authWrapper.unmount();
  });

  it('4. toggles Enable/Pause & opt-in Auto-save switches, disables auto-save when paused, and reverts on 503', async () => {
    const posts: any[] = [];
    let failSettings = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        return { ok: true, status: 200, json: async () => makeProfile() };
      }
      if (url === '/api/setDeveloperMemorySettings') {
        const body = JSON.parse(init?.body as string);
        posts.push(body);
        if (failSettings) return { ok: false, status: 503, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => body };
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

  it('5. filters grouped memories by category via <ui5-segmented-button>', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => makeProfile(),
    })));

    const wrapper = mount(JouleMemory);
    await flushPromises();

    expect(wrapper.findAll('[data-memory-category]').length).toBe(2);

    // Select tech_stack
    const seg = wrapper.find('[data-testid="memory-category-filter"]');
    await (wrapper.vm as any).onFilterChange({
      detail: { selectedItems: [{ dataset: { category: 'tech_stack' } }] },
    });
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll('[data-memory-category]').length).toBe(1);
    expect(wrapper.find('[data-memory-category="tech_stack"]').exists()).toBe(true);

    // Select empty category -> empty-filtered copy
    await (wrapper.vm as any).onFilterChange({
      detail: { selectedItems: [{ dataset: { category: 'learning_goals' } }] },
    });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-testid="memory-empty-filtered"]').exists()).toBe(true);

    // Back to All
    await (wrapper.vm as any).onFilterChange({
      detail: { selectedItems: [{ dataset: { category: 'all' } }] },
    });
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll('[data-memory-category]').length).toBe(2);
    expect(seg.exists()).toBe(true);
    wrapper.unmount();
  });

  it('6. handles Add memory outcomes: applied, blocked, skipped, and limit_reached', async () => {
    let addResponse: any = { status: 'applied', action: 'created', memory: { ID: 'mem-3' } };
    let profileCalls = 0;
    const postedAdds: any[] = [];

    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        profileCalls++;
        return { ok: true, status: 200, json: async () => makeProfile() };
      }
      if (url === '/api/addDeveloperMemory') {
        postedAdds.push(JSON.parse(init?.body as string));
        return { ok: true, status: 200, json: async () => addResponse };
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

    // applied -> clears input, broadcasts, reloads profile, shows toast
    addResponse = { status: 'applied', action: 'created', memory: { ID: 'mem-3' } };
    await (wrapper.vm as any).onAddCategoryChange({ detail: { selectedOption: { value: 'learning_goals' } } });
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

  it('7. handles inline Edit (applied, blocked, skipped, cancel) with imperative select sync', async () => {
    let updateResponse: any = { status: 'applied', action: 'updated' };
    const postedUpdates: any[] = [];

    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        return { ok: true, status: 200, json: async () => makeProfile() };
      }
      if (url === '/api/updateDeveloperMemory') {
        postedUpdates.push(JSON.parse(init?.body as string));
        return { ok: true, status: 200, json: async () => updateResponse };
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
    updateResponse = { status: 'blocked', userMessage: 'Blocked personal email.' };
    (wrapper.vm as any).editContent = 'Email is dev@example.com';
    await (wrapper.vm as any).onSaveEdit(makeProfile().items[0]);
    await flushPromises();
    expect((wrapper.vm as any).editingId).toBe('mem-1');
    expect(wrapper.find('[data-testid="memory-feedback"]').text()).toContain('Blocked personal email.');

    // Skipped exits edit mode with Information strip
    updateResponse = { status: 'skipped', userMessage: 'No change needed.' };
    await (wrapper.vm as any).onSaveEdit(makeProfile().items[0]);
    await flushPromises();
    expect((wrapper.vm as any).editingId).toBeNull();
    expect(wrapper.find('[data-testid="memory-feedback"]').attributes('design')).toBe('Information');

    // Start edit again + Cancel
    await wrapper.find('[data-testid="memory-edit-mem-1"]').trigger('click');
    await wrapper.vm.$nextTick();
    await wrapper.find('[data-testid="memory-edit-cancel"]').trigger('click');
    expect((wrapper.vm as any).editingId).toBeNull();

    // Start edit + Applied
    updateResponse = { status: 'applied', action: 'updated' };
    await wrapper.find('[data-testid="memory-edit-mem-1"]').trigger('click');
    await wrapper.vm.$nextTick();
    (wrapper.vm as any).onEditCategoryChange({ detail: { selectedOption: { value: 'response_preferences' } } });
    (wrapper.vm as any).editContent = 'Prefers TypeScript CAP examples';
    await (wrapper.vm as any).onSaveEdit(makeProfile().items[0]);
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

  it('8. deletes a memory with hard: true and surfaces delete errors', async () => {
    let failDelete = false;
    const postedDeletes: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        return { ok: true, status: 200, json: async () => makeProfile() };
      }
      if (url === '/api/deleteDeveloperMemory') {
        postedDeletes.push(JSON.parse(init?.body as string));
        if (failDelete) return { ok: false, status: 500, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ status: 'applied' }) };
      }
      throw new Error(`unexpected: ${url}`);
    }));

    const wrapper = mount(JouleMemory);
    await flushPromises();

    await wrapper.find('[data-testid="memory-delete-mem-2"]').trigger('click');
    await flushPromises();
    expect(postedDeletes[0]).toEqual({ memoryId: 'mem-2', hard: true });
    expect((wrapper.vm as any).toastMessage).toBe('Memory deleted.');

    failDelete = true;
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
        return { ok: true, status: 200, json: async () => makeProfile({ items: currentItems, count: currentItems.length }) };
      }
      if (url === '/api/clearAllDeveloperMemories') {
        clearCalled++;
        currentItems = [];
        return { ok: true, status: 200, json: async () => ({ deletedCount: 2 }) };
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

  it('10. exports JSON and Markdown with deferred URL.revokeObjectURL', async () => {
    vi.useFakeTimers();
    const createUrlSpy = vi.fn(() => 'blob:mock-memory-url');
    const revokeUrlSpy = vi.fn();
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: createUrlSpy,
      revokeObjectURL: revokeUrlSpy,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/getDeveloperMemoryProfile()') {
        return { ok: true, status: 200, json: async () => makeProfile() };
      }
      if (url === "/api/exportDeveloperMemories(format='json')") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            filename: 'joule-memory-2026-12-15.json',
            mimeType: 'application/json;charset=utf-8',
            content: '{"memories":[]}',
          }),
        };
      }
      if (url === "/api/exportDeveloperMemories(format='markdown')") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            filename: 'joule-memory-2026-12-15.md',
            mimeType: 'text/markdown;charset=utf-8',
            content: '# Joule Developer Memory Export',
          }),
        };
      }
      throw new Error(`unexpected: ${url}`);
    }));

    const wrapper = mount(JouleMemory);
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

    vi.useRealTimers();
    wrapper.unmount();
  });

  it('11. validates conceptSlug before rendering /concepts/<slug>/ anchors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => makeProfile({
        count: 3,
        items: [
          { ID: 'm-ok', category: 'tech_stack', content: 'Uses CAP', source: 'manual', conceptSlug: 'abap-cloud', conceptName: 'ABAP Cloud' },
          { ID: 'm-xss', category: 'tech_stack', content: 'Unsafe 1', source: 'manual', conceptSlug: 'javascript:alert(1)', conceptName: 'XSS' },
          { ID: 'm-trav', category: 'tech_stack', content: 'Unsafe 2', source: 'manual', conceptSlug: '../admin', conceptName: 'Traversal' },
        ],
      }),
    })));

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
      return {
        ok: true,
        status: 200,
        json: async () => makeProfile({
          count: 1,
          items: [{ ID: 'm1', category: 'tech_stack', content, source: 'chat_explicit' }],
        }),
      };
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
