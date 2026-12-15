import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bar } from '@ui5/webcomponents-react/Bar';
import { BusyIndicator } from '@ui5/webcomponents-react/BusyIndicator';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { Text } from '@ui5/webcomponents-react/Text';
import refreshIcon from '@ui5/webcomponents-icons/dist/refresh.js';
import undoIcon from '@ui5/webcomponents-icons/dist/undo.js';
import {
  fetchOntologyRevisions,
  fetchOntologyRevisionDetail,
  type OntologyRevisionSummary,
  type OntologyRevisionDetail,
} from '../../api/ontology-api';
import { computeLineDiff } from '../../lib/revision-diff';
import { useOntologyStore } from '../../store/useOntologyStore';

export interface RevisionHistoryDrawerProps {
  open: boolean;
  onClose: () => void;
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function RevisionHistoryDrawer({
  open,
  onClose,
}: RevisionHistoryDrawerProps) {
  const activeSlug = useOntologyStore((s) => s.activeSlug);
  const mode = useOntologyStore((s) => s.mode);
  const session = useOntologyStore((s) => s.session);
  const currentRevision = useOntologyStore((s) => s.revisionNumber);
  const currentTurtleSource = useOntologyStore((s) => s.turtleSource);
  const isDirty = useOntologyStore((s) => s.isDirty);
  const isSaving = useOntologyStore((s) => s.isSaving);
  const rollbackToRevision = useOntologyStore((s) => s.rollbackToRevision);

  const isAdmin = mode === 'admin' && session.canEditOntology;

  const [revisions, setRevisions] = useState<OntologyRevisionSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedRevNum, setSelectedRevNum] = useState<number | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<OntologyRevisionDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'diff' | 'raw'>('diff');
  const [confirmRollbackRev, setConfirmRollbackRev] = useState<number | null>(null);

  const detailCacheRef = useRef<Map<number, OntologyRevisionDetail>>(new Map());
  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);

  const loadRevisionDetail = useCallback(
    async (revNum: number) => {
      const cached = detailCacheRef.current.get(revNum);
      if (cached) {
        setSelectedDetail(cached);
        setDetailError(null);
        return;
      }

      const seq = ++detailSeqRef.current;
      setLoadingDetail(true);
      setDetailError(null);
      try {
        const detail = await fetchOntologyRevisionDetail(activeSlug, revNum);
        if (seq !== detailSeqRef.current) return;
        detailCacheRef.current.set(revNum, detail);
        setSelectedDetail(detail);
      } catch (err) {
        if (seq !== detailSeqRef.current) return;
        setSelectedDetail(null);
        setDetailError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === detailSeqRef.current) {
          setLoadingDetail(false);
        }
      }
    },
    [activeSlug]
  );

  const loadRevisions = useCallback(async () => {
    if (!open || !isAdmin) return;
    const seq = ++listSeqRef.current;
    const activeRev = useOntologyStore.getState().revisionNumber;
    setLoadingList(true);
    setListError(null);
    setConfirmRollbackRev(null);
    try {
      const list = await fetchOntologyRevisions(activeSlug, 30);
      if (seq !== listSeqRef.current) return;
      setRevisions(list);
      if (list.length > 0) {
        // Default-select the first historical revision if one exists so the diff is immediately useful
        const firstHistorical = list.find((r) => r.revisionNumber !== activeRev) || list[0];
        setSelectedRevNum(firstHistorical.revisionNumber);
        void loadRevisionDetail(firstHistorical.revisionNumber);
      } else {
        setSelectedRevNum(null);
        setSelectedDetail(null);
      }
    } catch (err) {
      if (seq !== listSeqRef.current) return;
      setRevisions([]);
      setListError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === listSeqRef.current) {
        setLoadingList(false);
      }
    }
  }, [open, isAdmin, activeSlug, loadRevisionDetail]);

  useEffect(() => {
    if (open) {
      detailCacheRef.current.clear();
      void loadRevisions();
    } else {
      setConfirmRollbackRev(null);
    }
  }, [open, activeSlug, loadRevisions]);

  const handleSelectRevision = (revNum: number) => {
    setSelectedRevNum(revNum);
    setConfirmRollbackRev(null);
    void loadRevisionDetail(revNum);
  };

  const handleConfirmRollback = async () => {
    if (confirmRollbackRev === null) return;
    const targetRev = confirmRollbackRev;
    const ok = await rollbackToRevision(targetRev);
    if (ok) {
      setConfirmRollbackRev(null);
      detailCacheRef.current.clear();
      await loadRevisions();
    }
  };

  const diffResult = useMemo(() => {
    if (!selectedDetail) return null;
    // Compare selected historical revision (old) -> current workspace buffer (new)
    return computeLineDiff(selectedDetail.turtleSource || '', currentTurtleSource || '');
  }, [selectedDetail, currentTurtleSource]);

  const selectedSummary = useMemo(
    () => revisions.find((r) => r.revisionNumber === selectedRevNum) || null,
    [revisions, selectedRevNum]
  );

  const canRestoreSelected =
    isAdmin &&
    selectedSummary !== null &&
    (selectedSummary.revisionNumber !== currentRevision || isDirty);

  return (
    <Dialog
      open={open}
      headerText={`Revision History & Rollback — ${activeSlug}`}
      className="studio-drawer-dialog revision-history-dialog"
      onClose={onClose}
      footer={
        <Bar
          design="Footer"
          endContent={
            <div className="dialog-footer-actions">
              <Button design="Emphasized" onClick={onClose}>
                Close
              </Button>
            </div>
          }
        />
      }
    >
      <div className="drawer-body revision-drawer-body" data-testid="revision-history-drawer">
        {!isAdmin ? (
          <MessageStrip design="Information" hideCloseButton>
            Admin Live Editor access (<code>KnowledgeGraph.Admin</code>) is required to view
            revision history and perform rollbacks.
          </MessageStrip>
        ) : (
          <>
            <div className="drawer-toolbar">
              <div className="drawer-toolbar-left">
                <Tag design="Positive" colorScheme="8">
                  Current: Revision #{currentRevision}
                </Tag>
                <span className="drawer-meta-class">
                  {revisions.length} {revisions.length === 1 ? 'revision' : 'revisions'} stored in
                  CDS <code>OntologyRevisions</code>
                </span>
              </div>
              <Button
                design="Default"
                icon={refreshIcon}
                disabled={loadingList}
                data-testid="revisions-refresh-btn"
                onClick={() => {
                  detailCacheRef.current.clear();
                  void loadRevisions();
                }}
              >
                Refresh
              </Button>
            </div>

            {listError && (
              <MessageStrip design="Negative" hideCloseButton data-testid="revisions-error">
                Failed to load revision history: {listError}
              </MessageStrip>
            )}

            {loadingList ? (
              <div className="drawer-loading-box">
                <BusyIndicator active size="M" text="Loading OntologyRevisions…" />
              </div>
            ) : revisions.length === 0 ? (
              <div className="drawer-empty-box">
                <Text>No saved revisions found for workspace &quot;{activeSlug}&quot;.</Text>
              </div>
            ) : (
              <div className="revision-split">
                {/* Left: Revision Timeline */}
                <div
                  className="revision-list"
                  role="listbox"
                  aria-label="Ontology Revisions"
                  data-testid="revision-list"
                >
                  {revisions.map((rev) => {
                    const isSelected = rev.revisionNumber === selectedRevNum;
                    const isCurrent = rev.revisionNumber === currentRevision;
                    return (
                      <button
                        key={rev.ID || rev.revisionNumber}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`revision-item ${isSelected ? 'revision-item-selected' : ''}`}
                        data-testid={`revision-row-${rev.revisionNumber}`}
                        onClick={() => handleSelectRevision(rev.revisionNumber)}
                      >
                        <div className="revision-item-top">
                          <span className="revision-number">Revision #{rev.revisionNumber}</span>
                          {isCurrent && (
                            <Tag design="Positive" colorScheme="8">
                              Current
                            </Tag>
                          )}
                        </div>
                        <div className="revision-commit">
                          {rev.commitMessage || `Revision ${rev.revisionNumber}`}
                        </div>
                        <div className="revision-meta">
                          <span>{rev.tripleCount} triples</span>
                          <span>·</span>
                          <span>{rev.createdBy || 'system'}</span>
                          {rev.contentHash && (
                            <>
                              <span>·</span>
                              <code className="revision-sha">{rev.contentHash.slice(0, 8)}</code>
                            </>
                          )}
                        </div>
                        <div className="revision-time">{formatTimestamp(rev.createdAt)}</div>
                      </button>
                    );
                  })}
                </div>

                {/* Right: Unified Diff + 1-Click Rollback */}
                <div className="revision-detail-pane" data-testid="revision-detail-pane">
                  {selectedSummary && (
                    <div className="revision-detail-header">
                      <div className="revision-detail-title">
                        <strong>
                          Revision #{selectedSummary.revisionNumber} vs Current (v{currentRevision}
                          {isDirty ? ' + unsaved' : ''})
                        </strong>
                        {diffResult && (
                          <div className="revision-diff-stats" data-testid="revision-diff-stats">
                            <span className="diff-stat-add">+{diffResult.addedCount}</span>
                            <span className="diff-stat-remove">-{diffResult.removedCount}</span>
                          </div>
                        )}
                      </div>

                      <div className="revision-detail-actions">
                        <div className="canvas-tool-group" role="group" aria-label="Revision View">
                          <button
                            type="button"
                            className={`canvas-seg-btn ${
                              viewMode === 'diff' ? 'canvas-seg-btn-active' : ''
                            }`}
                            onClick={() => setViewMode('diff')}
                          >
                            Unified Diff
                          </button>
                          <button
                            type="button"
                            className={`canvas-seg-btn ${
                              viewMode === 'raw' ? 'canvas-seg-btn-active' : ''
                            }`}
                            onClick={() => setViewMode('raw')}
                          >
                            Raw Turtle
                          </button>
                        </div>

                        {canRestoreSelected && confirmRollbackRev === null && (
                          <Button
                            design="Attention"
                            icon={undoIcon}
                            disabled={isSaving}
                            data-testid="revision-restore-btn"
                            onClick={() => setConfirmRollbackRev(selectedSummary.revisionNumber)}
                          >
                            Restore #{selectedSummary.revisionNumber}
                          </Button>
                        )}
                      </div>
                    </div>
                  )}

                  {confirmRollbackRev !== null && (
                    <div className="inspector-confirm-box" data-testid="revision-rollback-confirm">
                      {isDirty && (
                        <MessageStrip
                          design="Critical"
                          hideCloseButton
                          data-testid="revision-rollback-dirty-warning"
                        >
                          You have unsaved local edits in the editor. Restoring Revision #
                          {confirmRollbackRev} will discard your unsaved changes.
                        </MessageStrip>
                      )}
                      <span className="inspector-confirm-text">
                        Restore <strong>Revision #{confirmRollbackRev}</strong> as a new forward
                        revision (#{currentRevision + 1}) and re-sync the HANA Cloud KGE TBox graph?
                      </span>
                      <div className="inspector-confirm-row">
                        <Button
                          design="Negative"
                          disabled={isSaving}
                          data-testid="confirm-revision-rollback-btn"
                          onClick={() => void handleConfirmRollback()}
                        >
                          {isSaving ? 'Restoring…' : `Confirm Restore #${confirmRollbackRev}`}
                        </Button>
                        <Button
                          design="Transparent"
                          onClick={() => setConfirmRollbackRev(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}

                  {loadingDetail ? (
                    <div className="drawer-loading-box">
                      <BusyIndicator active size="M" text="Loading revision Turtle source…" />
                    </div>
                  ) : detailError ? (
                    <MessageStrip design="Negative" hideCloseButton>
                      Failed to load revision source: {detailError}
                    </MessageStrip>
                  ) : !selectedDetail ? (
                    <div className="drawer-empty-box">
                      <Text>Select a revision on the left to inspect its diff.</Text>
                    </div>
                  ) : viewMode === 'raw' ? (
                    <pre className="revision-raw-pre" data-testid="revision-raw-turtle">
                      {selectedDetail.turtleSource}
                    </pre>
                  ) : diffResult && !diffResult.hasChanges ? (
                    <div className="drawer-empty-box" data-testid="revision-diff-identical">
                      <Tag design="Positive">Identical</Tag>
                      <Text>
                        Revision #{selectedDetail.revisionNumber} matches the current workspace
                        Turtle source line-for-line.
                      </Text>
                    </div>
                  ) : (
                    <div className="revision-diff-view" data-testid="revision-diff-view">
                      {diffResult?.lines.map((line, idx) => (
                        <div
                          key={idx}
                          className={`diff-line diff-line-${line.type}`}
                        >
                          <span className="diff-ln">{line.oldLine ?? ''}</span>
                          <span className="diff-ln">{line.newLine ?? ''}</span>
                          <span className="diff-sign">
                            {line.type === 'add'
                              ? '+'
                              : line.type === 'remove'
                                ? '-'
                                : line.type === 'hunk'
                                  ? ''
                                  : ' '}
                          </span>
                          <span className="diff-text">{line.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
