import { Bar } from '@ui5/webcomponents-react/Bar';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Text } from '@ui5/webcomponents-react/Text';
import { useEditorStore } from '../store/useEditorStore';

export default function ConflictRecoveryDialog() {
  const conflict = useEditorStore((s) => s.conflict);
  const dismissConflict = useEditorStore((s) => s.dismissConflict);
  const reloadActiveWorkspaceFromServer = useEditorStore(
    (s) => s.reloadActiveWorkspaceFromServer,
  );

  const open = Boolean(conflict);

  const handleReload = async () => {
    await reloadActiveWorkspaceFromServer();
  };

  return (
    <Dialog
      open={open}
      onClose={dismissConflict}
      headerText="Draft Conflict Detected (HTTP 409)"
      data-testid="conflict-recovery-dialog"
      style={{ width: '32rem', maxWidth: '94vw' }}
      footer={
        <Bar
          endContent={
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <Button
                design="Default"
                data-testid="btn-conflict-review-local"
                onClick={dismissConflict}
              >
                Review Local Changes
              </Button>
              <Button
                design="Emphasized"
                data-testid="btn-conflict-reload-server"
                onClick={handleReload}
              >
                Reload Latest Server Draft
              </Button>
            </div>
          }
        />
      }
    >
      <div className="hp-dialog-body">
        <MessageStrip design="Critical" hideCloseButton>
          {conflict?.message ||
            'Another editor saved a newer draft revision while you were editing.'}
        </MessageStrip>
        <Text>
          Reloading the latest server draft ensures you do not overwrite another editor&apos;s work.
          Choose &quot;Review Local Changes&quot; if you want to inspect your edits before reloading.
        </Text>
      </div>
    </Dialog>
  );
}
