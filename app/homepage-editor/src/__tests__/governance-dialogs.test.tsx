import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import ValidationPopover from '../components/ValidationPopover';
import RevisionHistoryDrawer, { computeSectionDiff } from '../components/RevisionHistoryDrawer';
import SchedulePublishDialog from '../components/SchedulePublishDialog';
import SharePreviewDialog from '../components/SharePreviewDialog';
import ConflictRecoveryDialog from '../components/ConflictRecoveryDialog';
import { useEditorStore } from '../store/useEditorStore';
import {
  ConflictError,
  saveHomepageDraft,
} from '../api/editorApi';
import {
  _resetCsrfTokenCacheForTests,
  _seedCsrfTokenForTests,
} from '../api/csrf-fetch';

describe('PR 4 Governance Dialogs & Live CAP Client', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    useEditorStore.getState().resetStore('home');
    _resetCsrfTokenCacheForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('ValidationPopover lists diagnostics and focuses offending section on click', () => {
    const store = useEditorStore.getState();
    const hero = store.present.sections.find((s) => s.type === 'hero-banner')!;
    // Introduce a blocking MISSING_ALT_TEXT error on heroVisual
    store.updateSection(hero.id, (sec) => ({
      ...sec,
      heroVisual: { src: 'https://example.com/banner.png', imageAlt: '' },
    }));
    // Select a different section first so Focus demonstrably jumps back to hero
    const other = store.present.sections.find((s) => s.id !== hero.id)!;
    store.selectSection(other.id);

    const onClose = vi.fn();
    render(<ValidationPopover opener="hp-guardrail-pill-btn" open={true} onClose={onClose} />);

    expect(screen.getByTestId('validation-item-MISSING_ALT_TEXT')).toBeTruthy();
    fireEvent.click(screen.getByTestId('validation-jump-0'));

    expect(useEditorStore.getState().selectedSectionId).toBe(hero.id);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('RevisionHistoryDrawer computes section diff, toggles visual preview, and gates rollback on canPublish', () => {
    const docA = useEditorStore.getState().present;
    const docB = structuredClone(docA);
    const heroB = docB.sections.find((s) => s.type === 'hero-banner')!;
    if (heroB.type === 'hero-banner') {
      heroB.headline = 'Changed Headline';
    }
    const diff = computeSectionDiff(docA, docB);
    expect(diff.some((d) => d.id === heroB.id && d.status === 'modified')).toBe(true);

    // Offline render: standard Admin has rollback disabled
    render(<RevisionHistoryDrawer open={true} onClose={vi.fn()} />);
    const rollbackBtn = screen.getByTestId('btn-confirm-rollback') as HTMLButtonElement;
    expect(Boolean(rollbackBtn.disabled)).toBe(true);

    // Visual preview toggle renders SSR HTML
    fireEvent.click(screen.getByTestId('btn-toggle-revision-preview'));
    expect(screen.getByTestId('revision-visual-preview').innerHTML).toContain(
      'developer-homepage',
    );

    // Unlocking SuperAdmin enables Rollback button
    act(() => {
      useEditorStore.getState().setCapabilities({ isSuperAdmin: true });
    });
    expect(Boolean((screen.getByTestId('btn-confirm-rollback') as HTMLButtonElement).disabled)).toBe(
      false,
    );
  });

  it('SchedulePublishDialog supports switching between Publish Now and Schedule Launch', async () => {
    act(() => {
      useEditorStore.getState().setCapabilities({ isSuperAdmin: true });
    });
    const onClose = vi.fn();
    render(<SchedulePublishDialog open={true} onClose={onClose} />);

    expect(screen.getByTestId('btn-confirm-publish-now')).toBeTruthy();

    fireEvent.click(screen.getByTestId('tab-schedule-launch'));
    expect(screen.getByTestId('input-schedule-publish-at')).toBeTruthy();
    expect(screen.getByTestId('input-schedule-unpublish-at')).toBeTruthy();
    expect(screen.getByTestId('btn-confirm-schedule-launch')).toBeTruthy();

    fireEvent.click(screen.getByTestId('tab-publish-now'));
    fireEvent.click(screen.getByTestId('btn-confirm-publish-now'));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('SharePreviewDialog mints a one-time preview URL via csrfFetch and lists/revokes links', async () => {
    _seedCsrfTokenForTests('aaaaaaaa');
    useEditorStore.setState({ serverConnected: true });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/admin/listHomepagePreviewLinks')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                ID: 'link-1',
                pageSlug: 'home',
                revisionNumber: null,
                tokenPrefix: 'aaaaaaaa',
                label: 'Review Link',
                expiresAt: '2026-12-30T00:00:00.000Z',
                revokedAt: null,
                revokedBy: null,
                createdAt: '2026-12-16T00:00:00.000Z',
                createdBy: 'admin',
                isExpired: false,
                isRevoked: false,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/admin/createHomepagePreviewLink')) {
        const headers = new Headers(init?.headers);
        expect(headers.get('x-csrf-token')).toBe('aaaaaaaa');
        return new Response(
          JSON.stringify({
            ID: 'link-2',
            pageSlug: 'home',
            revisionNumber: null,
            token: 'aaaaaaaa00000000',
            tokenPrefix: 'aaaaaaaa',
            previewUrl: '/preview/pages/aaaaaaaa00000000',
            label: 'Stakeholder review (home)',
            expiresAt: '2026-12-19T00:00:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/admin/revokeHomepagePreviewLink')) {
        return new Response(
          JSON.stringify({
            ID: 'link-1',
            revokedAt: '2026-12-16T12:00:00.000Z',
            revokedBy: 'admin',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 200 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    render(<SharePreviewDialog open={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId('btn-revoke-link-link-1')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('btn-create-preview-link'));
    await waitFor(() => {
      expect(screen.getByTestId('created-preview-url').textContent).toBe(
        '/preview/pages/aaaaaaaa00000000',
      );
    });

    fireEvent.click(screen.getByTestId('btn-revoke-link-link-1'));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some((c) => String(c[0]).includes('/admin/revokeHomepagePreviewLink')),
      ).toBe(true);
    });
  });

  it('ConflictRecoveryDialog surfaces on 409 Conflict and allows dismissing or reloading', async () => {
    _seedCsrfTokenForTests('csrf-409');
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: { message: 'Conflict: server draftRevision=5' } }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    await expect(
      saveHomepageDraft({
        pageSlug: 'home',
        document: useEditorStore.getState().present,
        expectedDraftRevision: 1,
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    useEditorStore.setState({
      conflict: { pageSlug: 'home', message: 'Conflict: server draftRevision=5' },
    });

    render(<ConflictRecoveryDialog />);
    expect(screen.getByTestId('conflict-recovery-dialog')).toBeTruthy();

    fireEvent.click(screen.getByTestId('btn-conflict-review-local'));
    expect(useEditorStore.getState().conflict).toBeNull();
  });
});
