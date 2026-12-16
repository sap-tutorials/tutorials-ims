import { useEffect, useMemo, useState } from 'react';
import { Bar } from '@ui5/webcomponents-react/Bar';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { Text } from '@ui5/webcomponents-react/Text';
import {
  renderHomepageLayoutHtml,
  type HomepageLayoutDocument,
} from '@tutorials/homepage-layout';
import {
  getHomepageRevision,
  listHomepageRevisions,
  type ServerRevisionDetail,
  type ServerRevisionSummary,
} from '../api/editorApi';
import { useEditorStore } from '../store/useEditorStore';

interface RevisionHistoryDrawerProps {
  open: boolean;
  onClose: () => void;
}

export interface SectionDiffItem {
  id: string;
  type: string;
  status: 'added' | 'removed' | 'modified' | 'unchanged';
  summary: string;
}

export function computeSectionDiff(
  revisionDoc: HomepageLayoutDocument,
  currentDoc: HomepageLayoutDocument,
): SectionDiffItem[] {
  const revById = new Map(revisionDoc.sections.map((s) => [s.id, s]));
  const curById = new Map(currentDoc.sections.map((s) => [s.id, s]));
  const out: SectionDiffItem[] = [];

  for (const cur of currentDoc.sections) {
    const rev = revById.get(cur.id);
    if (!rev) {
      out.push({
        id: cur.id,
        type: cur.type,
        status: 'added',
        summary: `Added in current draft (${cur.type})`,
      });
    } else if (JSON.stringify(rev) !== JSON.stringify(cur)) {
      out.push({
        id: cur.id,
        type: cur.type,
        status: 'modified',
        summary: `Modified since revision (${cur.type})`,
      });
    } else {
      out.push({
        id: cur.id,
        type: cur.type,
        status: 'unchanged',
        summary: `Unchanged (${cur.type})`,
      });
    }
  }

  for (const rev of revisionDoc.sections) {
    if (!curById.has(rev.id)) {
      out.push({
        id: rev.id,
        type: rev.type,
        status: 'removed',
        summary: `Removed in current draft (${rev.type})`,
      });
    }
  }

  return out;
}

function kindColorScheme(kind: string): string {
  switch (kind) {
    case 'PUBLISHED':
    case 'SCHEDULED_PUBLISH':
      return '8';
    case 'ROLLBACK':
    case 'AUTO_UNPUBLISH':
      return '2';
    case 'DRAFT_SAVE':
      return '5';
    default:
      return '6';
  }
}

export default function RevisionHistoryDrawer({
  open,
  onClose,
}: RevisionHistoryDrawerProps) {
  const activePageSlug = useEditorStore((s) => s.activePageSlug);
  const present = useEditorStore((s) => s.present);
  const capabilities = useEditorStore((s) => s.capabilities);
  const serverConnected = useEditorStore((s) => s.serverConnected);
  const rollbackToRevision = useEditorStore((s) => s.rollbackToRevision);

  const [revisions, setRevisions] = useState<ServerRevisionSummary[]>([]);
  const [selectedRevNumber, setSelectedRevNumber] = useState<number | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<ServerRevisionDetail | null>(null);
  const [showVisualPreview, setShowVisualPreview] = useState(false);
  const [loading, setLoading] = useState(false);
  const [rollingBack, setRollingBack] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSelectedDetail(null);
    setShowVisualPreview(false);

    if (!serverConnected) {
      setRevisions([
        {
          ID: 'offline-rev-1',
          revisionNumber: 1,
          kind: 'SEED',
          contentHash: null,
          commitMessage: 'Initial cold-start workspace seed (offline preview)',
          sectionCount: present.sections.length,
          createdAt: null,
          createdBy: 'system',
        },
      ]);
      setSelectedRevNumber(1);
      setSelectedDetail({
        ID: 'offline-rev-1',
        revisionNumber: 1,
        kind: 'SEED',
        layoutJson: JSON.stringify(present),
        document: present,
        contentHash: null,
        commitMessage: 'Initial cold-start workspace seed (offline preview)',
        sectionCount: present.sections.length,
        createdAt: null,
        createdBy: 'system',
      });
      return;
    }

    let cancelled = false;
    setLoading(true);
    listHomepageRevisions(activePageSlug, 50)
      .then((rows) => {
        if (cancelled) return;
        setRevisions(rows);
        if (rows.length > 0) {
          setSelectedRevNumber(rows[0].revisionNumber);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, activePageSlug, serverConnected, present]);

  useEffect(() => {
    if (!open || !serverConnected || selectedRevNumber == null) return;
    let cancelled = false;
    getHomepageRevision(activePageSlug, selectedRevNumber)
      .then((detail) => {
        if (!cancelled) setSelectedDetail(detail);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [open, activePageSlug, selectedRevNumber, serverConnected]);

  const diffItems = useMemo(() => {
    if (!selectedDetail?.document) return [];
    return computeSectionDiff(selectedDetail.document, present);
  }, [selectedDetail, present]);

  const visualHtml = useMemo(() => {
    if (!showVisualPreview || !selectedDetail?.document) return '';
    return renderHomepageLayoutHtml(selectedDetail.document, { includeHidden: false });
  }, [showVisualPreview, selectedDetail]);

  const handleRollback = async () => {
    if (selectedRevNumber == null || !capabilities.canPublish) return;
    setRollingBack(true);
    setError(null);
    try {
      const ok = await rollbackToRevision(
        selectedRevNumber,
        `Rolled back ${activePageSlug} to revision #${selectedRevNumber}`,
      );
      if (ok) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRollingBack(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      headerText={`Revision History — ${activePageSlug}`}
      data-testid="revision-history-dialog"
      style={{ width: '56rem', maxWidth: '94vw' }}
      footer={
        <Bar
          endContent={
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <Button design="Transparent" onClick={onClose}>
                Close
              </Button>
              <Button
                design="Emphasized"
                disabled={!capabilities.canPublish || selectedRevNumber == null || rollingBack}
                data-testid="btn-confirm-rollback"
                tooltip={
                  capabilities.canPublish
                    ? 'Restore selected revision as a new forward ROLLBACK revision and publish live'
                    : 'Rollback requires SuperAdmin approval (or Admin publish policy enabled)'
                }
                onClick={handleRollback}
              >
                {rollingBack
                  ? 'Rolling Back...'
                  : selectedRevNumber != null
                    ? `Rollback to #${selectedRevNumber}`
                    : 'Rollback'}
              </Button>
            </div>
          }
        />
      }
    >
      <div className="hp-dialog-body hp-revision-layout">
        {error && (
          <MessageStrip design="Negative" hideCloseButton>
            {error}
          </MessageStrip>
        )}

        <div className="hp-revision-columns">
          <div className="hp-revision-list" data-testid="revision-list">
            {loading && <Text>Loading revisions...</Text>}
            {!loading && revisions.length === 0 && <Text>No revisions recorded yet.</Text>}
            {revisions.map((rev) => {
              const isSelected = rev.revisionNumber === selectedRevNumber;
              return (
                <button
                  key={rev.ID}
                  type="button"
                  className={`hp-revision-row${isSelected ? ' is-selected' : ''}`}
                  data-testid={`revision-row-${rev.revisionNumber}`}
                  onClick={() => setSelectedRevNumber(rev.revisionNumber)}
                >
                  <div className="hp-revision-row__top">
                    <strong>#{rev.revisionNumber}</strong>
                    <Tag colorScheme={kindColorScheme(rev.kind)}>{rev.kind}</Tag>
                  </div>
                  <div className="hp-revision-row__msg">
                    {rev.commitMessage || 'No commit message'}
                  </div>
                  <div className="hp-revision-row__meta">
                    <span>{rev.createdBy || 'system'}</span>
                    <span>{rev.sectionCount ?? 0} sections</span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="hp-revision-detail" data-testid="revision-detail">
            {selectedDetail ? (
              <>
                <div className="hp-revision-detail__header">
                  <strong>
                    Revision #{selectedDetail.revisionNumber} vs Current Draft
                  </strong>
                  <Button
                    design="Transparent"
                    data-testid="btn-toggle-revision-preview"
                    onClick={() => setShowVisualPreview((v) => !v)}
                  >
                    {showVisualPreview ? 'Show Section Diff' : 'Visual Preview'}
                  </Button>
                </div>

                {showVisualPreview ? (
                  <div
                    className="hp-revision-visual-preview"
                    data-testid="revision-visual-preview"
                    dangerouslySetInnerHTML={{ __html: visualHtml }}
                  />
                ) : (
                  <ul className="hp-diff-list" data-testid="revision-diff-list">
                    {diffItems.map((item) => (
                      <li
                        key={`${item.id}-${item.status}`}
                        className={`hp-diff-item hp-diff-item--${item.status}`}
                      >
                        <Tag
                          colorScheme={
                            item.status === 'added'
                              ? '8'
                              : item.status === 'removed'
                                ? '2'
                                : item.status === 'modified'
                                  ? '1'
                                  : '6'
                          }
                        >
                          {item.status.toUpperCase()}
                        </Tag>
                        <span>{item.summary}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <Text>Select a revision to inspect section differences.</Text>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
