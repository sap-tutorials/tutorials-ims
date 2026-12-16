import { useEffect, useState } from 'react';
import { Bar } from '@ui5/webcomponents-react/Bar';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { Input } from '@ui5/webcomponents-react/Input';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Text } from '@ui5/webcomponents-react/Text';
import { useEditorStore } from '../store/useEditorStore';

interface SchedulePublishDialogProps {
  open: boolean;
  onClose: () => void;
}

type PublishTab = 'publish-now' | 'schedule';

function toLocalDatetimeInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function SchedulePublishDialog({
  open,
  onClose,
}: SchedulePublishDialogProps) {
  const activePageSlug = useEditorStore((s) => s.activePageSlug);
  const workspaceMetaBySlug = useEditorStore((s) => s.workspaceMetaBySlug);
  const validation = useEditorStore((s) => s.validation);
  const capabilities = useEditorStore((s) => s.capabilities);
  const publishActiveWorkspace = useEditorStore((s) => s.publishActiveWorkspace);
  const scheduleActiveWorkspace = useEditorStore((s) => s.scheduleActiveWorkspace);
  const cancelActiveSchedule = useEditorStore((s) => s.cancelActiveSchedule);

  const meta = workspaceMetaBySlug[activePageSlug];

  const [tab, setTab] = useState<PublishTab>('publish-now');
  const [commitMessage, setCommitMessage] = useState('');
  const [publishAt, setPublishAt] = useState(() =>
    toLocalDatetimeInputValue(new Date(Date.now() + 3_600_000)),
  );
  const [unpublishAt, setUnpublishAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setCommitMessage('');
    setPublishAt(toLocalDatetimeInputValue(new Date(Date.now() + 3_600_000)));
    setUnpublishAt('');
  }, [open, activePageSlug]);

  const handlePublishNow = async () => {
    setBusy(true);
    setError(null);
    try {
      const ok = await publishActiveWorkspace(
        commitMessage.trim() || `Published ${activePageSlug} layout`,
      );
      if (ok) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSchedule = async () => {
    if (!publishAt) {
      setError('Scheduled launch date/time is required.');
      return;
    }
    const pubDate = new Date(publishAt);
    if (Number.isNaN(pubDate.getTime()) || pubDate.getTime() <= Date.now()) {
      setError('Scheduled publishAt must be in the future.');
      return;
    }
    let unpubIso: string | null = null;
    if (unpublishAt.trim()) {
      const unpubDate = new Date(unpublishAt);
      if (Number.isNaN(unpubDate.getTime()) || unpubDate.getTime() <= pubDate.getTime()) {
        setError('Auto-unpublish time must be strictly after publishAt.');
        return;
      }
      unpubIso = unpubDate.toISOString();
    }

    setBusy(true);
    setError(null);
    try {
      const ok = await scheduleActiveWorkspace({
        publishAt: pubDate.toISOString(),
        unpublishAt: unpubIso,
        commitMessage: commitMessage.trim() || `Scheduled launch for ${activePageSlug}`,
      });
      if (ok) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelSchedule = async () => {
    setBusy(true);
    setError(null);
    try {
      await cancelActiveSchedule();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const blocked = !capabilities.canPublish || !validation.canPublish;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      headerText={`Publish or Schedule — ${activePageSlug}`}
      data-testid="schedule-publish-dialog"
      style={{ width: '34rem', maxWidth: '94vw' }}
      footer={
        <Bar
          endContent={
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <Button design="Transparent" onClick={onClose}>
                Cancel
              </Button>
              {tab === 'publish-now' ? (
                <Button
                  design="Emphasized"
                  disabled={blocked || busy}
                  data-testid="btn-confirm-publish-now"
                  onClick={handlePublishNow}
                >
                  {busy ? 'Publishing...' : 'Publish Live Now'}
                </Button>
              ) : (
                <Button
                  design="Emphasized"
                  disabled={blocked || busy}
                  data-testid="btn-confirm-schedule-launch"
                  onClick={handleSchedule}
                >
                  {busy ? 'Scheduling...' : 'Schedule Launch'}
                </Button>
              )}
            </div>
          }
        />
      }
    >
      <div className="hp-dialog-body">
        {!capabilities.canPublish && (
          <MessageStrip design="Critical" hideCloseButton>
            Publishing requires SuperAdmin approval (or SuperAdmin can enable Admin Publishing Policy).
          </MessageStrip>
        )}
        {!validation.canPublish && (
          <MessageStrip design="Negative" hideCloseButton>
            Resolve {validation.errorCount} blocking guardrail error(s) before publishing or scheduling.
          </MessageStrip>
        )}
        {error && (
          <MessageStrip design="Negative" hideCloseButton>
            {error}
          </MessageStrip>
        )}

        {meta?.status === 'SCHEDULED' && meta.scheduledPublishAt && (
          <MessageStrip design="Information" hideCloseButton data-testid="active-schedule-banner">
            Scheduled launch active for {meta.scheduledPublishAt}.{' '}
            <Button
              design="Transparent"
              disabled={!capabilities.canPublish || busy}
              data-testid="btn-cancel-existing-schedule"
              onClick={handleCancelSchedule}
            >
              Cancel Schedule
            </Button>
          </MessageStrip>
        )}

        <div className="hp-dialog-tabs" role="tablist">
          <Button
            design={tab === 'publish-now' ? 'Emphasized' : 'Default'}
            data-testid="tab-publish-now"
            onClick={() => setTab('publish-now')}
          >
            Publish Now
          </Button>
          <Button
            design={tab === 'schedule' ? 'Emphasized' : 'Default'}
            data-testid="tab-schedule-launch"
            onClick={() => setTab('schedule')}
          >
            Schedule Launch
          </Button>
        </div>

        <label className="hp-dialog-field">
          <span className="hp-dialog-label">Commit / Release Note</span>
          <Input
            value={commitMessage}
            placeholder="Describe this layout change (recorded in Revision History)"
            data-testid="input-publish-commit-msg"
            style={{ width: '100%' }}
            onInput={(e) => setCommitMessage(e.target.value)}
          />
        </label>

        {tab === 'publish-now' ? (
          <Text>
            Publishes immediately to HANA ContentCurrent (&lt; 1s live update), syncs canonical verb
            shelves (if editing a verb hub), invalidates page caches, and schedules a catalog-only
            Hugo build.
          </Text>
        ) : (
          <div className="hp-dialog-schedule-fields">
            <label className="hp-dialog-field">
              <span className="hp-dialog-label">Launch Date &amp; Time (local)</span>
              <input
                type="datetime-local"
                className="hp-native-datetime"
                value={publishAt}
                data-testid="input-schedule-publish-at"
                onChange={(e) => setPublishAt(e.target.value)}
              />
            </label>

            <label className="hp-dialog-field">
              <span className="hp-dialog-label">
                Optional Auto-Unpublish &amp; Revert Time (local)
              </span>
              <input
                type="datetime-local"
                className="hp-native-datetime"
                value={unpublishAt}
                data-testid="input-schedule-unpublish-at"
                onChange={(e) => setUnpublishAt(e.target.value)}
              />
            </label>
            <Text>
              When an auto-unpublish time is set, the cron job automatically reverts to the prior
              published revision once the campaign window closes.
            </Text>
          </div>
        )}
      </div>
    </Dialog>
  );
}
