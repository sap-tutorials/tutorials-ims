// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/wasm-client', () => ({
  wasmClient: {
    run: vi.fn().mockResolvedValue({
      elapsedMs: 1,
      data: { diagnostics: [], execution: { mode: 'adtClass', console: { entries: [] }, unitTests: [], fuelUsed: 10 } },
    }),
    preview: vi.fn().mockResolvedValue({ elapsedMs: 1, data: { diagnostics: [] } }),
    check: vi.fn().mockResolvedValue({ elapsedMs: 1, data: { diagnostics: [] } }),
    resetDb: vi.fn().mockResolvedValue(undefined),
    disposeProgram: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../lib/workspace-storage', () => ({
  loadWorkspaceDraft: vi.fn().mockResolvedValue(null),
  saveWorkspaceDraft: vi.fn().mockResolvedValue(undefined),
}));

import {
  _resetCloudCsrfTokenForTests,
  fetchCloudWorkspace,
  parseCloudFilesJson,
  resetCloudWorkspace,
  saveCloudWorkspace,
} from '../lib/cloud-workspace';
import { encodeWorkspaceToHash } from '../lib/share-url';
import { loadWorkspaceDraft, saveWorkspaceDraft, type SavedWorkspaceRecord } from '../lib/workspace-storage';
import { STARTER_TEMPLATES } from '../data/starters';
import { clearPendingWorkspaceTimers, usePlaygroundStore } from '../store/usePlaygroundStore';

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

function resetStoreState() {
  clearPendingWorkspaceTimers();
  const initialStarter = STARTER_TEMPLATES[0];
  usePlaygroundStore.setState({
    starterId: initialStarter.id,
    workspaceTitle: initialStarter.title,
    files: initialStarter.files.map((f) => ({ ...f })),
    openTabs: initialStarter.files.map((f) => f.name),
    activeFile: initialStarter.defaultActiveFile || initialStarter.files[0].name,
    toastMessage: null,
    cloudAuth: 'unknown',
    cloudSyncStatus: 'idle',
    cloudRevision: null,
    cloudQuota: null,
    cloudConflict: null,
    cloudError: null,
    pendingLocalImport: null,
    cloudDebounceMs: 4000,
  });
}

describe('cloud-workspace API client', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    _resetCloudCsrfTokenForTests();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('treats 401, 403, and AppRouter HTML login redirects as anonymous', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Unauthorized' }, 401));
    expect(await fetchCloudWorkspace()).toEqual({ authenticated: false });

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Forbidden' }, 403));
    expect(await fetchCloudWorkspace()).toEqual({ authenticated: false });

    fetchMock.mockResolvedValueOnce(htmlResponse('<html><body>Login</body></html>', 200));
    expect(await fetchCloudWorkspace()).toEqual({ authenticated: false });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/getMyAbapWorkspace()');
    expect(init?.credentials).toBe('same-origin');
    expect(init?.headers).toMatchObject({
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    });
  });

  it('parses authenticated workspace payload and filesJson', async () => {
    const cloudFiles = [
      { name: 'zcl_day2.clas.abap', content: 'CLASS zcl_day2 DEFINITION PUBLIC. ENDCLASS.' },
    ];
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        enabled: true,
        exists: true,
        revision: 4,
        starterId: 'modern-abap-hello',
        activeFile: 'zcl_day2.clas.abap',
        isCustomized: true,
        lastClient: 'VS Code ADT',
        expiresAt: '2027-02-01T00:00:00Z',
        fileCount: 1,
        maxFiles: 20,
        rawBytes: 12288,
        maxRawBytes: 262144,
        debounceMs: 2500,
        filesJson: JSON.stringify(cloudFiles),
      })
    );

    const res = await fetchCloudWorkspace();
    expect(res.authenticated).toBe(true);
    if (res.authenticated) {
      expect(res.enabled).toBe(true);
      expect(res.exists).toBe(true);
      expect(res.revision).toBe(4);
      expect(res.debounceMs).toBe(2500);
      expect(res.files).toEqual(cloudFiles);
      expect(res.quota).toEqual({
        fileCount: 1,
        maxFiles: 20,
        rawBytes: 12288,
        maxRawBytes: 262144,
        expiresAt: '2027-02-01T00:00:00Z',
      });
    }
  });

  it('parses both array and wrapped filesJson safely', () => {
    expect(parseCloudFilesJson('[{"name":"a.abap","content":"x"}]')).toEqual([
      { name: 'a.abap', content: 'x' },
    ]);
    expect(parseCloudFilesJson('{"files":[{"name":"b.abap","content":"y"}]}')).toEqual([
      { name: 'b.abap', content: 'y' },
    ]);
    expect(parseCloudFilesJson('not-json')).toEqual([]);
  });

  it('handles HTTP 409 conflict and resetCloudWorkspace response', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          ok: false,
          conflict: true,
          currentRevision: 9,
          lastClient: 'VS Code ADT',
        },
        409
      )
    );

    const saveRes = await saveCloudWorkspace({
      files: [{ name: 'a.abap', content: 'DATA x TYPE i.' }],
      expectedRevision: 8,
      starterId: 'modern-abap-hello',
      activeFile: 'a.abap',
    });
    expect(saveRes).toMatchObject({
      authenticated: true,
      ok: false,
      conflict: true,
      currentRevision: 9,
      lastClient: 'VS Code ADT',
    });

    const resetFiles = [{ name: 'zcl_demo_hello.clas.abap', content: 'CLASS zcl_demo_hello...' }];
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        revision: 10,
        fileCount: 1,
        rawBytes: 512,
        expiresAt: '2027-02-15T00:00:00Z',
        filesJson: JSON.stringify(resetFiles),
      })
    );

    const resetRes = await resetCloudWorkspace();
    expect(resetRes).toEqual({
      authenticated: true,
      ok: true,
      revision: 10,
      fileCount: 1,
      rawBytes: 512,
      expiresAt: '2027-02-15T00:00:00Z',
      files: resetFiles,
    });
  });
});

describe('usePlaygroundStore cloud workspace sync', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    _resetCloudCsrfTokenForTests();
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(loadWorkspaceDraft).mockReset().mockResolvedValue(null);
    vi.mocked(saveWorkspaceDraft).mockReset().mockResolvedValue(undefined);
    history.replaceState(null, '', '/abap-playground/');
    resetStoreState();
  });

  afterEach(() => {
    clearPendingWorkspaceTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('falls back silently to anonymous IndexedDB mode on 401 without error banners', async () => {
    const localDraft: SavedWorkspaceRecord = {
      id: 'current',
      starterId: 'modern-abap-hello',
      title: 'Local Draft Title',
      activeFile: 'zcl_local.clas.abap',
      files: [{ name: 'zcl_local.clas.abap', content: 'out->write( `local` ).' }],
      updatedAt: 1700000000000,
    };
    vi.mocked(loadWorkspaceDraft).mockResolvedValueOnce(localDraft);
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Unauthorized' }, 401));

    await usePlaygroundStore.getState().bootstrap();

    const s = usePlaygroundStore.getState();
    expect(s.cloudAuth).toBe('anonymous');
    expect(s.cloudSyncStatus).toBe('idle');
    expect(s.cloudError).toBeNull();
    expect(s.cloudConflict).toBeNull();
    expect(s.files).toEqual(localDraft.files);

    // Editing in anonymous mode saves locally only, never calling saveMyAbapWorkspace
    usePlaygroundStore.getState().updateFileContent('zcl_local.clas.abap', 'out->write( `v2` ).');
    await vi.advanceTimersByTimeAsync(5000);

    expect(saveWorkspaceDraft).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1); // Only initial GET probe
  });

  it('loads persisted cloud workspace on Day 2 and debounces saves with signature deduplication', async () => {
    const day2Files = [
      { name: 'zcl_day2.clas.abap', content: 'out->write( `Day 2` ).' },
      { name: 'zi_day2.ddls.asddls', content: 'define view entity ZI_Day2 as select from /dmo/carrier { key carrier_id }' },
    ];
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        enabled: true,
        exists: true,
        revision: 7,
        starterId: 'modern-abap-hello',
        activeFile: 'zcl_day2.clas.abap',
        isCustomized: true,
        lastClient: 'Web Playground',
        expiresAt: '2027-02-01T00:00:00Z',
        fileCount: 2,
        maxFiles: 20,
        rawBytes: 12288,
        maxRawBytes: 262144,
        debounceMs: 3000,
        filesJson: JSON.stringify(day2Files),
      })
    );

    await usePlaygroundStore.getState().bootstrap();

    let s = usePlaygroundStore.getState();
    expect(s.cloudAuth).toBe('authenticated');
    expect(s.cloudSyncStatus).toBe('synced');
    expect(s.cloudRevision).toBe(7);
    expect(s.cloudDebounceMs).toBe(3000);
    expect(s.files).toEqual(day2Files);
    expect(s.cloudQuota).toMatchObject({
      fileCount: 2,
      maxFiles: 20,
      rawBytes: 12288,
      maxRawBytes: 262144,
    });

    // Switching tabs without modifying files should NOT trigger a cloud save
    usePlaygroundStore.getState().selectFile('zi_day2.ddls.asddls');
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Editing and reverting back to synced content before debounce expires -> no-op dedup!
    usePlaygroundStore.getState().updateFileContent('zcl_day2.clas.abap', 'out->write( `temp` ).');
    await vi.advanceTimersByTimeAsync(1000);
    usePlaygroundStore.getState().updateFileContent('zcl_day2.clas.abap', 'out->write( `Day 2` ).');
    await vi.advanceTimersByTimeAsync(4000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Rapid edits debounce into a single save after 3000ms
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        revision: 8,
        fileCount: 2,
        rawBytes: 12400,
        compressedBytes: 900,
        isCustomized: true,
        expiresAt: '2027-02-02T00:00:00Z',
        conflict: false,
      })
    );

    usePlaygroundStore.getState().updateFileContent('zcl_day2.clas.abap', 'out->write( `Edit 1` ).');
    await vi.advanceTimersByTimeAsync(1500);
    usePlaygroundStore.getState().updateFileContent('zcl_day2.clas.abap', 'out->write( `Edit 2` ).');
    await vi.advanceTimersByTimeAsync(2999);
    expect(fetchMock).toHaveBeenCalledTimes(1); // Not fired yet

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [saveUrl, saveInit] = fetchMock.mock.calls[1];
    expect(saveUrl).toBe('/api/saveMyAbapWorkspace');
    const sentBody = JSON.parse(String(saveInit?.body));
    expect(sentBody.expectedRevision).toBe(7);
    expect(JSON.parse(sentBody.filesJson)[0].content).toBe('out->write( `Edit 2` ).');

    s = usePlaygroundStore.getState();
    expect(s.cloudSyncStatus).toBe('synced');
    expect(s.cloudRevision).toBe(8);
    expect(s.cloudQuota?.rawBytes).toBe(12400);
  });

  it('protects cloud workspace on #ws= share links until user explicitly saves to sandbox', async () => {
    const sharedFiles = [{ name: 'zcl_shared.clas.abap', content: 'out->write( `Shared` ).' }];
    const hash = await encodeWorkspaceToHash(sharedFiles, 'zcl_shared.clas.abap', 'Shared Snippet');
    history.replaceState(null, '', `/abap-playground/#${hash}`);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        enabled: true,
        exists: true,
        revision: 5,
        starterId: 'modern-abap-hello',
        activeFile: 'zcl_mine.clas.abap',
        fileCount: 1,
        maxFiles: 20,
        rawBytes: 1024,
        maxRawBytes: 262144,
        debounceMs: 2000,
        filesJson: JSON.stringify([{ name: 'zcl_mine.clas.abap', content: 'mine' }]),
      })
    );

    await usePlaygroundStore.getState().bootstrap();

    let s = usePlaygroundStore.getState();
    expect(s.cloudAuth).toBe('authenticated');
    expect(s.cloudSyncStatus).toBe('share-preview');
    expect(s.cloudRevision).toBe(5);
    expect(s.files).toEqual(sharedFiles);

    // Editing in share-preview must NEVER auto-overwrite user's cloud sandbox
    usePlaygroundStore.getState().updateFileContent('zcl_shared.clas.abap', 'out->write( `Tweaked` ).');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Explicit Save to My Sandbox adopts it cleanly
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        revision: 6,
        fileCount: 1,
        rawBytes: 200,
        conflict: false,
      })
    );

    await usePlaygroundStore.getState().saveShareToCloudSandbox();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const savePayload = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(savePayload.expectedRevision).toBe(5);
    expect(JSON.parse(savePayload.filesJson)[0].content).toBe('out->write( `Tweaked` ).');

    s = usePlaygroundStore.getState();
    expect(s.cloudSyncStatus).toBe('synced');
    expect(s.cloudRevision).toBe(6);
    expect(window.location.hash).toBe('');
  });

  it('pauses autosave on 409 conflict and supports both reloadFromCloud and overwriteCloudWithLocal', async () => {
    const initialFiles = [{ name: 'zcl_app.clas.abap', content: 'v1' }];
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        enabled: true,
        exists: true,
        revision: 3,
        starterId: 'modern-abap-hello',
        activeFile: 'zcl_app.clas.abap',
        fileCount: 1,
        maxFiles: 20,
        rawBytes: 512,
        maxRawBytes: 262144,
        debounceMs: 1000,
        filesJson: JSON.stringify(initialFiles),
      })
    );

    await usePlaygroundStore.getState().bootstrap();

    // Save fails with 409 conflict (e.g. edited in VS Code ADT)
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          ok: false,
          conflict: true,
          currentRevision: 5,
          lastClient: 'VS Code ADT',
        },
        409
      )
    );

    usePlaygroundStore.getState().updateFileContent('zcl_app.clas.abap', 'local v2');
    await vi.advanceTimersByTimeAsync(1000);

    let s = usePlaygroundStore.getState();
    expect(s.cloudSyncStatus).toBe('conflict');
    expect(s.cloudConflict).toEqual({
      currentRevision: 5,
      lastClient: 'VS Code ADT',
    });

    // Further edits while conflicted must NOT fire cloud autosave
    usePlaygroundStore.getState().updateFileContent('zcl_app.clas.abap', 'local v3');
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Overwrite with local uses cloudConflict.currentRevision (5)
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        revision: 6,
        fileCount: 1,
        rawBytes: 600,
        conflict: false,
      })
    );

    await usePlaygroundStore.getState().overwriteCloudWithLocal();
    const overwriteBody = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
    expect(overwriteBody.expectedRevision).toBe(5);
    expect(JSON.parse(overwriteBody.filesJson)[0].content).toBe('local v3');

    s = usePlaygroundStore.getState();
    expect(s.cloudSyncStatus).toBe('synced');
    expect(s.cloudRevision).toBe(6);
    expect(s.cloudConflict).toBeNull();

    // Now simulate another conflict and resolve via reloadFromCloud()
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: false,
        conflict: true,
        currentRevision: 8,
        lastClient: 'VS Code ADT',
      })
    );
    usePlaygroundStore.getState().updateFileContent('zcl_app.clas.abap', 'local v4');
    await vi.advanceTimersByTimeAsync(1000);
    expect(usePlaygroundStore.getState().cloudSyncStatus).toBe('conflict');

    const latestCloudFiles = [{ name: 'zcl_app.clas.abap', content: 'from vscode rev 8' }];
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        enabled: true,
        exists: true,
        revision: 8,
        starterId: 'modern-abap-hello',
        activeFile: 'zcl_app.clas.abap',
        fileCount: 1,
        maxFiles: 20,
        rawBytes: 700,
        maxRawBytes: 262144,
        debounceMs: 1000,
        filesJson: JSON.stringify(latestCloudFiles),
      })
    );

    await usePlaygroundStore.getState().reloadFromCloud();

    s = usePlaygroundStore.getState();
    expect(s.cloudSyncStatus).toBe('synced');
    expect(s.cloudRevision).toBe(8);
    expect(s.cloudConflict).toBeNull();
    expect(s.files).toEqual(latestCloudFiles);
  });

  it('surfaces non-blocking warning on quota_exceeded / daily_flush_limit without retry loop', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        enabled: true,
        exists: true,
        revision: 1,
        starterId: 'modern-abap-hello',
        activeFile: 'zcl_a.clas.abap',
        fileCount: 1,
        maxFiles: 20,
        rawBytes: 100,
        maxRawBytes: 262144,
        debounceMs: 1000,
        filesJson: JSON.stringify([{ name: 'zcl_a.clas.abap', content: 'a' }]),
      })
    );
    await usePlaygroundStore.getState().bootstrap();

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: false,
        revision: 1,
        fileCount: 1,
        rawBytes: 100,
        errorCode: 'daily_flush_limit',
        message: 'Daily cloud save limit reached.',
      })
    );

    usePlaygroundStore.getState().updateFileContent('zcl_a.clas.abap', 'a2');
    await vi.advanceTimersByTimeAsync(1000);

    expect(usePlaygroundStore.getState().cloudSyncStatus).toBe('error');
    expect(usePlaygroundStore.getState().cloudError).toBe('Daily cloud save limit reached.');

    // No runaway retry loop
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    usePlaygroundStore.getState().dismissCloudError();
    expect(usePlaygroundStore.getState().cloudError).toBeNull();
  });

  it('offers one-click local draft import when server workspace does not exist yet', async () => {
    const customDraft: SavedWorkspaceRecord = {
      id: 'current',
      starterId: 'modern-abap-hello',
      title: 'My Browser Draft',
      activeFile: 'zcl_custom.clas.abap',
      files: [{ name: 'zcl_custom.clas.abap', content: 'out->write( `custom draft` ).' }],
      updatedAt: 1700000000000,
    };
    vi.mocked(loadWorkspaceDraft).mockResolvedValueOnce(customDraft);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        enabled: true,
        exists: false,
        revision: 0,
        fileCount: 0,
        maxFiles: 20,
        rawBytes: 0,
        maxRawBytes: 262144,
        debounceMs: 4000,
        filesJson: null,
      })
    );

    await usePlaygroundStore.getState().bootstrap();

    let s = usePlaygroundStore.getState();
    expect(s.cloudAuth).toBe('authenticated');
    expect(s.cloudRevision).toBe(0);
    expect(s.pendingLocalImport).toEqual(customDraft);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        revision: 1,
        fileCount: 1,
        rawBytes: 256,
        conflict: false,
      })
    );

    await usePlaygroundStore.getState().importLocalDraftToCloud();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(body.expectedRevision).toBe(0);
    expect(JSON.parse(body.filesJson)).toEqual(customDraft.files);

    s = usePlaygroundStore.getState();
    expect(s.pendingLocalImport).toBeNull();
    expect(s.files).toEqual(customDraft.files);
    expect(s.cloudSyncStatus).toBe('synced');
    expect(s.cloudRevision).toBe(1);
  });

  it('does not show local draft import prompt when local draft matches a built-in starter', async () => {
    const starter = STARTER_TEMPLATES[0];
    vi.mocked(loadWorkspaceDraft).mockResolvedValueOnce({
      id: 'current',
      starterId: starter.id,
      title: starter.title,
      activeFile: starter.files[0].name,
      files: starter.files.map((f) => ({ ...f })),
      updatedAt: 1700000000000,
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        enabled: true,
        exists: false,
        revision: 0,
        fileCount: 0,
        maxFiles: 20,
        rawBytes: 0,
        maxRawBytes: 262144,
        debounceMs: 4000,
        filesJson: null,
      })
    );

    await usePlaygroundStore.getState().bootstrap();

    expect(usePlaygroundStore.getState().pendingLocalImport).toBeNull();
    expect(usePlaygroundStore.getState().cloudRevision).toBe(0);
  });

  it('captures x-csrf-token on GET and attaches it to POST saves', async () => {
    _resetCloudCsrfTokenForTests();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { enabled: true, exists: false, revision: 0, fileCount: 0, maxFiles: 20, rawBytes: 0, maxRawBytes: 262144, debounceMs: 4000, filesJson: '[]' },
        200,
        { 'x-csrf-token': 'csrf-aaa' }
      )
    );
    const loaded = await fetchCloudWorkspace();
    expect(loaded.authenticated).toBe(true);
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>)['x-csrf-token']).toBe('fetch');

    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, revision: 1, fileCount: 1, rawBytes: 20, conflict: false }));
    const saved = await saveCloudWorkspace({
      files: [{ name: 'zcl_demo.clas.abap', content: 'CLASS zcl_demo DEFINITION. ENDCLASS.' }],
      expectedRevision: 0,
      starterId: 'default',
      activeFile: 'zcl_demo.clas.abap',
    });
    expect(saved.authenticated).toBe(true);
    if (saved.authenticated) expect(saved.ok).toBe(true);
    expect((fetchMock.mock.calls[1][1]?.headers as Record<string, string>)['x-csrf-token']).toBe('csrf-aaa');
  });

  it('refreshes CSRF token from /auth/user and retries once on 403 Required', async () => {
    _resetCloudCsrfTokenForTests();
    // 1st POST hits 403 CSRF required
    fetchMock.mockResolvedValueOnce(
      new Response('Forbidden', { status: 403, headers: { 'x-csrf-token': 'Required' } })
    );
    // Refresh token via GET /auth/user
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ authenticated: true }, 200, { 'x-csrf-token': 'csrf-bbb' })
    );
    // Retry POST succeeds
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, revision: 2, fileCount: 1, rawBytes: 20, conflict: false }));

    const saved = await saveCloudWorkspace({
      files: [{ name: 'zcl_demo.clas.abap', content: 'CLASS zcl_demo DEFINITION. ENDCLASS.' }],
      expectedRevision: 1,
      starterId: 'default',
      activeFile: 'zcl_demo.clas.abap',
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe('/auth/user');
    expect((fetchMock.mock.calls[2][1]?.headers as Record<string, string>)['x-csrf-token']).toBe('csrf-bbb');
    expect(saved.authenticated).toBe(true);
    if (saved.authenticated) {
      expect(saved.ok).toBe(true);
      expect(saved.revision).toBe(2);
    }
  });

  it('keeps authenticated=true on persistent 403 so toolbar badge does not vanish', async () => {
    _resetCloudCsrfTokenForTests();
    fetchMock.mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
    fetchMock.mockResolvedValueOnce(jsonResponse({ authenticated: true }, 200)); // no token header

    const saved = await saveCloudWorkspace({
      files: [{ name: 'zcl_demo.clas.abap', content: 'CLASS zcl_demo DEFINITION. ENDCLASS.' }],
      expectedRevision: 0,
      starterId: 'default',
      activeFile: 'zcl_demo.clas.abap',
    });

    expect(saved.authenticated).toBe(true);
    if (saved.authenticated) {
      expect(saved.ok).toBe(false);
      expect(saved.errorCode).toBe('forbidden');
    }
  });
});
