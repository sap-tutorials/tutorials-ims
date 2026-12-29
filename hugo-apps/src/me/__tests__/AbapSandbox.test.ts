// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import AbapSandbox from '../AbapSandbox.vue';
import { buildAbapGitZipBytes, normalizeAbapGitFilename } from '../abapgit-zip';
import { _resetCsrfTokenCacheForTests, _seedCsrfTokenForTests } from '@shared/csrf-fetch';

function makeStats(overrides: Record<string, any> = {}) {
  return {
    enabled: true,
    exists: true,
    revision: 4,
    fileCount: 3,
    maxFiles: 50,
    rawBytes: 4096,
    maxRawBytes: 512 * 1024,
    compressedBytes: 1536,
    isCustomized: true,
    lastClient: 'vscode',
    lastAccessedAt: '2026-12-28T14:30:00Z',
    expiresAt: '2027-01-27T14:30:00Z',
    expiryWarningSentAt: null,
    warningDaysBeforeDelete: 7,
    ttlDays: 30,
    inWarningWindow: false,
    objectsJson: JSON.stringify([
      { type: 'CLAS', name: 'ZCL_HELLO_WORLD', file: 'zcl_hello_world.clas.abap', active: true, bytes: 1536 },
      { type: 'DDLS', name: 'ZI_TRAVEL_DEMO', file: 'zi_travel_demo.ddls.asddls', active: true, bytes: 1024 },
      { type: 'BDEF', name: 'ZI_TRAVEL_DEMO', file: 'zi_travel_demo.bdef.asbdef', active: false, bytes: 1536 },
    ]),
    ...overrides,
  };
}

function makeWorkspace(overrides: Record<string, any> = {}) {
  return {
    enabled: true,
    exists: true,
    revision: 4,
    starterId: 'abap-cloud-starter',
    activeFile: 'zcl_hello_world.clas.abap',
    isCustomized: true,
    lastClient: 'vscode',
    expiresAt: '2027-01-27T14:30:00Z',
    fileCount: 2,
    maxFiles: 50,
    rawBytes: 2560,
    maxRawBytes: 512 * 1024,
    debounceMs: 1500,
    filesJson: JSON.stringify([
      { name: 'zcl_hello_world.clas.abap', content: 'CLASS zcl_hello_world DEFINITION PUBLIC.\nENDCLASS.\n' },
      { name: 'zi_travel_demo.asddls', content: 'define view entity ZI_TRAVEL_DEMO as select from /dmo/travel { key travel_id }\n' },
    ]),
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

describe('abapgit-zip.ts', () => {
  it('builds a valid PKZIP archive with .abapgit.xml and normalized src/ entries', () => {
    const zip = buildAbapGitZipBytes([
      { name: 'zcl_demo.clas.abap', content: 'CLASS zcl_demo DEFINITION PUBLIC.\nENDCLASS.\n' },
      { name: 'zi_flight.asddls', content: 'define view entity ZI_FLIGHT as select from /dmo/flight { key carrier_id }\n' },
      { name: 'zhello.abap', content: 'WRITE / \'Hello\'.\n' },
    ]);

    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // Local file header signature PK\x03\x04
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    // EOCD signature PK\x05\x06 at the end (no zip comment)
    expect(view.getUint32(zip.length - 22, true)).toBe(0x06054b50);
    // Total entries = 1 (.abapgit.xml) + 3 source files = 4
    expect(view.getUint16(zip.length - 12, true)).toBe(4);

    const decoded = new TextDecoder().decode(zip);
    expect(decoded).toContain('.abapgit.xml');
    expect(decoded).toContain('<STARTING_FOLDER>/src/</STARTING_FOLDER>');
    expect(decoded).toContain('src/zcl_demo.clas.abap');
    expect(decoded).toContain('src/zi_flight.ddls.asddls');
    expect(decoded).toContain('src/zhello.prog.abap');
  });

  it('normalizes abapGit filenames consistently', () => {
    expect(normalizeAbapGitFilename('ZCL_FOO.CLAS.ABAP')).toBe('zcl_foo.clas.abap');
    expect(normalizeAbapGitFilename('src/zi_demo.asbdef')).toBe('zi_demo.bdef.asbdef');
    expect(normalizeAbapGitFilename('zdemo.abap')).toBe('zdemo.prog.abap');
  });
});

describe('AbapSandbox.vue', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T12:00:00Z'));
    _resetCsrfTokenCacheForTests();
    _seedCsrfTokenForTests('TEST-CSRF');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('1. fetches stats on mount, renders storage progress bars, metadata details, and stored objects table', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/getMyAbapWorkspaceStats()') {
        return jsonResponse(makeStats());
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const wrapper = mount(AbapSandbox);
    await flushPromises();
    await wrapper.vm.$nextTick();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/getMyAbapWorkspaceStats()',
      expect.objectContaining({ credentials: 'include' }),
    );

    // Storage stats bars
    expect(wrapper.find('[data-testid="abap-files-count"]').text()).toBe('3 / 50 files');
    expect(wrapper.find('[data-testid="abap-files-progress"]').attributes('value')).toBe('6');
    expect(wrapper.find('[data-testid="abap-bytes-count"]').text()).toBe('4 KB / 512 KB');
    expect(wrapper.find('[data-testid="abap-bytes-progress"]').attributes('value')).toBe('1');

    // Metadata details
    expect(wrapper.find('[data-testid="abap-meta-surface"]').text()).toContain('VS Code ADT');
    expect(wrapper.find('[data-testid="abap-meta-last-active"]').text()).toContain('Dec 28, 2026 UTC');
    expect(wrapper.find('[data-testid="abap-meta-expiry"]').text()).toContain('Jan 27, 2027 UTC');
    expect(wrapper.find('[data-testid="abap-days-remaining"]').text()).toContain('30 days remaining');
    expect(wrapper.find('[data-testid="abap-ttl-note"]').text()).toContain(
      'Educational sandbox — auto-deletes after 30 days of inactivity.',
    );

    // Warning strip hidden when inWarningWindow is false
    expect(wrapper.find('[data-testid="abap-expiry-warning"]').exists()).toBe(false);

    // Stored objects table
    const rows = wrapper.findAll('[data-testid="abap-objects-table"] tbody tr');
    expect(rows.length).toBe(3);
    expect(rows[0].text()).toContain('CLAS');
    expect(rows[0].text()).toContain('ZCL_HELLO_WORLD');
    expect(rows[0].text()).toContain('Active');
    expect(rows[0].text()).toContain('1.5 KB');

    expect(rows[1].text()).toContain('DDLS');
    expect(rows[1].text()).toContain('ZI_TRAVEL_DEMO');
    expect(rows[1].text()).toContain('1 KB');

    expect(rows[2].text()).toContain('BDEF');
    expect(rows[2].text()).toContain('Inactive');

    // Open in Web Playground link
    const link = wrapper.find('[data-testid="abap-open-playground"]');
    expect(link.attributes('href')).toBe('/abap-playground/');

    // Surface formatter covers Web Playground & Default
    expect((wrapper.vm as any).formatLastSurface('web')).toBe('Web Playground');
    expect((wrapper.vm as any).formatLastSurface(null)).toBe('Default');

    wrapper.unmount();
  });

  it('2. renders expiry warning strip when inWarningWindow is true and extends expiry via Keep Sandbox Active', async () => {
    let inWarning = true;
    let expiresAt = '2027-01-03T00:00:00Z';
    const keepAliveCalls: Array<{ body: string; csrf: string | null }> = [];
    let statsCalls = 0;

    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/getMyAbapWorkspaceStats()') {
        statsCalls++;
        return jsonResponse(makeStats({ inWarningWindow: inWarning, expiresAt }));
      }
      if (url === '/api/keepAliveMyAbapWorkspace') {
        const headers = new Headers(init?.headers);
        keepAliveCalls.push({
          body: String(init?.body ?? ''),
          csrf: headers.get('x-csrf-token'),
        });
        inWarning = false;
        expiresAt = '2027-01-28T12:00:00Z';
        return jsonResponse({ ok: true, expiresAt, expiryWarningSentAt: null });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    const wrapper = mount(AbapSandbox);
    await flushPromises();
    await wrapper.vm.$nextTick();

    const strip = wrapper.find('[data-testid="abap-expiry-warning"]');
    expect(strip.exists()).toBe(true);
    expect(strip.attributes('design')).toBe('Critical');
    expect(strip.text()).toContain('Jan 3, 2027 UTC');

    const keepBtn = wrapper.find('[data-testid="abap-keep-alive-btn"]');
    expect(keepBtn.exists()).toBe(true);
    expect(keepBtn.text()).toContain('Keep Sandbox Active');

    await keepBtn.trigger('click');
    await flushPromises();
    await wrapper.vm.$nextTick();

    expect(keepAliveCalls.length).toBe(1);
    expect(keepAliveCalls[0]).toEqual({ body: '{}', csrf: 'TEST-CSRF' });
    expect(statsCalls).toBe(2);
    expect(wrapper.find('[data-testid="abap-expiry-warning"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="abap-meta-expiry"]').text()).toContain('Jan 28, 2027 UTC');
    expect(wrapper.find('[data-testid="abap-feedback"]').attributes('design')).toBe('Positive');
    expect((wrapper.vm as any).toastMessage).toBe('Sandbox kept active.');

    wrapper.unmount();
  });

  it('3. downloads an authentic abapGit .zip via GET /api/getMyAbapWorkspace()', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/getMyAbapWorkspaceStats()') {
        return jsonResponse(makeStats());
      }
      if (url === '/api/getMyAbapWorkspace()') {
        return jsonResponse(makeWorkspace());
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    let capturedBlob: Blob | null = null;
    const createObjectURLSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: any) => {
      capturedBlob = blob as Blob;
      return 'blob:abap-sandbox-test';
    });
    const revokeObjectURLSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const clickedAnchors: Array<{ href: string; download: string }> = [];
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: any) => {
      const el = origCreateElement(tag, options);
      if (tag.toLowerCase() === 'a') {
        el.click = () => {
          clickedAnchors.push({ href: el.getAttribute('href') || '', download: el.getAttribute('download') || '' });
        };
      }
      return el;
    }) as typeof document.createElement);

    const wrapper = mount(AbapSandbox);
    await flushPromises();

    await wrapper.find('[data-testid="abap-download-zip-btn"]').trigger('click');
    await flushPromises();

    expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(capturedBlob).not.toBeNull();
    expect(capturedBlob!.type).toBe('application/zip');
    expect(clickedAnchors).toEqual([
      { href: 'blob:abap-sandbox-test', download: 'abap-cloud-sandbox.zip' },
    ]);

    const zipBytes = new Uint8Array(await capturedBlob!.arrayBuffer());
    const view = new DataView(zipBytes.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50); // PK\x03\x04
    const text = new TextDecoder().decode(zipBytes);
    expect(text).toContain('.abapgit.xml');
    expect(text).toContain('src/zcl_hello_world.clas.abap');
    expect(text).toContain('src/zi_travel_demo.ddls.asddls');
    expect((wrapper.vm as any).toastMessage).toBe('Downloaded abapGit .zip.');

    vi.advanceTimersByTime(10);
    expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:abap-sandbox-test');

    wrapper.unmount();
  });

  it('4. drives Reset confirmation <ui5-dialog> imperatively via .open, calls reset API, clears local caches, and refreshes stats', async () => {
    let resetCalls = 0;
    let isCustomized = true;
    let fileCount = 3;

    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/getMyAbapWorkspaceStats()') {
        return jsonResponse(
          makeStats({
            isCustomized,
            fileCount,
            objectsJson: JSON.stringify(
              isCustomized
                ? [{ type: 'CLAS', name: 'ZCL_CUSTOM', file: 'zcl_custom.clas.abap', active: true, bytes: 900 }]
                : [{ type: 'CLAS', name: 'ZCL_STARTER', file: 'zcl_starter.clas.abap', active: true, bytes: 400 }],
            ),
          }),
        );
      }
      if (url === '/api/resetMyAbapWorkspace') {
        expect(init?.body).toBe('{}');
        resetCalls++;
        isCustomized = false;
        fileCount = 1;
        return jsonResponse({
          ok: true,
          revision: 5,
          fileCount: 1,
          rawBytes: 400,
          expiresAt: '2027-01-28T12:00:00Z',
          filesJson: '[]',
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    // Seed local caches to verify best-effort cleanup
    localStorage.setItem('sap-abap-playground-autosave-v1', '{"dirty":true}');
    const deleteDatabaseMock = vi.fn(() => ({ onerror: null, onblocked: null }));
    vi.stubGlobal('indexedDB', { deleteDatabase: deleteDatabaseMock });

    const wrapper = mount(AbapSandbox);
    await flushPromises();
    await wrapper.vm.$nextTick();

    const dialogEl = wrapper.find('[data-testid="abap-reset-dialog"]').element as any;
    expect(dialogEl.open).toBe(false);
    // Verify no template :open attribute binding was stamped
    expect(wrapper.find('[data-testid="abap-reset-dialog"]').attributes('open')).toBeUndefined();

    // Open dialog imperatively
    await wrapper.find('[data-testid="abap-reset-btn"]').trigger('click');
    await wrapper.vm.$nextTick();
    expect(dialogEl.open).toBe(true);
    expect((wrapper.vm as any).resetDialogOpen).toBe(true);

    // Cancel closes dialog without calling reset API
    await wrapper.find('[data-testid="abap-reset-cancel"]').trigger('click');
    await wrapper.vm.$nextTick();
    expect(dialogEl.open).toBe(false);
    expect(resetCalls).toBe(0);

    // Re-open and confirm reset
    await wrapper.find('[data-testid="abap-reset-btn"]').trigger('click');
    await wrapper.vm.$nextTick();
    expect(dialogEl.open).toBe(true);

    await wrapper.find('[data-testid="abap-reset-confirm"]').trigger('click');
    await flushPromises();
    await wrapper.vm.$nextTick();

    expect(resetCalls).toBe(1);
    expect(dialogEl.open).toBe(false);
    expect(localStorage.getItem('sap-abap-playground-autosave-v1')).toBeNull();
    expect(deleteDatabaseMock).toHaveBeenCalledWith('sap-abap-cloud-playground');

    // Positive strip + toast + refreshed stats
    const fb = wrapper.find('[data-testid="abap-feedback"]');
    expect(fb.exists()).toBe(true);
    expect(fb.attributes('design')).toBe('Positive');
    expect(fb.text()).toContain('ABAP Cloud Sandbox reset to default.');
    expect((wrapper.vm as any).toastMessage).toBe('ABAP Cloud Sandbox reset to default.');
    expect(wrapper.find('[data-testid="abap-files-count"]').text()).toBe('1 / 50 files');
    expect(wrapper.text()).toContain('ZCL_STARTER');

    wrapper.unmount();
  });

  it('5. renders informational message when cloud persistence is disabled (enabled === false)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(makeStats({ enabled: false }))));

    const wrapper = mount(AbapSandbox);
    await flushPromises();
    await wrapper.vm.$nextTick();

    const banner = wrapper.find('[data-testid="abap-disabled-banner"]');
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('design')).toBe('Information');
    expect(banner.text()).toContain('cloud persistence is currently disabled');

    expect(wrapper.find('[data-testid="abap-stats-section"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="abap-objects-table"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="abap-reset-btn"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="abap-open-playground"]').attributes('href')).toBe('/abap-playground/');

    wrapper.unmount();
  });

  it('6. handles initial load error + Retry, 401/HTML auth gates, OData wrapper, and empty objects state', async () => {
    // 500 then recover on Retry with OData { d: ... } wrapper and empty objects
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++;
      if (calls === 1) return jsonResponse({}, 500);
      return jsonResponse({ d: makeStats({ objectsJson: '[]', fileCount: 0, isCustomized: false, lastClient: null }) });
    }));

    const wrapper = mount(AbapSandbox);
    await flushPromises();

    expect(wrapper.find('[data-testid="abap-load-error"]').exists()).toBe(true);
    await wrapper.find('[data-testid="abap-retry-btn"]').trigger('click');
    await flushPromises();

    expect(calls).toBe(2);
    expect(wrapper.find('[data-testid="abap-load-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="abap-objects-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="abap-meta-surface"]').text()).toContain('Default');
    wrapper.unmount();

    // 401 path
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, 401)));
    const auth401 = mount(AbapSandbox);
    await flushPromises();
    expect(auth401.find('[data-testid="abap-auth-strip"]').text()).toContain('Please sign in');
    auth401.unmount();

    // AppRouter 200 text/html login page path
    vi.stubGlobal('fetch', vi.fn(async () => htmlResponse(200, false)));
    const authHtml = mount(AbapSandbox);
    await flushPromises();
    expect(authHtml.find('[data-testid="abap-auth-strip"]').exists()).toBe(true);
    expect(authHtml.find('[data-testid="abap-load-error"]').exists()).toBe(false);
    authHtml.unmount();
  });
});
