import { useEffect, useState } from 'react';
import { Bar } from '@ui5/webcomponents-react/Bar';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { Label } from '@ui5/webcomponents-react/Label';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import { useOntologyStore } from '../store/useOntologyStore';

export interface SaveRevisionDialogProps {
  open: boolean;
  onClose: () => void;
}

export default function SaveRevisionDialog({ open, onClose }: SaveRevisionDialogProps) {
  const activeSlug = useOntologyStore((s) => s.activeSlug);
  const revisionNumber = useOntologyStore((s) => s.revisionNumber);
  const stats = useOntologyStore((s) => s.stats);
  const diagnostics = useOntologyStore((s) => s.diagnostics);
  const parseError = useOntologyStore((s) => s.parseError);
  const isSaving = useOntologyStore((s) => s.isSaving);
  const saveAdminRevision = useOntologyStore((s) => s.saveAdminRevision);

  const [commitMessage, setCommitMessage] = useState('');

  useEffect(() => {
    if (open) {
      setCommitMessage('');
    }
  }, [open]);

  const handleSave = async () => {
    if (parseError || isSaving) return;
    const ok = await saveAdminRevision(commitMessage);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={open}
      headerText={`Save Ontology Revision — ${activeSlug} (v${revisionNumber + 1})`}
      onClose={onClose}
      className="save-revision-dialog"
      footer={
        <Bar
          design="Footer"
          endContent={
            <div className="dialog-footer-actions">
              <Button design="Transparent" disabled={isSaving} onClick={onClose}>
                Cancel
              </Button>
              <Button
                design="Emphasized"
                disabled={Boolean(parseError) || isSaving || !commitMessage.trim()}
                onClick={() => void handleSave()}
              >
                {isSaving ? 'Saving…' : 'Commit & Sync to HANA KGE'}
              </Button>
            </div>
          }
        />
      }
    >
      <div className="save-dialog-body">
        {parseError ? (
          <MessageStrip design="Negative" hideCloseButton>
            Cannot save while Turtle syntax error exists on line {parseError.line}:{' '}
            {parseError.message}
          </MessageStrip>
        ) : diagnostics.errors.length > 0 ? (
          <MessageStrip design="Critical" hideCloseButton>
            {diagnostics.errors.length} OWL/SHACL validation error(s) will be recorded on this
            revision. Consider resolving them before publishing.
          </MessageStrip>
        ) : (
          <MessageStrip design="Positive" hideCloseButton>
            Ready to commit {stats.classCount} classes, {stats.propertyCount} properties, and{' '}
            {stats.tripleCount} triples to HANA Cloud KGE.
          </MessageStrip>
        )}

        <div className="save-dialog-field">
          <Label required for="ontology-commit-message">
            Commit message
          </Label>
          <TextArea
            id="ontology-commit-message"
            rows={3}
            maxlength={500}
            growing
            value={commitMessage}
            placeholder="Describe the OWL/SHACL schema changes in this revision…"
            onInput={(e) => setCommitMessage(e.target.value)}
          />
        </div>
      </div>
    </Dialog>
  );
}
