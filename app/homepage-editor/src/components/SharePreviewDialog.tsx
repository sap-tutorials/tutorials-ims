import { useEffect, useState } from 'react';
import { Bar } from '@ui5/webcomponents-react/Bar';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { Input } from '@ui5/webcomponents-react/Input';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { Text } from '@ui5/webcomponents-react/Text';
import {
  createHomepagePreviewLink,
  listHomepagePreviewLinks,
  revokeHomepagePreviewLink,
  type ServerPreviewLinkCreated,
  type ServerPreviewLinkSummary,
} from '../api/editorApi';
import { useEditorStore } from '../store/useEditorStore';

interface SharePreviewDialogProps {
  open: boolean;
  onClose: () => void;
}

const TTL_OPTIONS = [
  { hours: 24, label: '24 hours' },
  { hours: 72, label: '3 days (72h)' },
  { hours: 168, label: '7 days' },
  { hours: 336, label: '14 days' },
];

export default function SharePreviewDialog({
  open,
  onClose,
}: SharePreviewDialogProps) {
  const activePageSlug = useEditorStore((s) => s.activePageSlug);
  const serverConnected = useEditorStore((s) => s.serverConnected);

  const [label, setLabel] = useState('');
  const [ttlHours, setTtlHours] = useState(72);
  const [created, setCreated] = useState<ServerPreviewLinkCreated | null>(null);
  const [copied, setCopied] = useState(false);
  const [links, setLinks] = useState<ServerPreviewLinkSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshLinks = async () => {
    if (!serverConnected) {
      setLinks([]);
      return;
    }
    try {
      const rows = await listHomepagePreviewLinks(activePageSlug);
      setLinks(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    if (!open) return;
    setError(null);
    setCreated(null);
    setCopied(false);
    setLabel(`Stakeholder review (${activePageSlug})`);
    void refreshLinks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activePageSlug, serverConnected]);

  const handleCreate = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const result = await createHomepagePreviewLink({
        pageSlug: activePageSlug,
        revisionNumber: null,
        label: label.trim() || `Stakeholder review (${activePageSlug})`,
        ttlHours,
      });
      setCreated(result);
      await refreshLinks();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!created) return;
    const fullUrl =
      typeof window !== 'undefined' && window.location?.origin
        ? `${window.location.origin}${created.previewUrl}`
        : created.previewUrl;
    try {
      await navigator.clipboard?.writeText(fullUrl);
      setCopied(true);
    } catch {
      setCopied(true);
    }
  };

  const handleRevoke = async (linkId: string) => {
    setBusy(true);
    setError(null);
    try {
      await revokeHomepagePreviewLink(linkId);
      await refreshLinks();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      headerText={`Share Read-Only Preview — ${activePageSlug}`}
      data-testid="share-preview-dialog"
      style={{ width: '40rem', maxWidth: '94vw' }}
      footer={
        <Bar
          endContent={
            <Button design="Default" onClick={onClose}>
              Done
            </Button>
          }
        />
      }
    >
      <div className="hp-dialog-body">
        {error && (
          <MessageStrip design="Negative" hideCloseButton>
            {error}
          </MessageStrip>
        )}

        <Text>
          Mint a tokenized read-only preview URL (noindex, no-store) for stakeholder or SuperAdmin
          review before publishing live.
        </Text>

        <div className="hp-share-create-row">
          <label className="hp-dialog-field" style={{ flex: 1 }}>
            <span className="hp-dialog-label">Label</span>
            <Input
              value={label}
              data-testid="input-preview-link-label"
              style={{ width: '100%' }}
              onInput={(e) => setLabel(e.target.value)}
            />
          </label>

          <label className="hp-dialog-field">
            <span className="hp-dialog-label">Expires In</span>
            <Select
              data-testid="select-preview-ttl"
              onChange={(e) => {
                const raw = Number(e.detail.selectedOption?.dataset.hours);
                if (Number.isFinite(raw)) setTtlHours(raw);
              }}
            >
              {TTL_OPTIONS.map((opt) => (
                <Option
                  key={opt.hours}
                  data-hours={opt.hours}
                  selected={opt.hours === ttlHours}
                >
                  {opt.label}
                </Option>
              ))}
            </Select>
          </label>

          <Button
            design="Emphasized"
            disabled={busy}
            data-testid="btn-create-preview-link"
            onClick={handleCreate}
          >
            {busy ? 'Creating...' : 'Create Link'}
          </Button>
        </div>

        {created && (
          <div className="hp-preview-created-box" data-testid="preview-link-created-box">
            <MessageStrip design="Positive" hideCloseButton>
              Copy this preview link now — the raw token is shown only once.
            </MessageStrip>
            <div className="hp-preview-url-row">
              <code className="hp-preview-url-code" data-testid="created-preview-url">
                {created.previewUrl}
              </code>
              <Button
                design="Default"
                data-testid="btn-copy-preview-url"
                onClick={handleCopy}
              >
                {copied ? 'Copied!' : 'Copy URL'}
              </Button>
            </div>
          </div>
        )}

        <div className="hp-preview-links-section">
          <strong className="hp-dialog-label">Active &amp; Recent Links</strong>
          {links.length === 0 ? (
            <Text>No preview links created for this workspace yet.</Text>
          ) : (
            <ul className="hp-preview-links-list" data-testid="preview-links-list">
              {links.map((link) => {
                const inactive = link.isRevoked || link.isExpired;
                return (
                  <li key={link.ID} className="hp-preview-link-item">
                    <div>
                      <strong>{link.label}</strong>
                      <div className="hp-revision-row__meta">
                        <span>Token: {link.tokenPrefix}…</span>
                        <span>Expires: {link.expiresAt}</span>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                      <Tag colorScheme={link.isRevoked ? '2' : link.isExpired ? '1' : '8'}>
                        {link.isRevoked ? 'Revoked' : link.isExpired ? 'Expired' : 'Active'}
                      </Tag>
                      {!inactive && (
                        <Button
                          design="Transparent"
                          disabled={busy}
                          data-testid={`btn-revoke-link-${link.ID}`}
                          onClick={() => handleRevoke(link.ID)}
                        >
                          Revoke
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </Dialog>
  );
}
