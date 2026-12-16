import { Bar, Button, Dialog, Tag } from '@ui5/webcomponents-react';
import { usePromptOptimizerStore } from '../../store/usePromptOptimizerStore';

export function RevisionHistoryDrawer() {
  const open = usePromptOptimizerStore((s) => s.historyDrawerOpen);
  const setOpen = usePromptOptimizerStore((s) => s.setHistoryDrawerOpen);
  const history = usePromptOptimizerStore((s) => s.history);
  const restoreHistorySnapshot = usePromptOptimizerStore((s) => s.restoreHistorySnapshot);
  const setDiffBaselineSnapshotId = usePromptOptimizerStore((s) => s.setDiffBaselineSnapshotId);
  const setActiveRightTab = usePromptOptimizerStore((s) => s.setActiveRightTab);
  const clearHistory = usePromptOptimizerStore((s) => s.clearHistory);

  return (
    <Dialog
      open={open}
      headerText="Local Revision History (Browser IndexedDB — Zero Server PII)"
      onClose={() => setOpen(false)}
      style={{ width: 'min(640px, 92vw)' }}
      data-testid="history-dialog"
      footer={
        <Bar
          startContent={
            history.length > 0 ? (
              <Button design="Negative" onClick={() => void clearHistory()} data-testid="clear-history-btn">
                Clear Local History
              </Button>
            ) : undefined
          }
          endContent={
            <Button design="Transparent" onClick={() => setOpen(false)}>
              Close
            </Button>
          }
        />
      }
    >
      {history.length === 0 ? (
        <p className="po-muted">
          No local revisions yet. Run <strong>Analyze &amp; Ground</strong> or <strong>Optimize with SAP AI</strong> to capture up to 30 snapshots locally in your browser.
        </p>
      ) : (
        <div>
          {history.map((snap) => (
            <div key={snap.id} className="po-history-item" data-testid={`history-item-v${snap.version}`}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong>v{snap.version}</strong>
                  <Tag design={snap.synthesisMode === 'ai' ? 'Positive' : 'Information'}>
                    {snap.synthesisMode}
                  </Tag>
                  <Tag design="Neutral">{snap.targetRuntime}</Tag>
                  <Tag design="Positive">Score {snap.qualityScoreTotal}/100</Tag>
                </div>
                <span className="po-muted" style={{ fontSize: '0.75rem' }}>
                  {new Date(snap.createdAt).toLocaleString()}
                </span>
              </div>

              <p className="po-muted" style={{ margin: '0.35rem 0 0.55rem' }}>
                {snap.rawPrompt.slice(0, 140)}
                {snap.rawPrompt.length > 140 ? '…' : ''}
              </p>

              <div className="po-btn-group">
                <Button design="Default" onClick={() => restoreHistorySnapshot(snap)}>
                  Restore Snapshot
                </Button>
                <Button
                  design="Transparent"
                  onClick={() => {
                    setDiffBaselineSnapshotId(snap.id);
                    setActiveRightTab('diff');
                    setOpen(false);
                  }}
                >
                  Diff vs Current
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
